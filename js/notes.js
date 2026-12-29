import { db } from './db.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const button = (text, cls, onclick) => Object.assign(el('button', cls, text), { type: 'button', onclick });

// Notlar ve ayraçlar. Not kaydı: { id, book, page, text, created, updated }. Ayraçlar kitabın içinde (book.marks) durur.
export class Notes {
  constructor({ onSave, onDrop, store, toast, visit, saveBook, setMarks }) {
    Object.assign(this, { onSave, onDrop, store, toast, visit, saveBook, setMarks, all: [], shown: [] });
    $('noteForm').onsubmit = (e) => { e.preventDefault(); this.add(); };
    $('noteText').oninput = () => { if (this.book) store.set('taslak.' + this.book.id, $('noteText').value); };
    $('noteText').onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.add(); } };
    $('mark').onclick = () => this.toggleMark();
  }

  async load() { this.all = await db.notes(); }
  of(id) { return this.all.filter((n) => n.book === id).sort((a, b) => a.page - b.page || a.created - b.created); }

  open(book) {
    this.book = book; book.marks ??= [];
    $('noteText').value = this.store.get('taslak.' + book.id, '');
    this.setMarks(book.marks); this.renderPanel();
  }
  close() { this.book = null; }
  // Başka cihazdan yenilik geldi; yazılmakta olan bir düzenleme varsa listeye dokunulmaz.
  refresh() { if (this.book && !document.querySelector('#noteList textarea')) { this.setMarks(this.book.marks); this.renderPanel(); } }

  // Görünen sayfalar değişince yalnızca işaretler yenilenir; yazılmakta olan nota dokunulmaz.
  onPages(pages) {
    this.shown = pages;
    if (!pages.includes(this.target)) this.target = pages[0];
    $('notePages').replaceChildren(...(pages.length > 1 ? pages : []).map((p) => {
      const b = button(`Sayfa ${p}`, 'chip', () => { this.target = p; this.onPages(this.shown); $('noteText').focus(); });
      b.setAttribute('aria-pressed', p === this.target);
      return b;
    }));
    $('noteLabel').textContent = `Sayfa ${this.target} için not`;
    this.showMark();
    document.querySelectorAll('#noteList .note').forEach((n) => n.classList.toggle('here', pages.includes(+n.dataset.page)));
  }

  async add() {
    const text = $('noteText').value.trim();
    if (!text || !this.book) return $('noteText').focus();
    const now = Date.now(), note = { id: newId(), book: this.book.id, page: this.target, text, created: now, updated: now };
    if (!await this.keep(note)) return;
    this.all.push(note);
    $('noteText').value = ''; this.store.set('taslak.' + this.book.id, '');
    this.renderPanel();
    document.querySelector(`[data-note="${note.id}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  async keep(note) {
    try { await db.saveNote(note); this.onSave(note); return true; }
    catch (e) { console.error(e); this.toast('Not kaydedilemedi. Cihazında yer kalmamış olabilir.'); return false; }
  }

  async drop(note) {
    try { await db.dropNote(note.id); } catch (e) { console.error(e); return this.toast('Not silinemedi. Yeniden dene.'); }
    this.onDrop(note);
    this.all = this.all.filter((n) => n.id !== note.id);
    this.renderPanel(); this.redrawAll?.();
    this.toast('Not silindi.', 'Geri al', async () => { if (await this.keep(note)) { this.all.push(note); this.renderPanel(); this.redrawAll?.(); } });
  }

  // Sola kaydırınca silme düğmesi çıkar. Tarayıcının kendi kaydırması kullanılır; telefonda da dokunmatik yüzeyde de çalışır.
  swipe(note, content) {
    const row = el('div', 'swipe'), del = button('Sil', 'swipeDel', () => this.drop(note));
    del.setAttribute('aria-label', `Sayfa ${note.page} notunu sil`);
    row.append(content, del);
    // Kapanırken de kaydırma olayı gelir; o sırada diğer notlara karışmasın.
    const close = (r) => { r.closing = true; r.scrollTo({ left: 0, behavior: 'smooth' }); setTimeout(() => { r.closing = false; }, 600); };
    row.addEventListener('scroll', () => { // aynı anda yalnızca bir not açık kalır
      if (row.closing || row.scrollLeft < 8) return;
      document.querySelectorAll('.swipe').forEach((r) => { if (r !== row && !r.closing && r.scrollLeft) close(r); });
    }, { passive: true });
    content.addEventListener('click', (e) => { // açıkken nota dokunmak yalnızca kapatır
      if (row.scrollLeft < 8) return;
      e.preventDefault(); e.stopPropagation(); close(row);
    }, true);
    return row;
  }

  // --- Ayraç ----------------------------------------------------------------
  toggleMark() {
    const b = this.book;
    if (!b || !this.shown.length) return;
    const here = b.marks.filter((p) => this.shown.includes(p));
    b.marks = here.length ? b.marks.filter((p) => !here.includes(p)) : [...b.marks, this.shown[0]].sort((x, y) => x - y);
    this.saveBook(b); this.setMarks(b.marks); this.showMark(); this.renderMarks();
  }
  showMark() {
    const on = !!this.book?.marks.some((p) => this.shown.includes(p));
    $('mark').setAttribute('aria-pressed', on);
    $('mark').setAttribute('aria-label', on ? 'Ayracı kaldır' : 'Bu sayfaya ayraç koy');
  }
  renderMarks() { $('markBox').hidden = !this.book.marks.length; $('markList').replaceChildren(...this.chips(this.book, (p) => this.visit(p))); }
  chips(book, go) { return (book.marks ?? []).map((p) => button(`Sayfa ${p}`, 'chip', () => go(p))); }

  // --- Okurken açılan panel --------------------------------------------------
  renderPanel() {
    if (!this.book) return;
    const list = this.of(this.book.id);
    this.renderMarks();
    $('noNotes').hidden = list.length > 0;
    $('noteList').replaceChildren(...list.map((n) => this.card(n)));
    this.onPages(this.shown);
  }

  card(note) {
    const box = el('article', 'note'), head = el('div', 'noteHead'), text = el('p', '', note.text);
    box.dataset.page = note.page; box.dataset.note = note.id;
    head.append(button(`Sayfa ${note.page}`, 'link', () => this.visit(note.page)), el('span', 'gap'),
      button('Düzenle', 'link', () => {
        const area = el('textarea'), row = el('div', 'actions');
        area.value = note.text; area.setAttribute('aria-label', `Sayfa ${note.page} notu`);
        row.append(button('Vazgeç', 'plain', () => this.renderPanel()), button('Kaydet', 'primary red', async () => {
          const next = { ...note, text: area.value.trim(), updated: Date.now() };
          if (!next.text) return area.focus();
          if (await this.keep(next)) { this.all = [...this.all.filter((n) => n.id !== note.id), next]; this.renderPanel(); }
        }));
        box.replaceChildren(area, row); area.focus();
      }),
      button('Sil', 'link', () => this.drop(note)));
    box.append(head, text);
    return this.swipe(note, box);
  }

  // --- Ana ekrandaki Notlar sekmesi -------------------------------------------
  renderAll(books, covers, open) {
    this.redrawAll = () => this.renderAll(books, covers, open);
    const groups = books.map((b) => ({ b, notes: this.of(b.id) })).filter(({ b, notes }) => notes.length || b.marks?.length)
      .sort((x, y) => y.b.opened - x.b.opened);
    $('allEmpty').hidden = groups.length > 0;
    $('allNotes').replaceChildren(...groups.map(({ b, notes }) => {
      const box = el('section', 'sheet'), head = el('div', 'bookHead'), img = el('img'), words = el('div');
      img.src = covers.get(b.id) ?? ''; img.alt = '';
      words.append(el('h2', '', b.title), el('div', '', [notes.length && `${notes.length} not`, b.marks?.length && `${b.marks.length} ayraç`].filter(Boolean).join(', ')));
      head.append(img, words); box.append(head);
      if (b.marks?.length) {
        const row = el('div', 'chips'); row.append(el('span', '', 'Ayraçlar'), ...this.chips(b, (p) => open(b, p))); box.append(row);
      }
      for (const n of notes) {
        const item = button('', 'noteLine', () => open(b, n.page));
        item.append(el('strong', '', `Sayfa ${n.page}`), el('span', '', n.text)); box.append(this.swipe(n, item));
      }
      return box;
    }));
  }
}
