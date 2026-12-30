/**
 * Caméra et enregistrement en mode présentation.
 * - Incrustation de la caméra sur la diapositive : rond, carré arrondi, carré, étoile, hexagone ou cœur,
 *   placée dans un coin ou n'importe où (glisser), taille réglable, effet miroir.
 * - Arrière-plan : réel, flou, couleur, image fournie ou image de son choix — détourage de la personne
 *   sur l'appareil (MediaPipe, livré avec l'application, sans serveur).
 * - Enregistrement façon Teams : vidéo (diapositives + annotations + pointeur + caméra + micro) ou audio seul.
 */
import { useEffect, useRef, useState } from 'react';
import { get, set } from 'idb-keyval';

export type CamShape = 'circle' | 'rounded' | 'square' | 'star' | 'hexagon' | 'heart';
export type CamBg = 'none' | 'blur' | 'color' | 'preset' | 'image';
export interface CamSettings {
  on: boolean;
  shape: CamShape;
  /** largeur de l'incrustation, en fraction de la largeur de la diapositive */
  size: number;
  /** centre de l'incrustation, en fraction de la diapositive */
  x: number;
  y: number;
  mirror: boolean;
  bg: CamBg;
  bgColor: string;
  preset: string;
  border: string;
  deviceId?: string;
}

export const DEFAULT_CAM: CamSettings = { on: false, shape: 'circle', size: 0.2, x: 0.86, y: 0.8, mirror: true, bg: 'none', bgColor: '#1f2a6b', preset: 'nova', border: '#ffffff' };

export const SHAPES: { id: CamShape; label: string }[] = [
  { id: 'circle', label: '● Rond' },
  { id: 'rounded', label: '▢ Arrondi' },
  { id: 'square', label: '■ Carré' },
  { id: 'star', label: '★ Étoile' },
  { id: 'hexagon', label: '⬢ Hexagone' },
  { id: 'heart', label: '♥ Cœur' },
];

export const PRESETS: { id: string; label: string }[] = [
  { id: 'nova', label: 'Bleu Nova' },
  { id: 'sunset', label: 'Coucher de soleil' },
  { id: 'office', label: 'Bureau' },
  { id: 'library', label: 'Bibliothèque' },
  { id: 'slate', label: 'Ardoise' },
  { id: 'white', label: 'Blanc' },
];

export const CORNERS: { label: string; x: number; y: number }[] = [
  { label: '↖', x: 0.14, y: 0.2 },
  { label: '↗', x: 0.86, y: 0.2 },
  { label: '↙', x: 0.14, y: 0.8 },
  { label: '↘', x: 0.86, y: 0.8 },
  { label: '•', x: 0.5, y: 0.5 },
];

export function loadCam(): CamSettings {
  try {
    return { ...DEFAULT_CAM, ...JSON.parse(localStorage.getItem('nova:cam') ?? '{}'), on: false };
  } catch {
    return DEFAULT_CAM;
  }
}
export const saveCam = (c: CamSettings) => localStorage.setItem('nova:cam', JSON.stringify({ ...c, on: false }));
export const loadCamImage = () => get('nova:cam-bg') as Promise<Blob | undefined>;
export const saveCamImage = (b: Blob) => set('nova:cam-bg', b);

