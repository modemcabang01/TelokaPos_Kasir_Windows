'use strict';
import { APP_VERSION, APP_VERSION_CODE, inTauri, cfg, auth, saveCfg, saveAuth, clearAuth, baseUrl, mUrl, kUrl, call, bridge, fileLoad, fileSave } from './api.js';
import { $, h, clear, rp, qty as fmtQty, money, uuid, toast, dialog, closeDialog, confirmDlg, alertDlg, promptDlg } from './util.js';

/* ---------------- keadaan ---------------- */
const S = {
  boot: null, mode: 'SALES', shift: null, denoms: [], blind: false,
  products: [], customers: [], hashes: {}, byBarcode: new Map(), byId: new Map(),
  cart: [], customer: null, cat: 0, query: '', shown: 60, quote: null, quoteKey: '', quoteSeq: 0, online: true,
  queue: [], uuid: null, busy: false, results: [],
};
const isKasir = () => S.mode === 'KASIR';
const can = (p) => !!(S.boot && S.boot.user && (S.boot.user.perms || []).includes(p));
const paperCols = () => (cfg.paper === '80' ? 48 : 32);

/* ---------------- masuk / keluar ---------------- */
function showLogin(msg) {
  $('#app').hidden = true; $('#login').hidden = false;
  $('#l-server').value = cfg.server; $('#l-branch').value = cfg.branch; $('#l-device').value = cfg.device; $('#l-ca').value = cfg.ca_path;
  $('#l-ver').textContent = 'RT2 v' + APP_VERSION;
  $('#l-err').textContent = msg || '';
  (cfg.server ? $('#l-user') : $('#l-server')).focus();
}
function readLoginCfg() {
  cfg.server = $('#l-server').value.trim(); cfg.branch = $('#l-branch').value.trim(); cfg.device = $('#l-device').value.trim(); cfg.ca_path = $('#l-ca').value.trim();
  if (cfg.server && !/^https?:\/\//i.test(cfg.server)) cfg.server = 'https://' + cfg.server;
  saveCfg();
}
$('#l-ping').addEventListener('click', async () => {
  readLoginCfg(); $('#l-err').textContent = '';
  if (!cfg.server) { $('#l-err').textContent = 'Isi alamat server dulu.'; return; }
  try { const d = await call('GET', mUrl('/ping'), undefined, { token: null, timeout: 10 }); toast('Terhubung. API v' + (d.api || '?') + (d.branch && d.branch.name ? ', cabang ' + d.branch.name : '')); }
  catch (e) { $('#l-err').textContent = e.message; }
});
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault(); readLoginCfg(); $('#l-err').textContent = '';
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    const d = await call('POST', mUrl('/auth/login'), { username: $('#l-user').value.trim(), password: $('#l-pass').value, device: cfg.device || 'RT2 Windows', app_version: APP_VERSION_CODE }, { token: null, timeout: 20 });
    auth.token = d.token; delete d.token; auth.boot = d; saveAuth(); $('#l-pass').value = '';
    await enterApp(true);
  } catch (err) { $('#l-err').textContent = err.status === 426 ? 'Versi RT2 terlalu lama untuk server ini. Perbarui aplikasi.' : err.message; }
  finally { if (btn) btn.disabled = false; }
});
window.addEventListener('rt2-unauth', () => { clearAuth(); showLogin('Sesi berakhir atau perangkat dicabut. Masuk lagi.'); });
$('#b-out').addEventListener('click', async () => {
  if (S.queue.length && !await confirmDlg('Keluar?', `Masih ada ${S.queue.length} transaksi di antrean. Data antrean tetap tersimpan di komputer ini, tetapi baru terkirim setelah masuk lagi.`, 'Keluar')) return;
  try { await call('POST', kUrl('/logout'), {}, { timeout: 8 }); } catch { /* tetap keluar */ }
  clearAuth(); S.cart = []; S.customer = null; showLogin();
});

async function enterApp(fresh) {
  S.boot = auth.boot; S.mode = (S.boot && S.boot.mode) || 'SALES';
  $('#login').hidden = true; $('#app').hidden = false;
  try { const b = await call('GET', mUrl('/bootstrap'), undefined, { timeout: 20 }); b.token = undefined; auth.boot = S.boot = b; S.mode = b.mode || 'SALES'; saveAuth(); S.online = true; }
  catch (e) { if (e.status === 401) return; S.online = !e.network ? S.online : false; if (!S.boot) { showLogin(e.message); return; } toast('Offline: memakai data tersimpan. ' + e.message, true); }
  S.queue = (await fileLoad('queue')) || [];
  const m = await fileLoad('master');
  if (m) { S.hashes = m.hashes || {}; setMaster(m.products || [], m.customers || []); }
  $('#b-shift').hidden = !isKasir();
  if (isKasir()) await refreshSession();
  renderTop(); renderCats(); renderResults(); renderCart();
  if (!m || fresh) await syncMaster(!m);
  else syncMaster(false);
  if (isKasir() && S.online && !S.shift) openShiftDlg();
  flushQueue(true);
}
function renderTop() {
  const b = S.boot || {};
  $('#t-info').textContent = `${(b.user && b.user.name) || ''} · ${S.mode === 'KASIR' ? 'Kasir' : 'Sales'}${b.branch && b.branch.name ? ' · ' + b.branch.name : ''}${S.online ? '' : ' · OFFLINE'}`;
  const p = $('#t-shift');
  if (!isKasir()) { p.hidden = true; } else { p.hidden = false; p.className = 'pill ' + (S.shift ? 'ok' : 'warn'); p.textContent = S.shift ? `Shift buka · ${S.shift.terminal}` : 'Shift belum dibuka'; }
  $('#q-n').textContent = String(S.queue.length);
}

