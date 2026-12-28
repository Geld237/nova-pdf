// Nova PDF — extension « Exporter le texte en Markdown »
nova.registerTool({
  id: 'texte-markdown',
  label: 'Exporter le texte (Markdown)',
  description: 'Un fichier .md avec le texte de chaque page, prêt pour Obsidian, Notion ou un wiki',
  run(doc) {
    if (!doc.texts) return doc.notify('Le texte du document n\'est pas encore prêt (ou lancez l\'OCR).');
    const base = doc.name.replace(/\.pdf$/i, '');
    const md = `# ${base}\n\n` + doc.texts.map((t) => `## Page ${t.page + 1}\n\n${t.text.replace(/-\n(\w)/g, '$1').replace(/([^\n])\n(?!\n)/g, '$1 ').trim()}`).join('\n\n');
    doc.download(md, `${base}.md`, 'text/markdown;charset=utf-8');
  },
});