/** Fonds fournis, dessinés (aucune image externe). */
export function drawPreset(ctx: CanvasRenderingContext2D, w: number, h: number, id: string) {
  const g = (stops: [number, string][], x0 = 0, y0 = 0, x1 = w, y1 = h) => {
    const gr = ctx.createLinearGradient(x0, y0, x1, y1);
    for (const [o, c] of stops) gr.addColorStop(o, c);
    return gr;
  };
  if (id === 'white') {
    ctx.fillStyle = '#f5f6fa';
    ctx.fillRect(0, 0, w, h);
    return;
  }
  if (id === 'slate') {
    ctx.fillStyle = g([[0, '#3a3f4b'], [1, '#1d2027']]);
    ctx.fillRect(0, 0, w, h);
    return;
  }
  if (id === 'sunset') {
    ctx.fillStyle = g([[0, '#ff9a62'], [0.55, '#e0567a'], [1, '#5b3a8f']], 0, 0, 0, h);
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255,220,150,.55)';
    ctx.beginPath();
    ctx.arc(w * 0.75, h * 0.62, h * 0.18, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  if (id === 'office') {
    ctx.fillStyle = g([[0, '#e9e2d6'], [1, '#c9bba4']], 0, 0, 0, h);
    ctx.fillRect(0, 0, w, h);
    // fenêtre lumineuse et étagère, très flous
    ctx.filter = `blur(${Math.round(w / 40)}px)`;
    ctx.fillStyle = '#fdf8ee';
    ctx.fillRect(w * 0.08, h * 0.1, w * 0.32, h * 0.55);
    ctx.fillStyle = '#8b6b4a';
    ctx.fillRect(w * 0.58, h * 0.25, w * 0.36, h * 0.05);
    ctx.fillRect(w * 0.58, h * 0.5, w * 0.36, h * 0.05);
    ctx.fillStyle = '#5f8f5a';
    ctx.beginPath();
    ctx.arc(w * 0.66, h * 0.2, h * 0.07, 0, Math.PI * 2);
    ctx.fill();
    ctx.filter = 'none';
    return;
  }
  if (id === 'library') {
    ctx.fillStyle = '#4a2f1d';
    ctx.fillRect(0, 0, w, h);
    ctx.filter = `blur(${Math.round(w / 60)}px)`;
    const colors = ['#8c2f39', '#2f5d8c', '#c9a227', '#3f7d4e', '#6b4f8c', '#b5651d', '#d9d2c3'];
    for (let row = 0; row < 4; row++)
      for (let x = 0; x < w; ) {
        const bw = w * (0.02 + ((x * 7 + row * 13) % 5) / 200);
        ctx.fillStyle = colors[Math.floor((x / w) * 31 + row * 3) % colors.length];
        ctx.fillRect(x, row * (h / 4) + h * 0.03, bw, h / 4 - h * 0.06);
        x += bw + 2;
      }
    ctx.filter = 'none';
    return;
  }
  ctx.fillStyle = g([[0, '#3d52d5'], [1, '#141b4d']]);
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(255,255,255,.08)';
  for (let i = 0; i < 6; i++) {
    ctx.beginPath();
    ctx.arc(w * (0.15 + i * 0.16), h * (0.3 + (i % 2) * 0.4), h * (0.12 + (i % 3) * 0.05), 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Contour de la forme, dans un carré de côté s. */
export function shapePath(ctx: CanvasRenderingContext2D, shape: CamShape, s: number) {
  ctx.beginPath();
  const c = s / 2;
  if (shape === 'circle') ctx.arc(c, c, c - 1, 0, Math.PI * 2);
  else if (shape === 'square') ctx.rect(1, 1, s - 2, s - 2);
  else if (shape === 'rounded') ctx.roundRect(1, 1, s - 2, s - 2, s * 0.18);
  else if (shape === 'hexagon') {
    for (let k = 0; k < 6; k++) {
      const a = (Math.PI / 3) * k + Math.PI / 6;
      ctx[k ? 'lineTo' : 'moveTo'](c + (c - 1) * Math.cos(a), c + (c - 1) * Math.sin(a));
    }
    ctx.closePath();
  } else if (shape === 'star') {
    for (let k = 0; k < 10; k++) {
      const r = k % 2 ? (c - 1) * 0.5 : c - 1;
      const a = -Math.PI / 2 + (Math.PI / 5) * k;
      ctx[k ? 'lineTo' : 'moveTo'](c + r * Math.cos(a), c + 0.06 * s + r * Math.sin(a));
    }
    ctx.closePath();
  } else {
    // cœur
    ctx.moveTo(c, s * 0.92);
    ctx.bezierCurveTo(s * 0.12, s * 0.62, -s * 0.02, s * 0.28, s * 0.26, s * 0.12);
    ctx.bezierCurveTo(s * 0.4, s * 0.04, s * 0.48, s * 0.14, c, s * 0.26);
    ctx.bezierCurveTo(s * 0.52, s * 0.14, s * 0.6, s * 0.04, s * 0.74, s * 0.12);
    ctx.bezierCurveTo(s * 1.02, s * 0.28, s * 0.88, s * 0.62, c, s * 0.92);
    ctx.closePath();
  }
}

// ------------------------------------------------------------------ détourage

type Segmenter = { send: (o: { image: HTMLVideoElement }) => Promise<void>; onResults: (cb: (r: { segmentationMask: CanvasImageSource; image: CanvasImageSource }) => void) => void; setOptions: (o: Record<string, unknown>) => void; initialize: () => Promise<void>; close: () => Promise<void> };
let segLoad: Promise<new (o: { locateFile: (f: string) => string }) => Segmenter> | null = null;
function loadSegmenter() {
  segLoad ??= new Promise((resolve, reject) => {
    const w = window as unknown as { SelfieSegmentation?: new (o: { locateFile: (f: string) => string }) => Segmenter };
    if (w.SelfieSegmentation) return resolve(w.SelfieSegmentation);
    const s = document.createElement('script');
    s.src = new URL('./selfie/selfie_segmentation.js', location.href).href;
    s.onload = () => (w.SelfieSegmentation ? resolve(w.SelfieSegmentation) : reject(new Error('Détourage indisponible')));
    s.onerror = () => reject(new Error('Détourage indisponible'));
    document.head.appendChild(s);
  });
  return segLoad;
}

// ------------------------------------------------------------------ caméra

/** Flux de la caméra mis en forme dans un canevas carré (forme, fond, miroir). */
export function useCameraCanvas(cam: CamSettings, onError: (m: string) => void) {
  const out = useRef<HTMLCanvasElement | null>(null);
  if (!out.current && typeof document !== 'undefined') out.current = document.createElement('canvas');
  const [ready, setReady] = useState(false);
  const [segOk, setSegOk] = useState<boolean | null>(null);
  const camRef = useRef(cam);
  camRef.current = cam;
  const bgImg = useRef<HTMLImageElement | null>(null);
  const segRef = useRef<Segmenter | null>(null);
  const maskRef = useRef<CanvasImageSource | null>(null);

  useEffect(() => {
    if (cam.bg !== 'image') return;
    let url = '';
    loadCamImage().then((b) => {
      if (!b) return;
      url = URL.createObjectURL(b);
      const im = new Image();
      im.onload = () => (bgImg.current = im);
      im.src = url;
    });
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [cam.bg]);

  useEffect(() => {
    if (!cam.on) {
      setReady(false);
      return;
    }
    let stop = false;
    let stream: MediaStream | null = null;
    let raf = 0;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    const S = 360;
    const c = out.current!;
    c.width = c.height = S;
    const ctx = c.getContext('2d')!;
    const tmp = document.createElement('canvas');
    tmp.width = tmp.height = S;
    const tctx = tmp.getContext('2d')!;
    let busy = false;

    // source carrée, recadrée au centre
    const square = (_img: CanvasImageSource, vw: number, vh: number) => {
      const side = Math.min(vw, vh);
      return [(vw - side) / 2, (vh - side) / 2, side, side] as const;
    };
    const paint = () => {
      const st = camRef.current;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw) return;
      const [sx, sy, sw, sh] = square(video, vw, vh);
      ctx.save();
      ctx.clearRect(0, 0, S, S);
      shapePath(ctx, st.shape, S);
      ctx.clip();
      if (st.mirror) {
        ctx.translate(S, 0);
        ctx.scale(-1, 1);
      }
      const lastMask = maskRef.current;
      const effect = st.bg !== 'none' && lastMask;
      if (!effect) ctx.drawImage(video, sx, sy, sw, sh, 0, 0, S, S);
      else {
        // personne seule (masque), puis fond derrière
        tctx.save();
        tctx.clearRect(0, 0, S, S);
        tctx.drawImage(lastMask!, sx, sy, sw, sh, 0, 0, S, S);
        tctx.globalCompositeOperation = 'source-in';
        tctx.drawImage(video, sx, sy, sw, sh, 0, 0, S, S);
        tctx.restore();
        ctx.save();
        if (st.mirror) {
          // le fond ne doit pas être inversé (texte d'une image)
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          shapePath(ctx, st.shape, S);
          ctx.clip();
        }
        if (st.bg === 'blur') {
          ctx.filter = 'blur(10px)';
          if (st.mirror) {
            ctx.translate(S, 0);
            ctx.scale(-1, 1);
          }
          ctx.drawImage(video, sx, sy, sw, sh, -10, -10, S + 20, S + 20);
          ctx.filter = 'none';
        } else if (st.bg === 'color') {
          ctx.fillStyle = st.bgColor;
          ctx.fillRect(0, 0, S, S);
        } else if (st.bg === 'image' && bgImg.current) {
          const im = bgImg.current;
          const k = Math.max(S / im.width, S / im.height);
          ctx.drawImage(im, (S - im.width * k) / 2, (S - im.height * k) / 2, im.width * k, im.height * k);
        } else drawPreset(ctx, S, S, st.preset);
        ctx.restore();
        ctx.drawImage(tmp, 0, 0);
      }
      ctx.restore();
      // liseré
      ctx.save();
      shapePath(ctx, st.shape, S);
      ctx.lineWidth = 6;
      ctx.strokeStyle = st.border;
      ctx.stroke();
      ctx.restore();
    };

    const loop = () => {
      if (stop) return;
      const seg = segRef.current;
      if (camRef.current.bg !== 'none' && seg && !busy && video.readyState >= 2) {
        busy = true;
        seg
          .send({ image: video })
          .catch(() => {})
          .finally(() => (busy = false));
      }
      paint();
      raf = requestAnimationFrame(loop);
    };

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, ...(cam.deviceId ? { deviceId: { exact: cam.deviceId } } : {}) }, audio: false });
      } catch {
        onError("Caméra inaccessible : autorisez-la dans le navigateur (icône à gauche de l'adresse) ou vérifiez qu'aucune autre application ne l'utilise.");
        return;
      }
      if (stop) return stream.getTracks().forEach((t) => t.stop());
      video.srcObject = stream;
      await video.play().catch(() => {});
      setReady(true);
      loop();
    })();
    return () => {
      stop = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      setReady(false);
    };
    // le détourage est (re)créé à part, quand un fond est demandé
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cam.on, cam.deviceId]);

  // détourage chargé à la demande
  useEffect(() => {
    if (!cam.on || cam.bg === 'none') return;
    let closed = false;
    loadSegmenter()
      .then(async (Ctor) => {
        if (closed) return;
        const s = new Ctor({ locateFile: (f) => new URL(`./selfie/${f}`, location.href).href });
        s.setOptions({ modelSelection: 1, selfieMode: false });
        await s.initialize();
        if (closed) return s.close();
        s.onResults((r) => (maskRef.current = r.segmentationMask));
        segRef.current = s;
        setSegOk(true);
      })
      .catch(() => {
        setSegOk(false);
        onError("L'effet d'arrière-plan n'a pas pu démarrer sur cet appareil ; la caméra reste affichée sans effet.");
      });
    return () => {
      closed = true;
      segRef.current?.close().catch(() => {});
      segRef.current = null;
      maskRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cam.on, cam.bg === 'none']);

  return { canvas: out.current, ready, segOk };
}