/* ---------------- master data ---------------- */
function setMaster(products, customers) {
  S.products = products; S.customers = customers; S.byBarcode = new Map(); S.byId = new Map();
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-./,]+/g, '');
  for (const p of products) {
    p._s = norm(p.name) + '|' + norm(p.sku) + '|' + String(p.name || '').toLowerCase();
    S.byId.set(p.id, p);
    for (const b of p.barcodes || []) S.byBarcode.set(String(b), p);
  }
  for (const c of customers) c._s = (c.name + ' ' + c.code + ' ' + (c.phone || '')).toLowerCase();
}
let syncing = false;
async function syncMaster(blocking) {
  if (syncing || !S.boot) return; syncing = true;
  const btn = $('#b-sync'); btn.disabled = true; const old = btn.textContent;
  try {
    const man = await call('GET', mUrl('/master/manifest?fresh=1'), undefined, { timeout: 30 });
    S.online = true;
    let products = S.products, customers = S.customers, changed = false;
    const page = async (sec, set) => {
      const all = []; let after = 0;
      for (;;) {
        btn.textContent = `Unduh ${sec} ${all.length}…`;
        const d = await call('GET', mUrl(`/master/${sec}?after=${after}&limit=500`), undefined, { timeout: 60 });
        all.push(...(d.items || []));
        if (!d.next) break; after = d.next;
      }
      set(all); changed = true;
    };
    if (!S.products.length || !S.hashes.products || S.hashes.products !== (man.products && man.products.hash)) await page('products', (a) => { products = a; });
    if (!S.customers.length || !S.hashes.customers || S.hashes.customers !== (man.customers && man.customers.hash)) await page('customers', (a) => { customers = a; });
    S.hashes = { products: man.products && man.products.hash, customers: man.customers && man.customers.hash, stock: man.stock && man.stock.hash };
    if (changed) { setMaster(products, customers); }
    if (S.boot.settings && S.boot.settings.show_stock) {
      try {
        const st = await call('GET', mUrl('/master/stock'), undefined, { timeout: 30 });
        const map = new Map((st.items || []).map((r) => [r.product_id, r.qty]));
        for (const p of S.products) if (p.track_stock) p.stock = map.has(p.product_id) ? map.get(p.product_id) : '0.0000';
        changed = true;
      } catch { /* stok opsional */ }
    }
    if (changed) await fileSave('master', { hashes: S.hashes, products: S.products, customers: S.customers, at: new Date().toISOString() });
    if (!blocking) toast(`Master diperbarui: ${S.products.length} satuan barang, ${S.customers.length} pelanggan`);
  } catch (e) {
    if (e.network) { S.online = false; renderTop(); }
    if (blocking || !e.network) toast('Sinkron master gagal: ' + e.message, true);
  } finally { btn.textContent = old; btn.disabled = false; syncing = false; renderTop(); renderCats(); renderResults(); }
}
$('#b-sync').addEventListener('click', () => syncMaster(false));

/* ---------------- pencarian barang ---------------- */
const normQ = (s) => String(s || '').toLowerCase().replace(/[\s\-./,]+/g, '');
function search() {
  const raw = S.query.trim().toLowerCase();
  const toks = raw.split(/\s+/).map(normQ).filter(Boolean).slice(0, 6);
  let list = S.products;
  if (S.cat) list = list.filter((p) => p.category_id === S.cat);
  if (toks.length) {
    list = list.filter((p) => toks.every((t) => p._s.includes(t)));
    const first = toks[0];
    list = list.slice().sort((a, b) => (String(b.name).toLowerCase().startsWith(raw) ? 1 : 0) - (String(a.name).toLowerCase().startsWith(raw) ? 1 : 0) || String(a.name).localeCompare(String(b.name), 'id') || (first ? 0 : 0));
  } else list = list.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'id'));
  return list;
}
function renderCats() {
  const box = clear($('#cats')); const cats = (S.boot && S.boot.categories) || [];
  if (!cats.length) return;
  box.append(h('button', { class: S.cat === 0 ? 'on' : '', onclick: () => { S.cat = 0; S.shown = 60; renderCats(); renderResults(); } }, 'Semua'));
  for (const c of cats) box.append(h('button', { class: S.cat === c.id ? 'on' : '', onclick: () => { S.cat = c.id; S.shown = 60; renderCats(); renderResults(); } }, c.name));
}
function renderResults() {
  const box = clear($('#results'));
  S.results = search();
  if (!S.products.length) { box.append(h('div', { class: 'empty' }, 'Belum ada data barang. Tekan "Sinkron master".')); $('#more-wrap').hidden = true; return; }
  if (!S.results.length) { box.append(h('div', { class: 'empty' }, 'Barang tidak ditemukan.')); $('#more-wrap').hidden = true; return; }
  const showStock = S.boot && S.boot.settings && S.boot.settings.show_stock;
  for (const p of S.results.slice(0, S.shown)) {
    const pr = unitPrice(p, 1);
    const st = showStock && p.track_stock ? h('div', { class: 'num ' + (Number(p.stock) <= 0 ? 'low' : '') }, fmtQty(p.stock) + ' ' + p.unit) : h('div', { class: 'num muted' }, p.unit);
    box.append(h('div', { class: 'prow', tabindex: 0, onclick: () => addToCart(p), onkeydown: (e) => { if (e.key === 'Enter') addToCart(p); } },
      h('div', null, h('div', { class: 'nm', title: p.name }, p.name), h('div', { class: 'sub' }, p.sku + (p.factor && Number(p.factor) !== 1 ? ' · isi ' + fmtQty(p.factor) : ''))), st, h('div', { class: 'num' }, 'Rp ' + rp(pr))));
  }
  $('#more-wrap').hidden = S.results.length <= S.shown;
}
$('#b-more').addEventListener('click', () => { S.shown += 60; renderResults(); });
$('#q').addEventListener('input', (e) => { S.query = e.target.value; S.shown = 60; renderResults(); });
$('#q').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return; e.preventDefault();
  const q = S.query.trim(); if (!q) return;
  const bc = S.byBarcode.get(q);
  const hit = bc || (S.results.length === 1 ? S.results[0] : (S.results.find((p) => String(p.sku).toLowerCase() === q.toLowerCase()) || null));
  if (hit) { addToCart(hit); S.query = ''; $('#q').value = ''; S.shown = 60; renderResults(); } else if (S.results.length) toast('Pilih barang dari daftar.');
  else toast('Barang tidak ditemukan.', true);
});

