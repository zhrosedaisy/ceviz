import { openPdf } from './pdf.js';
import { Reader } from './reader.js';
import { db } from './db.js';
import { Library, busy, explain } from './library.js';
import { Notes } from './notes.js';
import { Stats } from './stats.js';
import { Sync } from './sync.js';
import { Finder } from './find.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('ceviz.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ceviz.' + k, JSON.stringify(v)); } catch { /* özel pencerede kayıt kapalı olabilir */ } },
};
let doc, book, opening = false;
let returnTo = null; // nota ya da ayraca gidince asıl kaldığın sayfa burada bekler

const reader = new Reader($('stage'), {
  onPage({ first, last, count }) {
    const text = first === last ? `Sayfa ${first} / ${count}` : `Sayfa ${first}–${last} / ${count}`;
    $('pageText').textContent = text;
    $('percent').textContent = `%${Math.round(last / count * 100)}`;
    $('stage').setAttribute('aria-label', text);
    $('seek').max = count; $('seek').value = first;
    $('prev').disabled = first === 1; $('next').disabled = last === count;
    if (!book) return;
    if (returnTo >= first && returnTo <= last) returnTo = null;
    showReturn();
    // Yalnızca sayfa gerçekten değişince yazılır; yoksa eski bir cihaz yeni yerini ezebilir.
    if (!returnTo && (book.page !== first || last > book.last)) { book.page = first; book.last = last; library.save(book); }
    notes.onPages(first === last ? [first] : [first, last]);
    finder.onPages(first === last ? [first] : [first, last]);
    stats.onPages(first, last, returnTo ? 0 : count);
  },
  onTap() { $('panel').hidden ? $('reader').classList.toggle('quiet') : showPanel(false); },
  onZoom(z) { $('reader').classList.toggle('zoomed', z > 1); $('zoomOut').disabled = z <= 1; $('zoomIn').disabled = z >= 5; },
});

const library = new Library({
  onOpen: (b) => openBook(b),
  oldPlace: (id) => store.get('yer.' + id, null),
  notesOf: (id) => notes.of(id),
  onSave: (b) => sync.book(b),
  isDone: (id) => sync.isDone(id), setDone: (b, on) => sync.setDone(b, on),
  onRemove: (id, gone) => { sync.dropBook(id, gone); notes.all = notes.all.filter((n) => n.book !== id); store.set('taslak.' + id, ''); },
});
const notes = new Notes({ onSave: (n) => sync.note(n), onDrop: (n) => sync.dropNote(n), store, toast, visit, saveBook: (b) => library.save(b), setMarks: (m) => reader.setMarks(m) });
const stats = new Stats({ store, toast, isReading: () => !!book, onDay: (d) => sync.day(d), onGoal: (g) => sync.touch('setting', 'hedef', g), nuts: () => sync.nuts(), onFinish });
const finder = new Finder({ visit });
const sync = new Sync({
  store, library, notes, stats, onState: showSync,
  onRemoved(b) { if (b === book) { closeBook(); toast('Bu kitap diğer cihazında silinmiş.'); } notes.all = notes.all.filter((n) => n.book !== b.id); },
  onRemote(moved) {
    if (book) {
      notes.refresh();
      if (moved.includes(book) && !reader.sides(reader.pos).includes(book.page)) {
        if (returnTo) { returnTo = book.page; showReturn(); }
        else { const { page } = book; toast(`Diğer cihazında ${page}. sayfada kalmışsın.`, 'O sayfaya git', () => reader.goTo(page)); }
      }
    } else { library.render(); setView(view); }
  },
});

function onFinish() {
  if (sync.isDone(book.id)) return;
  sync.setDone(book, true); toast(`“${book.title}” bitti. Ağacına bir ceviz eklendi.`);
}

// Kaldığın yeri değiştirmeden başka bir sayfaya bakmak için
function visit(page) {
  const shown = reader.sides(reader.pos).filter(Boolean);
  if (!shown.includes(page)) returnTo ??= book.page;
  reader.goTo(page);
  if (!wide.matches) { showNotes(false); showFind(false); }
}
function showReturn() {
  $('return').hidden = !returnTo;
  if (returnTo) $('goBack').textContent = `Kaldığın yere dön (sayfa ${returnTo})`;
}

let toastTimer;
function toast(text, action, run) {
  $('toastText').textContent = text;
  $('toastAct').hidden = !action; $('toastAct').textContent = action ?? '';
  $('toastAct').onclick = () => { $('toast').hidden = true; run(); };
  $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 7000);
}

