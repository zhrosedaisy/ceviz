// Dönen yaprağın geometrisi. Yaprak x = spine'dan sağa w genişliğinde uzanır;
// tutulan köşe C, parmağın götürdüğü nokta P'dir. Kat çizgisi ikisinin orta dikmesidir.
const pull = (p, a, max) => {
  const dx = p.x - a.x, dy = p.y - a.y, d = Math.hypot(dx, dy);
  return d <= max ? p : { x: a.x + dx * max / d, y: a.y + dy * max / d };
};

export function fold(spine, w, h, P, cornerY) {
  const C = { x: spine + w, y: cornerY };
  // Kâğıt yırtılmasın: iki sırt köşesine olan uzaklık yaprağın boyunu aşamaz.
  P = pull(P, { x: spine, y: cornerY }, w);
  P = pull(P, { x: spine, y: h - cornerY }, Math.hypot(w, h));
  const len = Math.hypot(C.x - P.x, C.y - P.y);
  if (len < 1) return null;
  const n = { x: (C.x - P.x) / len, y: (C.y - P.y) / len };
  const M = { x: (C.x + P.x) / 2, y: (C.y + P.y) / 2 };
  const side = (q) => (q.x - M.x) * n.x + (q.y - M.y) * n.y;
  const reflect = (q) => { const s = 2 * side(q); return { x: q.x - s * n.x, y: q.y - s * n.y }; };

  const rect = [{ x: spine, y: 0 }, { x: spine + w, y: 0 }, { x: spine + w, y: h }, { x: spine, y: h }];
  const lifted = [];
  rect.forEach((a, i) => {
    const b = rect[(i + 1) % 4], sa = side(a), sb = side(b);
    if (sa >= 0) lifted.push(a);
    if (sa * sb < 0) { const t = sa / (sa - sb); lifted.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }); }
  });

  // Arka yüzün (u, v) noktası, önden bakınca (spine + w - u, v) noktasına denk gelir.
  const o = reflect({ x: spine + w, y: 0 });
  const ux = reflect({ x: spine + w - 1, y: 0 }), vy = reflect({ x: spine + w, y: 1 });
  return { lifted, flap: lifted.map(reflect), n, M, depth: len / 2,
    matrix: [ux.x - o.x, ux.y - o.y, vy.x - o.x, vy.y - o.y, o.x, o.y] };
}
