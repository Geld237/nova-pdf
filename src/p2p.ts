/**
 * Connexion directe entre deux appareils (WebRTC), sans serveur ni compte.
 * Les deux appareils s'échangent un code de connexion (QR code ou texte).
 * Les données transitent chiffrées (DTLS) directement d'un appareil à l'autre.
 */
export type Msg = { type: string; [k: string]: unknown };

const CHUNK = 48 * 1024;

async function pack(obj: unknown): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(obj));
  const cs = new CompressionStream('deflate-raw');
  const buf = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(cs)).arrayBuffer());
  let s = '';
  for (const b of buf) s += String.fromCharCode(b);
  return 'NOVA1.' + btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function unpack<T>(code: string): Promise<T> {
  const raw = code.trim().replace(/^.*?NOVA1\./s, '').replace(/\s/g, '');
  const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const ds = new DecompressionStream('deflate-raw');
  const text = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).text();
  return JSON.parse(text);
}

const b64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Serveurs de découverte d'adresse (STUN) et relais TURN facultatif (Réglages → Partage). */
export function iceServers(): RTCIceServer[] {
  const list: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }, { urls: 'stun:stun.cloudflare.com:3478' }];
  try {
    const t = JSON.parse(localStorage.getItem('nova:turn') ?? 'null') as { urls: string; username: string; credential: string } | null;
    if (t?.urls) list.push({ urls: t.urls.split(/\s*,\s*/), username: t.username, credential: t.credential });
  } catch {
    /* réglage illisible */
  }
  return list;
}

export class Peer {
  pc: RTCPeerConnection;
  ch: RTCDataChannel | null = null;
  private handlers = new Set<(m: Msg) => void>();
  private stateHandlers = new Set<(s: string) => void>();
  private incoming = new Map<string, { meta: Msg; parts: string[]; total: number }>();
  remoteName = '';

  constructor(useStun: boolean) {
    this.pc = new RTCPeerConnection({ iceServers: useStun ? iceServers() : [] });
    this.pc.onconnectionstatechange = () => this.stateHandlers.forEach((h) => h(this.pc.connectionState));
    this.pc.ondatachannel = (e) => this.bind(e.channel);
  }

  private bind(ch: RTCDataChannel) {
    this.ch = ch;
    ch.bufferedAmountLowThreshold = 256 * 1024;
    ch.onopen = () => this.stateHandlers.forEach((h) => h('open'));
    ch.onclose = () => this.stateHandlers.forEach((h) => h('closed'));
    ch.onmessage = (e) => {
      const m = JSON.parse(e.data) as Msg;
      if (m.type === '__chunk') {
        const f = this.incoming.get(m.id as string);
        if (!f) return;
        f.parts[m.seq as number] = m.data as string;
        if (f.parts.filter(Boolean).length === f.total) {
          this.incoming.delete(m.id as string);
          const bytes = unb64(f.parts.join(''));
          this.emit({ ...f.meta, bytes });
        } else this.emit({ type: '__progress', id: m.id, done: f.parts.filter(Boolean).length, total: f.total });
        return;
      }
      if (m.type === '__file') {
        this.incoming.set(m.id as string, { meta: m.meta as Msg, parts: [], total: m.total as number });
        if (!(m.total as number)) this.emit({ ...(m.meta as Msg), bytes: new Uint8Array() });
        return;
      }
      if (m.type === 'hello') this.remoteName = String(m.name ?? '');
      this.emit(m);
    };
  }

  private emit(m: Msg) {
    this.handlers.forEach((h) => h(m));
  }

  on(h: (m: Msg) => void): () => void {
    this.handlers.add(h);
    return () => {
      this.handlers.delete(h);
    };
  }

  onState(h: (s: string) => void): () => void {
    this.stateHandlers.add(h);
    return () => {
      this.stateHandlers.delete(h);
    };
  }

  get open() {
    return this.ch?.readyState === 'open';
  }

  send(m: Msg) {
    if (this.open) this.ch!.send(JSON.stringify(m));
  }

  private async drain() {
    const ch = this.ch!;
    if (ch.bufferedAmount < 1024 * 1024) return;
    await new Promise<void>((r) => {
      ch.onbufferedamountlow = () => {
        ch.onbufferedamountlow = null;
        r();
      };
    });
  }

  /** Envoie un message accompagné d'un fichier binaire (découpé en morceaux). */
  async sendFile(meta: Msg, bytes: Uint8Array) {
    const data = b64(bytes);
    const id = Math.random().toString(36).slice(2);
    const total = Math.ceil(data.length / CHUNK);
    this.send({ type: '__file', id, total, meta });
    for (let i = 0; i < total; i++) {
      await this.drain();
      this.send({ type: '__chunk', id, seq: i, data: data.slice(i * CHUNK, (i + 1) * CHUNK) });
    }
  }

  private async gathered() {
    if (this.pc.iceGatheringState === 'complete') return;
    await new Promise<void>((r) => {
      const t = setTimeout(r, 4000);
      this.pc.addEventListener('icegatheringstatechange', () => {
        if (this.pc.iceGatheringState === 'complete') {
          clearTimeout(t);
          r();
        }
      });
    });
  }

