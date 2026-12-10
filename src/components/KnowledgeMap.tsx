import { useEffect, useMemo, useRef, useState } from 'react';
import { getLibText, listLibrary, type LibItem } from '../library';

/* Carte des connaissances : les notions qui reviennent dans plusieurs documents de la bibliothèque,
   reliées aux documents qui en parlent. Calcul local (TF-IDF), dessin en graphe à ressorts. */

const STOP = new Set(('alors aussi autre avant avec avoir bien cela celle celui cette ceux chaque comme dans depuis donc elle elles encore entre être fait faire leur leurs mais même moins notre nous pour plus pourquoi quand quel quelle quels sans selon sera sont sous tout toute tous très vous votre article page pages document documents ainsi alors également toutefois cependant notamment chapitre partie figure tableau section '
  + 'about after also been before being between both could does each from have here into more most much only other over same should some such than that their them then there these they this those through under very what when where which while will with would your page figure table').split(' '));

interface Node { id: string; label: string; kind: 'doc' | 'term'; x: number; y: number; vx: number; vy: number; w: number }
interface Edge { a: number; b: number; w: number }

async function buildGraph(): Promise<{ nodes: Node[]; edges: Edge[] }> {
  const items = (await listLibrary()).slice(0, 60);
  const docs: { item: LibItem; tf: Map<string, number> }[] = [];
  for (const it of items) {
    const t = await getLibText(it.id);
    if (!t) continue;
    const tf = new Map<string, number>();
    for (const w of t.map((p) => p.text).join(' ').toLowerCase().match(/\p{L}[\p{L}'’-]{4,}/gu) ?? []) {
      const k = w.replace(/['’].*$/, '');
      if (k.length < 5 || STOP.has(k)) continue;
      tf.set(k, (tf.get(k) ?? 0) + 1);
    }
    docs.push({ item: it, tf });
  }
  const df = new Map<string, number>();
  for (const d of docs) for (const k of d.tf.keys()) df.set(k, (df.get(k) ?? 0) + 1);
  // notions partagées par au moins deux documents, classées par importance
  const score = new Map<string, number>();
  for (const d of docs) {
    const total = [...d.tf.values()].reduce((a, b) => a + b, 0) || 1;
    for (const [k, n] of d.tf) {
      if ((df.get(k) ?? 0) < 2 || (df.get(k) ?? 0) > Math.max(2, docs.length * 0.8)) continue;
      score.set(k, (score.get(k) ?? 0) + (n / total) * Math.log(1 + docs.length / (df.get(k) ?? 1)));
    }
  }
  const terms = [...score].sort((a, b) => b[1] - a[1]).slice(0, 28).map(([k]) => k);
  const nodes: Node[] = [
    ...docs.map((d, i) => ({ id: d.item.id, label: d.item.name.replace(/\.pdf$/i, ''), kind: 'doc' as const, x: Math.cos(i) * 200, y: Math.sin(i) * 200, vx: 0, vy: 0, w: 1 })),
    ...terms.map((t, i) => ({ id: `t:${t}`, label: t, kind: 'term' as const, x: Math.cos(i * 2.3) * 80, y: Math.sin(i * 2.3) * 80, vx: 0, vy: 0, w: df.get(t) ?? 1 })),
  ];
  const edges: Edge[] = [];
  docs.forEach((d, i) => terms.forEach((t, j) => {
    const n = d.tf.get(t);
    if (n) edges.push({ a: i, b: docs.length + j, w: Math.min(3, 0.6 + Math.log10(n)) });
  }));
  const used = new Set(edges.flatMap((e) => [e.a, e.b]));
  // simulation à ressorts
  for (let it = 0; it < 260; it++) {
    for (let i = 0; i < nodes.length; i++)
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        let dx = a.x - b.x, dy = a.y - b.y;
        const d2 = Math.max(80, dx * dx + dy * dy);
        const f = 2600 / d2;
        dx *= f / Math.sqrt(d2);
        dy *= f / Math.sqrt(d2);
        a.vx += dx; a.vy += dy; b.vx -= dx; b.vy -= dy;
      }
    for (const e of edges) {
      const a = nodes[e.a], b = nodes[e.b];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = (d - 110) * 0.012;
      a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
    }
    for (const n of nodes) {
      n.vx -= n.x * 0.004; n.vy -= n.y * 0.004;
      n.x += n.vx; n.y += n.vy;
      n.vx *= 0.6; n.vy *= 0.6;
    }
  }
  return { nodes: nodes.filter((_, i) => used.has(i)), edges: edges.map((e) => ({ ...e, a: [...used].sort((x, y) => x - y).indexOf(e.a), b: [...used].sort((x, y) => x - y).indexOf(e.b) })) };
}

export function KnowledgeMap({ onOpen, onSearch, onClose }: { onOpen: (id: string) => void; onSearch: (term: string) => void; onClose: () => void }) {
  const [g, setG] = useState<{ nodes: Node[]; edges: Edge[] } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    buildGraph().then(setG);
  }, []);
  const box = useMemo(() => {
    if (!g?.nodes.length) return '0 0 100 100';
    const xs = g.nodes.map((n) => n.x), ys = g.nodes.map((n) => n.y);
    return `${Math.min(...xs) - 90} ${Math.min(...ys) - 30} ${Math.max(...xs) - Math.min(...xs) + 180} ${Math.max(...ys) - Math.min(...ys) + 60}`;
  }, [g]);
  const linked = (i: number) => new Set(g?.edges.filter((e) => e.a === i || e.b === i).flatMap((e) => [e.a, e.b]) ?? []);
  const hl = hover != null ? linked(hover) : null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal kmap" role="dialog" aria-label="Carte des connaissances">
        <header className="row">
          <h3>Carte des connaissances</h3>
          <small className="muted">notions communes à plusieurs documents · cliquez pour ouvrir ou chercher</small>
          <span style={{ flex: 1 }} />
          <button className="icon" onClick={onClose} title="Fermer">✕</button>
        </header>
        {!g && <p className="muted">Analyse de la bibliothèque…</p>}
        {g && g.nodes.length < 3 && <p className="empty">Ajoutez au moins deux documents à la bibliothèque (avec du texte) pour voir leurs notions communes.</p>}
        {g && g.nodes.length >= 3 && (
          <svg ref={svg} viewBox={box} className="kmap-svg">
            {g.edges.map((e, i) => (
              <line key={i} x1={g.nodes[e.a].x} y1={g.nodes[e.a].y} x2={g.nodes[e.b].x} y2={g.nodes[e.b].y} strokeWidth={e.w} className={hl && hl.has(e.a) && hl.has(e.b) && (e.a === hover || e.b === hover) ? 'on' : ''} />
            ))}
            {g.nodes.map((n, i) => (
              <g key={n.id} transform={`translate(${n.x},${n.y})`} className={`kn ${n.kind} ${hl && !hl.has(i) ? 'dim' : ''}`}
                onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
                onClick={() => (n.kind === 'doc' ? onOpen(n.id) : onSearch(n.label))}>
                {n.kind === 'doc' ? <rect x={-6} y={-6} width={12} height={12} rx={3} /> : <circle r={4 + Math.min(8, n.w * 1.5)} />}
                <text y={n.kind === 'doc' ? 20 : -10 - Math.min(8, n.w * 1.5)} textAnchor="middle">{n.label.length > 28 ? `${n.label.slice(0, 27)}…` : n.label}</text>
              </g>
            ))}
          </svg>
        )}
      </div>
    </div>
  );
}