async function openBook(b, page) {
  if (opening) return;
  opening = true; library.say(''); busy('Kitap açılıyor…');
  try {
    if (sync.on && navigator.onLine) await Promise.race([sync.pull().catch(() => {}), new Promise((ok) => setTimeout(ok, 2500))]); // en son nerede kaldın?
    if (!library.books.includes(b)) throw Object.assign(new Error('Bu kitap diğer cihazında silinmiş.'), { name: 'CloudError' });
    if (!library.local.has(b.id)) await bring(b);
    busy('Kitap açılıyor…');
    const file = await db.file(b.id);
    if (!file) throw new Error('Kitabın dosyası bulunamadı');
    doc = await openPdf(file);
    $('title').textContent = b.title;
    show(true);
    reader.setMarks(b.marks ?? []);
    await reader.open(doc, page ?? b.page, b.crop);
    b.crop = reader.crop ?? false; b.opened = Date.now();
    const shown = reader.sides(reader.pos).filter(Boolean);
    returnTo = page && !shown.includes(b.page) ? b.page : null;
    if (!returnTo && b.last < b.page) b.last = shown.at(-1);
    book = b;
    stats.start(); stats.onPages(shown[0], shown.at(-1));
    notes.shown = shown; notes.open(b); finder.open(doc); finder.shown = shown; showReturn();
    await library.save(b);
    keepOpen(b.id);
  } catch (e) {
    console.error(e); closeBook(); library.say(`“${b.title}”: ${explain(e)}`);
  } finally { opening = false; busy(''); }
}

// Dosyası başka cihazda olan kitabı indirir.
async function bring(b) {
  const stop = (text) => { throw Object.assign(new Error(text), { name: 'CloudError' }); };
  if (!b.file) stop('Dosyası bu cihazda yok. PDF\'ini artı düğmesiyle ekleyebilirsin.');
  if (!sync.on) stop('İndirmek için önce giriş yap.');
  if (!navigator.onLine) stop('Bu cihaza henüz inmemiş. İnternet gelince yeniden dene.');
  navigator.storage?.persist?.().catch(() => {}); // telefon yer açmak için kitapları silmesin
  busy(`İndiriliyor: ${b.title}`);
  await sync.fetchBook(b, (part) => busy(`İndiriliyor: ${b.title} %${Math.round(part * 100)}`));
}

function closeBook() {
  if (document.fullscreenElement) document.exitFullscreen();
  stats.tick(); book = null; returnTo = null; notes.close(); finder.close(); reader.close(); doc?.destroy(); doc = null;
  keepOpen(''); show(false); library.render(); setView(view);
}

// Sayfa yenilenirse okunan kitap yeniden açılır.
function keepOpen(id) { try { sessionStorage.setItem('ceviz.acik', id); } catch { /* önemli değil */ } }

function show(reading) {
  $('home').hidden = reading; $('reader').hidden = !reading;
  $('reader').classList.remove('quiet'); showPanel(false); showNotes(false); showFind(false);
}
const wide = matchMedia('(min-width:900px)');
function showNotes(on) {
  if (on) showFind(false);
  $('notes').hidden = !on; $('reader').classList.toggle('noted', on || !$('find').hidden);
  $('noteOpen').setAttribute('aria-expanded', on);
  if (on) { showPanel(false); if (wide.matches) $('noteText').focus(); document.querySelector('#noteList .here')?.scrollIntoView({ block: 'nearest' }); }
}

function showFind(on) {
  if (on) showNotes(false);
  $('find').hidden = !on; $('reader').classList.toggle('noted', on || !$('notes').hidden);
  $('findOpen').setAttribute('aria-expanded', on);
  if (on) { showPanel(false); if (wide.matches) $('query').focus(); finder.start(); }
}

// --- Ana ekranın sekmeleri ---
let view = 'books';
function setView(v) {
  view = v; $('home').dataset.view = v;
  $('homeTitle').textContent = { books: 'Kitaplığım', notes: 'Notlarım', stats: 'Okuma günlüğüm' }[v];
  document.querySelectorAll('[data-go]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.go === v));
  if (v === 'notes') notes.renderAll(library.books, library.covers, openBook);
  if (v === 'stats') stats.render(library.books);
}
document.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => { setView(b.dataset.go); $('home').scrollTop = 0; }; });
function showPanel(on) { $('panel').hidden = !on; $('look').setAttribute('aria-expanded', on); }