/* ---------------- harga ---------------- */
function levelId() {
  if (S.customer && S.customer.price_level_id) return S.customer.price_level_id;
  const e = ((S.boot && S.boot.price_levels) || []).find((l) => l.code === 'ECERAN');
  return e ? e.id : null;
}
function unitPrice(p, q) {
  const pick = (lv) => { let best = null; for (const r of p.prices || []) if (r.level_id === lv && Number(r.min_qty) <= q && (!best || Number(r.min_qty) > Number(best.min_qty))) best = r; return best; };
  let r = pick(levelId());
  if (!r) { const e = ((S.boot && S.boot.price_levels) || []).find((l) => l.code === 'ECERAN'); if (e) r = pick(e.id); }
  return r ? Number(r.price) : 0;
}
function lineLocal(l) {
  const p = S.byId.get(l.pu); if (!p) return 0;
  const gross = unitPrice(p, l.qty) * l.qty; let d = 0;
  if (l.disc) { const v = Number(l.disc.value) || 0; d = l.disc.type === 'pct' ? gross * v / 100 : l.disc.type === 'unit' ? v * l.qty : v; }
  return Math.max(0, gross - d);
}

/* ---------------- keranjang ---------------- */
function addToCart(p) {
  if (isKasir() && !S.shift) { toast('Buka shift dulu.', true); openShiftDlg(); return; }
  if (p.track_serial) { addSerial(p); return; }
  const ex = S.cart.find((l) => l.pu === p.id && !l.serial);
  if (ex) ex.qty += 1; else S.cart.push({ pu: p.id, qty: 1, disc: null, serial: '' });
  cartChanged();
}
async function addSerial(p) {
  const s = await promptDlg('Nomor seri', `Nomor seri untuk ${p.name}`);
  if (!s) return;
  if (S.cart.some((l) => l.pu === p.id && l.serial === s)) { toast('Nomor seri itu sudah ada di keranjang.', true); return; }
  S.cart.push({ pu: p.id, qty: 1, disc: null, serial: s }); cartChanged();
}
function cartChanged() { S.uuid = null; renderCart(); requestQuote(); }
function renderCart() {
  const box = clear($('#cart'));
  if (!S.cart.length) box.append(h('div', { class: 'empty' }, 'Keranjang kosong. Cari atau scan barang.'));
  const canDisc = S.boot && S.boot.settings && S.boot.settings.can_discount;
  S.cart.forEach((l, i) => {
    const p = S.byId.get(l.pu); if (!p) return;
    const ql = S.quote && S.quoteKey === quoteKey() && S.quote.lines && S.quote.lines[i];
    const total = ql ? Number(ql.total) : lineLocal(l);
    const qi = h('input', { class: 'q', value: String(l.qty), inputmode: 'decimal', 'aria-label': 'Jumlah', disabled: !!l.serial });
    qi.addEventListener('change', () => { const v = Number(String(qi.value).replace(',', '.')); if (v > 0) l.qty = Math.round(v * 10000) / 10000; cartChanged(); });
    box.append(h('div', { class: 'cl' },
      h('div', { class: 'l1' }, h('span', null, p.name + (l.serial ? ` (SN ${l.serial})` : '')), h('span', { class: 'num' }, 'Rp ' + rp(total))),
      h('div', { class: 'l2' },
        l.serial ? null : h('button', { onclick: () => { l.qty = Math.max(1, l.qty - 1); cartChanged(); } }, '−'), qi, l.serial ? null : h('button', { onclick: () => { l.qty += 1; cartChanged(); } }, '+'),
        h('span', { class: 'muted' }, `${p.unit} × Rp ${rp(ql ? ql.price : unitPrice(p, l.qty))}`),
        l.disc ? h('span', { class: 'pill warn' }, 'Diskon ' + (l.disc.type === 'pct' ? l.disc.value + '%' : 'Rp ' + rp(l.disc.value) + (l.disc.type === 'unit' ? '/pcs' : ''))) : null,
        h('span', { class: 'spacer' }),
        canDisc && p.allow_discount ? h('button', { onclick: () => discountDlg(l) }, 'Diskon') : null,
        h('button', { class: 'danger', onclick: () => { S.cart.splice(i, 1); cartChanged(); }, 'aria-label': 'Hapus baris' }, 'Hapus'))));
  });
  renderTotals();
}
async function discountDlg(l) {
  const r = await dialog((f, close) => {
    const type = h('select', null, h('option', { value: 'pct' }, 'Persen (%)'), h('option', { value: 'unit' }, 'Rupiah per satuan (dikali jumlah)'));
    const val = h('input', { inputmode: 'decimal', value: l.disc ? String(l.disc.value) : '' });
    if (l.disc && l.disc.type !== 'amount') type.value = l.disc.type;
    f.append(h('h3', null, 'Diskon barang'), h('label', null, 'Jenis', type), h('label', null, 'Nilai', val),
      h('div', { class: 'dlg-actions' }, h('button', { type: 'button', onclick: () => close({ clear: true }) }, 'Hapus diskon'), h('button', { type: 'button', onclick: () => close(null) }, 'Batal'),
        h('button', { type: 'button', class: 'primary', onclick: () => close({ type: type.value, value: String(val.value).replace(',', '.') }) }, 'Terapkan')));
    setTimeout(() => val.focus(), 30);
  });
  if (!r) return;
  if (r.clear || !(Number(r.value) > 0)) l.disc = null; else l.disc = { type: r.type, value: r.value };
  cartChanged();
}
$('#b-clear').addEventListener('click', async () => { if (S.cart.length && await confirmDlg('Kosongkan keranjang?', 'Semua barang di keranjang dihapus.')) { S.cart = []; cartChanged(); } });

