// Ceviz ağacı: toplam okuma süresiyle büyür, biten her kitap için dalına bir ceviz takılır.
const STEPS = [[0, 'Tohum'], [1 / 6, 'Filiz'], [1, 'Fidan'], [5, 'Genç ağaç'], [15, 'Ağaç'], [40, 'Ulu ceviz']];
const GROUND = 252;

export function stage(hours) {
  const i = STEPS.findLastIndex(([h]) => hours >= h), next = STEPS[i + 1];
  return { name: STEPS[i][1], next: next?.[1], left: next ? next[0] - hours : 0, level: next ? i + (hours - STEPS[i][0]) / (next[0] - STEPS[i][0]) : i };
}

export function drawTree(svg, hours, nuts) {
  const { level } = stage(hours);
  const wood = [], leaves = [], tips = [];
  const rnd = (n) => { const x = Math.sin(n * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };
  const f = (n) => n.toFixed(1);
  const leaf = (x, y, a, r, id) => leaves.push(`<ellipse cx="${f(x + Math.cos(a) * r)}" cy="${f(y - Math.sin(a) * r)}" rx="${f(r)}" ry="${f(r * .5)}" transform="rotate(${f(-a * 57.3)} ${f(x + Math.cos(a) * r)} ${f(y - Math.sin(a) * r)})" fill="${['#7fa35a', '#95b768', '#6b9150', '#a9c47a'][Math.floor(rnd(id) * 4)]}"/>`);
  const branch = (x, y, angle, len, width, depth, id) => {
    const part = Math.min(1, depth), x2 = x + Math.cos(angle) * len * part, y2 = y - Math.sin(angle) * len * part;
    wood.push(`<path d="M${f(x)} ${f(y)}L${f(x2)} ${f(y2)}" stroke-width="${f(Math.max(1.2, width))}"/>`);
    if (depth <= 2.2) for (const s of [-1, 1]) leaf(x2, y2, angle + s * (.5 + rnd(id + s) * .7), 5 + part * 4, id * 3 + s);
    if (depth <= 1) { tips.push([x2, y2]); return; }
    for (const s of [-1, 1]) branch(x2, y2, angle + s * (.36 + rnd(id * 2 + s) * .22), len * (.74 + rnd(id + 5) * .1), width * .68, depth - 1, id * 2 + (s + 1) / 2);
  };
  if (level > 0) branch(200, GROUND, Math.PI / 2 + .03, level < 1 ? 8 + level * 18 : 24 + level * 6.4, 1.6 + level * 2.7, level < 1 ? 1 : 1 + level * 1.15, 1);
  const seed = level < 1 ? `<ellipse cx="200" cy="${GROUND + 1}" rx="9" ry="7.500" fill="#b98353" stroke="#7a4e2c" stroke-width="1.500"/><path d="M200 ${GROUND - 6}V${GROUND + 8}" stroke="#7a4e2c" stroke-width="1.200"/>` : '';
  // Cevizler dallara dengeli dağılır; ağaç daha küçükse yere konur.
  const spots = level >= 2 ? [...tips].sort((a, b) => b[1] - a[1]).slice(0, Math.max(8, Math.ceil(tips.length * .7))) : [];
  const shown = nuts.slice(0, 30), hung = shown.map((title, i) => {
    const spot = spots.length >= shown.length ? spots[Math.floor((i * .618034 % 1) * spots.length)] : null;
    const [x, y] = spot ? [spot[0] + (rnd(i + 90) - .5) * 8, spot[1] + 8] : [i % 2 ? 176 - i * 7 : 226 + i * 7, GROUND - 4];
    return { title, x, y };
  }).map(({ title, x, y }) => `<g><title>${title.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])}</title><circle cx="${f(x)}" cy="${f(y)}" r="6" fill="#e0ab66" stroke="#6d4322" stroke-width="1.500"/><path d="M${f(x)} ${f(y - 5.500)}V${f(y + 5.500)}" stroke="#6d4322" stroke-width="1.100"/></g>`);
  svg.innerHTML = `<g class="sway"><g fill="none" stroke="#a87347" stroke-linecap="round">${wood.join('')}</g>${leaves.join('')}${hung.join('')}</g>
    <path d="M150 ${GROUND + 4}Q200 ${GROUND - 9} 250 ${GROUND + 4}Z" fill="#6b4427" opacity="${level < 1 ? .85 : 1}"/>${seed}<rect y="${GROUND + 3}" width="400" height="5" fill="#b98353"/><rect y="${GROUND + 8}" width="400" height="20" fill="#7a4e2f"/>`;
}
