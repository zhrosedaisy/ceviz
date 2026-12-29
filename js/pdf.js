// pdf.js kütüphanesinin tek giriş noktası. sw.js bu dosyaları cihazda saklar; sürüm değişirse orada da değiştir.
const BASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/';
let lib;

async function start() {
  const [pdfjs, worker] = await Promise.all([import(BASE + 'legacy/build/pdf.min.mjs'), fetch(BASE + 'legacy/build/pdf.worker.min.mjs')]);
  if (!worker.ok) throw new Error('pdf.worker alınamadı');
  pdfjs.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([await worker.text()], { type: 'text/javascript' }));
  return pdfjs;
}

export async function openPdf(file) {
  lib ??= start().catch((e) => { lib = null; throw Object.assign(e, { name: 'LibraryError' }); });
  const pdfjs = await lib;
  return pdfjs.getDocument({
    data: await file.arrayBuffer(),
    cMapUrl: BASE + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: BASE + 'standard_fonts/',
    isEvalSupported: false,
  }).promise;
}