/* ---------------- total (server bila online, perkiraan bila offline) ---------------- */
const itemsPayload = () => S.cart.map((l) => ({ product_unit_id: l.pu, qty: String(l.qty), discount: l.disc || undefined, serial_no: l.serial || undefined }));
const quoteKey = () => JSON.stringify([itemsPayload(), S.customer ? S.customer.id : null]);
let qTimer = 0;
function requestQuote() {
  clearTimeout(qTimer);
  if (!S.cart.length) { S.quote = null; S.quoteKey = ''; renderTotals(); return; }
  qTimer = setTimeout(async () => {
    const key = quoteKey(), seq = ++S.quoteSeq;
    try {
      const q = await call('POST', kUrl('/cart/quote'), { items: itemsPayload(), customer_id: S.customer ? S.customer.id : null }, { timeout: 15 });
      if (seq !== S.quoteSeq) return;
      S.quote = q; S.quoteKey = key; if (!S.online) { S.online = true; renderTop(); }
    } catch (e) { if (seq !== S.quoteSeq) return; S.quote = null; S.quoteKey = ''; if (e.network && S.online) { S.online = false; renderTop(); } else if (!e.network) toast(e.message, true); }
    renderCart();
  }, 300);
}
const quoteOk = () => S.quote && S.quoteKey === quoteKey();
function totalsNow() {
  if (quoteOk()) return { est: false, subtotal: Number(S.quote.subtotal), discount: Number(S.quote.discount), tax: Number(S.quote.tax), grand: Number(S.quote.grand), grandCash: Number(S.quote.grand_cash) };
  const sub = S.cart.reduce((n, l) => n + lineLocal(l), 0);
  return { est: true, subtotal: sub, discount: 0, tax: 0, grand: sub, grandCash: sub };
}
function renderTotals() {
  const t = totalsNow(), box = clear($('#totals'));
  box.append(h('div', null, h('span', null, 'Subtotal'), h('span', { class: 'num' }, 'Rp ' + rp(t.subtotal))));
  if (t.discount > 0) box.append(h('div', null, h('span', null, 'Diskon'), h('span', { class: 'num' }, '−Rp ' + rp(t.discount))));
  if (t.tax > 0) box.append(h('div', null, h('span', null, 'Pajak'), h('span', { class: 'num' }, 'Rp ' + rp(t.tax))));
  box.append(h('div', { class: 'grand' }, h('span', null, t.est && S.cart.length ? 'Total (perkiraan)' : 'Total'), h('span', { class: 'num' }, 'Rp ' + rp(t.grand))));
  $('#b-pay').disabled = !S.cart.length || (isKasir() && !S.shift);
}

/* ---------------- pelanggan ---------------- */
$('#b-cust').addEventListener('click', async () => {
  const c = await dialog((f, close) => {
    const q = h('input', { placeholder: 'Cari nama, kode, atau telepon', autofocus: true }), list = h('div', { class: 'list' });
    const draw = () => {
      clear(list); const t = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      list.append(h('div', { class: 'it', onclick: () => close({ none: true }) }, h('b', null, 'Umum (tanpa pelanggan)')));
      for (const c of S.customers.filter((x) => t.every((w) => x._s.includes(w))).slice(0, 50))
        list.append(h('div', { class: 'it', onclick: () => close(c) }, h('span', null, c.name, h('span', { class: 'muted' }, ' · ' + c.code)), h('span', { class: 'muted' }, c.phone || '')));
    };
    q.addEventListener('input', draw); draw();
    f.append(h('h3', null, 'Pilih pelanggan'), q, list, h('div', { class: 'dlg-actions' }, h('button', { type: 'button', onclick: () => close(null) }, 'Tutup')));
    setTimeout(() => q.focus(), 30);
  });
  if (!c) return;
  S.customer = c.none ? null : c; $('#cust-name').textContent = S.customer ? S.customer.name : 'Umum';
  S.uuid = null; renderResults(); renderCart(); requestQuote();
});

