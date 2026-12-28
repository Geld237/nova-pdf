// Nova PDF — extension « Inverser l'ordre des pages »
nova.registerTool({
  id: 'inverser-pages',
  label: 'Inverser l\'ordre des pages',
  description: 'La dernière page devient la première (pratique après un scan recto à l\'envers)',
  async run(doc) {
    const { PDFDocument } = nova.pdfLib;
    const src = await PDFDocument.load(await doc.getBytes());
    const out = await PDFDocument.create();
    const idx = src.getPageIndices().reverse();
    (await out.copyPages(src, idx)).forEach((p) => out.addPage(p));
    await doc.replace(await out.save(), 'Ordre des pages inversé');
  },
});
