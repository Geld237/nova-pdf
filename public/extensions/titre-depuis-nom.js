// Nova PDF — extension « Titre depuis le nom du fichier »
nova.registerTool({
  id: 'titre-nom',
  label: 'Titre = nom du fichier',
  description: 'Renseigne le titre du document (affiché par les lecteurs d\'écran et les moteurs de recherche) à partir du nom du fichier',
  async run(doc) {
    const { PDFDocument } = nova.pdfLib;
    const pdf = await PDFDocument.load(await doc.getBytes());
    const title = doc.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    pdf.setTitle(title, { showInWindowTitleBar: true });
    await doc.replace(await pdf.save(), `Titre : ${title}`);
  },
});
