// ==UserScript==
// @name         ORNA KUY — baca pesanan VCGamers
// @namespace    afriyoe.ornakuy
// @version      1.3
// @updateURL    https://raw.githubusercontent.com/afriyoe/ornakuy-sales-robux/main/tools/vcgamers-pesanan.user.js
// @downloadURL  https://raw.githubusercontent.com/afriyoe/ornakuy-sales-robux/main/tools/vcgamers-pesanan.user.js
// @description  Membaca pesanan "Perlu Diproses" di seller VCGamers tiap 1 menit, mengirimnya ke antrian kirim Robux (dashboard Sales Robux), dan menandai pesanan terkirim setelah Robux-nya sampai.
// @match        https://seller.vcgamers.com/seller/toko/daftar-penjualan*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  const REPO = 'afriyoe/ornakuy-sales-robux', BRANCH = 'robux-status', FILE = 'vcg-orders.json';
  const EVERY = 60 * 1000;
  const askToken = () => { const t = prompt('Token GitHub (sama dengan di dashboard Sales Robux → Antrian kirim → Pengaturan):', GM_getValue('token', '')); if (t != null) GM_setValue('token', t.trim()); };
  GM_registerMenuCommand('Isi token GitHub', askToken);
  // Pesan ke pembeli (dikirim bersama screenshot hasil kirim Robux)
  const MSG_OK_DEF = 'done ya ka, bantu bintang 5 nya dan ingat toko mimin ROBLOXKU ya';
  const MSG_LIMIT_DEF = 'hai kak, akun nya limit nih, bantu komplain untuk cancel ya kak biar saldonya langsung balik ke kakak';
  GM_registerMenuCommand('Ubah pesan sukses', () => { const t = prompt('Pesan setelah Robux terkirim:', GM_getValue('msgOk', MSG_OK_DEF)); if (t) GM_setValue('msgOk', t); });
  GM_registerMenuCommand('Ubah pesan limit', () => { const t = prompt('Pesan kalau akun pembeli limit:', GM_getValue('msgLimit', MSG_LIMIT_DEF)); if (t) GM_setValue('msgLimit', t); });
  GM_registerMenuCommand('Chat otomatis ON/OFF', () => { GM_setValue('chatOff', !GM_getValue('chatOff', false)); alert('Chat otomatis ' + (GM_getValue('chatOff', false) ? 'MATI' : 'NYALA')); });
  if (!GM_getValue('token', '')) askToken();

  const badge = document.createElement('div');
  badge.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:99999;background:#14161c;color:#fff;font:12px sans-serif;padding:8px 12px;border-radius:10px;opacity:.9';
  document.body.appendChild(badge);
  const say = t => { badge.textContent = '🤖 ORNA KUY: ' + t; };

  const toNum = s => /^\d{1,3}([.,]\d{3})+$/.test(s) ? +s.replace(/[.,]/g, '') : Math.round(parseFloat(String(s).replace(',', '.')) || 0);
  function parse(text) {
    const t = text.replace(/-\s*\n\s*/g, '-');
    const ids = [...t.matchAll(/TRX[A-Z]*-\d{6,}-[A-F0-9]{6,}(?:-[A-F0-9]{6,})?/g)];
    return ids.map((m, i) => {
      const part = t.slice(m.index, ids[i + 1] ? ids[i + 1].index : undefined);
      const rb = part.match(/(\d{1,3}(?:[.,]\d{3})+|\d+)\s*Robux/i), rp = part.match(/Rp\s?([\d.,]+)/i);
      return { order: m[0], user: (part.match(/Username Roblox\s*:\s*(\S+)/i) || [])[1] || '', display: (part.match(/Display Name\s*:\s*(\S+)/i) || [])[1] || '',
        robux: rb ? toNum(rb[1]) : 0, pendapatan: rp ? Math.round(toNum(rp[1]) * 0.96) : 0 };
    }).filter(o => o.user && o.robux);
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const b64 = s => btoa(unescape(encodeURIComponent(s)));
  async function gh(path, opt) {
    return fetch(`https://api.github.com/repos/${REPO}/contents/${path}`, { ...opt, headers: { Authorization: 'Bearer ' + GM_getValue('token', ''), Accept: 'application/vnd.github+json' } });
  }
  async function write(orders) {
    const body = JSON.stringify({ at: new Date().toISOString(), orders }, null, 1);
    for (let i = 0; i < 3; i++) {
      const cur = await gh(`${FILE}?ref=${BRANCH}&t=${Date.now()}`, { cache: 'no-store' });
      const sha = cur.ok ? (await cur.json()).sha : undefined;
      const r = await gh(FILE, { method: 'PUT', body: JSON.stringify({ message: 'pesanan VCGamers', content: b64(body), branch: BRANCH, sha }) });
      if (r.ok) return true;
      if (r.status === 404) throw new Error('branch robux-status belum ada — jalankan sekali tombol Tes contoh di dashboard');
      if (r.status === 401 || r.status === 403) throw new Error('token ditolak (' + r.status + ')');
      await sleep(1500);
    }
    throw new Error('gagal menyimpan');
  }
  const safeId = o => String(o || '').replace(/[^\w-]/g, '').slice(0, 80);
  async function statusOf(order) {
    const r = await fetch(`https://api.github.com/repos/${REPO}/contents/${safeId(order)}/status.json?ref=${BRANCH}&t=${Date.now()}`,
      { headers: { Authorization: 'Bearer ' + GM_getValue('token', ''), Accept: 'application/vnd.github.raw+json' }, cache: 'no-store' });
    return r.ok ? r.json() : null;
  }
  async function shotBlob(order, name) {
    const r = await fetch(`https://api.github.com/repos/${REPO}/contents/${safeId(order)}/${name}?ref=${BRANCH}`,
      { headers: { Authorization: 'Bearer ' + GM_getValue('token', ''), Accept: 'application/vnd.github.raw+json' } });
    return r.ok ? r.blob() : null;
  }
  const visible = e => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  // Baris pesanan = elemen terkecil yang memuat ID pesanan (boleh terpotong ke beberapa baris) + tombol aksi
  function rowOf(order) {
    const cand = [...document.querySelectorAll('div,tr,li,section,article')].filter(e => {
      const t = (e.textContent || '').replace(/\s/g, '');
      return t.includes(order) && /UsernameRoblox/i.test(t) && [...e.querySelectorAll('button,a')].some(b => /proses|kirim/i.test(b.textContent) && !/hubungi/i.test(b.textContent));
    });
    // buang kandidat yang memuat ID pesanan lain (berarti itu daftar, bukan satu baris)
    const one = cand.filter(e => ((e.textContent || '').replace(/\s/g, '').match(/TRX[A-Z]*-\d{6,}/g) || []).length === 1);
    return (one.length ? one : cand).sort((a, b) => a.textContent.length - b.textContent.length)[0] || null;
  }
  // Catatan kerja ke GitHub (vcg-log.json) supaya kelihatan di dashboard kalau ada yang gagal
  const logs = [];
  const note = (order, step, ok, msg) => { logs.push({ at: new Date().toISOString(), order, step, ok, msg: String(msg || '').slice(0, 200) }); say(`${step} ${ok ? '✓' : '✗'} ${msg || ''}`); };
  async function flushLog() {
    if (!logs.length) return;
    const cur = await gh(`vcg-log.json?ref=${BRANCH}&t=${Date.now()}`, { cache: 'no-store' });
    let old = [], sha;
    if (cur.ok) { const j = await cur.json(); sha = j.sha; try { old = JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\n/g, ''))))); } catch (e) {} }
    await gh('vcg-log.json', { method: 'PUT', body: JSON.stringify({ message: 'log VCGamers', content: b64(JSON.stringify(old.concat(logs).slice(-60), null, 1)), branch: BRANCH, sha }) });
    logs.length = 0;
  }
  function setText(el, text) {
    el.focus();
    if (el.isContentEditable) { document.execCommand('selectAll', false); document.execCommand('insertText', false, text); return; }
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const sendBtnNear = el => {
    let p = el;
    for (let i = 0; i < 5 && p; i++, p = p.parentElement) {
      const b = [...p.querySelectorAll('button')].filter(visible).find(b => /kirim|send/i.test(b.textContent + ' ' + (b.getAttribute('aria-label') || '')) || (!b.textContent.trim() && b.querySelector('svg')));
      if (b) return b;
    }
    return null;
  };
  // Buka chat pesanan → kirim screenshot bukti + pesan
  async function chatSend(order, blob, text) {
    const row = rowOf(order);
    if (!row) throw new Error('baris pesanan tidak ketemu di halaman');
    const hub = [...row.querySelectorAll('button,a')].find(b => /hubungi|chat/i.test(b.textContent + ' ' + (b.getAttribute('aria-label') || '')));
    if (!hub) throw new Error('tombol Hubungi tidak ketemu (tombol: ' + [...row.querySelectorAll('button,a')].map(b => b.textContent.trim()).filter(Boolean).join(' | ') + ')');
    hub.click(); await sleep(3500);
    const box = [...document.querySelectorAll('textarea,[contenteditable="true"],input[type="text"]')].filter(visible).filter(e => !/cari|search|TRXOD/i.test(e.placeholder || '')).pop();
    if (!box) throw new Error('kolom chat tidak ketemu');
    if (blob) {
      const inp = [...document.querySelectorAll('input[type="file"]')].filter(i => !i.accept || /image/.test(i.accept)).pop();
      if (inp) {
        const dt = new DataTransfer(); dt.items.add(new File([blob], 'bukti.jpg', { type: 'image/jpeg' }));
        inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(3000);
        const up = [...document.querySelectorAll('button')].filter(visible).find(b => /^(kirim|send|unggah|upload)$/i.test(b.textContent.trim()));
        if (up) { up.click(); await sleep(3000); }
      }
    }
    setText(box, text); await sleep(500);
    const sb = sendBtnNear(box);
    if (sb) sb.click(); else box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    await sleep(2500);
    return true;
  }
  // Klik tombol kirim pesanan di baris pesanan itu, lalu tombol konfirmasi di jendela yang muncul
  async function markShipped(order) {
    const row = rowOf(order);
    if (!row) throw new Error('baris pesanan tidak ketemu di halaman');
    const btn = [...row.querySelectorAll('button,a')].find(b => /kirim|proses/i.test(b.textContent) && !/hubungi/i.test(b.textContent));
    if (!btn) throw new Error('tombol Proses/Kirim tidak ketemu');
    btn.click(); await sleep(2500);
    const ok = [...document.querySelectorAll('button')].filter(b => visible(b) && b !== btn && /^(kirim|ya|konfirmasi|proses|selesai|lanjut)/i.test(b.textContent.trim())).pop();
    if (ok) { ok.click(); await sleep(3000); }
    return ok ? 'klik ' + btn.textContent.trim() + ' → ' + ok.textContent.trim() : 'klik ' + btn.textContent.trim() + ' (tanpa jendela konfirmasi)';
  }
  async function tick() {
    try {
      const tab = [...document.querySelectorAll('button,a,div,span')].find(e => /^Perlu Diproses/.test((e.textContent || '').trim()) && e.children.length <= 2);
      if (tab) { tab.click(); await sleep(4000); }
      const orders = parse(document.body.innerText);
      // pesanan yang Robux-nya sudah terkirim (status dari robot VSPhone) → tandai di VCGamers
      const done = GM_getValue('marked', []);
      let marked = 0;
      for (const o of orders) {
        if (done.includes(o.order) || marked >= 3) continue;
        const st = await statusOf(o.order).catch(() => null);
        if (!st || !['terkirim', 'tertahan'].includes(st.state)) continue;
        const chatted = GM_getValue('chatted', []);
        if (!chatted.includes(o.order) && !GM_getValue('chatOff', false)) {
          try {
            const blob = st.bukti ? await shotBlob(o.order, st.bukti) : null;
            await chatSend(o.order, blob, st.state === 'terkirim' ? GM_getValue('msgOk', MSG_OK_DEF) : GM_getValue('msgLimit', MSG_LIMIT_DEF));
            chatted.push(o.order); GM_setValue('chatted', chatted.slice(-300));
            note(o.order, 'chat', true, `ke ${o.display || o.user}${blob ? ' + bukti' : ' (tanpa bukti)'}`);
          } catch (e) { note(o.order, 'chat', false, e.message); }
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(1500);
        }
        // pesanan tetap diproses/dikirim di VCGamers walau Robux tertahan (pembeli diminta komplain batal),
        // supaya kecepatan kirim toko terjaga
        try { note(o.order, 'proses', true, await markShipped(o.order)); done.push(o.order); marked++; }
        catch (e) { note(o.order, 'proses', false, e.message); }
      }
      GM_setValue('marked', done.slice(-300));
      await flushLog().catch(() => {});
      if (marked) say(`${marked} pesanan ditandai terkirim di VCGamers`);
      const sig = JSON.stringify(orders.map(o => o.order).sort());
      if (sig !== GM_getValue('lastSig', '') || Date.now() - GM_getValue('lastAt', 0) > 10 * 60000) {
        await write(orders);
        GM_setValue('lastSig', sig); GM_setValue('lastAt', Date.now());
      }
      say(`${orders.length} pesanan perlu diproses · dicek ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`);
    } catch (e) { say('gagal: ' + e.message); }
    setTimeout(() => location.reload(), EVERY);   // muat ulang supaya pesanan baru ikut terbaca
  }
  say('menunggu halaman…');
  setTimeout(tick, 8000);
})();