  /** Appareil A : crée le code d'invitation. */
  async createOffer(): Promise<string> {
    this.bind(this.pc.createDataChannel('nova', { ordered: true }));
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await this.gathered();
    return pack({ t: 'o', sdp: this.pc.localDescription!.sdp });
  }

  /** Appareil B : lit l'invitation et produit le code de réponse. */
  async acceptOffer(code: string): Promise<string> {
    const { t, sdp } = await unpack<{ t: string; sdp: string }>(code);
    if (t !== 'o') throw new Error("Ce code n'est pas une invitation.");
    await this.pc.setRemoteDescription({ type: 'offer', sdp });
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await this.gathered();
    return pack({ t: 'a', sdp: this.pc.localDescription!.sdp });
  }

  /** Appareil A : lit la réponse ; la connexion s'établit. */
  async acceptAnswer(code: string) {
    const { t, sdp } = await unpack<{ t: string; sdp: string }>(code);
    if (t !== 'a') throw new Error("Ce code n'est pas une réponse.");
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
  }

  close() {
    this.ch?.close();
    this.pc.close();
  }
}

/** Session partagée par toute l'application (un pair à la fois). */
export const session: { peer: Peer | null; listeners: Set<() => void> } = { peer: null, listeners: new Set() };
export const setSessionPeer = (p: Peer | null) => {
  session.peer?.close();
  session.peer = p;
  session.listeners.forEach((l) => l());
};

/* ----- Connexion par code court (6 caractères) ----------------------------------
   Seule la poignée de main (invitation / réponse WebRTC) passe par un service public gratuit, sans compte ;
   les documents passent ensuite directement d'un appareil à l'autre, chiffrés (DTLS).
   1. Courtier PeerJS (WebSocket, conçu pour cela) ;
   2. en secours, relais de messages ntfy.sh (messages découpés en petits morceaux).
   La première lettre du code dit quel service l'appareil qui l'a créé utilise. */

const setting = (k: string, d: string) => {
  try {
    return localStorage.getItem(k) || d;
  } catch {
    return d;
  }
};
/** Courtier PeerJS (modifiable : « nova:broker », ex. wss://mon-serveur/peerjs). */
export const BROKER = setting('nova:broker', 'wss://0.peerjs.com:443/peerjs');
/** Relais ntfy (modifiable : « nova:relay »). */
export const RELAY = setting('nova:relay', 'https://ntfy.sh');

const PEER_FIRST = 'ABCDEFGHJKM';
const RELAY_FIRST = 'NPQRSTUVWXYZ';
const REST = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rnd = (alpha: string, n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => alpha[b % alpha.length]).join('');
export const newShortCode = (via: 'broker' | 'relay' = 'broker') => rnd(via === 'broker' ? PEER_FIRST : RELAY_FIRST, 1) + rnd(REST, 5);
export const normCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

/* --- courtier PeerJS (protocole minimal : OPEN, OFFER, ANSWER, HEARTBEAT) --- */
class Broker {
  ws!: WebSocket;
  private hb?: number;
  private handlers = new Set<(m: { type: string; src?: string; payload?: { nova?: string } }) => void>();
  readonly id: string;
  constructor(id: string) {
    this.id = id;
  }
  open(timeoutMs = 7000): Promise<void> {
    return new Promise((resolve, reject) => {
      const token = rnd('abcdefghijklmnopqrstuvwxyz0123456789', 12);
      const url = `${BROKER}?key=peerjs&id=${encodeURIComponent(this.id)}&token=${token}&version=1.5.4`;
      let done = false;
      const fail = (e: string) => {
        if (done) return;
        done = true;
        this.close();
        reject(new Error(e));
      };
      const t = setTimeout(() => fail('Courtier injoignable.'), timeoutMs);
      try {
        this.ws = new WebSocket(url);
      } catch {
        return fail('Courtier injoignable.');
      }
      this.ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data));
        if (m.type === 'OPEN' && !done) {
          done = true;
          clearTimeout(t);
          this.hb = window.setInterval(() => this.ws.readyState === 1 && this.ws.send(JSON.stringify({ type: 'HEARTBEAT' })), 5000);
          resolve();
        } else if (m.type === 'ID-TAKEN') fail('ID-TAKEN');
        else if (m.type === 'ERROR') fail(m.payload?.msg ?? 'Erreur du courtier.');
        else this.handlers.forEach((h) => h(m));
      };
      this.ws.onerror = () => fail('Courtier injoignable.');
      this.ws.onclose = () => fail('Courtier fermé.');
    });
  }
  send(type: 'OFFER' | 'ANSWER', dst: string, nova: string) {
    this.ws.send(JSON.stringify({ type, dst, payload: { nova, type: 'data', connectionId: 'nova' } }));
  }
  wait(type: string, signal: AbortSignal, timeoutMs: number): Promise<{ src: string; nova: string }> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        off();
        reject(new Error('Délai dépassé : le code a expiré, recommencez.'));
      }, timeoutMs);
      const h = (m: { type: string; src?: string; payload?: { nova?: string } }) => {
        if (m.type === type && m.payload?.nova) {
          off();
          resolve({ src: m.src ?? '', nova: m.payload.nova });
        }
      };
      const off = () => {
        clearTimeout(t);
        this.handlers.delete(h);
        signal.removeEventListener('abort', ab);
      };
      const ab = () => {
        off();
        reject(new Error('Annulé.'));
      };
      signal.addEventListener('abort', ab);
      this.handlers.add(h);
    });
  }
  close() {
    clearInterval(this.hb);
    try {
      this.ws?.close();
    } catch {
      /* déjà fermé */
    }
  }
}

