import { clickInput } from '../platform';
import { useEffect, useMemo, useRef, useState } from 'react';
import { applyFilter, detectQuad, fileToCanvas, warp, type Quad, type ScanFilter } from '../scan';
import { imagesToPdf } from '../pdf/tools';
import { isCapacitor } from '../platform';

/** Scanner : photo → détection des bords → coins ajustables → redressement → filtre → PDF. */
/** Nom de fichier tiré du contenu (facture, ticket, relevé, sinon première ligne). */
async function smartName(dataUrl: string): Promise<string | undefined> {
  const { createWorker } = await import('tesseract.js');
  const w = await createWorker('fra+eng', 1);
  try {
    const { data } = await w.recognize(dataUrl);
    const { extractInvoice } = await import('../insights');
    const inv = extractInvoice(data.text);
    const d = inv.date ? inv.date.split('/').reverse().join('-') : new Date().toISOString().slice(0, 10);
    const clean = (t: string) => t.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (inv.type !== 'inconnu' && inv.fournisseur) return `${inv.type === 'relevé' ? 'Relevé' : inv.type === 'ticket' ? 'Ticket' : 'Facture'} ${clean(inv.fournisseur)} ${d}${inv.ttc != null ? ` ${inv.ttc.toFixed(2)}` : ''}.pdf`;
    const first = data.text.split('\n').map((l) => l.trim()).find((l) => l.length > 4 && /[A-Za-zÀ-ÿ]{3}/.test(l));
    return first ? `${clean(first)} ${d}.pdf` : undefined;
  } finally {
    await w.terminate();
  }
}