$('back').onclick = () => { if (!opening) closeBook(); };
$('noteOpen').onclick = () => showNotes($('notes').hidden);
$('noteClose').onclick = () => { showNotes(false); $('noteOpen').focus(); };
$('findOpen').onclick = () => showFind($('find').hidden);
$('findClose').onclick = () => { showFind(false); $('findOpen').focus(); };
$('goBack').onclick = () => reader.goTo(returnTo);
$('stayHere').onclick = () => { returnTo = null; reader.goTo(reader.page); };
$('prev').onclick = () => reader.go(-1);
$('next').onclick = () => reader.go(1);
$('zoomIn').onclick = () => reader.setZoom(reader.z * 1.35);
$('zoomOut').onclick = () => reader.setZoom(reader.z / 1.35);
$('look').onclick = () => showPanel($('panel').hidden);
$('seek').oninput = (e) => { $('pageText').textContent = `Sayfa ${e.target.value} / ${e.target.max}`; };
$('seek').onchange = (e) => reader.goTo(+e.target.value);
$('full').hidden = !document.fullscreenEnabled;
$('full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});

const tones = document.querySelectorAll('[name=tone]');
const tone = store.get('renk', 'orijinal');
tones.forEach((r) => { r.checked = r.value === tone; r.onchange = () => { reader.setTone(r.value); store.set('renk', r.value); }; });
reader.setTone(tone);
$('crop').checked = store.get('kirpma', true); reader.setCropping($('crop').checked);
$('crop').onchange = (e) => { reader.setCropping(e.target.checked); store.set('kirpma', e.target.checked); };
const dim = (v) => { $('dim').style.opacity = 1 - v / 100; };
$('bright').value = store.get('parlaklik', 100); dim($('bright').value);
$('bright').oninput = (e) => { dim(e.target.value); store.set('parlaklik', +e.target.value); };

addEventListener('keydown', (e) => {
  if (!$('reader').hidden && (e.metaKey || e.ctrlKey) && e.key === 'f') { e.preventDefault(); showFind(true); return $('query').select(); }
  if ($('reader').hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape') return $('panel').hidden ? (showNotes(false), showFind(false)) : showPanel(false);
  if (e.target.matches('input, textarea') || (e.key === ' ' && e.target.matches('button'))) return;
  const act = { ArrowRight: () => reader.go(1), PageDown: () => reader.go(1), ' ': () => reader.go(e.shiftKey ? -1 : 1), ArrowLeft: () => reader.go(-1), PageUp: () => reader.go(-1), Home: () => reader.goTo(1), End: () => reader.goTo(Infinity), '+': () => reader.setZoom(reader.z * 1.35), '-': () => reader.setZoom(reader.z / 1.35) }[e.key];
  if (act) { e.preventDefault(); act(); }
});
addEventListener('dragover', (e) => { e.preventDefault(); $('home').classList.add('drop'); });
addEventListener('dragleave', () => $('home').classList.remove('drop'));
addEventListener('drop', (e) => { e.preventDefault(); $('home').classList.remove('drop'); if ($('reader').hidden && !$('edit').open) library.add([...e.dataTransfer.files]); });

// --- Bulut penceresi ---
function showSync() {
  const { state, message, on } = sync, last = store.get('sonEsitleme', null);
  const words = { off: 'Eşitleme kapalı', idle: 'Her şey eşit', busy: message, offline: 'İnternet yok. Değişikliklerin bağlantı gelince gönderilecek.', error: message };
  $('cloudOpen').dataset.state = on ? state : 'off';
  $('cloudOpen').setAttribute('aria-label', `Eşitleme: ${words[on ? state : 'off']}`);
  $('cloudForm').hidden = on; $('account').hidden = !on;
  if (!on) { if (state === 'error') $('cloudNote').textContent = message; return; }
  $('accountMail').textContent = sync.cloud.session.email;
  $('syncText').textContent = words[state];
  $('syncTime').textContent = last ? `Son eşitleme: ${new Date(last).toLocaleString('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}` : '';
  const away = library.books.filter((b) => b.file && !library.local.has(b.id)).length, big = library.books.filter((b) => b.tooBig && !b.file);
  $('getAll').hidden = !away; $('getAll').textContent = `${away} kitabı bu cihaza indir`;
  $('bigText').hidden = !big.length;
  $('bigText').textContent = `50 MB'tan büyük olduğu için yüklenemeyenler: ${big.map((b) => b.title).join(', ')}. Diğer cihazına PDF'ini elle ekleyebilirsin; notların yine eşitlenir.`;
}
$('cloudOpen').onclick = () => {
  const p = sync.cloud.place;
  $('cloudUrl').value = p?.url ?? ''; $('cloudKey').value = p?.key ?? ''; $('cloudNote').textContent = '';
  $('cloudPlace').open = !p; showSync(); $('cloud').showModal();
};
$('cloudClose').onclick = () => $('cloud').close();
$('cloudForm').onsubmit = async (e) => {
  e.preventDefault();
  $('cloudNote').textContent = ''; $('signIn').disabled = true;
  try {
    sync.cloud.setPlace($('cloudUrl').value, $('cloudKey').value);
    await sync.signIn($('mail').value.trim(), $('pass').value);
    $('pass').value = '';
  } catch (err) { $('cloudNote').textContent = err.message; }
  $('signIn').disabled = false;
};
$('syncNow').onclick = () => sync.run();
$('signOut').onclick = () => sync.signOut();
$('getAll').onclick = async () => {
  $('cloud').close(); library.say('');
  try { for (const b of library.books.filter((x) => x.file && !library.local.has(x.id))) await bring(b); }
  catch (e) { console.error(e); library.say(explain(e)); }
  busy(''); library.render(); showSync();
};

if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch((e) => console.error(e));

// Telefonda klavye açılınca not paneli üstüne çıkar.
const vv = window.visualViewport;
const lift = () => $('reader').style.setProperty('--kb', Math.max(0, innerHeight - vv.height - vv.offsetTop) + 'px');
vv?.addEventListener('resize', lift); vv?.addEventListener('scroll', lift);

library.load().then(async () => {
  try { await Promise.all([notes.load(), stats.load()]); await sync.load(); library.render(); } catch (e) { console.error(e); }
  setView('books');
  let id = null;
  try { id = sessionStorage.getItem('ceviz.acik'); } catch { /* önemli değil */ }
  const b = library.books.find((x) => x.id === id);
  if (b) openBook(b);
});
