import { fold } from './fold.js';
import { contentBox, cropFor, findCrop } from './crop.js';

const PAPER = { orijinal: '#ffffff', krem: '#f6e8cc', gece: '#1e1914' };
const MAX_PIXELS = 12e6;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const calm = matchMedia('(prefers-reduced-motion: reduce)');

export class Reader {
  constructor(canvas, { onPage, onTap, onZoom }) {
    Object.assign(this, { canvas, onPage, onTap, onZoom });
    this.ctx = canvas.getContext('2d');
    this.cache = new Map();
    this.tone = 'orijinal'; this.cropping = true;
    this.pos = 0; this.z = 1; this.px = 0; this.py = 0;
    this.pointers = new Map();
    this.bind();
    new ResizeObserver(() => this.layout()).observe(canvas);
  }

  async open(doc, page = 1, crop) {
    this.close();
    const v = (await doc.getPage(Math.min(2, doc.numPages))).getViewport({ scale: 1 });
    this.doc = doc; this.count = doc.numPages; this.pageRatio = v.width / v.height;
    this.crop = crop === undefined ? await findCrop(doc) : crop;
    if (this.doc !== doc) return;
    this.shape();
    this.page = clamp(page, 1, this.count);
    this.layout();
  }

  // Kırpma açıksa kitabın biçimi dolu alana göre belirlenir.
  shape() { this.ratio = this.pageRatio * (this.cropping && this.crop ? this.crop.w / this.crop.h : 1); }
  setCropping(on) {
    this.cropping = on;
    if (!this.doc || !this.ratio) return;
    this.shape(); this.layout();
  }

