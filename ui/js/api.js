'use strict';
/* Jembatan ke Rust (http_request, store_save, store_load) dan pengaturan lokal. */
export const APP_VERSION = '0.1.1';
/** Server membandingkan app_version sebagai ANGKA (versionCode), bukan teks versi. Naikkan hanya bila server meminta (min_app). */
export const APP_VERSION_CODE = 1;

const tauri = () => (window.__TAURI__ && window.__TAURI__.core) || null;
export const inTauri = () => tauri() !== null;
const inv = (cmd, args) => {
  const t = tauri();
  if (!t) return Promise.reject(new Error('Buka lewat aplikasi RT2 (bukan di peramban).'));
  return t.invoke(cmd, args);
};

const read = (k, d) => { try { return Object.assign({}, d, JSON.parse(localStorage.getItem(k) || '{}')); } catch { return Object.assign({}, d); } };
const write = (k, o) => { try { localStorage.setItem(k, JSON.stringify(o)); } catch { /* penyimpanan penuh: abaikan */ } };

export const cfg = read('rt2_cfg', { server: '', branch: '', ca_path: '', device: '', bridge_on: true, bridge_url: 'http://127.0.0.1:8085', store: '', paper: '58', auto_print: false });
export const auth = read('rt2_auth', { token: '', boot: null });
export const saveCfg = () => write('rt2_cfg', cfg);
export const saveAuth = () => write('rt2_auth', auth);
export const clearAuth = () => { auth.token = ''; auth.boot = null; saveAuth(); };

export const baseUrl = () => cfg.server.trim().replace(/\/+$/, '') + (cfg.branch.trim() ? '/' + cfg.branch.trim().replace(/^\/+|\/+$/g, '') : '');
export const mUrl = (p) => baseUrl() + '/kasir/api/m/v1' + p;
export const kUrl = (p) => baseUrl() + '/kasir/api' + p;

/** Panggil URL lewat Rust. Mengembalikan isi `data` jawaban server; galat memuat .status, .network, .body. */
export async function call(method, url, body, opt = {}) {
  let r;
  try {
    r = await inv('http_request', { req: { method, url, token: opt.token === undefined ? (auth.token || null) : opt.token, body: body === undefined ? null : body, timeout_secs: opt.timeout || 30, ca_path: cfg.ca_path || null } });
  } catch (e) {
    const s = String(e && e.message ? e.message : e);
    const err = new Error(s.replace(/^NET:\s*/, ''));
    err.network = s.startsWith('NET:');
    throw err;
  }
  const j = r.body;
  if (r.status >= 400) {
    const err = new Error((j && (j.error || j.message)) || ('Server menjawab HTTP ' + r.status));
    err.status = r.status; err.body = j;
    if (r.status === 401 && opt.token === undefined && auth.token) window.dispatchEvent(new CustomEvent('rt2-unauth'));
    throw err;
  }
  if (j === null) { const err = new Error('Jawaban server bukan JSON. Periksa alamat server dan kode cabang.'); err.status = r.status; throw err; }
  return j && Object.prototype.hasOwnProperty.call(j, 'data') ? j.data : j;
}

/** Panggil TelokaPrintBridge di komputer ini (tanpa token). */
export async function bridge(method, path, body, timeout = 15) {
  const base = (cfg.bridge_url || 'http://127.0.0.1:8085').trim().replace(/\/+$/, '');
  const url = /^https?:\/\//i.test(base) ? base : 'http://' + base;
  let r;
  try { r = await inv('http_request', { req: { method, url: url + path, token: null, body: body === undefined ? null : body, timeout_secs: timeout, ca_path: null } }); }
  catch (e) { throw new Error('TelokaPrintBridge tidak terhubung (' + url + '). Pastikan aplikasinya berjalan.'); }
  const j = r.body;
  if (r.status >= 400 || (j && j.ok === false)) throw new Error('Bridge: ' + ((j && (j.error || j.message)) || 'HTTP ' + r.status));
  return j || {};
}

export async function fileLoad(name) { const s = await inv('store_load', { name }); if (!s) return null; try { return JSON.parse(s); } catch { return null; } }
export const fileSave = (name, obj) => inv('store_save', { name, data: JSON.stringify(obj) });