/* --- relais ntfy (secours) --- */
const topic = (code: string) => `novapdf-v2-${normCode(code)}`;
async function relayFetch(url: string, init?: RequestInit) {
  const { isTauri } = await import('./platform');
  if (isTauri) {
    const { fetch: tf } = await import('@tauri-apps/plugin-http');
    return tf(url, init);
  }
  return fetch(url, init);
}
/** Publie un message en morceaux de 3 000 caractères (les gros messages sont refusés par le relais). */
async function relayPost(code: string, kind: 'o' | 'a', msg: string) {
  const id = rnd(REST, 4);
  const parts = msg.match(/[\s\S]{1,3000}/g) ?? [''];
  for (let i = 0; i < parts.length; i++) {
    const r = await relayFetch(`${RELAY}/${topic(code)}`, { method: 'POST', body: `${kind}|${id}|${i}|${parts.length}|${parts[i]}` });
    if (!r.ok) throw new Error(`Relais indisponible (HTTP ${r.status}).`);
  }
}
async function relayWait(code: string, kind: 'o' | 'a', signal: AbortSignal, timeoutMs: number): Promise<string> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (signal.aborted) throw new Error('Annulé.');
    try {
      const r = await relayFetch(`${RELAY}/${topic(code)}/json?poll=1&since=15m`);
      if (r.ok) {
        const groups = new Map<string, { n: number; parts: string[] }>();
        for (const l of (await r.text()).split('\n').filter(Boolean)) {
          const m = (JSON.parse(l) as { event: string; message?: string }).message;
          const x = m?.match(/^([oa])\|(\w+)\|(\d+)\|(\d+)\|([\s\S]*)$/);
          if (!x || x[1] !== kind) continue;
          const g = groups.get(x[2]) ?? { n: +x[4], parts: [] };
          g.parts[+x[3]] = x[5];
          groups.set(x[2], g);
        }
        const full = [...groups.values()].reverse().find((g) => g.parts.filter((p) => p != null).length === g.n);
        if (full) return full.parts.join('');
      }
    } catch {
      /* réseau momentanément indisponible */
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('Délai dépassé : le code a expiré, recommencez.');
}

/** Appareil A : crée un code et attend l'autre appareil. `onCode` reçoit le code dès qu'il est prêt. */
export async function hostByCode(peer: Peer, onCode: (code: string) => void, signal: AbortSignal) {
  // 1. courtier PeerJS : l'autre appareil envoie l'invitation, on répond
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = newShortCode('broker');
    const b = new Broker(`novapdf-${code}`);
    try {
      await b.open();
    } catch (e) {
      if ((e as Error).message === 'ID-TAKEN') continue;
      break; // courtier injoignable → relais de secours
    }
    onCode(code);
    try {
      const { src, nova } = await b.wait('OFFER', signal, 10 * 60000);
      b.send('ANSWER', src, await peer.acceptOffer(nova));
      setTimeout(() => b.close(), 15000);
      return;
    } catch (e) {
      b.close();
      throw e;
    }
  }
  // 2. relais ntfy
  const code = newShortCode('relay');
  const offer = await peer.createOffer();
  await relayPost(code, 'o', offer);
  onCode(code);
  await peer.acceptAnswer(await relayWait(code, 'a', signal, 10 * 60000));
}

/** Appareil B : rejoint l'appareil qui a affiché le code. */
export async function joinByCode(peer: Peer, raw: string, signal: AbortSignal) {
  const code = normCode(raw);
  if (RELAY_FIRST.includes(code[0])) {
    const offer = await relayWait(code, 'o', signal, 60000);
    await relayPost(code, 'a', await peer.acceptOffer(offer));
    return;
  }
  const b = new Broker(`novapdf-g-${rnd(REST, 10)}`);
  await b.open().catch(() => {
    throw new Error("Impossible de joindre le service de connexion : vérifiez l'accès à Internet.");
  });
  try {
    b.send('OFFER', `novapdf-${code}`, await peer.createOffer());
    const { nova } = await b.wait('ANSWER', signal, 30000).catch(() => {
      throw new Error("Aucun appareil n'attend ce code : vérifiez-le, ou créez-en un nouveau.");
    });
    await peer.acceptAnswer(nova);
  } finally {
    setTimeout(() => b.close(), 15000);
  }
}
