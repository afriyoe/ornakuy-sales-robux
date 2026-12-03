// ==UserScript==
// @name         ORNA KUY — baca pesanan VCGamers
// @namespace    afriyoe.ornakuy
// @version      1.9
// @updateURL    https://raw.githubusercontent.com/afriyoe/ornakuy-sales-robux/main/tools/vcgamers-pesanan.user.js
// @downloadURL  https://raw.githubusercontent.com/afriyoe/ornakuy-sales-robux/main/tools/vcgamers-pesanan.user.js
// @description  Membaca pesanan "Perlu Diproses" di seller VCGamers tiap 1 menit, mengirimnya ke antrian kirim Robux (dashboard Sales Robux), dan menandai pesanan terkirim setelah Robux-nya sampai.
// @match        https://seller.vcgamers.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  // Notifikasi Discord (webhook diisi lewat menu Tampermonkey → "Isi webhook Discord")
  GM_registerMenuCommand('Isi webhook Discord', () => { const t = prompt('URL webhook Discord untuk notifikasi:', GM_getValue('hook', '')); if (t != null) GM_setValue('hook', t.trim()); });
  const alertDc = (text, key, everyMin = 30) => {
    const hook = GM_getValue('hook', ''); if (!hook) return;
    const sent = GM_getValue('alerted', {}); if (key && Date.now() - (sent[key] || 0) < everyMin * 60000) return;
    if (key) { sent[key] = Date.now(); GM_setValue('alerted', sent); }
    fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '🤖 ORNA KUY (VCGamers): ' + text }) }).catch(() => {});
  };
  // halaman login / bukan Daftar Penjualan: beri tahu kalau seller ter-logout, selain itu diam
  if (!/\/seller\/toko\/daftar-penjualan/.test(location.pathname)) {
    if (/login|masuk|signin|auth/i.test(location.href)) alertDc('⚠️ Seller VCGamers ter-logout — login ulang supaya pesanan tetap diproses', 'logout', 30);
    return;
  }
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
  const isProses = b => /proses|kirim/i.test(b.textContent) && !/hubungi/i.test(b.textContent);
  function rowOf(order, want = isProses) {
    const cand = [...document.querySelectorAll('div,tr,li,section,article')].filter(e => {
      const t = (e.textContent || '').replace(/\s/g, '');
      return t.includes(order) && /UsernameRoblox/i.test(t) && [...e.querySelectorAll('button,a')].some(want);
    });
    // buang kandidat yang memuat ID pesanan lain (berarti itu daftar, bukan satu baris)
    const one = cand.filter(e => ((e.textContent || '').replace(/\s/g, '').match(/TRX[A-Z]*-\d{6,}/g) || []).length === 1);
    return (one.length ? one : cand).sort((a, b) => a.textContent.length - b.textContent.length)[0] || null;
  }
  // Catatan kerja ke GitHub (vcg-log.json) supaya kelihatan di dashboard kalau ada yang gagal
  const logs = [];
  const note = (order, step, ok, msg) => { if (!ok) alertDc(`❌ ${step} ${order}: ${msg}`, step + order, 20); logs.push({ at: new Date().toISOString(), order, step, ok, msg: String(msg || '').slice(0, 200) }); say(`${step} ${ok ? '✓' : '✗'} ${msg || ''}`); };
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
  const clickable = e => e.closest('a,button,[role="button"],li') || e;
  const waitFor = async (fn, ms = 8000) => { for (let t = 0; t < ms; t += 150) { const v = fn(); if (v) return v; await sleep(150); } return null; };
  const tabBtn = name => [...document.querySelectorAll('button')].find(b => new RegExp('^' + name).test((b.textContent || '').trim()));
  async function openTab(name) { const b = tabBtn(name); if (b) { b.click(); await sleep(1200); } }
  // Chat lewat tombol "Hubungi" di tab Dikirim (pesanan yang sudah diproses) → chat pembeli + kartu pesanan terbuka
  async function chatSend(order, blob, text) {
    await openTab('Dikirim');
    const isHub = b => /hubungi/i.test(b.textContent);
    let row = await waitFor(() => rowOf(order, isHub), 6000);
    if (!row) {  // daftar belum diperbarui → cari pakai kolom Pencarian (nomor TRXOD)
      const inp = [...document.querySelectorAll('input')].find(i => /cari nomor/i.test(i.placeholder || ''));
      if (inp) {
        setText(inp, order);
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        row = await waitFor(() => rowOf(order, isHub), 8000);
      }
    }
    if (!row) throw new Error('pesanan belum muncul di tab Dikirim');
    [...row.querySelectorAll('button,a')].find(isHub).click();
    const box = await waitFor(() => [...document.querySelectorAll('input,textarea')].filter(visible).find(e => /tulis pesan/i.test(e.placeholder || '')), 8000);
    if (!box) throw new Error('kolom Tulis pesan tidak muncul');
    // pastikan chat yang terbuka memuat ID pesanan ini
    const comp = await waitFor(() => { let c = box; for (let i = 0; i < 12 && c && !c.textContent.replace(/\s/g, '').includes(order); i++) c = c.parentElement; return c; }, 5000);
    if (!comp) throw new Error('chat yang terbuka tidak memuat ID pesanan ini — dibatalkan');
    const bar = (() => { let p = box; for (let i = 0; i < 6 && p; i++, p = p.parentElement) { const bs = [...p.querySelectorAll('button,[role="button"]')].filter(visible); if (bs.length >= 3) return { p, bs }; } return null; })();
    if (!bar) throw new Error('ikon lampiran tidak ketemu');
    const sendBtn = () => { const bs = [...bar.p.querySelectorAll('button,[role="button"]')].filter(visible); return bs[bs.length - 1]; };
    if (blob) {
      const orig = HTMLInputElement.prototype.click; let hit = false;
      const put = inp => { const dt = new DataTransfer(); dt.items.add(new File([blob], 'bukti.jpg', { type: 'image/jpeg' })); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); hit = true; };
      HTMLInputElement.prototype.click = function () { if (this.type === 'file') { put(this); HTMLInputElement.prototype.click = orig; return; } return orig.call(this); };
      bar.bs[0].click(); await sleep(700);
      HTMLInputElement.prototype.click = orig;
      if (!hit) { const inp = [...document.querySelectorAll('input[type="file"]')].pop(); if (inp) { put(inp); await sleep(700); } }
      if (!hit) throw new Error('gagal melampirkan gambar bukti');
      await sleep(500);
      sendBtn().click(); await sleep(1500);   // gambar terkirim dulu
    }
    setText(box, text); await sleep(250);
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    await sleep(700);
    if ((box.value || '').trim()) { sendBtn().click(); await sleep(800); }
    if ((box.value || '').trim()) throw new Error('pesan teks tidak terkirim');
    return true;
  }
  // Klik tombol kirim pesanan di baris pesanan itu, lalu tombol konfirmasi di jendela yang muncul
  async function markShipped(order) {
    const row = rowOf(order);
    if (!row) throw new Error('baris pesanan tidak ketemu di halaman');
    const btn = [...row.querySelectorAll('button,a')].find(b => /kirim|proses/i.test(b.textContent) && !/hubungi/i.test(b.textContent));
    if (!btn) throw new Error('tombol Proses/Kirim tidak ketemu');
    btn.click();
    // tunggu jendela Konfirmasi lalu klik "Kirim Pesanan" (bukan tombol Proses lain di halaman)
    const CONF = [/^kirim pesanan$/i, /^konfirmasi( pesanan)?$/i, /^ya,?\s*(kirim|proses|konfirmasi)/i, /^(kirim|proses)( sekarang)?$/i];
    const ok = await waitFor(() => {
      const bs = [...document.querySelectorAll('button,[role="button"]')].filter(b => visible(b) && b !== btn && !row.contains(b) && !/batal|hubungi|kembali|tutup/i.test(b.textContent));
      for (const re of CONF) { const b = bs.find(b => re.test(b.textContent.trim())); if (b) return b; }
      return null;
    }, 8000);
    if (!ok) throw new Error('jendela Konfirmasi / tombol Kirim Pesanan tidak muncul');
    ok.click();
    const gone = await waitFor(() => !document.body.innerText.replace(/\s/g, '').includes(order) || /berhasil/i.test(document.body.innerText), 8000);
    return gone ? 'klik Proses → Kirim Pesanan (berhasil)' : 'klik Proses → Kirim Pesanan (belum terkonfirmasi, dicek lagi)';
  }
  const LOAD = Date.now(), TAB = sessionStorage.ornaTab || (sessionStorage.ornaTab = Math.random().toString(36).slice(2));
  async function tick() {
    try {
      // hanya 1 tab VCGamers yang boleh bekerja (2 tab bersamaan saling mengganggu)
      const lk = GM_getValue('lock', {});
      if (lk.tab && lk.tab !== TAB && Date.now() - lk.at < 120000) { say('tab VCGamers lain sedang bekerja — tab ini diam'); setTimeout(tick, 15000); return; }
      GM_setValue('lock', { tab: TAB, at: Date.now() });
      {
        await openTab('Perlu Diproses');
        const orders = parse(document.body.innerText);
        let done = GM_getValue('marked2', {});
        const chatQ = GM_getValue('chatQ', {});   // pesanan yang sudah diproses & menunggu chat: {order: {state, bukti, n}}
        for (const o of orders.slice(0, 5)) {
          const d = done[o.order];
          if (d && (d.n >= 3 || Date.now() - d.t < 30000)) { if (d.n >= 3 && !d.warned) { note(o.order, 'proses', false, 'sudah dicoba 3x tapi masih di Perlu Diproses — klik Proses manual'); d.warned = 1; } continue; }
          const st = await statusOf(o.order).catch(e => { note(o.order, 'status', false, e.message); return null; });
          if (!st || !['terkirim', 'tertahan'].includes(st.state)) continue;
          // 1) proses dulu (menjaga kecepatan kirim toko), juga untuk yang tertahan/limit
          let okProses = false;
          try { const m = await markShipped(o.order); okProses = true; note(o.order, 'proses', true, (d ? `ulang ke-${d.n + 1}: ` : '') + m); }
          catch (e) { note(o.order, 'proses', false, e.message); }
          done[o.order] = { t: Date.now(), n: (d ? d.n : 0) + 1 };
          // SS & pesan baru dikirim setelah pesanan terkonfirmasi (pindah ke tab Dikirim)
          if (okProses && !GM_getValue('chatted', []).includes(o.order) && !chatQ[o.order]) chatQ[o.order] = { state: st.state, bukti: st.bukti || '', n: 0, t: Date.now() };
        }
        done = Object.fromEntries(Object.entries(done).filter(([, v]) => Date.now() - v.t < 3 * 864e5));
        GM_setValue('marked2', done);
        // 2) chat pembeli dari tab Dikirim (tombol Hubungi)
        if (!GM_getValue('chatOff', false)) {
          for (const [order, q] of Object.entries(chatQ).slice(0, 3)) {
            try {
              const blob = q.bukti ? await shotBlob(order, q.bukti) : null;
              await chatSend(order, blob, q.state === 'terkirim' ? GM_getValue('msgOk', MSG_OK_DEF) : GM_getValue('msgLimit', MSG_LIMIT_DEF));
              const c = GM_getValue('chatted', []); c.push(order); GM_setValue('chatted', c.slice(-300));
              delete chatQ[order];
              note(order, 'chat', true, blob ? 'bukti + pesan terkirim' : 'pesan terkirim (tanpa bukti)');
            } catch (e) {
              q.n++; q.t = q.t || Date.now();
              const tooLong = Date.now() - q.t > 2 * 3600e3;
              if (q.n === 1 || q.n % 4 === 0 || tooLong) note(order, 'chat', false, `SS BELUM TERKIRIM (percobaan ${q.n}): ${e.message}` + (tooLong ? ' — sudah 2 jam, kirim manual!' : ' — dicoba lagi otomatis'));
              if (tooLong) delete chatQ[order];
            }
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            // kosongkan kolom Pencarian supaya pesanan baru tetap terlihat
            const inp = [...document.querySelectorAll('input')].find(i => /cari nomor/i.test(i.placeholder || ''));
            if (inp && inp.value) { setText(inp, ''); inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })); await sleep(800); }
            GM_setValue('lock', { tab: TAB, at: Date.now() });
          }
        }
        GM_setValue('chatQ', chatQ);
        if (Object.keys(chatQ).length === 0) await openTab('Perlu Diproses');
        await flushLog().catch(() => {});
        const sig = JSON.stringify(orders.map(o => o.order).sort());
        if (sig !== GM_getValue('lastSig', '') || Date.now() - GM_getValue('lastAt', 0) > 10 * 60000) {
          await write(orders);
          GM_setValue('lastSig', sig); GM_setValue('lastAt', Date.now());
        }
        say(`${orders.length} pesanan perlu diproses · dicek ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
      }
    } catch (e) { say('gagal: ' + e.message); }
    if (Date.now() - LOAD > 10 * 60000) location.reload();   // muat ulang penuh tiap 10 menit
    else setTimeout(tick, 8000);                              // cek tiap 8 detik tanpa reload
  }
  say('menunggu halaman…');
  setTimeout(tick, 5000);
})();
