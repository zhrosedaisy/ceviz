import { db } from './db.js';
import { openPdf } from './pdf.js';

const $ = (id) => document.getElementById(id);
const percent = (b) => Math.round((b.last || 0) / b.pages * 100);
const status = (b) => !b.opened ? 'Yeni' : `%${percent(b)} okundu`;

export class Library {
  constructor({ onOpen, oldPlace, notesOf, onRemove, onSave, isDone, setDone }) {
    Object.assign(this, { onOpen, oldPlace, notesOf, onRemove, onSave, isDone, setDone, books: [], local: new Set(), covers: new Map() });
    $('add').onclick = $('pick').onclick = () => $('file').click();
    $('file').onchange = (e) => { this.add([...e.target.files]); e.target.value = ''; };
    $('resume').onclick = () => this.current && onOpen(this.current);
    this.bindDialog();
    new ResizeObserver(() => { if (this.ready && this.columns() !== this.cols) this.render(); }).observe($('shelves'));
  }

  async load() {
    try {
      this.books = await db.books(); this.local = new Set(await db.fileIds());
      for (const b of this.books) this.setCover(b.id, await db.cover(b.id));
    } catch (e) {
      console.error(e);
      this.say(e?.name === 'BlockedError' ? 'Ceviz başka bir sekmede de açık. O sekmeyi kapatıp bu sayfayı yenile.' : 'Kitaplık açılamadı. Gizli pencere kullanıyorsan normal pencerede dene.');
    }
    this.ready = true; this.render();
  }

  setCover(id, blob) {
    URL.revokeObjectURL(this.covers.get(id));
    if (blob) this.covers.set(id, URL.createObjectURL(blob)); else this.covers.delete(id);
  }

  say(text) { $('error').textContent = text; }

  // --- Yükleme --------------------------------------------------------------
  async add(files) {
    if (!files.length || this.adding) return;
    this.adding = true; this.say('');
    navigator.storage?.persist?.().catch(() => {}); // tarayıcı yer açmak için kitapları silmesin
    const notes = [];
    for (const [i, file] of files.entries()) {
      busy(files.length > 1 ? `Ekleniyor: ${i + 1} / ${files.length}` : 'Kitap ekleniyor…');
      let doc;
      try {
        doc = await openPdf(file);
        const id = doc.fingerprints[0];
        const same = this.books.find((b) => b.id === id);
        if (same && !this.local.has(id)) { // başka cihazdan gelen kitabın dosyası elle eklendi
          await db.saveFile(id, new Blob([await file.arrayBuffer()], { type: 'application/pdf' }));
          this.local.add(id); notes.push(`“${same.title}” artık bu cihazda da var.`); continue;
        }
        if (same) { notes.push(`“${same.title}” zaten kitaplığında.`); continue; }
        const cover = await drawCover(doc, 1), page = Math.min(this.oldPlace(id) ?? 1, doc.numPages);
        const book = {
          id, title: file.name.replace(/\.pdf$/i, '').replace(/_/g, ' ').normalize('NFC').trim() || 'Adsız kitap',
          pages: doc.numPages, page, last: page > 1 ? page : 0, coverPage: 1, size: file.size,
          added: Date.now(), opened: page > 1 ? Date.now() : 0,
        };
        book.coverAt = book.coverMine = book.added;
        // Dosyanın kendisi yerine kopyası saklanır; asıl PDF taşınsa da kitap açılır.
        await db.add(book, cover, new Blob([await file.arrayBuffer()], { type: 'application/pdf' }));
        this.books.push(book); this.local.add(id); this.setCover(id, cover); this.onSave(book);
      } catch (e) {
        console.error(e); notes.push(`“${file.name}”: ${explain(e)}`);
      } finally { doc?.destroy(); }
    }
    this.adding = false; busy(''); this.say(notes.join(' ')); this.render();
  }

  save(book, cover) {
    if (cover) book.coverAt = book.coverMine = Date.now();
    return db.save(book, cover).then(() => this.onSave(book)).catch((e) => { console.error(e); this.say('Değişiklik kaydedilemedi. Cihazında yer kalmamış olabilir.'); });
  }

  async forget(b) {
    await db.remove(b.id, this.notesOf(b.id).map((n) => n.id));
    this.books = this.books.filter((x) => x !== b); this.local.delete(b.id); this.setCover(b.id, null);
  }
  status(b) { return this.local.has(b.id) ? (this.isDone(b.id) ? 'Bitti' : status(b)) : b.file ? 'İndirmek için dokun' : 'Dosyası bu cihazda yok'; }

  // --- Raflar ---------------------------------------------------------------
  columns() { return Math.max(3, Math.min(7, Math.floor($('shelves').clientWidth / 165))); }

  render() {
    if (!this.ready) return;
    const books = [...this.books].sort((a, b) => Math.max(b.opened, b.added) - Math.max(a.opened, a.added));
    const now = books.filter((b) => b.opened && b.last < b.pages).sort((a, b) => b.opened - a.opened)[0];
    this.current = now;
    $('empty').hidden = books.length > 0; $('add').hidden = !books.length;
    $('now').hidden = !now;
    if (now) {
      $('nowCover').src = this.covers.get(now.id) ?? '';
      $('nowTitle').textContent = now.title;
      $('nowPage').textContent = `Kaldığın yer: sayfa ${now.page} / ${now.pages}`;
      $('nowBar').style.width = percent(now) + '%';
    }
    const n = this.cols = this.columns(), rows = Math.max(2, Math.ceil(books.length / n));
    $('shelves').style.setProperty('--n', n);
    $('shelves').replaceChildren(...Array.from({ length: rows }, (_, r) => this.shelf(books.slice(r * n, r * n + n))));
  }

