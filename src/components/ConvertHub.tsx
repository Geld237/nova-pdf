import { useRef, useState } from 'react';
import { zipSync } from 'fflate';
import { Section } from './ToolSection';
import { canvasToBlob, extractAllText, renderPageToCanvas } from '../pdf/engine';
import { extractImages, toHtml } from '../pdf/advanced';
import { baseName, download, imagesToPdf } from '../pdf/tools';
import { pdfToDocxRich, pdfToPptx, pdfToXlsx } from '../pdf/convertPlus';
import { OFFICE_ACCEPT, fileToPdf, urlToPdf } from '../pdf/office';
import { clickInput } from '../platform';
import type { DocCtx } from './ToolsPanel';
import type { Transcript } from '../transcribe';

type From = 'docx' | 'latex' | 'xlsx' | 'pptx' | 'html' | 'md' | 'txt' | 'png' | 'jpg' | 'embedded';
const FROM: { id: From; label: string; hint: string }[] = [
  { id: 'docx', label: 'Word (.docx)', hint: 'Mise en page conservée : polices, couleurs, colonnes, tableaux, images, en-têtes et pieds de page. Le texte reste modifiable.' },
  { id: 'latex', label: 'LaTeX (projet Overleaf, .zip)', hint: 'main.tex + references.bib + figures. Bibliographie extraite et vérifiée, appels transformés en \\cite. Les formules sont à relire.' },
  { id: 'xlsx', label: 'Excel (.xlsx)', hint: 'Les tableaux de chaque page, en colonnes.' },
  { id: 'pptx', label: 'PowerPoint (.pptx)', hint: 'Une diapositive par page, le texte en notes.' },
  { id: 'html', label: 'Page web (.html)', hint: 'Le texte, page par page.' },
  { id: 'md', label: 'Markdown (.md)', hint: 'Pour Obsidian, Notion, un wiki.' },
  { id: 'txt', label: 'Texte brut (.txt)', hint: 'Le texte seul.' },
  { id: 'png', label: 'Images PNG (.zip)', hint: 'Une image nette par page (150 dpi).' },
  { id: 'jpg', label: 'Images JPG (.zip)', hint: 'Une image par page, plus légère.' },
  { id: 'embedded', label: 'Images intégrées (photos, figures)', hint: 'Les images contenues dans le PDF, à leur résolution d’origine.' },
];

const pick = (accept: string, multiple = true) =>
  new Promise<File[]>((res) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = accept;
    i.multiple = multiple;
    i.onchange = () => res(Array.from(i.files ?? []));
    clickInput(i);
  });

const AUDIO_ACCEPT = 'audio/*,video/*,.mp3,.wav,.m4a,.ogg,.oga,.opus,.webm,.flac,.aac,.mp4,.mov';

