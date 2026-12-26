'use strict';
export const $ = (s, r = document) => r.querySelector(s);
export function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else e.setAttribute(k, String(v));
  }
  for (const c of kids.flat()) { if (c === null || c === undefined || c === false) continue; e.append(c.nodeType ? c : document.createTextNode(String(c))); }
  return e;
}
export const clear = (e) => { while (e.firstChild) e.removeChild(e.firstChild); return e; };
/** Uang: string/angka "15000.00" => "15.000". */
export const rp = (v) => (Number(v) || 0).toLocaleString('id-ID', { maximumFractionDigits: 0 });
export const qty = (v) => (Number(v) || 0).toLocaleString('id-ID', { maximumFractionDigits: 4 });
export const money = (n) => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);
export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
let tt = 0;
export function toast(msg, bad = false) {
  const t = $('#toast'); t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false;
  clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 2800);
}
/** Dialog: render(form, close) mengisi isi dialog; mengembalikan promise yang selesai saat ditutup. */
export function dialog(render) {
  const d = $('#dlg'), f = $('#dlg-body');
  if (d.open) d.close();
  return new Promise((resolve) => {
    clear(f);
    // append() bawaan menulis "null" sebagai teks: saring dulu
    f.append = (...kids) => HTMLElement.prototype.append.call(f, ...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
    let result;
    const close = (v) => { result = v; if (d.open) d.close(); };
    render(f, close);
    const onClose = () => { d.removeEventListener('close', onClose); resolve(result); };
    d.addEventListener('close', onClose);
    f.addEventListener('submit', (e) => e.preventDefault(), { once: false });
    d.showModal();
  });
}
export const closeDialog = () => { const d = $('#dlg'); if (d.open) d.close(); };
export const confirmDlg = (title, text, okLabel = 'Ya') => dialog((f, close) => f.append(h('h3', null, title), h('p', null, text),
  h('div', { class: 'dlg-actions' }, h('button', { type: 'button', onclick: () => close(false) }, 'Batal'), h('button', { type: 'button', class: 'primary', onclick: () => close(true) }, okLabel))));
export const alertDlg = (title, text) => dialog((f, close) => f.append(h('h3', null, title), h('p', null, text), h('div', { class: 'dlg-actions' }, h('button', { type: 'button', class: 'primary', onclick: () => close(true) }, 'Tutup'))));
export function promptDlg(title, label, value = '', opts = {}) {
  return dialog((f, close) => {
    const i = h('input', { value, type: opts.type || 'text', inputmode: opts.inputmode || null, placeholder: opts.placeholder || null });
    const go = () => close(i.value.trim());
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    f.append(h('h3', null, title), h('label', null, label, i), h('div', { class: 'dlg-actions' }, h('button', { type: 'button', onclick: () => close(null) }, 'Batal'), h('button', { type: 'button', class: 'primary', onclick: go }, 'OK')));
    setTimeout(() => { i.focus(); i.select(); }, 30);
  });
}