  shelf(books) {
    const row = el('div', 'row'), top = el('div', 'stand'), wood = el('div', 'plank'), under = el('div', 'names');
    for (const b of books) {
      const open = el('button', 'book'), img = el('img');
      img.src = this.covers.get(b.id) ?? ''; img.alt = '';
      open.setAttribute('aria-label', `${b.title}, ${this.status(b)}, aç`);
      open.append(img); open.onclick = () => this.onOpen(b); top.append(open);
      const name = el('div', 'name'), text = el('div'), title = el('div', 'bookTitle'), more = el('button', 'icon');
      title.textContent = title.title = b.title;
      const state = el('div', 'state'); state.textContent = this.status(b); open.classList.toggle('away', !this.local.has(b.id));
      text.append(title, state);
      more.setAttribute('aria-label', `${b.title} seçenekleri`); more.append($('dots').content.cloneNode(true));
      more.onclick = () => this.edit(b);
      name.append(text, more); under.append(name);
    }
    row.append(top, wood, under);
    return row;
  }

  // --- Kitap seçenekleri ----------------------------------------------------
  edit(book) {
    this.editing = book; this.newCover = null;
    $('bookName').value = book.title;
    $('coverPage').value = book.coverPage; $('coverPage').max = book.pages;
    $('preview').src = this.covers.get(book.id) ?? '';
    $('editNote').textContent = ''; $('bookDone').checked = this.isDone(book.id);
    $('sure').hidden = true; $('remove').hidden = false;
    $('edit').showModal();
  }

  bindDialog() {
    let turn = 0;
    $('coverPage').onchange = async () => {
      const book = this.editing, mine = ++turn;
      const p = Math.min(book.pages, Math.max(1, Math.round(+$('coverPage').value) || 1));
      $('coverPage').value = p; $('saveBook').disabled = true;
      let doc;
      try {
        doc = await openPdf(await db.file(book.id));
        const blob = await drawCover(doc, p);
        if (mine !== turn || this.editing !== book) return;
        this.newCover = { page: p, blob };
        URL.revokeObjectURL(this.previewUrl);
        $('preview').src = this.previewUrl = URL.createObjectURL(blob);
      } catch (e) { console.error(e); if (mine === turn) $('editNote').textContent = 'Kapak hazırlanamadı.'; }
      finally { doc?.destroy(); if (mine === turn) $('saveBook').disabled = false; }
    };
    $('editForm').onsubmit = (e) => {
      e.preventDefault();
      const b = this.editing;
      b.title = $('bookName').value.trim() || b.title;
      if (this.newCover) { b.coverPage = this.newCover.page; this.setCover(b.id, this.newCover.blob); }
      this.save(b, this.newCover?.blob);
      if ($('bookDone').checked !== this.isDone(b.id)) this.setDone(b, $('bookDone').checked);
      $('edit').close(); this.render();
    };
    $('cancelEdit').onclick = () => $('edit').close();
    $('edit').onclose = () => { this.editing = null; turn++; $('saveBook').disabled = false; };
    $('remove').onclick = () => { $('remove').hidden = true; $('sure').hidden = false; $('keep').focus(); };
    $('keep').onclick = () => { $('sure').hidden = true; $('remove').hidden = false; };
    $('reallyRemove').onclick = async () => {
      const b = this.editing;
      try {
        const notes = this.notesOf(b.id);
        await this.forget(b); this.onRemove(b.id, notes);
        $('edit').close(); this.render();
      } catch (e) { console.error(e); $('editNote').textContent = 'Kitap silinemedi. Yeniden dene.'; }
    };
  }
}

export function busy(text) { $('loading').hidden = !text; $('loading').textContent = text; }

export const explain = (e) => ({
  PasswordException: 'PDF şifreli. Şifresiz bir kopyasını dene.',
  InvalidPDFException: 'Açılamadı. PDF bozuk olabilir.',
  CloudError: e.message,
  LibraryError: 'Okuyucu yüklenemedi. İnternet bağlantını kontrol et.',
  QuotaExceededError: 'Cihazında yeterli yer yok.',
}[e?.name ?? ''] ?? 'Açılamadı. Yeniden dene.');

const el = (tag, cls = '') => Object.assign(document.createElement(tag), { className: cls });

async function drawCover(doc, p) {
  const page = await doc.getPage(p), base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(400 / base.width, 640 / base.height) });
  const c = el('canvas'); c.width = Math.round(viewport.width); c.height = Math.round(viewport.height);
  // 'print' çizimi sekme arka plandayken de sürer.
  await page.render({ canvasContext: c.getContext('2d'), viewport, intent: 'print' }).promise;
  return new Promise((ok, no) => c.toBlob((b) => b ? ok(b) : no(new Error('Kapak oluşturulamadı')), 'image/jpeg', .88));
}
