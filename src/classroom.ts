import { session, type Msg, type Peer } from './p2p';

/* Mode classe : l'enseignant relie plusieurs appareils (un code par élève, sans serveur) ; le document
   et les annotations de chacun sont relayés à tous en direct par l'appareil de l'enseignant. */

export const classroom = {
  peers: [] as Peer[],
  listeners: new Set<() => void>(),
};
export const classChanged = () => classroom.listeners.forEach((l) => l());

export function addStudent(p: Peer) {
  classroom.peers.push(p);
  p.onState((s) => {
    if (s === 'failed' || s === 'closed') {
      classroom.peers = classroom.peers.filter((x) => x !== p);
      classChanged();
    }
  });
  classChanged();
}

/** Tous les appareils reliés (appareil principal + élèves). */
export const allPeers = (): Peer[] => [...(session.peer ? [session.peer] : []), ...classroom.peers].filter((p) => p.open);

export function broadcast(m: Msg, except?: Peer) {
  for (const p of allPeers()) if (p !== except) p.send(m);
}