export function ScanModal({ onDone, onClose }: { onDone: (pdf: Uint8Array, name?: string) => void; onClose: () => void }) {
  const [auto, setAuto] = useState(false);
  const [autoName, setAutoName] = useState(true);
  const [flash, setFlash] = useState(false);
  const [pages, setPages] = useState<string[]>([]); // data URL JPEG
  const [src, setSrc] = useState<HTMLCanvasElement | null>(null);
  const [quad, setQuad] = useState<Quad | null>(null);
  const [filter, setFilter] = useState<ScanFilter>('color');
  const [preview, setPreview] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const box = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);

  useEffect(() => () => stream.current?.getTracks().forEach((t) => t.stop()), []);

  const load = async (c: HTMLCanvasElement) => {
    setSrc(c);
    setQuad(detectQuad(c));
    setPreview(null);
  };

  const pick = (capture: boolean) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = 'image/*';
    if (capture) i.setAttribute('capture', 'environment');
    i.onchange = async () => {
      const f = i.files?.[0];
      if (!f) return;
      try {
        await load(await fileToCanvas(f));
      } catch {
        setErr('Cette photo ne peut pas être lue (format non pris en charge ?).');
      }
    };
    clickInput(i);
  };

  /** Appareil photo natif (iPhone/Android) : bien plus fiable que la vidéo dans l'application. */
  const nativePhoto = async (fromLibrary = false) => {
    const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera');
    const ph = await Camera.getPhoto({
      resultType: CameraResultType.Uri,
      source: fromLibrary ? CameraSource.Photos : CameraSource.Camera,
      quality: 90,
      width: 2600,
      correctOrientation: true,
      saveToGallery: false,
    });
    const blob = await (await fetch(ph.webPath!)).blob();
    await load(await fileToCanvas(blob));
  };

  const startCamera = async () => {
    setErr(null);
    if (isCapacitor) {
      try {
        return await nativePhoto();
      } catch (e) {
        if (/cancel/i.test((e as Error).message)) return;
        setErr(`Appareil photo indisponible : ${(e as Error).message}. Autorisez l'accès à l'appareil photo dans Réglages › Nova PDF.`);
        return;
      }
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setErr('La caméra n’est pas disponible dans ce navigateur. Choisissez une photo à la place.');
      return;
    }
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } } });
      setCamera(true);
      const attach = () => {
        if (!video.current) return requestAnimationFrame(attach);
        video.current.srcObject = stream.current;
        video.current.play().catch(() => {});
      };
      requestAnimationFrame(attach);
    } catch (e) {
      const detail = e instanceof Error && e.message ? ` (${e.message})` : '';
      setErr(`Impossible d’accéder à la caméra${detail}. Vérifiez les autorisations ou choisissez une photo.`);
    }
  };

  const snap = () => {
    const v = video.current!;
    if (!v.videoWidth) return; // la caméra n'a pas encore d'image
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d')!.drawImage(v, 0, 0);
    stream.current?.getTracks().forEach((t) => t.stop());
    setCamera(false);
    load(c);
  };

  // capture automatique : dès que l'image est stable et qu'une nouvelle page est présentée
  useEffect(() => {
    if (!camera || !auto) return;
    const small = document.createElement('canvas');
    small.width = 96;
    small.height = 72;
    const g = small.getContext('2d', { willReadFrequently: true })!;
    let prev: Uint8ClampedArray | null = null;
    let lastShot: Uint8ClampedArray | null = null;
    let stable = 0;
    const diff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
      let d = 0;
      for (let i = 0; i < a.length; i += 4) d += Math.abs(a[i] - b[i]);
      return d / (a.length / 4);
    };
    const t = setInterval(() => {
      const v = video.current;
      if (!v?.videoWidth) return;
      g.drawImage(v, 0, 0, 96, 72);
      const cur = g.getImageData(0, 0, 96, 72).data;
      if (prev && diff(cur, prev) < 4) stable++;
      else stable = 0;
      prev = new Uint8ClampedArray(cur);
      // stable ~1,2 s et différent de la dernière page prise
      if (stable >= 3 && (!lastShot || diff(cur, lastShot) > 12)) {
        lastShot = new Uint8ClampedArray(cur);
        stable = 0;
        const c = document.createElement('canvas');
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        c.getContext('2d')!.drawImage(v, 0, 0);
        const page = applyFilter(warp(c, detectQuad(c)), filter).toDataURL('image/jpeg', 0.85);
        setPages((ps) => [...ps, page]);
        setFlash(true);
        navigator.vibrate?.(30);
        setTimeout(() => setFlash(false), 250);
      }
    }, 400);
    return () => clearInterval(t);
  }, [camera, auto, filter]);

  const process = async (): Promise<string> => {
    const out = applyFilter(warp(src!, quad!), filter);
    return out.toDataURL('image/jpeg', filter === 'bw' ? 0.8 : 0.85);
  };

  useEffect(() => {
    if (!src || !quad) return;
    const t = setTimeout(async () => setPreview(await process()), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, quad, filter]);

  // image d'aperçu calculée une seule fois (pas à chaque mouvement de coin : trop lent sur téléphone)
  const srcUrl = useMemo(() => src?.toDataURL('image/jpeg', 0.7) ?? '', [src]);

  const svgPoint = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * src!.width, ((e.clientY - r.top) / r.height) * src!.height] as [number, number];
  };

  const finish = async () => {
    setBusy(true);
    const files = await Promise.all(
      pages.map(async (d, i) => new File([await (await fetch(d)).blob()], `scan-${i + 1}.jpg`, { type: 'image/jpeg' })),
    );
    let name: string | undefined;
    if (autoName && pages[0]) name = await smartName(pages[0]).catch(() => undefined);
    onDone(await imagesToPdf(files), name);
    setBusy(false);
  };

  return (
    <div className="modal-backdrop">
      <div className="modal scan-modal" role="dialog" aria-label="Scanner">
        <header className="panel-head">
          <h2>📷 Scanner un document</h2>
          <button className="icon" onClick={onClose}>✕</button>
        </header>

        {camera && (
          <div className="scan-camera">
            <video ref={video} playsInline muted className={flash ? 'flash' : ''} />
            <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Capture automatique : tournez les pages, chaque nouvelle page stable est prise ({pages.length})</label>
            {auto ? (
              <button className="primary big" onClick={() => { stream.current?.getTracks().forEach((t) => t.stop()); setCamera(false); }}>Terminer ({pages.length} page{pages.length > 1 ? 's' : ''})</button>
            ) : (
              <button className="primary big" onClick={snap}>◉ Capturer</button>
            )}
          </div>
        )}

        {!camera && !src && (
          <div className="col">
            <button className="primary big" onClick={startCamera}>Utiliser la caméra</button>
            <button onClick={() => (isCapacitor ? nativePhoto(true).catch((e) => !/cancel/i.test(e.message) && setErr(e.message)) : pick(false))}>Choisir une photo…</button>
            {err && <p className="error">{err}</p>}
            <p className="muted">Posez la feuille sur un fond contrasté. Les bords sont détectés automatiquement, vous pouvez les ajuster.</p>
          </div>
        )}

        {src && quad && (
          <div className="scan-edit">
            <div className="scan-stage">
              <img src={srcUrl} alt="Photo" />
              <svg
                ref={box}
                viewBox={`0 0 ${src.width} ${src.height}`}
                preserveAspectRatio="none"
                onPointerMove={(e) => {
                  if (drag.current === null) return;
                  const q = [...quad] as Quad;
                  q[drag.current] = svgPoint(e);
                  setQuad(q);
                }}
                onPointerUp={() => (drag.current = null)}
              >
                <polygon points={quad.map((p) => p.join(',')).join(' ')} fill="rgb(61 82 213 / 0.15)" stroke="#3d52d5" strokeWidth={src.width / 300} />
                {quad.map((p, i) => (
                  <g key={i}>
                  {/* zone tactile élargie autour du coin (doigt) */}
                  <circle
                    cx={p[0]}
                    cy={p[1]}
                    r={Math.max(src.width, src.height) / 14}
                    fill="transparent"
                    style={{ cursor: 'grab', touchAction: 'none' }}
                    onPointerDown={(e) => {
                      drag.current = i;
                      (e.target as Element).setPointerCapture(e.pointerId);
                    }}
                  />
                  <circle
                    pointerEvents="none"
                    cx={p[0]}
                    cy={p[1]}
                    r={src.width / 45}
                    fill="#fff"
                    stroke="#3d52d5"
                    strokeWidth={src.width / 250}
                    style={{ cursor: 'grab', touchAction: 'none' }}
                    onPointerDown={(e) => {
                      drag.current = i;
                      (e.target as Element).setPointerCapture(e.pointerId);
                    }}
                  />
                  </g>
                ))}
              </svg>
            </div>
            <div className="scan-side">
              <div className="seg">
                {(['color', 'gray', 'bw'] as const).map((f) => (
                  <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
                    {{ color: 'Couleur', gray: 'Gris', bw: 'Noir & blanc' }[f]}
                  </button>
                ))}
              </div>
              {preview ? <img className="scan-preview" src={preview} alt="Aperçu redressé" /> : <p className="muted">Redressement…</p>}
              <div className="row">
                <button onClick={() => setQuad(detectQuad(src))}>Détecter à nouveau</button>
                <button onClick={() => setQuad([[0, 0], [src.width, 0], [src.width, src.height], [0, src.height]])}>Image entière</button>
              </div>
              <button
                className="primary"
                onClick={async () => {
                  setPages([...pages, preview ?? (await process())]);
                  setSrc(null);
                  setQuad(null);
                  setPreview(null);
                }}
              >
                ✓ Ajouter cette page
              </button>
            </div>
          </div>
        )}

        {pages.length > 0 && (
          <>
            <div className="scan-pages">
              {pages.map((p, i) => (
                <div key={i}>
                  <img src={p} alt={`Page ${i + 1}`} />
                  <button className="icon" onClick={() => setPages(pages.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
            </div>
            <div className="row">
              {!src && !camera && <button onClick={startCamera}>+ Page suivante (photo)</button>}
              {!src && !camera && <button onClick={() => (isCapacitor ? nativePhoto(true).catch((e) => !/cancel/i.test(e.message) && setErr(e.message)) : pick(false))}>+ Depuis la galerie</button>}
              <label className="check"><input type="checkbox" checked={autoName} onChange={(e) => setAutoName(e.target.checked)} /> Nommer automatiquement (facture, ticket, relevé…)</label>
              <button className="primary" disabled={busy} onClick={finish}>
                Créer le PDF ({pages.length} page{pages.length > 1 ? 's' : ''})
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

