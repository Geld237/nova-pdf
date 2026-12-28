// Nova PDF — extension « Pages de notes intercalées »
nova.registerTool({
  id: 'pages-notes',
  label: 'Intercaler des pages de notes',
  description: 'Ajoute une page lignée après chaque page, pour prendre des notes à la main ou au stylet',
  async run(doc) {
    const { PDFDocument, rgb } = nova.pdfLib;
    const pdf = await PDFDocument.load(await doc.getBytes());
    const n = pdf.getPageCount();
    for (let i = n - 1; i >= 0; i--) {
      const { width, height } = pdf.getPage(i).getSize();
      const page = pdf.insertPage(i + 1, [width, height]);
      for (let y = height - 60; y > 40; y -= 24) page.drawLine({ start: { x: 40, y }, end: { x: width - 40, y }, thickness: 0.5, color: rgb(0.78, 0.82, 0.9) });
    }
    await doc.replace(await pdf.save(), 'Pages de notes intercalées');
  },
});