/** Un seul point d'entrée pour toutes les conversions : depuis ce PDF, vers PDF, audio → texte. */
export function ConvertHub({ ctx, run }: { ctx: DocCtx; run: (label: string, fn: () => Promise<void>) => () => void }) {
  const base = baseName(ctx.name);
  const [tab, setTab] = useState<'from' | 'to' | 'audio'>('from');
  const [to, setTo] = useState<From>('docx');
  const [progress, setProgress] = useState('');
  const [url, setUrl] = useState('');
  const [report, setReport] = useState<string | null>(null);
  // audio
  const [model, setModel] = useState('onnx-community/whisper-base');
  const [lang, setLang] = useState('french');
  const [engine, setEngine] = useState<'local' | 'cloud'>('local');
  const [tr, setTr] = useState<Transcript | null>(null);
  const [audioName, setAudioName] = useState('');
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const cloudOk = ctx.ai.provider === 'cloud' && !!ctx.ai.cloudUrl && !!ctx.ai.cloudKey;

  const prog = (i: number, n: number) => setProgress(`page ${Math.min(i + 1, n)}/${n}`);

  const convertFrom = async () => {
    setReport(null);
    const texts = ctx.texts ?? (await extractAllText(ctx.pdf));
    switch (to) {
      case 'docx': {
        const b = await pdfToDocxRich(ctx.pdf, base, prog);
        download(b, `${base}.docx`, b.type);
        break;
      }
      case 'latex': {
        const { pdfToLatex } = await import('../pdf/pdfToLatex');
        const r = await pdfToLatex(ctx.pdf, base, texts, setProgress);
        download(new Blob([r.zip as BlobPart], { type: 'application/zip' }), `${base}-latex.zip`, 'application/zip');
        const c = r.check;
        setReport(
          [
            `${c.count} référence(s) dans references.bib${c.numbered ? ' (numérotées)' : ' (auteur-année)'} ; ${r.citations} appel(s) transformé(s) en \\cite ; ${r.figures} figure(s).`,
            c.numbered && c.missingNumbers.length ? `⚠ Numéros absents : ${c.missingNumbers.join(', ')}.` : '',
            c.dropped.length ? `🧹 ${c.dropped.length} passage(s) écarté(s) car ce ne sont pas des références (remerciements, annexes, notes).` : '',
            c.incomplete.length ? `⚠ ${c.incomplete.length} entrée(s) incomplète(s), à vérifier (détail dans LISEZ-MOI.txt).` : '✅ Toutes les entrées ont un auteur, une année et un titre.',
          ]
            .filter(Boolean)
            .join('\n'),
        );
        break;
      }
      case 'xlsx': {
        const b = await pdfToXlsx(ctx.pdf, prog);
        download(new Blob([b as BlobPart]), `${base}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        break;
      }
      case 'pptx':
        download(await pdfToPptx(ctx.pdf, base, prog), `${base}.pptx`, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
        break;
      case 'html':
        download(toHtml(texts, base), `${base}.html`, 'text/html;charset=utf-8');
        break;
      case 'md':
        download(`# ${base}\n\n${texts.map((t) => `## Page ${t.page + 1}\n\n${t.text.replace(/-\n(\p{Ll})/gu, '$1').replace(/([^\n])\n(?!\n)/g, '$1 ').trim()}`).join('\n\n')}\n`, `${base}.md`, 'text/markdown;charset=utf-8');
        break;
      case 'txt':
        download(texts.map((t) => t.text).join('\n\n\f'), `${base}.txt`, 'text/plain;charset=utf-8');
        break;
      case 'embedded': {
        const { jpegs, others } = await extractImages(await ctx.getBytes());
        jpegs.forEach((j, i) => download(new Blob([j as BlobPart], { type: 'image/jpeg' }), `${base}-image${i + 1}.jpg`));
        ctx.notify(`${jpegs.length} image(s) JPEG extraite(s)${others ? `, ${others} autre(s) non prise(s) en charge` : ''}.`);
        break;
      }
      case 'png':
      case 'jpg': {
        const files: Record<string, Uint8Array> = {};
        for (let i = 0; i < ctx.pdf.numPages; i++) {
          prog(i, ctx.pdf.numPages);
          const c = await renderPageToCanvas(ctx.pdf, i, 150 / 72);
          const b = await canvasToBlob(c, to === 'png' ? 'image/png' : 'image/jpeg', 0.88);
          files[`${base}-page${String(i + 1).padStart(3, '0')}.${to}`] = new Uint8Array(await b.arrayBuffer());
          c.width = c.height = 0;
        }
        download(new Blob([zipSync(files, { level: 0 }) as BlobPart]), `${base}-images.zip`, 'application/zip');
        break;
      }
    }
    setProgress('');
  };

  const toPdf = async () => {
    const files = await pick(`${OFFICE_ACCEPT},image/png,image/jpeg,image/webp`);
    if (!files.length) return;
    const images = files.filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp)$/i.test(f.name));
    const docs = files.filter((f) => !images.includes(f));
    for (const f of docs) {
      setProgress(`Conversion de ${f.name}…`);
      ctx.openNew(await fileToPdf(f.name, new Uint8Array(await f.arrayBuffer())), f.name.replace(/\.[^.]+$/, '') + '.pdf');
    }
    if (images.length) ctx.openNew(await imagesToPdf(images), images.length === 1 ? images[0].name.replace(/\.[^.]+$/, '.pdf') : 'images.pdf');
    setProgress('');
  };

  const transcribe = async (file: Blob, name: string) => {
    setTr(null);
    setAudioName(name);
    const t = await import('../transcribe');
    const r =
      engine === 'cloud' && cloudOk
        ? await t.transcribeCloud(file, name, { url: ctx.ai.cloudUrl!, key: ctx.ai.cloudKey!, language: lang })
        : await t.transcribeLocal(file, { model, language: lang, onProgress: setProgress });
    setProgress('');
    setTr(r);
    ctx.notify(`Transcription terminée : ${r.text.split(/\s+/).length} mots.`);
  };

  const record = async () => {
    if (rec) {
      rec.stop();
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const r = new MediaRecorder(stream);
    chunks.current = [];
    r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      setRec(null);
      const blob = new Blob(chunks.current, { type: r.mimeType });
      run('Transcription', () => transcribe(blob, `enregistrement-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.webm`))();
    };
    r.start(1000);
    setRec(r);
  };

  const exportTranscript = async (kind: 'pdf' | 'docx' | 'txt' | 'srt' | 'vtt' | 'md') => {
    if (!tr) return;
    const t = await import('../transcribe');
    const name = audioName.replace(/\.[^.]+$/, '') || 'transcription';
    const paras = t.toParagraphs(tr);
    if (kind === 'srt') return download(t.toSrt(tr), `${name}.srt`, 'application/x-subrip;charset=utf-8');
    if (kind === 'vtt') return download(t.toVtt(tr), `${name}.vtt`, 'text/vtt;charset=utf-8');
    if (kind === 'txt') return download(paras.map((p) => `[${t.clock(p.time)}] ${p.text}`).join('\n\n'), `${name}.txt`, 'text/plain;charset=utf-8');
    const md = `# Transcription : ${name}\n\n${paras.map((p) => `**${t.clock(p.time)}** — ${p.text}`).join('\n\n')}\n`;
    if (kind === 'md') return download(md, `${name}.md`, 'text/markdown;charset=utf-8');
    if (kind === 'pdf') {
      const { markdownBlocks, renderFlow } = await import('../pdf/flow');
      ctx.openNew(await renderFlow(markdownBlocks(md), { title: `Transcription — ${name}`, lang: lang === 'english' ? 'en' : 'fr-FR', tagged: true }), `${name}.pdf`);
      return;
    }
    const d = await import('docx');
    const doc = new d.Document({
      creator: 'Nova PDF',
      title: `Transcription — ${name}`,
      sections: [
        {
          children: [
            new d.Paragraph({ text: `Transcription : ${name}`, heading: d.HeadingLevel.HEADING_1 }),
            ...paras.map((p) => new d.Paragraph({ spacing: { after: 160 }, children: [new d.TextRun({ text: `${t.clock(p.time)}  `, bold: true, color: '666666' }), new d.TextRun(p.text)] })),
          ],
        },
      ],
    });
    download(await d.Packer.toBlob(doc), `${name}.docx`, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  };

  return (
    <Section id="convert" title="Convertir">
      <div className="seg" role="tablist">
        <button className={tab === 'from' ? 'on' : ''} onClick={() => setTab('from')}>Ce PDF → autre format</button>
        <button className={tab === 'to' ? 'on' : ''} onClick={() => setTab('to')}>Fichier → PDF</button>
        <button className={tab === 'audio' ? 'on' : ''} onClick={() => setTab('audio')}>Audio → texte</button>
      </div>

      {tab === 'from' && (
        <>
          <label>
            Format
            <select value={to} onChange={(e) => setTo(e.target.value as From)}>
              {FROM.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <small className="muted">{FROM.find((f) => f.id === to)?.hint}</small>
          <button className="primary" onClick={run('Conversion', convertFrom)}>
            Convertir
          </button>
          {report && <pre className="banner" style={{ whiteSpace: 'pre-wrap', fontSize: 12.5 }}>{report}</pre>}
        </>
      )}

      {tab === 'to' && (
        <>
          <p className="muted">Word, Excel, PowerPoint, OpenDocument, HTML, Markdown, texte ou images : chaque fichier devient un PDF, sans connexion.</p>
          <button className="primary" onClick={run('Conversion en PDF', toPdf)}>
            Choisir des fichiers et convertir
          </button>
          <div className="row">
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="ou l'adresse d'une page web (https://…)" />
            <button
              disabled={!url.trim()}
              onClick={run('Page web → PDF', async () => {
                const { bytes, name } = await urlToPdf(url.trim());
                ctx.openNew(bytes, name);
              })}
            >
              Convertir
            </button>
          </div>
        </>
      )}

      {tab === 'audio' && (
        <>
          <p className="muted">Un cours, un entretien, une réunion, un mémo vocal : le texte est produit sur l'appareil, sans envoi du son (modèle Whisper téléchargé une seule fois).</p>
          <div className="row wrap">
            <label>
              Langue
              <select value={lang} onChange={(e) => setLang(e.target.value)}>
                <option value="french">Français</option>
                <option value="english">Anglais</option>
                <option value="spanish">Espagnol</option>
                <option value="german">Allemand</option>
                <option value="portuguese">Portugais</option>
                <option value="arabic">Arabe</option>
                <option value="auto">Détection automatique</option>
              </select>
            </label>
            <label>
              Moteur
              <select value={engine === 'cloud' && cloudOk ? 'cloud' : model} onChange={(e) => (e.target.value === 'cloud' ? setEngine('cloud') : (setEngine('local'), setModel(e.target.value)))}>
                <option value="onnx-community/whisper-base">Sur l'appareil — rapide</option>
                <option value="onnx-community/whisper-small">Sur l'appareil — précis</option>
                <option value="onnx-community/whisper-large-v3-turbo">Sur l'appareil — très précis (carte graphique)</option>
                {cloudOk && <option value="cloud">En ligne ({new URL(ctx.ai.cloudUrl!).host})</option>}
              </select>
            </label>
          </div>
          <div className="row">
            <button
              className="primary"
              onClick={run('Transcription', async () => {
                const [f] = await pick(AUDIO_ACCEPT, false);
                if (f) await transcribe(f, f.name);
              })}
            >
              Choisir un fichier audio ou vidéo
            </button>
            <button className={rec ? 'danger' : ''} onClick={() => record().catch((e) => ctx.notify((e as Error).message))}>
              {rec ? '■ Arrêter et transcrire' : '● Enregistrer'}
            </button>
          </div>
          {tr && (
            <>
              <textarea rows={8} value={tr.text} onChange={(e) => setTr({ ...tr, text: e.target.value, segments: [] })} />
              <div className="row wrap">
                <button className="primary" onClick={run('Export', () => exportTranscript('pdf'))}>PDF</button>
                <button onClick={run('Export', () => exportTranscript('docx'))}>Word</button>
                <button onClick={() => exportTranscript('txt')}>Texte</button>
                <button onClick={() => exportTranscript('md')}>Markdown</button>
                {tr.segments.length > 0 && <button onClick={() => exportTranscript('srt')}>Sous-titres .srt</button>}
                {tr.segments.length > 0 && <button onClick={() => exportTranscript('vtt')}>.vtt</button>}
                <button onClick={() => window.dispatchEvent(new CustomEvent('nova:ask-ai', { detail: { action: 'summarize', text: tr.text } }))}>✦ Résumer</button>
              </div>
            </>
          )}
        </>
      )}
      {progress && <small className="muted">{progress}</small>}
      <p className="muted">Conversions faites dans l'appareil : aucun fichier n'est envoyé.</p>
    </Section>
  );
}
