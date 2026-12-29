import { db } from './db.js';
import { drawTree, stage } from './tree.js';

const $ = (id) => document.getElementById(id);
const IDLE = 5 * 60e3;   // bu kadar süre hiçbir şeye dokunulmazsa sayaç durur
const DWELL = 5e3;       // hızlıca geçilen sayfa okunmuş sayılmaz
const NAMES = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];
const LONG = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export class Stats {
  constructor({ store, toast, isReading, onDay, onGoal, nuts, onFinish }) {
    Object.assign(this, { store, toast, isReading, onDay, onGoal, nuts, onFinish, days: new Map(), touched: 0, seen: null });
    this.device = store.get('cihaz', null) ?? Math.random().toString(36).slice(2, 10); store.set('cihaz', this.device);
    this.goal = { unit: 'dakika', dakika: 20, sayfa: 15, ...store.get('hedef', {}) };
    const touch = () => { this.touched = Date.now(); };
    for (const t of ['pointerdown', 'pointermove', 'keydown', 'wheel']) addEventListener(t, touch, { passive: true, capture: true });
    this.last = Date.now();
    setInterval(() => this.tick(), 5000);
    document.addEventListener('visibilitychange', () => this.tick(document.hidden));
    addEventListener('pagehide', () => this.tick(true));
    document.querySelectorAll('[name=unit]').forEach((r) => {
      r.checked = r.value === this.goal.unit;
      r.onchange = () => { this.goal.unit = r.value; this.saveGoal(); };
    });
    $('less').onclick = () => this.step(-5); $('more').onclick = () => this.step(5);
  }

  // Her cihaz kendi süresini "gün|cihaz" adıyla tutar; günün toplamı hepsinin toplamıdır.
  async load() {
    for (const d of await db.days()) {
      if (!d.day.includes('|')) { // eşitleme gelmeden önceki kayıtlar
        const old = d.day; d.day += '|' + this.device; await db.saveDay(d); await db.dropDay(old);
      }
      this.days.set(d.day, d);
    }
  }
  day(date = new Date()) {
    const day = keyOf(date), sum = { day, seconds: 0, pages: 0 };
    for (const d of this.days.values()) if (d.day.startsWith(day + '|')) { sum.seconds += d.seconds; sum.pages += d.pages; }
    return sum;
  }
  amount(d) { return this.goal.unit === 'dakika' ? Math.floor(d.seconds / 60) : d.pages; }
  get target() { return this.goal[this.goal.unit]; }

  start() { this.touched = this.last = Date.now(); this.seen = null; }

  // Yalnızca kitap ekrandayken ve sen buradayken sayar.
  tick(leaving = false) {
    const now = Date.now(), passed = Math.min(now - this.last, 10e3);
    this.last = now;
    if (this.isReading() && (leaving || !document.hidden) && now - this.touched < IDLE) this.count(passed / 1000, 0);
  }

  onPages(first, last, count) {
    const now = Date.now(), s = this.seen;
    if (s && s.first === first && s.last === last) return;
    if (s && first === s.last + 1 && now - s.time >= DWELL) this.count(0, s.last - s.first + 1);
    // Son sayfaya kaydırarak değil, çevirerek gelince kitap bitmiş sayılır.
    if (s && first === s.last + 1 && last === count) this.onFinish();
    this.seen = { first, last, time: now }; this.touched = now;
  }

  count(seconds, pages) {
    const day = keyOf(new Date()) + '|' + this.device, before = this.amount(this.day());
    const d = this.days.get(day) ?? { day, seconds: 0, pages: 0 };
    d.seconds += seconds; d.pages += pages; d.updated = Date.now();
    this.days.set(d.day, d);
    db.saveDay(d).then(() => this.onDay(d)).catch((e) => console.error(e));
    if (before < this.target && this.amount(this.day()) >= this.target) this.toast(`Bugünkü hedefine ulaştın: ${this.target} ${this.goal.unit}.`);
  }

  setGoal(goal) {
    this.goal = { ...this.goal, ...goal }; this.store.set('hedef', this.goal);
    document.querySelectorAll('[name=unit]').forEach((r) => { r.checked = r.value === this.goal.unit; });
  }
  saveGoal() { this.store.set('hedef', this.goal); this.onGoal({ ...this.goal }); this.render(this.books); }
  step(n) { this.goal[this.goal.unit] = Math.min(600, Math.max(5, this.target + n)); this.saveGoal(); }

  // Art arda okunan günler. Her ay kaçırılan bir gün seriyi bozmaz; bugün henüz okunmadıysa da bozulmaz.
  streak() {
    const read = new Map();
    for (const d of this.days.values()) { const k = d.day.split('|')[0], r = read.get(k) ?? [0, 0]; read.set(k, [r[0] + d.seconds, r[1] + d.pages]); }
    const did = (d) => { const r = read.get(keyOf(d)); return !!r && (r[0] >= 60 || r[1] >= 1); };
    const back = (d) => { d.setDate(d.getDate() - 1); return d; };
    const from = (end) => {
      const d = new Date(end), used = new Set();
      let n = 0, passes = [];
      for (;; back(d)) {
        if (did(d)) { n++; for (const m of passes) used.add(m); passes = []; continue; }
        const m = keyOf(d).slice(0, 7);
        if (used.has(m) || passes.includes(m)) return { n, used };
        passes.push(m); // yalnızca öncesinde okunan bir gün varsa hak kullanılmış olur
      }
    };
    const now = new Date(); now.setHours(12, 0, 0, 0);
    const today = did(now), current = from(today ? now : back(new Date(now)));
    let best = current.n;
    for (const k of read.keys()) { const [y, m, d] = k.split('-').map(Number), day = new Date(y, m - 1, d, 12); if (did(day)) best = Math.max(best, from(day).n); }
    return { today, n: current.n, best, spent: current.used.has(keyOf(now).slice(0, 7)) };
  }

  renderGrowth() {
    const hours = [...this.days.values()].reduce((s, d) => s + d.seconds, 0) / 3600, { name, next, left } = stage(hours), nuts = this.nuts();
    const time = (h) => { const m = Math.ceil(h * 60 - 1e-6), t = [Math.floor(m / 60) && `${Math.floor(m / 60)} saat`, m % 60 && `${m % 60} dakika`].filter(Boolean); return t.join(' ') || '1 dakika'; };
    drawTree($('tree'), hours, nuts);
    $('treeTitle').textContent = `Ceviz ağacın: ${name}`;
    $('treeText').textContent = next ? `${time(left)} daha okursan “${next}” olacak.` : `Toplam ${Math.floor(hours)} saat okudun, ağacın kocaman oldu.`;
    $('nutText').textContent = nuts.length === 1 ? 'İlk cevizini kazandın: bitirdiğin ilk kitap.' : nuts.length ? `${nuts.length} cevizin var, her biri bitirdiğin bir kitap.` : 'Bitirdiğin her kitap ona bir ceviz verecek.';
    $('tree').setAttribute('aria-label', `${name}, ${nuts.length} ceviz`);
    const { today, n, best, spent } = this.streak();
    $('streakTitle').textContent = !n ? 'Okuma serin bugün başlayabilir' : today ? (n === 1 ? 'Serin başladı: 1 gün' : `${n} gündür okuyorsun`) : `${n} günlük serin var`;
    $('streakText').textContent = [!today && (n ? 'Bugün de okursan devam eder.' : 'Bir dakika ya da bir sayfa yeterli.'), n > 0 && (spent ? 'Bu ayki kaçırma hakkını kullandın.' : 'Bu ay bir gün kaçırsan da bozulmaz.'), best > n && `En uzun serin ${best} gün.`].filter(Boolean).join(' ');
  }

  render(books = []) {
    this.books = books; this.renderGrowth();
    const { unit } = this.goal, target = this.target, today = this.amount(this.day()), left = target - today;
    $('todayValue').textContent = today; $('todayTarget').textContent = `/ ${target} ${unit}`;
    $('todayBar').style.width = Math.min(100, today / target * 100) + '%';
    $('todayText').textContent = left <= 0 ? 'Bugünkü hedefine ulaştın.' : this.day().seconds >= 1 ? `Hedefine ${left} ${unit} kaldı.` : 'Bugün henüz başlamadın.';
    $('goalValue').textContent = `${target} ${unit}`;
    $('less').disabled = target <= 5; $('more').disabled = target >= 600;

    const now = new Date(), monday = (now.getDay() + 6) % 7;
    const week = NAMES.map((_, i) => this.day(new Date(now.getFullYear(), now.getMonth(), now.getDate() - monday + i)));
    const values = week.map((d) => this.amount(d)), top = Math.max(target, ...values);
    const minutes = Math.floor(week.reduce((s, d) => s + d.seconds, 0) / 60), pages = week.reduce((s, d) => s + d.pages, 0);
    $('weekTitle').textContent = `Bu hafta ${minutes} dakika, ${pages} sayfa okudun`;
    $('goalLine').style.bottom = target / top * 100 + '%';
    $('goalLine').firstElementChild.textContent = `Hedef ${target}`;
    $('bars').replaceChildren(...values.map((v, i) => {
      const col = document.createElement('div'), n = document.createElement('span'), bar = document.createElement('i');
      col.title = `${LONG[i]}: ${v} ${unit}`; n.textContent = v || ''; bar.style.height = v / top * 100 + '%';
      col.append(n, bar); return col;
    }));
    $('dayNames').replaceChildren(...NAMES.map((n, i) => {
      const s = document.createElement('span'); s.textContent = n; if (i === monday) s.className = 'today'; return s;
    }));
    $('chart').setAttribute('aria-label', `Bu hafta gün gün ${unit}: ` + values.map((v, i) => `${LONG[i]} ${v}`).join(', '));

    const done = this.nuts();
    $('doneTitle').textContent = done.length ? `${done.length} kitap bitirdin` : 'Bitirdiğin kitaplar';
    $('doneText').textContent = done.length ? done.join(', ') : 'Bir kitabın son sayfasını çevirince burada görünecek.';
  }
}
