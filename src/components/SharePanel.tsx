import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Peer, hostByCode, joinByCode, session, setSessionPeer, type Msg } from '../p2p';
import { handleSyncMessage, sendManifest } from '../sync';
import { listSigRequests, markSigRequest, signRequests, type SigRequest } from '../pdf/sigreq';
import { baseName } from '../pdf/tools';
import { saveFile, isNative, platformName } from '../platform';
import { loadProfile } from '../profile';
import type { DocCtx } from './ToolsPanel';
import type { Annotation } from '../types';
import { addStudent, classroom } from '../classroom';

interface Props {
  ctx: DocCtx | null;
  fingerprint?: string;
  annotations: Annotation[];
  onSignatureFieldTool: (signer: string) => void;
  pickSignature: () => Promise<string | null>;
}


export function SharePanel(p: Props) {
  const [, force] = useState(0);
  useEffect(() => {
    let offMsg: (() => void) | undefined;
    const l = () => {
      force((n) => n + 1);
      offMsg?.();
      offMsg = session.peer?.on((m) => m.type === 'hello' && force((n) => n + 1));
    };
    l();
    session.listeners.add(l);
    return () => {
      offMsg?.();
      session.listeners.delete(l);
    };
  }, []);
  const connected = !!session.peer?.open;

  return (
    <div className="panel share-panel">
      <header className="panel-head">
        <h2>Partager</h2>
        {connected && <small className="ok-badge">● {session.peer?.remoteName || 'appareil connecté'}</small>}
      </header>
      {!connected ? (
        <Connect />
      ) : (
        <>
          <div className="connected-card">
            <span>✓ Relié à <b>{session.peer?.remoteName || 'l’autre appareil'}</b> — liaison directe et chiffrée.</span>
            <button className="link" onClick={() => setSessionPeer(null)}>Se déconnecter</button>
          </div>
          <SendDoc ctx={p.ctx} annotations={p.annotations} />
          <details className="share-sec">
            <summary>Synchroniser la bibliothèque</summary>
            <Sync />
          </details>
          <details className="share-sec">
            <summary>Télécommande (piloter l'autre écran)</summary>
            <Remote />
          </details>
        </>
      )}
      <details className="share-sec">
        <summary>Plusieurs participants (classe, réunion)</summary>
        <Classroom ctx={p.ctx} annotations={p.annotations} />
      </details>
      <details className="share-sec">
        <summary>Demander une signature</summary>
        <Sign {...p} connected={connected} />
      </details>
    </div>
  );
}

/** Envoyer le document ouvert à l'appareil relié : continuer, relire ensemble, ou montrer en lecture seule. */
function SendDoc({ ctx, annotations }: { ctx: DocCtx | null; annotations: Annotation[] }) {
  const [mode, setMode] = useState<'continue' | 'review' | 'ephemeral'>('continue');
  if (!ctx) return <p className="empty">Ouvrez un document pour l'envoyer à l'autre appareil.</p>;
  return (
    <section className="share-send">
      <h3 className="group">Envoyer « {ctx.name} »</h3>
      <div className="seg wrap">
        <button className={mode === 'continue' ? 'active' : ''} onClick={() => setMode('continue')}>Continuer là-bas</button>
        <button className={mode === 'review' ? 'active' : ''} onClick={() => setMode('review')}>Relire ensemble</button>
        <button className={mode === 'ephemeral' ? 'active' : ''} onClick={() => setMode('ephemeral')}>Lecture seule</button>
      </div>
      {mode === 'continue' && <Continuity ctx={ctx} annotations={annotations} />}
      {mode === 'review' && <Review ctx={ctx} annotations={annotations} />}
      {mode === 'ephemeral' && <Ephemeral ctx={ctx} />}
    </section>
  );
}

/* ----- Connexion par QR code ------------------------------------------------- */

function Connect() {
  const wire = (peer: Peer) => {
    peer.onState((st) => {
      if (st === 'open') {
        peer.send({ type: 'hello', name: `${loadProfile().prenom || 'Appareil'} (${platformName()})` });
        setSessionPeer(peer);
      }
      if (st === 'failed' || st === 'closed') session.listeners.forEach((l) => l());
    });
  };
  return (
    <div className="col">
      <CodeConnect wire={wire} />
      <TurnSettings />
    </div>
  );
}

/** Relais TURN facultatif : utile quand les deux appareils sont sur des réseaux très fermés (4G ↔ Wi-Fi d'entreprise). */
function TurnSettings() {
  const [t, setT] = useState<{ urls: string; username: string; credential: string }>(() => {
    try {
      return JSON.parse(localStorage.getItem('nova:turn') ?? '') ?? { urls: '', username: '', credential: '' };
    } catch {
      return { urls: '', username: '', credential: '' };
    }
  });
  const save = (n: typeof t) => {
    setT(n);
    localStorage.setItem('nova:turn', JSON.stringify(n));
  };
  return (
    <details className="manual-connect">
      <summary>La connexion échoue entre 4G et Wi-Fi ? Ajouter un serveur relais (TURN)</summary>
      <p className="muted">Certains réseaux (opérateurs mobiles, entreprises) bloquent les liaisons directes. Un relais TURN gratuit (ex. compte Metered, Cloudflare Calls) les fait passer ; les données restent chiffrées.</p>
      <input aria-label="Adresse TURN" placeholder="turn:serveur:3478, turns:serveur:443" value={t.urls} onChange={(e) => save({ ...t, urls: e.target.value })} />
      <input aria-label="Identifiant TURN" placeholder="Identifiant" value={t.username} onChange={(e) => save({ ...t, username: e.target.value })} />
      <input aria-label="Mot de passe TURN" type="password" placeholder="Mot de passe" value={t.credential} onChange={(e) => save({ ...t, credential: e.target.value })} />
    </details>
  );
}

/** Connexion simple : un code de 6 caractères à taper (ou un petit QR à scanner) sur l'autre appareil. */
function CodeConnect({ wire, onPeer, label, hostOnly }: { wire?: (p: Peer) => void; onPeer?: (p: Peer) => void; label?: string; hostOnly?: boolean }) {
  const [code, setCode] = useState('');
  const [qr, setQr] = useState('');
  const [input, setInput] = useState('');
  const [state, setState] = useState('');
  const [err, setErr] = useState('');
  const [scan, setScan] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const host = async () => {
    setErr('');
    ctrl.current?.abort();
    ctrl.current = new AbortController();
    setCode('…');
    setState('Création du code…');
    const peer = new Peer(true);
    wire?.(peer);
    peer.onState((st) => {
      if (st === 'open') {
        onPeer?.(peer);
        setState('Connecté ✓');
      } else if (st === 'failed') {
        setState('');
        setErr('La liaison directe a échoué : un des réseaux la bloque (4G, Wi-Fi d’entreprise). Essayez avec les deux appareils sur le même Wi-Fi, ou ajoutez un relais TURN ci-dessous.');
      }
    });
    try {
      await hostByCode(peer, async (c) => {
        setCode(c);
        setState("En attente de l'autre appareil…");
        setQr(await QRCode.toDataURL(`NOVA-CODE:${c}`, { errorCorrectionLevel: 'M', margin: 1, width: 180 }));
      }, ctrl.current.signal);
      setState('Connexion…');
    } catch (e) {
      setErr((e as Error).message);
      setState('');
      setCode('');
    }
  };
  const join = async (raw: string) => {
    setScan(false);
    setErr('');
    const c = raw.replace(/^NOVA-CODE:/, '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(c)) return setErr('Le code fait 6 caractères (lettres et chiffres).');
    ctrl.current?.abort();
    ctrl.current = new AbortController();
    const peer = new Peer(true);
    wire?.(peer);
    peer.onState((st) => {
      if (st === 'open') {
        onPeer?.(peer);
        setState('Connecté ✓');
      } else if (st === 'failed') {
        setState('');
        setErr('La liaison directe a échoué : un des réseaux la bloque (4G, Wi-Fi d’entreprise). Essayez avec les deux appareils sur le même Wi-Fi, ou ajoutez un relais TURN ci-dessous.');
      }
    });
    setState('Recherche de l’invitation…');
    try {
      await joinByCode(peer, c, ctrl.current.signal);
      setState('Connexion…');
    } catch (e) {
      setErr((e as Error).message);
      setState('');
    }
  };
  return (
    <div className="code-connect">
      <p className="muted">{label ?? 'Reliez deux appareils (Wi-Fi ou données mobiles) avec un code de 6 caractères. Les documents passent ensuite directement d’un appareil à l’autre, chiffrés.'}</p>
      {!code ? (
        <button className="primary" onClick={host}>Créer un code de connexion</button>
      ) : (
        <div className="short-code">
          <div className="big-code" aria-label="Code de connexion">{code.slice(0, 3)} {code.slice(3)}</div>
          {qr && <img src={qr} alt="QR du code" className="qr small" />}
          <small className="muted">Sur l'autre appareil : Partager → Connexion → tapez ce code.</small>
        </div>
      )}
      {!code && !hostOnly && (
        <div className="row">
          <input aria-label="Code reçu" placeholder="Code reçu" value={input} maxLength={8} onChange={(e) => setInput(e.target.value.toUpperCase())} onKeyDown={(e) => e.key === 'Enter' && join(input.replace(/\s/g, ''))} />
          <button disabled={input.replace(/\s/g, '').length < 6} onClick={() => join(input.replace(/\s/g, ''))}>Rejoindre</button>
          <button title="Scanner le QR du code" onClick={() => setScan(true)}>📷</button>
        </div>
      )}
      {scan && <QrScanner onCode={join} onCancel={() => setScan(false)} />}
      {state && <p className="muted">{state}</p>}
      {err && <p className="error">{err}</p>}
      {code && <button className="link" onClick={() => { ctrl.current?.abort(); setCode(''); setQr(''); setState(''); }}>Annuler</button>}
    </div>
  );
}

function QrScanner({ onCode, onCancel }: { onCode: (c: string) => void; onCancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let done = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        const BD = (window as unknown as { BarcodeDetector?: new (o: unknown) => { detect: (s: unknown) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
        const detector = BD ? new BD({ formats: ['qr_code'] }) : null;
        const jsQR = detector ? null : (await import('jsqr')).default;
        const c = document.createElement('canvas');
        const tick = async () => {
          if (done) return;
          if (v.videoWidth) {
            let value: string | null = null;
            if (detector) value = (await detector.detect(v).catch(() => []))[0]?.rawValue ?? null;
            else {
              c.width = v.videoWidth;
              c.height = v.videoHeight;
              const g = c.getContext('2d', { willReadFrequently: true })!;
              g.drawImage(v, 0, 0);
              value = jsQR!(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data ?? null;
            }
            if (value?.includes('NOVA1.')) {
              done = true;
              onCode(value);
              return;
            }
          }
          timer = window.setTimeout(tick, 250);
        };
        tick();
      } catch {
        setErr('Caméra indisponible : collez le code à la place.');
      }
    })();
    return () => {
      done = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);
  return (
    <div className="qr-scan">
      {err ? <p className="error">{err}</p> : <video ref={video} playsInline muted />}
      <button onClick={onCancel}>Annuler</button>
    </div>
  );
}

/* ----- Synchronisation --------------------------------------------------------- */

function Sync() {
  const [log, setLog] = useState<string[]>([]);
  const [sent, setSent] = useState(0);
  const [received, setReceived] = useState(0);
  useEffect(() => {
    const peer = session.peer!;
    return peer.on(async (m: Msg) => {
      if (m.type === '__progress') return;
      const handled = await handleSyncMessage(peer, m, (pr) => {
        if (pr.status) setLog((l) => [...l.slice(-30), pr.status!]);
        if (pr.sent) setSent(pr.sent);
      });
      if (handled && m.type === 'lib-file') setReceived((n) => n + 1);
    });
  }, []);
  return (
    <div className="col">
      <p className="muted">Fusionne la bibliothèque, les annotations, les notes et les fiches de révision des deux appareils.</p>
      <button className="primary" onClick={() => { setLog(['Synchronisation…']); sendManifest(session.peer!); }}>Synchroniser maintenant</button>
      <p className="muted">{sent} document(s) envoyé(s) · {received} reçu(s)</p>
      <div className="sync-log">{log.map((l, i) => <div key={i}>{l}</div>)}</div>
    </div>
  );
}

/* ----- Mode classe : plusieurs élèves ---------------------------------------- */

function Classroom({ ctx, annotations }: { ctx: DocCtx | null; annotations: Annotation[] }) {
  const [, force] = useState(0);
  const [inviting, setInviting] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    classroom.listeners.add(l);
    return () => {
      classroom.listeners.delete(l);
    };
  }, []);
  const students = classroom.peers.filter((x) => x.open);
  return (
    <div className="col">
      <p className="muted">
        Côté enseignant : créez un code par élève. Côté élève : Partager → Connexion → tapez le code.
        Le document projeté et les annotations de chacun apparaissent chez tous, en direct.
      </p>
      <p><b>{students.length}</b> élève(s) connecté(s){students.length ? ` : ${students.map((x) => x.remoteName || 'élève').join(', ')}` : ''}</p>
      <CodeConnect
        key={inviting}
        hostOnly
        label="Invitation d'un élève : un nouveau code à chaque élève."
        onPeer={(peer) => {
          peer.send({ type: 'hello', name: `${loadProfile().prenom || 'Enseignant'} (${platformName()})` });
          addStudent(peer);
          setTimeout(() => setInviting((n) => n + 1), 800); // prêt pour l'élève suivant
        }}
      />
      <button
        className="primary"
        disabled={!ctx || !students.length}
        onClick={async () => {
          if (!ctx) return;
          const bytes = await ctx.getBytesRaw();
          for (const st of students) await st.sendFile({ type: 'review-open', name: ctx.name, annotations }, bytes);
          ctx.markReview();
          ctx.notify(`Document partagé avec ${students.length} élève(s).`);
        }}
      >
        Projeter le document à la classe
      </button>
    </div>
  );
}

/* ----- Partage éphémère -------------------------------------------------------- */

function Ephemeral({ ctx }: { ctx: DocCtx | null }) {
  const [minutes, setMinutes] = useState(15);
  const [sent, setSent] = useState<{ key: string; until: number; name: string }[]>([]);
  return (
    <div className="col">
      <p className="muted">
        L'autre appareil peut lire le document, sans l'enregistrer, l'exporter ni l'imprimer, puis il se ferme tout seul. Vous pouvez le retirer à tout moment.
        (Une capture d'écran reste possible : ne partagez ainsi que ce que vous pourriez montrer.)
      </p>
      <label>Durée
        <select value={minutes} onChange={(e) => setMinutes(+e.target.value)}>
          <option value={5}>5 minutes</option>
          <option value={15}>15 minutes</option>
          <option value={60}>1 heure</option>
          <option value={1440}>1 jour</option>
        </select>
      </label>
      <button
        className="primary"
        disabled={!ctx}
        onClick={async () => {
          if (!ctx) return;
          const key = Math.random().toString(36).slice(2);
          const until = Date.now() + minutes * 60000;
          await session.peer!.sendFile({ type: 'ephemeral-open', name: ctx.name, until, key }, await ctx.getBytes());
          setSent((l) => [...l, { key, until, name: ctx.name }]);
          ctx.notify('Document partagé en lecture éphémère.');
        }}
      >
        Partager en lecture éphémère
      </button>
      {sent.map((x) => (
        <div key={x.key} className="row">
          <span>« {x.name} » jusqu'à {new Date(x.until).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>
          <button className="link danger" onClick={() => { session.peer?.send({ type: 'ephemeral-revoke', key: x.key }); setSent((l) => l.filter((y) => y.key !== x.key)); }}>Retirer maintenant</button>
        </div>
      ))}
    </div>
  );
}

/* ----- Télécommande (téléphone, montre) ---------------------------------------- */

function Remote() {
  const [start] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const key = (k: string) => {
    session.peer?.send({ type: 'remote-key', key: k });
    navigator.vibrate?.(15);
  };
  const el = Math.floor((now - start) / 1000);
  return (
    <div className="remote">
      <p className="muted">Cet appareil pilote la présentation ou la lecture de l'autre écran.</p>
      <div className="remote-time">{Math.floor(el / 60)}:{String(el % 60).padStart(2, '0')}</div>
      <div className="remote-pad">
        <button aria-label="Précédente" onClick={() => key('ArrowLeft')}>◀</button>
        <button aria-label="Suivante" className="primary" onClick={() => key('ArrowRight')}>▶</button>
      </div>
      <div className="row">
        <button onClick={() => key('b')}>Écran noir</button>
        <button onClick={() => key('Home')}>Début</button>
        <button onClick={() => key('Escape')}>Quitter</button>
      </div>
    </div>
  );
}

/* ----- Continuité entre appareils --------------------------------------------- */

export const followState = { on: false };

function Continuity({ ctx, annotations }: { ctx: DocCtx | null; annotations: Annotation[] }) {
  const [follow, setFollow] = useState(followState.on);
  return (
    <div className="continuity">
      <button
        className="primary"
        disabled={!ctx}
        onClick={async () => {
          if (!ctx) return;
          await session.peer!.sendFile({ type: 'continue-here', name: ctx.name, annotations, page: ctx.currentPage }, await ctx.getBytesRaw());
          ctx.notify(`Document envoyé : l'autre appareil reprend à la page ${ctx.currentPage + 1}.`);
        }}
      >
        Continuer sur l'autre appareil (page {(ctx?.currentPage ?? 0) + 1})
      </button>
      <label className="check">
        <input type="checkbox" checked={follow} onChange={(e) => { followState.on = e.target.checked; setFollow(e.target.checked); }} /> L'autre appareil suit ma lecture (même page)
      </label>
    </div>
  );
}

/* ----- Relecture à plusieurs ------------------------------------------------- */

function Review({ ctx, annotations }: { ctx: DocCtx | null; annotations: Annotation[] }) {
  const [chat, setChat] = useState<{ from: string; text: string }[]>([]);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    return session.peer!.on((m) => {
      if (m.type === 'chat') setChat((c) => [...c, { from: String(m.from), text: String(m.text) }]);
    });
  }, []);
  const me = loadProfile().prenom || platformName();
  return (
    <div className="col">
      <p className="muted">
        Envoyez le document à l'autre appareil : chaque surlignage, note ou dessin ajouté d'un côté apparaît de l'autre en direct.
      </p>
      <button
        className="primary"
        disabled={!ctx}
        onClick={async () => {
          if (!ctx) return;
          await session.peer!.sendFile({ type: 'review-open', name: ctx.name, annotations }, await ctx.getBytesRaw());
          ctx.markReview();
          ctx.notify('Document partagé en relecture.');
        }}
      >
        Partager le document en relecture
      </button>
      <div className="review-chat">
        {chat.map((c, i) => (
          <div key={i} className={`msg ${c.from === me ? 'user' : 'assistant'}`}>
            <b>{c.from} :</b> {c.text}
          </div>
        ))}
      </div>
      <form
        className="ask"
        onSubmit={(e) => {
          e.preventDefault();
          if (!msg.trim()) return;
          session.peer!.send({ type: 'chat', from: me, text: msg });
          setChat((c) => [...c, { from: me, text: msg }]);
          setMsg('');
        }}
      >
        <input value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Message aux relecteurs…" style={{ flex: 1 }} />
        <button type="submit">Envoyer</button>
      </form>
    </div>
  );
}

/* ----- Demandes de signature ------------------------------------------------- */

function Sign({ ctx, onSignatureFieldTool, pickSignature, connected }: Props & { connected: boolean }) {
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
    if (connected) {
      await session.peer!.sendFile({ type: 'sig-file', name }, bytes);
      ctx.notify("Envoyé à l'appareil connecté.");
      return;
    }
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
            {connected ? "Renvoyer à l'appareil connecté" : 'Renvoyer le document signé…'}
          </button>
        </div>
      )}

      {signed && !reqs?.requests.length && (
        <div className="update-box">
          <b>✓ Document signé</b>
          <button className="primary" onClick={async () => send(await ctx.getBytes(), `${baseName(ctx.name)}-signe.pdf`)}>
            {connected ? "Renvoyer à l'appareil connecté" : 'Renvoyer le document signé…'}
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
        2. {connected ? "Envoyer à l'appareil connecté" : 'Envoyer (partage, e-mail, fichier)'}
      </button>
      <p className="muted small">
        Le destinataire ouvre le PDF dans Nova PDF (web, ordinateur ou mobile), signe, et vous le renvoie. Signature simple (image + date), pas une signature
        qualifiée eIDAS.
      </p>
    </div>
  );
}
