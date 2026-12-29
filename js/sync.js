import { db } from './db.js';
import { Cloud, CloudError } from './cloud.js';

// Her değişiklik önce cihaza yazılır, sonra burada "gönderilecek" diye işaretlenir.
// Aynı kayıt iki cihazda değişirse en son değiştirilen kazanır.
// item: { key, kind, id, data, updated, deleted, dirty }
const MAX_FILE = 50 * 1024 * 1024; // Supabase ücretsiz planında dosya başına sınır
const WAIT = { day: 60e3, place: 8e3 };
const stable = (v) => JSON.stringify(v, (_, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);
const META = ['title', 'pages', 'coverPage', 'size', 'added', 'file', 'coverAt', 'coverUp'];

export class Sync {
  constructor({ store, library, notes, stats, onRemote, onRemoved, onState }) {
    Object.assign(this, { store, library, notes, stats, onRemote, onRemoved, onState, items: new Map(), state: 'off', message: '' });
    this.cloud = new Cloud(store);
    addEventListener('online', () => this.run()); addEventListener('offline', () => this.set('offline'));
    document.addEventListener('visibilitychange', () => this.run());
    setInterval(() => { if (!document.hidden) this.run(); }, 90e3);
  }

  get on() { return !!(this.cloud.place && this.cloud.session); }
  set(state, message = '') { this.state = state; this.message = message; this.onState(); }

  async load() {
    for (const i of await db.items()) this.items.set(i.key, i);
    for (const b of this.library.books) {
      if (!b.coverAt) { b.coverAt = b.coverMine = b.added; await db.save(b); }
      this.book(b);
    }
    for (const n of this.notes.all) this.note(n);
    for (const d of this.stats.days.values()) this.day(d);
    if (this.store.get('hedef', null)) this.touch('setting', 'hedef', this.stats.goal, false, 1);
    this.set(this.on ? 'idle' : 'off'); this.run();
  }

  // --- Cihazdaki değişiklikler ------------------------------------------------
  // seed: kayıt ilk kez görülüyorsa kullanılacak gerçek zamanı
  touch(kind, id, data, deleted = false, seed) {
    const key = `${kind}|${id}`, old = this.items.get(key);
    if (old && !!old.deleted === deleted && stable(old.data) === stable(data)) return;
    const item = { key, kind, id, data, deleted, dirty: true, updated: old ? Math.max(Date.now(), old.updated + 1) : seed ?? Date.now() };
    this.items.set(key, item);
    db.saveItems([item]).catch((e) => console.error(e));
    this.later(WAIT[kind] ?? 2e3);
  }
  book(b) {
    this.touch('book', b.id, Object.fromEntries(META.map((k) => [k, b[k] ?? null])), false, b.added);
    const p = this.items.get('place|' + b.id);
    if (!p || p.deleted || p.data.page !== b.page || p.data.last !== b.last) this.touch('place', b.id, { page: b.page, last: b.last, opened: b.opened }, false, b.opened || 0);
    this.touch('marks', b.id, { marks: b.marks ?? [] }, false, b.marks?.length ? Date.now() : 0);
  }
  note(n) { this.touch('note', n.id, { book: n.book, page: n.page, text: n.text, created: n.created }, false, n.updated); }
  dropNote(n) { this.touch('note', n.id, {}, true); }
  day(d) { this.touch('day', d.day, { seconds: Math.round(d.seconds), pages: d.pages }, false, d.updated ?? 1); }
  // Biten kitaplar ("nut"): kitap sonradan silinse de ağaçtaki cevizi durur.
  isDone(id) { const i = this.items.get('nut|' + id); return !!i && !i.deleted; }
  setDone(b, on) { this.touch('nut', b.id, { title: b.title }, !on); }
  nuts() { return [...this.items.values()].filter((i) => i.kind === 'nut' && !i.deleted).sort((a, b) => a.updated - b.updated).map((i) => i.data.title); }
  dropBook(id, notes) {
    this.touch('book', id, { files: true }, true);
    this.touch('place', id, {}, true); this.touch('marks', id, {}, true);
    for (const n of notes) this.dropNote(n);
  }

  later(ms) {
    if (!this.on) return;
    const at = Date.now() + ms;
    if (this.timer && this.timerAt <= at) return;
    clearTimeout(this.timer); this.timerAt = at;
    this.timer = setTimeout(() => { this.timer = null; this.run(); }, ms);
  }

  // --- Hesap ----------------------------------------------------------------
  async signIn(email, password) {
    await this.cloud.signIn(email, password);
    const account = this.cloud.place.url + '|' + this.cloud.session.uid;
    if (this.store.get('hesap', null) !== account) { // yeni hesap: her şey baştan karşılaştırılır
      this.store.set('hesap', account); this.store.set('esitlik', null);
      for (const i of this.items.values()) i.dirty = true;
      await db.saveItems([...this.items.values()]);
    }
    this.set('idle'); this.run();
  }
  async signOut() { await this.cloud.signOut(); this.set('off'); }

  // --- Eşitleme ---------------------------------------------------------------
  run() {
    if (!this.on) return Promise.resolve();
    if (!navigator.onLine) { this.set('offline'); return Promise.resolve(); }
    if (this.running) { this.again = true; return this.running; }
    const work = () => this.once();
    this.running = (navigator.locks ? navigator.locks.request('ceviz-esitleme', work) : work())
      .catch((e) => {
        if (!(e instanceof CloudError)) console.error(e);
        this.set(!navigator.onLine ? 'offline' : 'error', e instanceof CloudError ? e.message : 'Eşitleme yarıda kaldı, birazdan yeniden denenecek.');
      })
      .finally(() => { this.running = null; if (this.again) { this.again = false; this.later(1e3); } });
    return this.running;
  }

  async once() {
    this.set('busy', 'Eşitleniyor…');
    await this.pull(); await this.push(); await this.files(); await this.push();
    this.store.set('sonEsitleme', Date.now());
    this.set('idle');
  }

  async push() {
    const dirty = [...this.items.values()].filter((i) => i.dirty);
    for (let n = 0; n < dirty.length; n += 200) {
      const part = dirty.slice(n, n + 200), gone = part.filter((i) => i.kind === 'book' && i.deleted && i.data.files);
      if (gone.length) await this.cloud.drop(gone.flatMap((i) => [i.id + '.pdf', i.id + '.jpg']));
      await this.cloud.put(part);
      const sent = part.map((i) => ({ item: i, now: this.items.get(i.key) })).filter(({ item, now }) => item === now).map(({ now }) => { now.dirty = false; return now; });
      await db.saveItems(sent);
    }
  }

  async pull() {
    const rows = await this.cloud.changes(this.store.get('esitlik', null));
    const fresh = rows.filter((r) => r.updated > (this.items.get(`${r.kind}|${r.id}`)?.updated ?? -1));
    if (fresh.length) await this.apply(fresh);
    // Aynı anda yazılan bir kayıt kaçmasın diye bir dakika geriden devam edilir.
    if (rows.length) this.store.set('esitlik', new Date(Date.parse(rows.at(-1).changed) - 60e3).toISOString());
  }

  async apply(rows) {
    const items = rows.map(({ kind, id, data, updated, deleted }) => ({ key: `${kind}|${id}`, kind, id, data, updated, deleted, dirty: false }));
    for (const i of items) this.items.set(i.key, i);
    const books = new Set(items.filter((i) => ['book', 'place', 'marks'].includes(i.kind)).map((i) => i.id));
    const live = (kind, id) => { const i = this.items.get(`${kind}|${id}`); return i && !i.deleted ? i.data : null; };
    const moved = [];
    for (const id of books) {
      const meta = live('book', id);
      let b = this.library.books.find((x) => x.id === id);
      if (!meta) { if (b && this.items.get('book|' + id)?.deleted) { this.onRemoved(b); await this.library.forget(b); } continue; }
      if (!b) { b = { id, page: 1, last: 0, opened: 0, marks: [] }; this.library.books.push(b); }
      for (const k of META) b[k] = meta[k];
      const place = live('place', id), marks = live('marks', id);
      if (place) {
        if (place.page !== b.page) moved.push(b);
        b.page = place.page; b.last = place.last; b.opened = Math.max(b.opened, place.opened ?? 0);
      }
      if (marks) b.marks = marks.marks;
      await db.save(b);
    }
    for (const i of items) {
      if (i.kind === 'note') {
        this.notes.all = this.notes.all.filter((n) => n.id !== i.id);
        if (i.deleted) await db.dropNote(i.id);
        else { const n = { id: i.id, ...i.data, updated: i.updated }; this.notes.all.push(n); await db.saveNote(n); }
      } else if (i.kind === 'day' && !i.deleted) {
        const d = { day: i.id, ...i.data, updated: i.updated }; this.stats.days.set(d.day, d); await db.saveDay(d);
      } else if (i.kind === 'setting' && i.id === 'hedef') this.stats.setGoal(i.data);
    }
    await db.saveItems(items); // en son: yarıda kalırsa sonraki eşitlemede yeniden uygulanır
    this.onRemote(moved);
  }

  async files() {
    for (const b of [...this.library.books]) {
      if (b.coverUp && b.coverUp === b.coverAt && b.coverMine !== b.coverAt) {
        const blob = await this.cloud.download(b.id + '.jpg'); // kapak küçük olduğu için hep iner
        b.coverMine = b.coverAt; await db.save(b, blob); this.library.setCover(b.id, blob); this.onRemote([]);
      } else if (b.coverUp !== b.coverAt && b.coverMine === b.coverAt) {
        const at = b.coverAt, blob = await db.cover(b.id);
        if (blob) { await this.cloud.upload(b.id + '.jpg', blob); await this.mark(b, () => { b.coverUp = at; }); }
      }
    }
    for (const b of [...this.library.books]) {
      if (b.file || b.tooBig || !this.library.local.has(b.id)) continue;
      const file = await db.file(b.id);
      if (!file) continue;
      this.set('busy', `Buluta yükleniyor: ${b.title}`);
      try {
        if (file.size > MAX_FILE) throw new CloudError('', 413);
        await this.cloud.upload(b.id + '.pdf', file); await this.mark(b, () => { b.file = true; });
      } catch (e) {
        if (e.status !== 413) throw e;
        b.tooBig = true; await db.save(b);
      }
    }
  }
  // Yükleme sürerken silinen kitap geri gelmesin.
  async mark(b, change) { if (this.library.books.includes(b)) { change(); await db.save(b); this.book(b); } else this.touch('book', b.id, { files: true, at: Date.now() }, true); }

  async fetchBook(b, onPart) {
    const blob = await this.cloud.download(b.id + '.pdf', onPart);
    await db.saveFile(b.id, new Blob([blob], { type: 'application/pdf' }));
    this.library.local.add(b.id);
  }
}
