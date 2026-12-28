// Nova PDF — extension « Compteur de mots »
nova.registerTool({
  id: 'compteur-mots',
  label: 'Compter les mots',
  description: 'Nombre de mots, de caractères et temps de lecture estimé',
  async run(doc) {
    if (!doc.texts) return doc.notify('Le texte du document n\'est pas encore prêt (ou lancez l\'OCR).');
    const text = doc.texts.map((t) => t.text).join(' ');
    const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
    const chars = text.replace(/\s/g, '').length;
    const min = Math.max(1, Math.round(words / 230));
    doc.notify(`${words.toLocaleString('fr-FR')} mots · ${chars.toLocaleString('fr-FR')} caractères (hors espaces) · environ ${min} min de lecture`);
  },
});
