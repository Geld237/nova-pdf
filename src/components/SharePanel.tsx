import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { listSigRequests, markSigRequest, signRequests, type SigRequest } from '../pdf/sigreq';
import { baseName } from '../pdf/tools';
import { saveFile, isNative } from '../platform';
import { loadProfile } from '../profile';
import type { DocCtx } from './ToolsPanel';
import type { Annotation } from '../types';

interface Props {
  ctx: DocCtx | null;
  fingerprint?: string;
  annotations: Annotation[];
  onSignatureFieldTool: (signer: string) => void;
  pickSignature: () => Promise<string | null>;
}

const APP_URL = 'https://geld237.github.io/nova-pdf/';

/** Partage par le menu du système (AirDrop, WhatsApp, e-mail, Drive…), sinon enregistrement du fichier. */
async function shareFile(bytes: Uint8Array, name: string, text?: string): Promise<'shared' | 'saved' | 'cancelled'> {
  const file = new File([bytes as BlobPart], name, { type: 'application/pdf' });
  const nav = navigator as Navigator & { canShare?: (d: unknown) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name, text });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
    }
  }
  await saveFile(bytes, name);
  return 'saved';
}

/** Partager : envoyer le document par les moyens habituels du téléphone ou de l'ordinateur, et faire signer. */
export function SharePanel(p: Props) {
  const ctx = p.ctx;
  const [withNotes, setWithNotes] = useState(true);
  const [qr, setQr] = useState('');
  useEffect(() => {
    QRCode.toDataURL(APP_URL, { margin: 1, width: 160 }).then(setQr).catch(() => {});
  }, []);
  const send = async (flat: boolean) => {
    if (!ctx) return;
    const bytes = flat ? await ctx.getBytes() : await ctx.getBytesRaw();
    const r = await shareFile(bytes, ctx.name.endsWith('.pdf') ? ctx.name : `${baseName(ctx.name)}.pdf`);
    if (r === 'saved') ctx.notify('Fichier enregistré : envoyez-le ensuite par e-mail, messagerie ou clé USB.');
  };
  return (
    <div className="panel share-panel">
      <header className="panel-head">
        <h2>Partager</h2>
      </header>
      {!ctx ? (
        <p className="empty">Ouvrez un document pour le partager.</p>
      ) : (
        <div className="col">
          <p className="muted">Envoyez le PDF par AirDrop, WhatsApp, e-mail, Drive… avec le menu de partage de votre appareil.</p>
          <label className="check"><input type="checkbox" checked={withNotes} onChange={(e) => setWithNotes(e.target.checked)} /> Avec mes annotations et signatures</label>
          <button className="primary" onClick={() => send(withNotes)}>Envoyer le PDF…</button>
        </div>
      )}
      <details className="share-sec">
        <summary>Demander une signature</summary>
        <Sign {...p} />
      </details>
      <details className="share-sec">
        <summary>Ouvrir Nova PDF sur un autre appareil</summary>
        <div className="col">
          <p className="muted">Scannez ce code avec l'appareil photo : Nova PDF s'ouvre dans le navigateur, sans installation. Pour retrouver vos documents partout, rangez-les dans iCloud Drive, Google Drive ou OneDrive et ouvrez-les depuis Nova.</p>
          {qr && <img src={qr} alt="QR code de Nova PDF" className="qr small" />}
          <small className="muted">{APP_URL}</small>
        </div>
      </details>
    </div>
  );
}

function Sign({ ctx, onSignatureFieldTool, pickSignature }: Props) {
  const prof = loadProfile();
  const [signer, setSigner] = useState('');
  const [from, setFrom] = useState(`${prof.prenom} ${prof.nom}`.trim());
  const [message, setMessage] = useState('Merci de signer ce document.');
  const [reqs, setReqs] = useState<{ requests: SigRequest[]; from: string; message: string } | null>(null);
  const [me, setMe] = useState(`${prof.prenom} ${prof.nom}`.trim());
  const [signed, setSigned] = useState(false);

  useEffect(() => {
    if (!ctx) return;
    ctx.getBytesRaw().then(listSigRequests).then(setReqs).catch(() => setReqs(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx?.pdf]);

  if (!ctx) return <p className="empty">Ouvrez un document.</p>;

  const send = async (bytes: Uint8Array, name: string) => {
    const nav = navigator as Navigator & { canShare?: (d: unknown) => boolean };
    const file = new File([bytes as BlobPart], name, { type: 'application/pdf' });
    if (!isNative && nav.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: name, text: message }).catch(() => {});
    } else await saveFile(bytes, name);
  };

  return (
    <div className="col">
      {reqs && reqs.requests.length > 0 && (
        <div className="update-box">
          <b>✍ Ce document attend {reqs.requests.length} signature(s)</b>
          {reqs.from && <small>De : {reqs.from}</small>}
          {reqs.message && <small>« {reqs.message} »</small>}
          <ul className="att-list">
            {reqs.requests.map((r, i) => (
              <li key={i}><span>{r.signer}</span><small>p. {r.page + 1}</small></li>
            ))}
          </ul>
          <label>Votre nom <input value={me} onChange={(e) => setMe(e.target.value)} /></label>
          <button
            className="primary"
            disabled={!me.trim()}
            onClick={async () => {
              const sig = await pickSignature();
              if (!sig) return;
              const out = await signRequests(await ctx.getBytes(), sig, me.trim());
              await ctx.replace(out, 'Document signé');
              setReqs(await listSigRequests(out));
              setSigned(true);
            }}
          >
            Signer maintenant
          </button>
          <button onClick={async () => send(await ctx.getBytes(), `${baseName(ctx.name)}-signe.pdf`)}>
            Renvoyer le document signé…
          </button>
        </div>
      )}

      {signed && !reqs?.requests.length && (
        <div className="update-box">
          <b>✓ Document signé</b>
          <button className="primary" onClick={async () => send(await ctx.getBytes(), `${baseName(ctx.name)}-signe.pdf`)}>
            Renvoyer le document signé…
          </button>
        </div>
      )}

      <label>Signataire <input value={signer} onChange={(e) => setSigner(e.target.value)} placeholder="ex. Marie Dupont" /></label>
      <button disabled={!signer.trim()} onClick={() => onSignatureFieldTool(signer.trim())}>
        1. Dessiner l'emplacement de sa signature sur la page
      </button>
      <label>Votre nom <input value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label>Message <textarea rows={2} value={message} onChange={(e) => setMessage(e.target.value)} /></label>
      <button
        className="primary"
        onClick={async () => {
          const bytes = await markSigRequest(await ctx.getBytes(), from, message);
          const found = await listSigRequests(bytes);
          if (!found.requests.length) {
            ctx.notify("Ajoutez d'abord au moins un emplacement de signature (étape 1).");
            return;
          }
          await send(bytes, `${baseName(ctx.name)}-a-signer.pdf`);
        }}
      >
        2. Envoyer (AirDrop, WhatsApp, e-mail, fichier…)
      </button>
      <p className="muted small">
        Le destinataire ouvre le PDF dans Nova PDF (web, ordinateur ou mobile), signe, et vous le renvoie. Signature simple (image + date), pas une signature
        qualifiée eIDAS.
      </p>
    </div>
  );
}