/* ---------------- bayar ---------------- */
function methods() { return (S.boot && S.boot.payment_methods) || []; }
$('#b-pay').addEventListener('click', payDlg);
document.addEventListener('keydown', (e) => { if (e.key === 'F9' && !$('#b-pay').disabled && !$('#dlg').open) { e.preventDefault(); payDlg(); } });
async function payDlg() {
  if (!S.cart.length || S.busy) return;
  if (isKasir() && !S.shift) { openShiftDlg(); return; }
  if (isKasir() && !S.online) { toast('Mode kasir butuh koneksi ke server.', true); return; }
  if (!quoteOk() && S.online) { await new Promise((r) => setTimeout(r, 450)); }
  const t = totalsNow();
  const ms = methods();
  if (!ms.length) { toast('Tidak ada metode bayar yang diizinkan.', true); return; }
  const res = await dialog((f, close) => {
    const rows = ms.map((m) => ({ m, inp: h('input', { class: 'num', inputmode: 'decimal', placeholder: '0', 'aria-label': m.name }) }));
    const cash = rows.find((r) => r.m.code === 'CASH');
    const target = () => (rows.every((r) => !r.inp.value || r.m.code === 'CASH') ? t.grandCash : t.grand);
    const info = h('div', { class: 'sumline' }), err = h('p', { class: 'err', role: 'alert' });
    const paid = () => rows.reduce((n, r) => n + (Number(String(r.inp.value).replace(',', '.')) || 0), 0);
    const upd = () => {
      const tot = target(), p = paid(), diff = p - tot;
      clear(info).append(h('span', null, diff >= 0 ? 'Kembalian' : 'Kurang'), h('span', null, 'Rp ' + rp(Math.abs(diff))));
    };
    rows.forEach((r) => r.inp.addEventListener('input', upd));
    if (cash) cash.inp.value = String(t.grandCash);
    const quick = h('div', { class: 'dlg-actions' });
    if (cash) { quick.append(h('button', { type: 'button', onclick: () => { cash.inp.value = String(t.grandCash); upd(); } }, 'Uang pas')); for (const d of [20000, 50000, 100000]) if (d >= t.grandCash) quick.append(h('button', { type: 'button', onclick: () => { cash.inp.value = String(d); upd(); } }, rp(d))); }
    const go = () => {
      const pays = rows.map((r) => ({ method: r.m.code, amount: money(Number(String(r.inp.value).replace(',', '.')) || 0) })).filter((x) => Number(x.amount) > 0);
      if (!pays.length) { err.textContent = 'Isi jumlah bayar.'; return; }
      if (pays.some((x) => x.method === 'CREDIT') && !S.customer) { err.textContent = 'Piutang (tempo) butuh pelanggan.'; return; }
      const tot = target(), p = paid();
      const credit = pays.some((x) => x.method === 'CREDIT');
      if (p + 0.004 < tot && !credit) { err.textContent = 'Pembayaran kurang Rp ' + rp(tot - p) + '.'; return; }
      close({ pays, expected: tot });
    };
    f.append(h('h3', null, 'Pembayaran'), h('div', { class: 'sumline big' }, h('span', null, t.est ? 'Total (perkiraan)' : 'Total'), h('span', null, 'Rp ' + rp(t.grand))),
      t.grandCash !== t.grand ? h('p', { class: 'hint' }, 'Bila dibayar tunai penuh: Rp ' + rp(t.grandCash) + ' (pembulatan).') : null,
      ...rows.map((r) => h('div', { class: 'payrow' }, h('span', null, r.m.name), r.inp)), quick, info, err,
      h('div', { class: 'dlg-actions' }, h('button', { type: 'button', onclick: () => close(null) }, 'Batal'), h('button', { type: 'button', class: 'primary', onclick: go }, 'Selesaikan')));
    upd(); setTimeout(() => { const first = cash ? cash.inp : rows[0].inp; first.focus(); first.select(); }, 30);
  });
  if (!res) return;
  await submitSale(res, t);
}
async function submitSale(res, t) {
  S.busy = true; $('#b-pay').disabled = true;
  if (!S.uuid) S.uuid = uuid();
  const sale = { client_uuid: S.uuid, customer_id: S.customer ? S.customer.id : null, items: itemsPayload(), payments: res.pays, created_at: new Date().toISOString() };
  if (quoteOk()) sale.expected_total = money(res.expected);
  try { await pushSale(sale); }
  finally { S.busy = false; renderTotals(); }
}
async function pushSale(sale, acceptedTotal) {
  if (acceptedTotal) sale.accept_total = true;
  let r;
  try { const d = await call('POST', mUrl('/sync/push'), { sales: [sale] }, { timeout: 45 }); r = (d.results || [])[0]; S.online = true; }
  catch (e) {
    if (e.network) {
      if (isKasir()) { await alertDlg('Koneksi terputus', 'Transaksi belum pasti tersimpan. Tekan Bayar lagi: bila sudah masuk di server, tidak akan tercatat dua kali.'); return; }
      S.online = false; await enqueue(sale); S.cart = []; S.uuid = null; cartChanged(); renderTop(); toast('Offline. Transaksi disimpan di antrean dan dikirim otomatis.'); return;
    }
    await alertDlg('Gagal', e.status === 409 ? 'Shift belum dibuka di server. ' + e.message : e.message); if (e.status === 409 && isKasir()) { await refreshSession(); renderTop(); } return;
  }
  if (!r) { await alertDlg('Gagal', 'Jawaban server kosong.'); return; }
  if (r.status === 'SYNCED') { await saleDone(r, sale); return; }
  if (r.status === 'NEEDS_REVIEW') {
    const ok = await confirmDlg('Total berubah', `Total di server Rp ${rp(r.server_total)}, sedangkan yang Anda lihat Rp ${rp(r.expected_total)} (harga atau diskon berubah). Terima total server? Jumlah bayar harus mencukupi.`, 'Terima total server');
    if (ok) return pushSale(sale, true);
    S.quote = null; requestQuote(); return;
  }
  if (r.status === 'REJECTED') { await alertDlg('Transaksi ditolak', r.reason || 'Ditolak server.'); S.uuid = null; return; }
  if (isKasir()) { await alertDlg('Server sibuk', (r.reason || 'Gangguan sementara.') + ' Tekan Bayar lagi untuk mencoba.'); return; }
  await enqueue(sale); S.cart = []; S.uuid = null; cartChanged(); toast('Gangguan server. Transaksi masuk antrean.', true);
}
async function saleDone(r, sale) {
  S.cart = []; S.uuid = null; cartChanged(); flushQueue(true);
  let rec = null, recErr = '';
  try { rec = await call('POST', kUrl(`/sales/${r.sale_id}/receipt`), { width: paperCols(), retry: true }, { timeout: 20 }); } catch (e) { recErr = e.message; }
  const print = async () => { try { await printText(rec.text); toast('Struk dikirim ke printer.'); } catch (e) { toast(e.message, true); } };
  if (rec && cfg.auto_print && cfg.bridge_on) print();
  await dialog((f, close) => {
    f.append(h('h3', null, 'Pembayaran selesai'), h('div', { class: 'sumline big' }, h('span', null, r.sales_no || ''), h('span', null, 'Rp ' + rp(r.grand_total))),
      rec ? h('pre', { class: 'receipt' }, rec.text) : h('p', { class: 'err' }, 'Struk gagal dimuat: ' + recErr),
      h('div', { class: 'dlg-actions' }, rec ? h('button', { type: 'button', onclick: print }, 'Cetak struk') : null, h('button', { type: 'button', class: 'primary', onclick: () => close(true) }, 'Transaksi baru')));
  });
  $('#q').focus();
}