  close() {
    this.boxes = new Map(); this.ratio = 0;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0); this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.task?.cancel(); this.doc = null; this.turn = null; this.drag = null;
    this.pointers.clear(); this.cache.clear(); this.z = 1; this.px = this.py = 0;
  }

  // --- Yerleşim -------------------------------------------------------------
  layout() {
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    if (!this.doc || !this.ratio || !W || !H) return;
    this.turn = null; this.drag = null;
    this.dpr = Math.min(devicePixelRatio || 1, 3);
    this.canvas.width = Math.round(W * this.dpr); this.canvas.height = Math.round(H * this.dpr);
    this.W = W; this.H = H;
    this.double = W >= 760 && W > H * 1.05;
    const css = getComputedStyle(document.documentElement);
    const top = 64 + (parseFloat(css.getPropertyValue('--sat')) || 0), bottom = 80 + (parseFloat(css.getPropertyValue('--sab')) || 0);
    const side = this.double ? 36 : 12, across = this.double ? 2 : 1;
    const room = Math.max(120, H - top - bottom);
    this.h = Math.min(room, (W - side * 2) / across / this.ratio);
    this.w = this.h * this.ratio;
    this.spine = this.double ? W / 2 : (W - this.w) / 2;
    this.top = top + (room - this.h) / 2;
    this.pos = this.posOf(this.page);
    this.setZoom(1);
    this.settle();
  }

  posOf(p) { return this.double ? Math.floor(p / 2) : p - 1; }
  get last() { return this.posOf(this.count); }
  sides(pos) {
    const ok = (p) => (p >= 1 && p <= this.count ? p : null);
    return this.double ? [ok(pos * 2), ok(pos * 2 + 1)] : [null, ok(pos + 1)];
  }
  // Tek sayfa duran kapak ve son sayfa ortalanır.
  shift(pos) {
    if (!this.double) return 0;
    const [l, r] = this.sides(pos);
    return l && r ? 0 : l ? this.w / 2 : -this.w / 2;
  }

  settle() {
    const shown = this.sides(this.pos).filter(Boolean);
    this.page = shown[0];
    this.onPage({ first: shown[0], last: shown.at(-1), count: this.count });
    this.load(); this.draw();
  }

  // --- Sayfaları çizdirme ---------------------------------------------------
  load() {
    const near = [0, 1, -1].flatMap((d) => this.sides(this.pos + d)).filter(Boolean);
    this.wanted = [...new Set(near)];
    for (const p of this.cache.keys()) if (!this.wanted.includes(p)) this.cache.delete(p);
    this.pump();
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        const doc = this.doc;
        if (!doc) break;
        const key = (p) => `${this.tone}|${this.cropping}|${Math.round(this.w * this.dpr * (this.sides(this.pos).includes(p) ? this.z : 1))}`;
        const p = this.wanted.find((q) => this.cache.get(q)?.key !== key(q));
        if (!p) break;
        const k = key(p), tone = this.tone;
        let image = null;
        try { image = await this.render(doc, p, +k.split('|')[2], tone); }
        catch (e) {
          if (e?.name === 'RenderingCancelledException') continue;
          console.error('Sayfa çizilemedi', p, e);
        }
        if (doc !== this.doc) continue;
        if (this.wanted.includes(p)) {
          const old = this.cache.get(p);
          this.cache.set(p, image ? { key: k, image, edge: cornerColor(image) } : { ...old, key: k });
        }
        this.draw();
      }
    } finally { this.busy = false; }
  }

  async render(doc, p, pixels, tone) {
    const page = await doc.getPage(p);
    const crop = this.cropping && p > 1 ? this.crop : null;
    if (crop && !this.boxes.has(p)) this.boxes.set(p, await contentBox(page));
    const box = cropFor(crop, p, this.boxes.get(p));
    const base = page.getViewport({ scale: 1 }), bw = base.width * box.w, bh = base.height * box.h;
    let scale = Math.min(pixels / bw, pixels / this.ratio / bh);
    scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (bw * bh)));
    const viewport = page.getViewport({ scale, offsetX: -box.x * base.width * scale, offsetY: -box.y * base.height * scale });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bw * scale)); c.height = Math.max(1, Math.round(bh * scale));
    const ctx = c.getContext('2d');
    this.task = page.render({ canvasContext: ctx, viewport });
    await this.task.promise;
    applyTone(c, ctx, tone, p === 1);
    return c;
  }

  setMarks(pages) { this.marks = new Set(pages); this.draw(); }

  setTone(tone) { this.tone = tone; if (this.doc) { this.load(); this.draw(); } }

  // --- Çizim ----------------------------------------------------------------
  draw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; if (this.doc) this.paint(); });
  }

  paint() {
    const { ctx, dpr, z, w, h, spine, turn } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * this.px, dpr * this.py);
    let shift = this.shift(this.pos);
    if (turn) {
      const t = clamp((spine + w - turn.P.x) / (2 * w), 0, 1);
      shift = this.shift(turn.from) * (1 - t) + this.shift(turn.from + 1) * t;
    }
    ctx.translate(shift, this.top);

    if (!turn) { const [l, r] = this.sides(this.pos); this.bed(l, r); this.leaf(l, spine - w, 'l'); this.leaf(r, spine, 'r'); return; }

    const [l, front] = this.sides(turn.from), [back, under] = this.sides(turn.from + 1);
    const f = fold(spine, w, h, turn.P, turn.cornerY);
    this.bed(l, front ?? under);
    this.leaf(l, spine - w, 'l');
    this.leaf(front, spine, 'r');
    if (!f) return;

    ctx.save();
    if (!this.double) { ctx.beginPath(); ctx.rect(spine, 0, w, h); ctx.clip(); }

    // Kalkan kısmın altında kalan sayfa
    ctx.save(); trace(ctx, f.lifted); ctx.clip();
    if (under) this.leaf(under, spine, 'r'); else { ctx.fillStyle = '#5f3a21'; ctx.fillRect(spine, 0, w, h); }
    const reach = Math.max(1, Math.min(f.depth, w * .3));
    ctx.fillStyle = ramp(ctx, f.M, f.n, reach, [[0, 'rgba(0,0,0,.42)'], [.35, 'rgba(0,0,0,.14)'], [1, 'rgba(0,0,0,0)']]);
    ctx.fillRect(spine, 0, w, h); ctx.restore();

    // Kıvrılan yaprağın arka yüzü
    ctx.save(); trace(ctx, f.flap);
    ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 22 * dpr * z;
    ctx.fillStyle = PAPER[this.tone]; ctx.fill();
    ctx.shadowColor = 'transparent'; ctx.clip();
    ctx.save(); ctx.transform(...f.matrix);
    if (this.double) this.leaf(back, 0, 'l');
    else { // tek sayfada arkadan hafifçe görünen ön yüz
      ctx.translate(w, 0); ctx.scale(-1, 1); ctx.globalAlpha = .1; this.leaf(front, 0, '');
    }
    ctx.restore();
    const away = { x: -f.n.x, y: -f.n.y };
    ctx.fillStyle = ramp(ctx, f.M, away, Math.max(1, f.depth), [[0, 'rgba(0,0,0,.34)'], [.07, 'rgba(0,0,0,.1)'], [.16, 'rgba(255,255,255,.22)'], [.4, 'rgba(0,0,0,.03)'], [1, 'rgba(0,0,0,.12)']]);
    ctx.fillRect(spine - w * 2, -h, w * 4, h * 3);
    ctx.restore(); ctx.restore();
  }

  // Kitabın masaya düşen gölgesi ve kalan sayfaların kenarı
  bed(l, r) {
    const { ctx, spine, w, h } = this;
    const x = l ? spine - w : spine, width = (l ? w : 0) + (r ? w : 0);
    if (!width) return;
    const done = this.pos / Math.max(1, this.last), thick = Math.min(7, this.count / 40);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 34 * this.dpr; ctx.shadowOffsetY = 14 * this.dpr;
    ctx.fillStyle = '#d9c7a3';
    const a = this.double && l ? thick * done : 0, b = r ? thick * (1 - done) : 0;
    const gap = this.coverGap(l ?? r);
    ctx.fillRect(x - a + gap.x, 1.5 + gap.y, width + a + b - gap.x * 2, h - gap.y * 2);
    ctx.restore();
  }

  // Kapak kırpılmadığı için oranı farklı olabilir; çevresinde kalan pay boş bırakılır.
  coverGap(p) {
    const image = p === 1 && this.cache.get(1)?.image;
    if (!image) return { x: 0, y: 0 };
    const s = Math.min(this.w / image.width, this.h / image.height);
    return { x: (this.w - image.width * s) / 2, y: (this.h - image.height * s) / 2 };
  }

  // Ayraç: sayfanın üst kenarından sarkan kurdele
  ribbon(x) {
    const { ctx } = this;
    ctx.fillStyle = '#b3261e'; ctx.beginPath();
    ctx.moveTo(x - 7, -12); ctx.lineTo(x + 7, -12); ctx.lineTo(x + 7, 14); ctx.lineTo(x, 8); ctx.lineTo(x - 7, 14);
    ctx.closePath(); ctx.fill();
  }

  leaf(p, x, side) {
    if (!p) return;
    const { ctx, w, h } = this;
    const { image, edge } = this.cache.get(p) ?? {};
    if (p !== 1 || !image) { ctx.fillStyle = edge ?? PAPER[this.tone]; ctx.fillRect(x, 0, w, h); }
    if (image) {
      const s = Math.min(w / image.width, h / image.height), iw = image.width * s, ih = image.height * s;
      ctx.drawImage(image, x + (w - iw) / 2, (h - ih) / 2, iw, ih);
    }
    if (side && this.marks?.has(p)) this.ribbon(side === 'l' ? x + w * .1 : x + w * .9);
    if (!side || p === 1) return;
    const tight = this.cropping && this.crop; // kırpılınca yazı cilde yaklaşır, gölge üstüne düşmesin
    const inner = side === 'l' ? x + w : x, g = ctx.createLinearGradient(inner, 0, inner + (side === 'l' ? -1 : 1) * w * (tight ? .055 : .14), 0);
    g.addColorStop(0, 'rgba(40,24,10,.3)'); g.addColorStop(.3, 'rgba(40,24,10,.1)'); g.addColorStop(1, 'rgba(40,24,10,0)');
    ctx.fillStyle = g; ctx.fillRect(x, 0, w, h);
  }

  // --- Sayfa çevirme --------------------------------------------------------
  startTurn(dir, cornerY = this.h) {
    if (this.turn) this.finish();
    const from = dir > 0 ? this.pos : this.pos - 1;
    if (from < 0 || from >= this.last) return false;
    this.turn = { dir, from, cornerY, P: { x: this.spine + (dir > 0 ? this.w : -this.w), y: cornerY } };
    return true;
  }

  finish() {
    const t = this.turn;
    if (!t) return;
    this.turn = null;
    this.pos = t.to ?? this.pos;
    this.settle();
  }

  go(dir) {
    if (!this.doc || !this.startTurn(dir)) return;
    this.setZoom(1);
    this.animate(true);
  }

  animate(complete) {
    const t = this.turn, forward = (t.dir > 0) === complete;
    t.to = t.from + (forward ? 1 : 0);
    if (calm.matches) return this.finish();
    const start = { ...t.P }, end = this.spine + (forward ? -this.w : this.w);
    const far = Math.abs(end - start.x) / (2 * this.w), time = 260 + 560 * far, t0 = performance.now();
    const lift = (t.cornerY ? -1 : 1) * this.h * .16 * far;
    const step = (now) => {
      if (this.turn !== t) return;
      const k = clamp((now - t0) / time, 0, 1), e = k < .5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2;
      t.P = { x: start.x + (end - start.x) * e, y: start.y + (t.cornerY - start.y) * e + lift * Math.sin(Math.PI * e) };
      if (k === 1) return this.finish();
      this.draw(); requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  goTo(page) {
    if (!this.doc) return;
    this.turn = null; this.setZoom(1);
    this.pos = this.posOf(clamp(page, 1, this.count)); this.settle();
  }

  // --- Yakınlaştırma --------------------------------------------------------
  setZoom(z, x = this.W / 2, y = this.H / 2) {
    z = clamp(z, 1, 5);
    if (z < 1.02) z = 1;
    const k = z / this.z;
    this.px = x - (x - this.px) * k; this.py = y - (y - this.py) * k; this.z = z;
    this.limit();
    clearTimeout(this.sharpen);
    this.sharpen = setTimeout(() => this.doc && this.pump(), 180);
    this.onZoom?.(z); this.draw();
  }
  limit() {
    this.px = clamp(this.px, this.W * (1 - this.z), 0);
    this.py = clamp(this.py, this.H * (1 - this.z), 0);
  }

  // --- Parmak ve fare -------------------------------------------------------
  bind() {
    const el = this.canvas;
    const at = (e) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const pinch = () => { const [a, b] = [...this.pointers.values()]; return { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

    el.addEventListener('pointerdown', (e) => {
      if (!this.doc || e.button) return;
      el.setPointerCapture(e.pointerId);
      const p = at(e); this.pointers.set(e.pointerId, p);
      if (this.pointers.size === 2) {
        if (this.turn && this.drag?.turning) this.animate(false);
        this.drag = null; this.pinch = pinch();
      } else if (this.pointers.size === 1) this.drag = { x: p.x, y: p.y, lx: p.x, ly: p.y, time: e.timeStamp };
    });

    el.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      const p = at(e); this.pointers.set(e.pointerId, p);
      if (this.pointers.size === 2 && this.pinch) {
        const now = pinch();
        this.px += now.x - this.pinch.x; this.py += now.y - this.pinch.y;
        this.setZoom(this.z * now.d / this.pinch.d, now.x, now.y); this.pinch = now;
        return;
      }
      const d = this.drag;
      if (!d) return;
      const dx = p.x - d.x, dy = p.y - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 8) return;
      if (this.z > 1) { this.px += p.x - d.lx; this.py += p.y - d.ly; this.limit(); this.draw(); }
      else {
        if (!d.moved && Math.abs(dx) > Math.abs(dy) * .7) {
          d.dir = dx < 0 ? 1 : -1;
          d.turning = this.startTurn(d.dir, d.y > this.top + this.h / 2 ? this.h : 0);
        }
        if (d.turning && this.turn) {
          const gain = this.double ? 1.15 : 2;
          const from = this.spine + d.dir * this.w;
          this.turn.P = { x: clamp(from + dx * gain, this.spine - this.w, this.spine + this.w), y: this.turn.cornerY + dy * .6 };
          this.draw();
        }
      }
      d.moved = true; d.lx = p.x; d.ly = p.y;
    });

    const up = (e) => {
      if (!this.pointers.delete(e.pointerId)) return;
      if (this.pinch) { if (!this.pointers.size) this.pinch = null; return; }
      const d = this.drag; this.drag = null;
      if (!d) return;
      if (d.turning && this.turn) {
        const gone = (d.x - d.lx) * d.dir, fast = gone > 24 && e.timeStamp - d.time < 300;
        this.animate(e.type === 'pointerup' && (fast || gone > this.w * .28));
      } else if (!d.moved && e.type === 'pointerup') this.tap(d, e.timeStamp);
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);

    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!this.doc) return;
      const p = at(e);
      if (e.ctrlKey || e.metaKey) this.setZoom(this.z * Math.exp(-clamp(e.deltaY, -60, 60) * .01), p.x, p.y);
      else if (this.z > 1) { this.px -= e.deltaX; this.py -= e.deltaY; this.limit(); this.draw(); }
    }, { passive: false });

    // Mac'te Safari'nin dokunmatik yüzey hareketi
    let g = 1;
    el.addEventListener('gesturestart', (e) => { e.preventDefault(); g = this.z; });
    el.addEventListener('gesturechange', (e) => { e.preventDefault(); if (this.doc && !this.pointers.size) { const p = at(e); this.setZoom(g * e.scale, p.x, p.y); } });
  }

  tap(p, time) {
    const edge = p.x / this.W;
    if (this.z === 1 && edge > .7) return this.go(1);
    if (this.z === 1 && edge < .3) return this.go(-1);
    const twice = time - (this.lastTap ?? -1e4) < 320;
    this.lastTap = twice ? -1e4 : time;
    this.onTap();
    if (twice) this.setZoom(this.z > 1 ? 1 : 2.2, p.x, p.y);
  }
}

