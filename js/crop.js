// Sayfa kenarındaki boşlukları bulur. Kutular sayfanın oranı olarak tutulur: { x, y, w, h } (0–1).
const PAD = .025;
const FULL = { x: 0, y: 0, w: 1, h: 1 };

// Sayfadaki dolu alan; boş sayfada null.
export async function contentBox(page) {
  const base = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: 320 / base.width });
  const c = document.createElement('canvas');
  const W = c.width = Math.round(viewport.width), H = c.height = Math.round(viewport.height);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  // 'print' çizimi sekme arka plandayken de sürer.
  await page.render({ canvasContext: ctx, viewport, intent: 'print' }).promise;
  const d = ctx.getImageData(0, 0, W, H).data, bg = (W * 2 + 2) * 4;
  let l = W, r = -1, t = H, b = -1;
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    if (Math.abs(d[i] - d[bg]) + Math.abs(d[i + 1] - d[bg + 1]) + Math.abs(d[i + 2] - d[bg + 2]) < 60) continue;
    if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; b = y;
  }
  return r < 0 ? null : { l: l / W, t: t / H, r: (r + 1) / W, b: (b + 1) / H };
}

// Kitabın farklı yerlerinden örnek alıp tek ve çift sayfalar için aynı boyda iki kutu çıkarır.
export async function findCrop(doc) {
  const n = doc.numPages, want = Math.min(20, n - 1), boxes = [[], []];
  const picks = new Set(Array.from({ length: want }, (_, i) => 2 + Math.floor(i * (n - 1) / want)));
  for (const p of picks) {
    const b = await contentBox(await doc.getPage(p));
    if (b && !(b.r - b.l > .94 && b.b - b.t > .94)) boxes[p % 2].push(b); // tam sayfa resimler ölçüyü bozmasın
  }
  if (!boxes[0].length && !boxes[1].length) return null;
  const typical = (list) => {
    const at = (k, sign) => { const v = list.map((b) => b[k]).sort((a, b) => (a - b) * sign); return v[Math.floor(v.length * .15)]; };
    return { l: at('l', 1), t: at('t', 1), r: at('r', -1), b: at('b', -1) };
  };
  const two = [0, 1].map((i) => typical(boxes[i].length ? boxes[i] : boxes[1 - i]));
  const w = Math.min(1, Math.max(...two.map((b) => b.r - b.l)) + PAD * 2);
  const h = Math.min(1, Math.max(...two.map((b) => b.b - b.t)) + PAD * 2);
  if (w > .97 && h > .97) return null;
  const place = (a, b, size) => Math.min(1 - size, Math.max(0, (a + b - size) / 2));
  return { w, h, sides: two.map((b) => ({ x: place(b.l, b.r, w), y: place(b.t, b.b, h) })) };
}

// Bir sayfanın kırpılacağı kutu. Dışarı taşan yazı ya da resim varsa kutu onu da alacak kadar büyür.
export function cropFor(crop, p, content) {
  if (!crop || p === 1) return FULL;
  const s = crop.sides[p % 2], box = { l: s.x, t: s.y, r: s.x + crop.w, b: s.y + crop.h };
  if (content) {
    if (content.l < box.l) box.l = Math.max(0, content.l - PAD / 2);
    if (content.t < box.t) box.t = Math.max(0, content.t - PAD / 2);
    if (content.r > box.r) box.r = Math.min(1, content.r + PAD / 2);
    if (content.b > box.b) box.b = Math.min(1, content.b + PAD / 2);
  }
  return { x: box.l, y: box.t, w: box.r - box.l, h: box.b - box.t };
}