/* ---------------- cetak ---------------- */
async function printText(text) {
  const body = String(text).replace(/\s+$/, '') + '\n';
  if (cfg.bridge_on) { await bridge('POST', '/print', { store: cfg.store || '', text: body }, 15); return; }
  let pa = $('#print-area'); if (!pa) { pa = h('div', { id: 'print-area' }); document.body.append(pa); }
  pa.textContent = body; window.print();
}

/* ---------------- antrean offline (mode sales) ---------------- */
async function enqueue(sale) { S.queue.push({ sale, state: 'PENDING', reason: '', at: sale.created_at }); await fileSave('queue', S.queue); renderTop(); }
let flushing = false;
async function flushQueue(silent) {
  if (flushing || !S.boot) return; const todo = S.queue.filter((q) => q.state === 'PENDING' || q.state === 'RETRY');
  if (!todo.length) return; flushing = true;
  try {
    for (let i = 0; i < todo.length; i += 20) {
      const chunk = todo.slice(i, i + 20);
      const d = await call('POST', mUrl('/sync/push'), { sales: chunk.map((q) => q.sale) }, { timeout: 60 });
      S.online = true;
      for (const r of d.results || []) {
        const q = S.queue.find((x) => x.sale.client_uuid === r.client_uuid); if (!q) continue;
        if (r.status === 'SYNCED') q.state = 'DONE';
        else if (r.status === 'NEEDS_REVIEW') { q.state = 'REVIEW'; q.reason = `Total server Rp ${rp(r.server_total)} berbeda dari Rp ${rp(r.expected_total)}`; }
        else if (r.status === 'REJECTED') { q.state = 'REJECTED'; q.reason = r.reason || 'Ditolak'; }
        else { q.state = 'RETRY'; q.reason = r.reason || 'Gangguan sementara'; }
      }
    }
    const done = S.queue.filter((q) => q.state === 'DONE').length;
    S.queue = S.queue.filter((q) => q.state !== 'DONE'); await fileSave('queue', S.queue);
    if (done && !silent) toast(`${done} transaksi terkirim.`); else if (done) toast(`${done} transaksi antrean terkirim.`);
  } catch (e) { if (e.network) S.online = false; else if (e.status === 409) { if (!silent) toast(e.message, true); } else if (!silent) toast('Antrean gagal dikirim: ' + e.message, true); }
  finally { flushing = false; renderTop(); }
}
setInterval(() => { if (!$('#app').hidden && S.queue.length) flushQueue(true); }, 60000);
$('#b-queue').addEventListener('click', async () => {
  await dialog((f, close) => {
    const draw = () => {
      clear(f);
      const tb = h('tbody');
      for (const q of S.queue) {
        const tot = q.sale.expected_total ? 'Rp ' + rp(q.sale.expected_total) : '-';
        tb.append(h('tr', null, h('td', null, new Date(q.at).toLocaleString('id-ID')), h('td', { class: 'num' }, tot), h('td', null, ({ PENDING: 'Menunggu', RETRY: 'Coba lagi', REVIEW: 'Perlu cek', REJECTED: 'Ditolak' })[q.state] || q.state, q.reason ? h('div', { class: 'hint' }, q.reason) : null),
          h('td', null, q.state === 'REVIEW' ? h('button', { type: 'button', onclick: async () => { q.sale.accept_total = true; q.state = 'PENDING'; await fileSave('queue', S.queue); await flushQueue(false); draw(); } }, 'Terima total') : null,
            q.state === 'REJECTED' || q.state === 'REVIEW' ? h('button', { type: 'button', class: 'danger', onclick: async () => { if (window.confirm('Hapus transaksi ini? Transaksi tidak akan dikirim ke server.')) { S.queue = S.queue.filter((x) => x !== q); await fileSave('queue', S.queue); renderTop(); draw(); } } }, 'Hapus') : null)));
      }
      f.append(h('h3', null, 'Antrean transaksi'), S.queue.length ? h('table', { class: 'qtable' }, h('thead', null, h('tr', null, h('th', null, 'Waktu'), h('th', null, 'Total'), h('th', null, 'Status'), h('th', null, ''))), tb) : h('p', { class: 'muted' }, 'Tidak ada transaksi yang menunggu.'),
        h('div', { class: 'dlg-actions' }, h('button', { type: 'button', onclick: async () => { await flushQueue(false); draw(); } }, 'Kirim sekarang'), h('button', { type: 'button', class: 'primary', onclick: () => close(true) }, 'Tutup')));
    };
    draw();
  });
});

