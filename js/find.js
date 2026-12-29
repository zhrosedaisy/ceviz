// İçindekiler ve kitap içinde arama. Kitabın metni panel ilk açıldığında bir kez taranır, kitap kapanana kadar bellekte kalır.
const $ = (id) => document.getElementById(id);
const el = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const space = /\s/;
const plain = (c) => c.toLocaleLowerCase('tr').normalize('NFKD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').replace(/[’‘ʼ]/g, "'");
// "Y o l u n d a" gibi harf harf ayrılmış kelimeleri birleştirir.
const join = (s) => s.replace(/\s+/g, ' ').replace(/(^|\s)(\p{L}(?: \p{L}(?=\s|$)){2,})/gu, (_, gap, word) => gap + word.replace(/ /g, ''));
const tidy = (s) => join(s).trim();

// Boşluklar atılır: PDF'lerde kelimeler satır sonunda tiresiz bölünmüş ya da harf harf ayrılmış olabiliyor.
export function index(text) {
  const raw = text.normalize('NFC'), at = [];
  let key = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (space.test(c) || c === '\u00ad' || (c === '-' && raw[i + 1] === '\n')) continue;
    for (const p of plain(c)) { if (space.test(p)) continue; key += p; at.push(i); }
  }
  return { raw, key, at };
}

export function search({ raw, key, at }, query) {
  const breaks = new Set();
  let want = '';
  for (const c of query.normalize('NFC').trim()) { if (space.test(c)) breaks.add(want.length); else want += plain(c); }
  const found = [], alone = (i) => (i <= 0 || space.test(raw[i - 1])) && (i >= raw.length - 1 || space.test(raw[i + 1]));
  for (let i = key.indexOf(want); want && i >= 0; i = key.indexOf(want, i + 1)) {
    let ok = true;
    for (let k = 1; ok && k < want.length; k++) {
      const a = at[i + k - 1], b = at[i + k];
      // Ayrı iki kelimenin ucu ucuna gelmesi eşleşme sayılmaz.
      if (b - a > 1 && !breaks.has(k)) { const gap = raw.slice(a + 1, b); ok = !space.test(gap) || gap.includes('\n') || alone(a) || alone(b); }
    }
    if (ok) { found.push([at[i], at[i + want.length - 1] + 1]); i += want.length - 1; }
  }
  return found;
}

// Listesi olmayan kitaplarda bölümler, gövde yazısından belirgin büyük satırlardan çıkarılır.
export function headings(pages) {
  const sizes = new Map();
  for (const p of pages) for (const l of p.lines) { const s = Math.round(l.size); sizes.set(s, (sizes.get(s) ?? 0) + l.text.length); }
  const body = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!body) return [];
  const list = [], seen = new Map();
  pages.forEach((p, n) => {
    if (n + 1 <= pages.length * .01) return; // iç kapak ve künye
    const big = [];
    for (const l of p.lines) {
      if (l.size < body * 1.25) continue;
      const last = big.at(-1);
      if (last && last.next === l.i && last.y - l.y < l.size * 2.2 && Math.abs(last.size - l.size) < 1.5) { last.text += ' ' + l.text; last.y = l.y; last.next = l.i + 1; }
      else big.push({ text: l.text, y: l.y, size: l.size, next: l.i + 1 });
    }
    const titles = big.map((b) => tidy(b.text).replace(/^\d{1,2}\s+(?=\p{L})/u, '')).filter((t) => t.length <= 110 && (t.match(/\p{L}/gu)?.length ?? 0) >= 3);
    if (!titles.length || titles.length > 4) return; // çok başlıklı sayfa kitabın basılı içindekiler sayfasıdır
    const divider = p.raw.replace(/\s/g, '').length < 150;
    for (const title of divider ? titles.slice(0, 1) : titles) {
      const same = index(title).key;
      seen.set(same, (seen.get(same) ?? 0) + 1);
      if (list.at(-1)?.same !== same) list.push({ title, page: n + 1, depth: divider ? 0 : 1, same });
    }
  });
  const good = list.filter((t) => seen.get(t.same) <= 3); // her sayfada yinelenen üst başlıklar bölüm değildir
  const top = Math.min(...good.map((t) => t.depth));
  return good.length < 3 || good.length > Math.max(20, pages.length / 2) ? [] : good.map((t) => ({ ...t, depth: t.depth - top }));
}

export class Finder {
  constructor({ visit }) {
    this.visit = visit;
    let timer;
    $('query').oninput = () => { clearTimeout(timer); timer = setTimeout(() => this.render(), 200); };
    $('findForm').onsubmit = (e) => { e.preventDefault(); clearTimeout(timer); this.render(); $('query').blur(); };
  }

  open(doc) { Object.assign(this, { doc, pages: null, toc: null, work: null, shown: [] }); $('query').value = ''; $('findList').replaceChildren(); $('findInfo').textContent = ''; }
  close() { this.doc = this.pages = this.toc = this.work = null; }

