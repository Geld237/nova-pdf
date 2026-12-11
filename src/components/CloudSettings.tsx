import { useState } from 'react';
import { CLOUD_PRESETS, chat, listCloudModels, type AiSettings } from '../ai/llm';
import { openExternal } from '../platform';

/** Réglages de l'IA en ligne : service, clé personnelle, modèle, test. */
export function CloudSettings({ s, update }: { s: AiSettings; update: (p: Partial<AiSettings>) => void }) {
  const preset = CLOUD_PRESETS.find((p) => p.id === s.cloudPreset) ?? CLOUD_PRESETS[0];
  const [models, setModels] = useState<string[]>([]);
  const [msg, setMsg] = useState('');
  const pickPreset = (id: string) => {
    const p = CLOUD_PRESETS.find((x) => x.id === id)!;
    update({ cloudPreset: id, cloudUrl: p.url, cloudModel: p.model });
    setModels([]);
    setMsg('');
  };
  const test = async () => {
    setMsg('Test…');
    try {
      const list = await listCloudModels(s).catch(() => [] as string[]);
      setModels(list);
      // modèle par défaut absent de la liste : on prend le plus proche (« flash », « small »…)
      if (list.length && s.cloudModel && !list.includes(s.cloudModel)) {
        const best = list.find((m) => /flash(?!.*(image|lite|thinking))/i.test(m)) ?? list.find((m) => /small|70b|instruct/i.test(m)) ?? list[0];
        update({ cloudModel: best });
      }
      const t0 = Date.now();
      const out = await chat({ ...s, cloudModel: list.length && s.cloudModel && !list.includes(s.cloudModel) ? undefined : s.cloudModel }, [{ role: 'user', content: 'Réponds seulement : OK' }], () => {}, () => {}, undefined, 'Test');
      setMsg(`✓ Fonctionne (${((Date.now() - t0) / 1000).toFixed(1)} s) : « ${out.trim().slice(0, 40)} »`);
    } catch (e) {
      setMsg(`✕ ${(e as Error).message}`);
    }
  };
  return (
    <div className="cloud-settings">
      <p className="warn">
        Avec l'IA en ligne, le texte envoyé à l'IA (questions, pages à résumer ou traduire) passe par le service choisi. Le reste de Nova (lecture, outils, signatures) reste sur l'appareil.
      </p>
      <label>
        Service
        <select value={preset.id} onChange={(e) => pickPreset(e.target.value)}>
          {CLOUD_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      <small className="muted">{preset.note}</small>
      {preset.keyUrl && <button className="link" onClick={() => openExternal(preset.keyUrl)}>Obtenir une clé gratuite ({new URL(preset.keyUrl).hostname}) ↗</button>}
      {preset.id === 'custom' && (
        <label>
          Adresse (compatible OpenAI)
          <input value={s.cloudUrl ?? ''} onChange={(e) => update({ cloudUrl: e.target.value })} />
        </label>
      )}
      <label>
        Clé API
        <input type="password" autoComplete="off" placeholder="Collez votre clé ici" value={s.cloudKey ?? ''} onChange={(e) => update({ cloudKey: e.target.value.trim(), cloudUrl: s.cloudUrl ?? preset.url, cloudPreset: preset.id })} />
      </label>
      <label>
        Modèle
        {models.length ? (
          <select value={s.cloudModel ?? ''} onChange={(e) => update({ cloudModel: e.target.value })}>
            {models.map((m) => <option key={m}>{m}</option>)}
          </select>
        ) : (
          <input value={s.cloudModel ?? preset.model} onChange={(e) => update({ cloudModel: e.target.value })} />
        )}
      </label>
      <button onClick={test} disabled={!s.cloudKey && preset.id !== 'custom'}>Tester la connexion</button>
      {msg && <small className={msg.startsWith('✓') ? 'ok' : msg.startsWith('✕') ? 'error' : 'muted'}>{msg}</small>}
      <small className="muted">La clé reste sur cet appareil. {preset.vision ? 'Ce service lit aussi les images (questions sur une zone, écriture manuscrite).' : 'Pour les images, préférez Gemini ou Mistral.'}</small>
    </div>
  );
}
