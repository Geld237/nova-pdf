import { useEffect, useRef, useState, type RefObject } from 'react';
import { CORNERS, PRESETS, SHAPES, loadCam, saveCam, saveCamImage, useCameraCanvas, type CamBg, type CamSettings } from './PresCamera';
import { download } from '../pdf/tools';

interface StudioProps {
  /** canevas de la diapositive affichée */
  slide: RefObject<HTMLCanvasElement | null>;
  /** traits dessinés sur la diapositive courante (coordonnées 0–1) */
  ink: () => [number, number][][];
  /** pointeur laser sur la diapositive (0–1), ou null */
  laser: () => [number, number] | null;
  /** écran noir ou blanc affiché au public */
  blank: () => 'black' | 'white' | null;
  notify: (m: string) => void;
  title: string;
}

type RecMode = 'video' | 'audio';

const pickMime = (kind: RecMode) =>
  (kind === 'video'
    ? ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
    : ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
  ).find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ?? '';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, '0')}`;

/** Caméra incrustée et enregistrement de la présentation. */
export function usePresStudio(p: StudioProps) {
  const [cam, setCamState] = useState<CamSettings>(loadCam);
  const setCam = (c: Partial<CamSettings>) =>
    setCamState((old) => {
      const n = { ...old, ...c };
      saveCam(n);
      return n;
    });
  const [panel, setPanel] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const { canvas: camCanvas, ready, segOk } = useCameraCanvas(cam, p.notify);
  const holder = useRef<HTMLDivElement>(null);
  const [, force] = useState(0);

  // le canevas de la caméra est inséré dans son cadre
  useEffect(() => {
    const h = holder.current;
    if (h && camCanvas && camCanvas.parentElement !== h) h.appendChild(camCanvas);
  });
  // suit les changements de taille de la diapositive
  useEffect(() => {
    const on = () => force((x) => x + 1);
    window.addEventListener('resize', on);
    const t = setInterval(on, 500);
    return () => {
      window.removeEventListener('resize', on);
      clearInterval(t);
    };
  }, []);
  useEffect(() => {
    if (panel)
      navigator.mediaDevices
        ?.enumerateDevices()
        .then((d) => setDevices(d.filter((x) => x.kind === 'videoinput')))
        .catch(() => {});
  }, [panel, ready]);

  // ---------------------------------------------------------------- enregistrement
  const [rec, setRec] = useState<{ mode: RecMode; start: number; paused: boolean; pausedAt: number; pausedTotal: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const cleanup = useRef<() => void>(() => {});
  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [rec]);
  useEffect(() => () => cleanup.current(), []);

  const startRec = async (mode: RecMode) => {
    let mic: MediaStream | null = null;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      if (mode === 'audio') return p.notify('Micro inaccessible : autorisez-le dans le navigateur.');
      p.notify('Micro inaccessible : la vidéo sera enregistrée sans le son.');
    }
    let stream: MediaStream;
    let stopDraw = () => {};
    if (mode === 'video') {
      const src = p.slide.current;
      const W = Math.min(1920, Math.max(640, src?.width ?? 1280));
      const H = Math.round(W * ((src?.height || 720) / (src?.width || 1280)));
      const c = document.createElement('canvas');
      c.width = W % 2 ? W + 1 : W;
      c.height = H % 2 ? H + 1 : H;
      const ctx = c.getContext('2d')!;
      let raf = 0;
      let alive = true;
      const draw = () => {
        if (!alive) return;
        const s = p.slide.current;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, c.width, c.height);
        if (s?.width) ctx.drawImage(s, 0, 0, c.width, c.height);
        const b = p.blank();
        if (b) {
          ctx.fillStyle = b === 'black' ? '#000' : '#fff';
          ctx.fillRect(0, 0, c.width, c.height);
        }
        // annotations à main levée
        ctx.strokeStyle = '#e53935';
        ctx.lineWidth = Math.max(3, c.width / 320);
        ctx.lineCap = ctx.lineJoin = 'round';
        for (const st of p.ink()) {
          ctx.beginPath();
          st.forEach(([x, y], k) => ctx[k ? 'lineTo' : 'moveTo'](x * c.width, y * c.height));
          ctx.stroke();
        }
        const l = p.laser();
        if (l) {
          const g = ctx.createRadialGradient(l[0] * c.width, l[1] * c.height, 0, l[0] * c.width, l[1] * c.height, c.width / 90);
          g.addColorStop(0, 'rgba(255,40,40,1)');
          g.addColorStop(0.5, 'rgba(255,0,0,.6)');
          g.addColorStop(1, 'rgba(255,0,0,0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(l[0] * c.width, l[1] * c.height, c.width / 90, 0, Math.PI * 2);
          ctx.fill();
        }
        // caméra
        const cs = camRef.current;
        if (cs.on && camCanvas?.width) {
          const size = cs.size * c.width;
          ctx.drawImage(camCanvas, cs.x * c.width - size / 2, cs.y * c.height - size / 2, size, size);
        }
        raf = requestAnimationFrame(draw);
      };
      draw();
      stopDraw = () => {
        alive = false;
        cancelAnimationFrame(raf);
      };
      stream = c.captureStream(30);
      mic?.getAudioTracks().forEach((t) => stream.addTrack(t));
    } else stream = mic!;
    const mimeType = pickMime(mode);
    const r = new MediaRecorder(stream, { mimeType: mimeType || undefined, videoBitsPerSecond: mode === 'video' ? 4_000_000 : undefined, audioBitsPerSecond: 128_000 });
    chunks.current = [];
    r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
    r.onstop = () => {
      stopDraw();
      stream.getTracks().forEach((t) => t.stop());
      mic?.getTracks().forEach((t) => t.stop());
      const type = r.mimeType || mimeType || (mode === 'video' ? 'video/webm' : 'audio/webm');
      const ext = /mp4/.test(type) ? (mode === 'video' ? 'mp4' : 'm4a') : /ogg/.test(type) ? 'ogg' : 'webm';
      const blob = new Blob(chunks.current, { type });
      const stamp = new Date().toLocaleString('fr-FR').replace(/[/:]/g, '-').replace(/\s+/g, '_');
      download(blob, `${p.title}-${mode === 'video' ? 'video' : 'audio'}-${stamp}.${ext}`, type);
      p.notify(`Enregistrement terminé (${(blob.size / 1048576).toFixed(1)} Mo).`);
      setRec(null);
    };
    cleanup.current = () => r.state !== 'inactive' && r.stop();
    r.start(1000);
    recorder.current = r;
    setRec({ mode, start: Date.now(), paused: false, pausedAt: 0, pausedTotal: 0 });
  };
  const camRef = useRef(cam);
  camRef.current = cam;
  const pauseRec = () => {
    const r = recorder.current;
    if (!r || !rec) return;
    if (r.state === 'recording') {
      r.pause();
      setRec({ ...rec, paused: true, pausedAt: Date.now() });
    } else if (r.state === 'paused') {
      r.resume();
      setRec({ ...rec, paused: false, pausedTotal: rec.pausedTotal + Date.now() - rec.pausedAt });
    }
  };
  const stopRec = () => recorder.current?.state !== 'inactive' && recorder.current?.stop();
  const recSeconds = rec ? ((rec.paused ? rec.pausedAt : now) - rec.start - rec.pausedTotal) / 1000 : 0;

  // ---------------------------------------------------------------- incrustation
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const r = p.slide.current?.getBoundingClientRect();
  const size = r ? cam.size * r.width : 0;
  const overlay =
    cam.on && r ? (
      <div
        ref={holder}
        className={`pres-cam ${ready ? '' : 'loading'}`}
        style={{ left: r.left + cam.x * r.width - size / 2, top: r.top + cam.y * r.height - size / 2, width: size, height: size }}
        title="Glisser pour déplacer · molette pour redimensionner"
        onPointerDown={(e) => {
          e.stopPropagation();
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          drag.current = { dx: e.clientX - (r.left + cam.x * r.width), dy: e.clientY - (r.top + cam.y * r.height) };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          e.stopPropagation();
          const x = Math.min(1, Math.max(0, (e.clientX - drag.current.dx - r.left) / r.width));
          const y = Math.min(1, Math.max(0, (e.clientY - drag.current.dy - r.top) / r.height));
          setCam({ x, y });
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          drag.current = null;
        }}
        onWheel={(e) => {
          e.stopPropagation();
          setCam({ size: Math.min(0.6, Math.max(0.08, cam.size * (e.deltaY < 0 ? 1.08 : 0.93))) });
        }}
      >
        {!ready && <span>Caméra…</span>}
      </div>
    ) : null;

  const buttons = (
    <>
      <button className={cam.on ? 'active' : ''} onClick={() => setPanel((v) => !v)} title="Caméra : forme, position, arrière-plan">
        🎥 Caméra
      </button>
      {!rec ? (
        <>
          <button onClick={() => startRec('video')} title="Enregistrer la présentation en vidéo (diapositives, annotations, caméra et micro)">
            ⏺ Vidéo
          </button>
          <button onClick={() => startRec('audio')} title="Enregistrer seulement le son (micro)">
            🎙 Audio
          </button>
        </>
      ) : (
        <>
          <span className={`pres-rec ${rec.paused ? 'paused' : ''}`}>● {rec.mode === 'video' ? 'REC' : 'AUDIO'} {fmt(recSeconds)}</span>
          <button onClick={pauseRec} title="Pause / reprendre">{rec.paused ? '▶' : '⏸'}</button>
          <button onClick={stopRec} title="Arrêter et enregistrer le fichier">■ Arrêter</button>
        </>
      )}
    </>
  );

  const settings = panel ? (
    <div className="pres-cam-panel" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <div className="row">
        <b>Caméra</b>
        <label className="check" style={{ marginLeft: 'auto' }}>
          <input type="checkbox" checked={cam.on} onChange={(e) => setCam({ on: e.target.checked })} /> Afficher
        </label>
      </div>
      {devices.length > 1 && (
        <label>
          Appareil
          <select value={cam.deviceId ?? ''} onChange={(e) => setCam({ deviceId: e.target.value || undefined })}>
            <option value="">Par défaut</option>
            {devices.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Caméra ${i + 1}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="cam-shapes">
        {SHAPES.map((s) => (
          <button key={s.id} className={cam.shape === s.id ? 'on' : ''} onClick={() => setCam({ shape: s.id, on: true })}>
            {s.label}
          </button>
        ))}
      </div>
      <div className="row">
        <span>Position</span>
        {CORNERS.map((c) => (
          <button key={c.label} onClick={() => setCam({ x: c.x, y: c.y, on: true })} title="Placer ici (ou glisser la caméra)">
            {c.label}
          </button>
        ))}
      </div>
      <label>
        Taille
        <input type="range" min={0.08} max={0.6} step={0.01} value={cam.size} onChange={(e) => setCam({ size: +e.target.value })} />
      </label>
      <label>
        Arrière-plan
        <select value={cam.bg} onChange={(e) => setCam({ bg: e.target.value as CamBg, on: true })}>
          <option value="none">Réel</option>
          <option value="blur">Flou</option>
          <option value="preset">Image fournie</option>
          <option value="image">Mon image…</option>
          <option value="color">Couleur unie</option>
        </select>
      </label>
      {cam.bg === 'preset' && (
        <select value={cam.preset} onChange={(e) => setCam({ preset: e.target.value })}>
          {PRESETS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </select>
      )}
      {cam.bg === 'color' && <input type="color" value={cam.bgColor} onChange={(e) => setCam({ bgColor: e.target.value })} />}
      {cam.bg === 'image' && (
        <button
          onClick={() => {
            const i = document.createElement('input');
            i.type = 'file';
            i.accept = 'image/*';
            i.onchange = async () => {
              const f = i.files?.[0];
              if (!f) return;
              await saveCamImage(f);
              setCam({ bg: 'none' });
              setTimeout(() => setCam({ bg: 'image' }), 0);
            };
            i.click();
          }}
        >
          Choisir une image…
        </button>
      )}
      {cam.bg !== 'none' && segOk === false && <small className="warn">Effet d'arrière-plan indisponible sur cet appareil.</small>}
      <div className="row">
        <label className="check">
          <input type="checkbox" checked={cam.mirror} onChange={(e) => setCam({ mirror: e.target.checked })} /> Miroir
        </label>
        <label>
          Contour <input type="color" value={cam.border} onChange={(e) => setCam({ border: e.target.value })} />
        </label>
      </div>
      <small className="muted">La caméra et le détourage restent sur l'appareil. L'enregistrement vidéo reprend la diapositive, vos annotations, le pointeur et la caméra.</small>
      <button onClick={() => setPanel(false)}>Fermer</button>
    </div>
  ) : null;

  return { overlay, buttons, settings, recording: !!rec };
}