  // Panel açılınca çağrılır.
  start() {
    if (!this.doc || this.pages) return this.render();
    $('findInfo').textContent = 'Kitap taranıyor…';
    const doc = this.doc;
    return this.work ??= this.read(doc).then(() => { if (doc === this.doc) this.render(); }).catch((e) => {
      if (doc !== this.doc) return;
      console.error(e); this.work = null; $('findInfo').textContent = 'Kitap taranamadı. Paneli kapatıp yeniden aç.';
    });
  }

  async read(doc) {
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const { items } = await (await doc.getPage(n)).getTextContent();
      if (doc !== this.doc) return;
      const lines = [];
      let text = '';
      for (const { str, hasEOL, transform: t } of items) {
        text += str + (hasEOL ? '\n' : '');
        if (!str.trim()) continue;
        const size = Math.hypot(t[2], t[3]), y = t[5], last = lines.at(-1);
        if (last && Math.abs(last.y - y) < 3) { last.text += ' ' + str; last.size = Math.max(last.size, size); }
        else lines.push({ text: str, size, y, i: lines.length });
      }
      pages.push({ ...index(text), lines });
      if (n % 20 === 0) $('findInfo').textContent = `Kitap taranıyor… %${Math.round(n / doc.numPages * 100)}`;
    }
    const toc = await this.outline(doc);
    if (doc !== this.doc) return;
    this.own = toc.length > 0; this.toc = this.own ? toc : headings(pages);
    for (const p of pages) delete p.lines;
    this.pages = pages;
  }

  async outline(doc) {
    const list = [];
    const walk = async (items, depth) => {
      for (const { title, dest, items: under } of items ?? []) {
        try {
          const to = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
          const page = to ? (typeof to[0] === 'number' ? to[0] : await doc.getPageIndex(to[0])) + 1 : 0;
          if (page && title.trim()) list.push({ title: tidy(title), page, depth });
        } catch { /* bozuk bağlantı listede görünmez */ }
        if (depth < 2) await walk(under, depth + 1);
      }
    };
    await walk(await doc.getOutline().catch(() => null), 0);
    return list;
  }

  onPages(shown) { this.shown = shown; if (this.pages && !$('query').value.trim() && !$('find').hidden) this.here(); }
  here() {
    const now = this.toc.findLastIndex((t) => t.page <= Math.max(...this.shown));
    [...$('findList').children].forEach((b, i) => b.toggleAttribute('aria-current', i === now));
  }

  render() {
    if (!this.pages) return;
    const q = $('query').value.trim();
    if (!q) return this.renderToc();
    const min = index(q).key.length;
    if (min < 2) { $('findInfo').textContent = 'En az iki harf yaz.'; return $('findList').replaceChildren(); }
    if (this.pages.every((p) => !p.key)) { $('findInfo').textContent = 'Bu PDF taranmış resimlerden oluşuyor, içinde arama yapılamıyor.'; return $('findList').replaceChildren(); }
    let total = 0;
    const rows = [];
    this.pages.forEach((p, n) => {
      const hits = search(p, q);
      if (!hits.length) return;
      total += hits.length;
      const [from, to] = hits[0], b = el('button', 'hit'), head = el('strong', '', `Sayfa ${n + 1}`), text = el('span');
      if (hits.length > 1) head.append(el('small', '', ` ${hits.length} kez`));
      const start = Math.max(0, from - 45), end = Math.min(p.raw.length, to + 60);
      const before = join(p.raw.slice(start, from)).replace(start ? /^\S*\s/ : /^/, ''), after = join(p.raw.slice(to, end)).replace(end < p.raw.length ? /\s\S*$/ : /$/, '');
      text.append((start ? '…' : '') + before, el('mark', '', join(p.raw.slice(from, to))), after + (end < p.raw.length ? '…' : ''));
      b.append(head, text); b.onclick = () => this.visit(n + 1);
      rows.push(b);
    });
    $('findInfo').textContent = total ? `${rows.length} sayfada ${total} kez geçiyor.` : `“${q}” bu kitapta bulunamadı.`;
    $('findList').replaceChildren(...rows);
  }

  renderToc() {
    $('findInfo').textContent = !this.toc.length ? 'Bu kitapta bölüm listesi bulunamadı. Yukarıdan kelime arayabilirsin.'
      : this.own ? '' : 'Bu PDF\'te hazır liste yok. Bölümler başlıkların boyutundan bulundu, eksik olabilir.';
    $('findList').replaceChildren(...this.toc.map((t) => {
      const b = el('button', 'chapter'); b.style.setProperty('--d', t.depth);
      b.append(el('span', '', t.title), el('b', '', t.page)); b.onclick = () => this.visit(t.page);
      return b;
    }));
    this.here(); $('findList').querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }
}