/* ---------------- shift (mode kasir) ---------------- */
async function refreshSession() {
  try { const s = await call('GET', kUrl('/session'), undefined, { timeout: 15 }); S.shift = s.shift || null; S.denoms = s.denominations || []; S.blind = !!s.close_blind; if (s.payment_methods && isKasir()) S.boot.payment_methods = s.payment_methods; S.online = true; }
  catch (e) { if (e.network) S.online = false; }
}
$('#b-shift').addEventListener('click', () => (S.shift ? closeShiftDlg() : openShiftDlg()));
async function openShiftDlg() {
  let ts;
  try { const d = await call('GET', kUrl('/terminals'), undefined, { timeout: 15 }); ts = Array.isArray(d) ? d : (d.terminals || []); }
  catch (e) { toast('Terminal tidak bisa dimuat: ' + e.message, true); return; }
  if (!ts.length) { await alertDlg('Tidak ada terminal', 'Belum ada terminal kasir yang bebas. Minta admin menambah terminal di Teloka.'); return; }
  const r = await dialog((f, close) => {
    const sel = h('select', null, ts.map((t) => h('option', { value: t.id }, t.name + (t.code ? ' (' + t.code + ')' : ''))));
    const cash = h('input', { class: 'num', inputmode: 'decimal', value: '0' }), err = h('p', { class: 'err', role: 'alert' });
    const fill = () => { const t = ts.find((x) => String(x.id) === sel.value) || {}; const v = t.opening != null ? t.opening : (t.float != null ? t.float : 0); cash.value = String(Number(v) || 0); };
    sel.addEventListener('change', fill); fill();
    f.append(h('h3', null, 'Buka shift'), h('label', null, 'Terminal', sel), h('label', null, 'Uang awal di laci (Rp)', cash), err,
      h('div', { class: 'dlg-actions' }, h('button', { type: 'button', onclick: () => close(null) }, 'Nanti'), h('button', { type: 'button', class: 'primary', onclick: () => { const v = Number(String(cash.value).replace(',', '.')); if (!(v >= 0)) { err.textContent = 'Uang awal tidak valid.'; return; } close({ terminal_id: Number(sel.value), opening_cash: money(v) }); } }, 'Buka shift')));
  });
  if (!r) return;
  try { const s = await call('POST', kUrl('/shift/open'), r, { timeout: 20 }); S.shift = s.shift || null; await refreshSession(); renderTop(); renderTotals(); toast('Shift dibuka.'); }
  catch (e) { await alertDlg('Shift gagal dibuka', e.message); }
}
async function closeShiftDlg() {
  if (S.queue.length && !await confirmDlg('Antrean belum kosong', 'Ada transaksi belum terkirim. Tutup shift tetap dilanjutkan?', 'Lanjut')) return;
  let sum = null; try { sum = await call('GET', kUrl('/shift/summary'), undefined, { timeout: 20 }); } catch (e) { toast(e.message, true); return; }
  let confirmDiff = false;
  for (;;) {
    const r = await dialog((f, close) => {
      const inputs = (S.denoms || []).map((d) => ({ d, i: h('input', { class: 'q num', inputmode: 'numeric', placeholder: '0', 'aria-label': 'Lembar ' + d }) }));
      const manual = h('input', { class: 'num', inputmode: 'decimal', placeholder: 'atau isi total langsung' }), note = h('input', { placeholder: confirmDiff ? 'Alasan selisih (wajib)' : 'Catatan (opsional)' }), err = h('p', { class: 'err', role: 'alert' });
      const total = h('div', { class: 'sumline big' });
      const calc = () => { const t = manual.value.trim() !== '' ? Number(String(manual.value).replace(',', '.')) || 0 : inputs.reduce((n, x) => n + x.d * (Number(x.i.value) || 0), 0); clear(total).append(h('span', null, 'Total uang dihitung'), h('span', null, 'Rp ' + rp(t))); return t; };
      inputs.forEach((x) => x.i.addEventListener('input', () => { manual.value = ''; calc(); })); manual.addEventListener('input', calc); calc();
      const lines = [];
      if (sum && !S.blind) { for (const [k, lab] of [['opening_cash', 'Uang awal'], ['cash_sales', 'Penjualan tunai'], ['expected_cash', 'Seharusnya di laci']]) if (sum[k] != null) lines.push(h('div', { class: 'sumline' }, h('span', null, lab), h('span', null, 'Rp ' + rp(sum[k])))); }
      f.append(h('h3', null, 'Tutup shift'), ...lines, h('p', { class: 'hint' }, 'Hitung uang tunai di laci:'),
        h('div', { class: 'list' }, inputs.map((x) => h('div', { class: 'payrow' }, h('span', null, 'Rp ' + rp(x.d)), x.i))), manual, total, note, err,
        h('div', { class: 'dlg-actions' }, h('button', { type: 'button', onclick: () => close(null) }, 'Batal'),
          h('button', { type: 'button', class: 'primary', onclick: () => { const t = calc(); if (confirmDiff && !note.value.trim()) { err.textContent = 'Isi alasan selisih.'; return; } close({ counted_cash: money(t), note: note.value.trim(), width: paperCols(), confirm_diff: confirmDiff || undefined }); } }, confirmDiff ? 'Hitungan sudah benar, tutup shift' : 'Tutup shift')));
    });
    if (!r) return;
    try {
      const d = await call('POST', kUrl('/shift/close'), r, { timeout: 30 });
      S.shift = null; renderTop(); renderTotals();
      await dialog((f, close) => f.append(h('h3', null, 'Shift ditutup'), S.blind ? null : h('p', null, 'Selisih: Rp ' + rp(d.difference)), d.text ? h('pre', { class: 'receipt' }, d.text) : null,
        h('div', { class: 'dlg-actions' }, d.text ? h('button', { type: 'button', onclick: async () => { try { await printText(d.text); } catch (e) { toast(e.message, true); } } }, 'Cetak laporan') : null, h('button', { type: 'button', class: 'primary', onclick: () => close(true) }, 'Selesai'))));
      return;
    } catch (e) {
      if (e.status === 428 || (e.status === 422 && confirmDiff)) { confirmDiff = true; toast(e.message, true); continue; }
      await alertDlg('Shift gagal ditutup', e.message); return;
    }
  }
}