const trace = (ctx, pts) => { ctx.beginPath(); pts.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](p.x, p.y)); ctx.closePath(); };
const ramp = (ctx, m, n, len, stops) => {
  const g = ctx.createLinearGradient(m.x, m.y, m.x + n.x * len, m.y + n.y * len);
  stops.forEach(([o, c]) => g.addColorStop(o, c));
  return g;
};

// Rengi yalnızca ekrandaki kopyaya uygular; PDF dosyası değişmez.
function applyTone(c, ctx, tone, cover) {
  if (tone === 'orijinal' || (cover && tone === 'krem')) return;
  const wash = (op, color) => { ctx.globalCompositeOperation = op; ctx.fillStyle = color; ctx.fillRect(0, 0, c.width, c.height); };
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
  if (tone === 'krem') wash('multiply', PAPER.krem);
  else if (cover || isPicture(c)) wash('multiply', '#a0978a'); // resimler negatife dönmesin
  else { wash('difference', '#ffffff'); wash('multiply', '#b3aa99'); wash('lighter', PAPER.gece); }
  ctx.globalCompositeOperation = 'source-over';
}

// Oranı farklı sayfaların yanında kalan şerit sayfanın kendi renginde olsun.
function cornerColor(c) {
  const [r, g, b] = c.getContext('2d').getImageData(Math.min(2, c.width - 1), Math.min(2, c.height - 1), 1, 1).data;
  return `rgb(${r},${g},${b})`;
}

function isPicture(c) {
  const s = document.createElement('canvas'); s.width = s.height = 40;
  const x = s.getContext('2d', { willReadFrequently: true });
  x.drawImage(c, 0, 0, 40, 40);
  const d = x.getImageData(0, 0, 40, 40).data;
  let light = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 600) light++;
  return light < 1600 * .5;
}
