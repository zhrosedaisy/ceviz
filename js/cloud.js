// Supabase ile konuşan küçük katman: giriş, kayıtlar ve dosyalar.
import { CLOUD } from './config.js';

const BUCKET = 'kitaplar';
export class CloudError extends Error { constructor(message, status = 0) { super(message); this.name = 'CloudError'; this.status = status; } }

export class Cloud {
  constructor(store) { this.store = store; }
  get place() { return this.store.get('bulut', CLOUD); }          // { url, key }
  get session() { return this.store.get('oturum', null); }       // { access, refresh, until, uid, email }

  setPlace(url, key) {
    let origin;
    try { origin = new URL(url.trim()).origin; } catch { throw new CloudError('Proje adresi https:// ile başlamalı.'); }
    if (!/^https:/.test(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(origin)) throw new CloudError('Proje adresi https:// ile başlamalı.');
    key = key.trim();
    let role = '';
    try { role = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role; } catch { /* yeni tür anahtar */ }
    if (key.startsWith('sb_secret_') || role === 'service_role') throw new CloudError('Bu gizli anahtar, buraya yazma. "Publishable key" yazan anahtarı kullan.');
    if (!key) throw new CloudError('Anahtar boş kalmış.');
    this.store.set('bulut', { url: origin, key });
  }

  async send(path, options = {}, token) {
    const { url, key } = this.place;
    let r;
    try { r = await fetch(url + path, { ...options, headers: { apikey: key, ...(token && { Authorization: `Bearer ${token}` }), ...options.headers } }); }
    catch { throw new CloudError('Buluta ulaşılamadı. İnternetini kontrol et.'); }
    if (r.ok) return r;
    const text = await r.text().catch(() => '');
    if (/PGRST205|42P01|42501|Bucket not found/i.test(text)) throw new CloudError('Bulut kurulumu eksik. SQL adımını Supabase\'de çalıştır.', r.status);
    if (/invalid api key|no api key/i.test(text)) throw new CloudError('Anahtar kabul edilmedi. Publishable key\'i yeniden kopyala.', r.status);
    if (r.status === 413 || /"?413"?|exceeded the maximum/i.test(text)) throw new CloudError('Dosya bulut sınırından büyük.', 413);
    throw Object.assign(new CloudError(`Bulut isteği tamamlanamadı (${r.status}).`, r.status), { text });
  }

  keep(s) { this.store.set('oturum', { access: s.access_token, refresh: s.refresh_token, until: Date.now() + s.expires_in * 1000, uid: s.user.id, email: s.user.email }); }

  async signIn(email, password) {
    try {
      const r = await this.send('/auth/v1/token?grant_type=password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
      this.keep(await r.json());
    } catch (e) {
      if (/invalid_credentials|invalid login/i.test(e.text ?? '')) throw new CloudError('E-posta ya da şifre yanlış.');
      throw e;
    }
  }

  async signOut() {
    const s = this.session; this.store.set('oturum', null);
    if (s) await this.send('/auth/v1/logout?scope=local', { method: 'POST' }, s.access).catch(() => {});
  }

  token(force) {
    const s = this.session;
    if (!s) throw new CloudError('Giriş yapılmamış.', 401);
    if (!force && s.until - Date.now() > 60e3) return s.access;
    return this.renewing ??= (async () => {
      try {
        const r = await this.send('/auth/v1/token?grant_type=refresh_token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: s.refresh }) });
        this.keep(await r.json());
        return this.session.access;
      } catch (e) {
        const now = this.session;
        if (now && now.refresh !== s.refresh) return now.access; // başka sekme yenilemiş
        if ([400, 401, 403].includes(e.status)) { this.store.set('oturum', null); throw new CloudError('Oturumun kapanmış. Yeniden giriş yap.', 401); }
        throw e;
      }
    })().finally(() => { this.renewing = null; });
  }

  async call(path, options) {
    try { return await this.send(path, options, await this.token()); }
    catch (e) {
      if (e.status !== 401 && !/jwt expired|"exp"/i.test(e.text ?? '')) throw e;
      return this.send(path, options, await this.token(true));
    }
  }

  // --- Kayıtlar ---
  async changes(since) {
    const rows = [];
    for (;;) {
      const q = new URLSearchParams({ select: 'kind,id,data,updated,deleted,changed', order: 'changed.asc,kind.asc,id.asc', limit: 500, offset: rows.length });
      if (since) q.set('changed', 'gte.' + since);
      const part = await (await this.call('/rest/v1/ceviz?' + q)).json();
      rows.push(...part);
      if (part.length < 500) return rows;
    }
  }
  put(rows) {
    const user_id = this.session.uid;
    const body = JSON.stringify(rows.map(({ kind, id, data, updated, deleted }) => ({ user_id, kind, id, data, updated, deleted })));
    return this.call('/rest/v1/ceviz?on_conflict=user_id,kind,id', {
      method: 'POST', keepalive: document.hidden && body.length < 15000, // uygulamadan çıkarken de tamamlansın
      headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }, body,
    });
  }

  // --- Dosyalar ---
  path(name) { return `${this.session.uid}/${name}`; }
  upload(name, blob) { return this.call(`/storage/v1/object/${BUCKET}/${this.path(name)}`, { method: 'POST', headers: { 'x-upsert': 'true', 'Content-Type': blob.type || 'application/octet-stream', 'cache-control': 'max-age=0' }, body: blob }); }
  drop(names) { return this.call(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: names.map((n) => this.path(n)) }) }); }
  async download(name, onPart) {
    const r = await this.call(`/storage/v1/object/authenticated/${BUCKET}/${this.path(name)}`, { cache: 'no-store' });
    const total = +r.headers.get('content-length'), type = r.headers.get('content-type') ?? '';
    if (!onPart || !total || !r.body) return r.blob();
    const parts = [], reader = r.body.getReader();
    for (let got = 0; ;) {
      let step;
      try { step = await reader.read(); } catch { throw new CloudError('İndirme yarıda kaldı. İnternetini kontrol et.'); }
      if (step.done) return new Blob(parts, { type });
      parts.push(step.value); got += step.value.length; onPart(Math.min(1, got / total));
    }
  }
}