/* ---------------- pengaturan ---------------- */
$('#b-set').addEventListener('click', async () => {
  await dialog((f, close) => {
    const on = h('input', { type: 'checkbox' }); on.checked = !!cfg.bridge_on;
    const auto = h('input', { type: 'checkbox' }); auto.checked = !!cfg.auto_print;
    const url = h('input', { value: cfg.bridge_url }), store = h('input', { value: cfg.store, placeholder: 'Judul toko di struk (opsional)' });
    const paper = h('select', null, h('option', { value: '58' }, '58 mm (32 kolom)'), h('option', { value: '80' }, '80 mm (48 kolom)')); paper.value = cfg.paper;
    const ca = h('input', { value: cfg.ca_path, placeholder: 'C:\\Teloka\\root.crt' }), st = h('p', { class: 'hint' });
    f.append(h('h3', null, 'Pengaturan'),
      h('label', null, h('span', null, on, ' Cetak lewat TelokaPrintBridge (bila mati: dialog cetak Windows)')), h('label', null, 'Alamat bridge', url), h('label', null, 'Judul toko untuk bridge', store),
      h('label', null, 'Lebar kertas', paper), h('label', null, h('span', null, auto, ' Cetak otomatis setelah bayar (khusus bridge)')),
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: async () => { cfg.bridge_url = url.value.trim() || 'http://127.0.0.1:8085'; try { await bridge('GET', '/ping', undefined, 5); st.textContent = 'Bridge terhubung.'; } catch (e) { st.textContent = e.message; } } }, 'Tes bridge'), h('button', { type: 'button', onclick: async () => { try { await printText('RT2 tes cetak\n' + new Date().toLocaleString('id-ID') + '\n'); st.textContent = 'Terkirim.'; } catch (e) { st.textContent = e.message; } } }, 'Cetak tes')), st,
      h('label', null, 'Berkas CA HTTPS (PEM)', ca), h('p', { class: 'hint' }, `RT2 v${APP_VERSION} · server ${baseUrl() || '-'}`),
      h('div', { class: 'dlg-actions' }, h('button', { type: 'button', onclick: () => close(null) }, 'Batal'), h('button', { type: 'button', class: 'primary', onclick: () => { cfg.bridge_on = on.checked; cfg.auto_print = auto.checked; cfg.bridge_url = url.value.trim() || 'http://127.0.0.1:8085'; cfg.store = store.value.trim(); cfg.paper = paper.value; cfg.ca_path = ca.value.trim(); saveCfg(); close(true); toast('Pengaturan disimpan.'); } }, 'Simpan')));
  });
});

/* ---------------- mulai ---------------- */
(async function start() {
  if (!inTauri()) { document.body.prepend(h('p', { class: 'err', style: 'padding:1rem' }, 'RT2 harus dijalankan sebagai aplikasi Windows (Tauri), bukan di peramban.')); }
  if (auth.token && auth.boot) await enterApp(false); else showLogin();
})();
