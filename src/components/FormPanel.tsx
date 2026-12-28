import { useEffect, useState } from 'react';
import { readFields, writeFields, type FieldInfo } from '../pdf/forms';
import type { DocCtx } from './ToolsPanel';
import type { Annotation } from '../types';
import { detectFields } from '../pdf/formDetect';
import { applyAnnotations } from '../pdf/writer';
import { toCsv, toXlsx } from '../pdf/xlsx';
import { baseName, download } from '../pdf/tools';
import { clickInput } from '../platform';
import { PROFILE_LABELS, loadProfile, matchField } from '../profile';
import { fillWithAi, generateFormPdf, matchSpoken, parseFormSpec, specWithAi } from '../formsAi';
import { listen, speechSupported } from '../voice';

export function FormPanel({ ctx }: { ctx: DocCtx }) {
  const [fields, setFields] = useState<FieldInfo[] | null>(null);
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [flatten, setFlatten] = useState(false);
  const [busy, setBusy] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [said, setSaid] = useState('');
  const [listening, setListening] = useState<(() => void) | null>(null);
  const [specOpen, setSpecOpen] = useState(false);
  const [spec, setSpec] = useState('');
  const fillFromSpeech = async () => {
    if (!fields || !said.trim()) return;
    let got = matchSpoken(fields, said);
    if (Object.keys(got).length < 1) {
      try {
        got = await fillWithAi(fields, said, ctx.ai);
      } catch (e) {
        ctx.notify(`IA indisponible : ${(e as Error).message}`);
      }
    }
    setValues((v) => ({ ...v, ...got }));
    ctx.notify(Object.keys(got).length ? `${Object.keys(got).length} champ(s) rempli(s) : vérifiez puis appliquez.` : 'Aucun champ reconnu dans la phrase.');
  };
  const createFromSentence = async () => {
    let sp = parseFormSpec(spec);
    if (sp.fields.length < 1) sp = await specWithAi(spec, ctx.ai);
    if (!sp.fields.length) return ctx.notify('Décrivez les champs, par exemple : « fiche d’inscription avec nom, e-mail et choix d’atelier (A, B, C) ».');
    ctx.openNew(await generateFormPdf(sp), `${sp.title}.pdf`);
    ctx.notify(`Formulaire « ${sp.title} » créé : ${sp.fields.length} champ(s).`);
    setSpecOpen(false);
  };

  useEffect(() => {
    ctx
      .getBytes()
      .then(readFields)
      .then((f) => {
        setFields(f);
        setValues(Object.fromEntries(f.map((x) => [x.name, x.value])));
      })
      .catch(() => setFields([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.pdf]);

  /** reconnaissance automatique → vrais champs PDF (les autres annotations restent modifiables) */
  const recognize = async () => {
    setBusy(true);
    try {
      const found = await detectFields(ctx.pdf);
      if (!found.length) return ctx.notify('Aucune zone à remplir reconnue sur ce document.');
      const anns: Annotation[] = found.map((f, i) => ({
        id: `auto${Date.now().toString(36)}${i}`,
        page: f.page,
        kind: 'field',
        color: '#3d52d5',
        strokeWidth: 1,
        opacity: 1,
        createdAt: Date.now(),
        rect: f.rect,
        fieldType: f.type === 'multiline' ? 'multiline' : f.type,
        fieldName: f.name,
      }));
      const bytes = await applyAnnotations(await ctx.getBytesRaw(), anns, ctx.pdf);
      await ctx.replaceKeep(bytes, `${found.length} champ(s) reconnu(s) et créé(s)`, ctx.annotations);
    } catch (e) {
      ctx.notify(`Reconnaissance impossible : ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const exportValues = (fmt: 'xlsx' | 'csv') => {
    const rows = [['Champ', 'Valeur'], ...(fields ?? []).map((f) => [f.name, typeof values[f.name] === 'boolean' ? (values[f.name] ? 'Oui' : 'Non') : String(values[f.name] ?? '')])];
    const base = baseName(ctx.name);
    if (fmt === 'csv') download(toCsv(rows), `${base}-reponses.csv`, 'text/csv;charset=utf-8');
    else download(toXlsx([{ name: 'Réponses', rows, header: true }]), `${base}-reponses.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  };
  const importCsv = () => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = '.csv,text/csv';
    i.onchange = async () => {
      const f = i.files?.[0];
      if (!f) return;
      const text = (await f.text()).replace(/^\ufeff/, '');
      const next = { ...values };
      let n = 0;
      for (const line of text.split(/\r?\n/)) {
        const [k, ...v] = line.split(/;|\t|,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
        const key = k?.replace(/^"|"$/g, '').trim();
        const val = v.join(';').replace(/^"|"$/g, '').trim();
        const fd = fields?.find((x) => x.name === key);
        if (!fd) continue;
        next[key] = fd.type === 'checkbox' ? /^(oui|yes|x|1|vrai|true)$/i.test(val) : val;
        n++;
      }
      setValues(next);
      ctx.notify(`${n} champ(s) rempli(s) depuis « ${f.name} ». Vérifiez puis appliquez.`);
    };
    clickInput(i);
  };

  useEffect(() => {
    const on = (e: Event) => {
      const act = (e as CustomEvent).detail as string;
      if (act === 'recognize') recognize();
      else if (act === 'export') exportValues('xlsx');
    };
    window.addEventListener('nova:form-action', on);
    return () => window.removeEventListener('nova:form-action', on);
  });

  if (!fields) return <div className="panel"><p className="empty">Lecture des champs…</p></div>;

  return (
    <div className="panel form-panel">
      <header className="panel-head">
        <h2>Formulaire</h2>
      </header>
      <div className="form-tools">
        <button className="primary-soft" disabled={busy} onClick={() => recognize()} title="Repère les lignes de saisie, cases et cadres vides et crée de vrais champs à remplir">
          ✦ Reconnaître les champs automatiquement
        </button>
        <button onClick={() => ctx.selectTool('field')} title="Dessiner un champ : texte, date, case, boutons radio, liste déroulante">
          ＋ Ajouter un champ à la main
        </button>
        {fields.length > 0 && (
          <div className="row">
            <button onClick={() => exportValues('xlsx')}>Exporter les réponses (Excel)</button>
            <button onClick={() => exportValues('csv')}>CSV</button>
            <button onClick={() => importCsv()} title="Remplir le formulaire à partir d'un fichier CSV (nom du champ ; valeur)">Importer…</button>
          </div>
        )}
        <div className="row">
          {fields.length > 0 && <button onClick={() => setVoiceOpen(!voiceOpen)}>🎙 Remplir à la voix</button>}
          <button onClick={() => setSpecOpen(!specOpen)}>✦ Créer un formulaire en une phrase</button>
        </div>
        {voiceOpen && fields.length > 0 && (
          <div className="rules-box">
            <small className="muted">Dites par exemple : « mon nom est Dupont, prénom Marie, téléphone 06 12 34 56 78 ».</small>
            <textarea aria-label="Phrase dictée" rows={3} value={said} onChange={(e) => setSaid(e.target.value)} />
            <div className="row">
              {speechSupported() && (listening
                ? <button onClick={() => { listening(); setListening(null); }}>⏹ Arrêter</button>
                : <button onClick={() => {
                    let acc = '';
                    const stop = listen({ continuous: true, onText: (t, fin) => { if (fin) acc = `${acc} ${t}`.trim(); setSaid(fin ? acc : `${acc} ${t}`.trim()); }, onEnd: () => setListening(null), onError: () => setListening(null) });
                    setListening(() => stop);
                  }}>🎙 Parler</button>)}
              <button className="primary" disabled={!said.trim()} onClick={fillFromSpeech}>Remplir les champs</button>
            </div>
          </div>
        )}
        {specOpen && (
          <div className="rules-box">
            <small className="muted">Exemple : « fiche d'inscription avec nom, prénom, date de naissance, e-mail, choix d'atelier (Peinture, Musique, Théâtre) et j'accepte le règlement ».</small>
            <textarea aria-label="Description du formulaire" rows={3} value={spec} onChange={(e) => setSpec(e.target.value)} />
            <button className="primary" disabled={!spec.trim()} onClick={() => createFromSentence().catch((e) => ctx.notify((e as Error).message))}>Créer le formulaire PDF</button>
          </div>
        )}
        <small className="muted">Pour extraire les réponses de nombreux formulaires d'un coup : Outils → Traitement par lots.</small>
      </div>
      {fields.length === 0 ? (
        <p className="empty">
          Aucun champ interactif pour l'instant. Utilisez <b>✦ Reconnaître les champs</b> pour transformer ce formulaire « papier » en formulaire à remplir,
          ou l'outil <b>Texte</b> (T) pour écrire n'importe où.
        </p>
      ) : (
        <>
          <p className="muted">{fields.length} champ(s) détecté(s).</p>
          <button
            onClick={() => {
              const prof = loadProfile();
              const next = { ...values };
              let n = 0;
              for (const f of fields) {
                if (f.type !== 'text' || String(values[f.name] ?? '').trim()) continue;
                const v = matchField(f.name, prof);
                if (v) {
                  next[f.name] = v;
                  n++;
                }
              }
              setValues(next);
              ctx.notify(n ? `${n} champ(s) rempli(s) avec votre profil. Vérifiez puis appliquez.` : 'Aucun champ reconnu, ou profil vide (Infos → Profil).');
            }}
          >
            ✨ Remplir avec mon profil
          </button>
          <button
            title="L'IA associe les champs aux informations de votre profil, même quand leurs noms sont inhabituels. Le profil reste sur l'appareil avec l'IA locale."
            onClick={async () => {
              const prof = loadProfile();
              const known = Object.entries(prof).filter(([, v]) => String(v ?? '').trim());
              if (!known.length) return ctx.notify('Profil vide : renseignez-le dans Infos → Profil.');
              const empty = fields.filter((f) => !String(values[f.name] ?? '').trim() && f.type !== 'checkbox');
              if (!empty.length) return ctx.notify('Tous les champs sont déjà remplis.');
              ctx.notify('L’IA associe votre profil aux champs…');
              try {
                const said = known.map(([k, v]) => `${PROFILE_LABELS[k as keyof typeof PROFILE_LABELS] ?? k} : ${v}`).join(', ');
                const got = await fillWithAi(empty as never, said, ctx.ai);
                setValues({ ...values, ...got });
                const n = Object.keys(got).length;
                ctx.notify(n ? `${n} champ(s) rempli(s) par l'IA à partir de votre profil. Vérifiez puis appliquez.` : "L'IA n'a trouvé aucune correspondance.");
              } catch (e) {
                ctx.notify((e as Error).message);
              }
            }}
          >
            ✦ Remplir avec l'IA (profil)
          </button>
          <div className="fields">
            {fields.map((f) => (
              <label key={f.name} className={f.type === 'checkbox' ? 'check' : ''}>
                {f.type === 'checkbox' ? (
                  <>
                    <input type="checkbox" checked={!!values[f.name]} onChange={(e) => setValues({ ...values, [f.name]: e.target.checked })} />
                    {f.name}
                  </>
                ) : (
                  <>
                    <span>{f.name}</span>
                    {f.type === 'text' ? (
                      f.multiline ? (
                        <textarea value={String(values[f.name] ?? '')} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
                      ) : (
                        <input value={String(values[f.name] ?? '')} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
                      )
                    ) : (
                      <select value={String(values[f.name] ?? '')} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}>
                        <option value="">—</option>
                        {f.options.map((o) => (
                          <option key={o}>{o}</option>
                        ))}
                      </select>
                    )}
                  </>
                )}
              </label>
            ))}
          </div>
          <label className="check">
            <input type="checkbox" checked={flatten} onChange={(e) => setFlatten(e.target.checked)} /> Figer le formulaire (non modifiable ensuite)
          </label>
          <button
            className="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await ctx.replace(await writeFields(await ctx.getBytes(), values, flatten), 'Formulaire rempli');
              } catch (e) {
                ctx.notify(`Erreur : ${(e as Error).message}`);
              } finally {
                setBusy(false);
              }
            }}
          >
            Appliquer au document
          </button>
        </>
      )}
    </div>
  );
}
