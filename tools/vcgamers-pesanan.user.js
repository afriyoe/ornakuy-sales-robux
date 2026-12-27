// ==UserScript==
// @name         ORNA KUY — baca pesanan VCGamers
// @namespace    afriyoe.ornakuy
// @version      7.0
// @updateURL    https://raw.githubusercontent.com/afriyoe/ornakuy-sales-robux/main/tools/vcgamers-pesanan.user.js
// @downloadURL  https://raw.githubusercontent.com/afriyoe/ornakuy-sales-robux/main/tools/vcgamers-pesanan.user.js
// @description  Membaca pesanan "Perlu Diproses" di seller VCGamers tiap 1 menit, mengirimnya ke antrian kirim Robux (dashboard Sales Robux), dan menandai pesanan terkirim setelah Robux-nya sampai.
// @match        https://seller.vcgamers.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @connect      *
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  // MODE BELAJAR API CHAT: merekam alamat & STRUKTUR (nama kolom saja, tanpa isi chat) dari permintaan chat halaman VCGamers
  // → vcg-chat-api.json di GitHub, supaya balasan cepat otomatis bisa dibuat. Isi chat pembeli TIDAK disimpan.
  // ===== KOMPLAIN PEMBELI =====
  // Belajar alamat API daftar komplain saat halaman Komplain VCGamers dibuka sekali, lalu dicek otomatis tiap 2 menit.
  // Semua ID TRXOD di daftar komplain → komplain.json (dashboard memasukkannya ke Tim Sales sesuai status kirim).
  const TRX_RE = /TRXOD-\d{9,11}-[0-9A-F]{8}-[0-9A-F]{8}/gi;
  function kompSeen(url, json, method) {
    try {
      if (String(method || 'GET').toUpperCase() === 'GET' && json) GM_setValue('kompUrl', String(new URL(url, location.href)));
      const ids = [...new Set((JSON.stringify(json || '').match(TRX_RE) || []).map(x => x.toUpperCase()))];
      if (ids.length) kompAdd(ids);
    } catch (e) {}
  }
  async function kompAdd(ids, selesai, batas, uid) {
    const m = GM_getValue('kompIds2', {}), baru = ids.filter(i => !m[i] || m[i] === 'pending');
    const sel = (selesai || []).filter(i => m[i] !== 'done');
    const dlLama = GM_getValue('kompDl', {}), dl = Object.fromEntries(Object.entries(batas || {}).filter(([k, v]) => v && dlLama[k] !== v));
    const uLama = GM_getValue('kompUid', {}), ud = Object.fromEntries(Object.entries(uid || {}).filter(([k, v]) => v && uLama[k] !== v));
    if (!baru.length && !sel.length && !Object.keys(dl).length && !Object.keys(ud).length) return;
    const simpan = () => { GM_setValue('kompDl', Object.assign(GM_getValue('kompDl', {}), dl)); GM_setValue('kompUid', Object.assign(GM_getValue('kompUid', {}), ud)); const n = GM_getValue('kompIds2', {}); baru.forEach(i => { if (n[i] !== 'done') n[i] = Date.now(); }); sel.forEach(i => { n[i] = 'done'; }); GM_setValue('kompIds2', n); };
    baru.forEach(i => { if (!m[i]) m[i] = 'pending'; }); GM_setValue('kompIds2', m);   // 'pending' = belum tersimpan di GitHub → dicoba lagi
    try {
      const tok = GM_getValue('token', ''); if (!tok) return;
      for (let a = 0; a < 5; a++) {
        const api = `https://api.github.com/repos/afriyoe/ornakuy-sales-robux/contents/komplain.json`;
        const cur = await fetch(api + '?ref=robux-status&t=' + Date.now(), { headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' });
        let sha, data = { items: {} };
        if (cur.ok) { const j = await cur.json(); sha = j.sha; try { data = JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\n/g, ''))))); } catch (e) {} }
        data.items = data.items || {};
        let ch = false;
        for (const i of baru) if (!data.items[i]) { data.items[i] = { at: Date.now() }; ch = true; }
        for (const i of sel) if (data.items[i] && !data.items[i].done) { data.items[i].done = Date.now(); ch = true; }
        for (const [i, v] of Object.entries(dl)) if (data.items[i] && data.items[i].deadline !== v) { data.items[i].deadline = v; ch = true; }
        for (const [i, v] of Object.entries(ud)) if (data.items[i] && data.items[i].uuid !== v) { data.items[i].uuid = v; ch = true; }   // id ruang komplain (untuk link langsung)   // batas waktu respon VCGamers (WIB)   // sudah dijawab / selesai di VCGamers
        for (const k of Object.keys(data.items)) if (Date.now() - (data.items[k].at || 0) > 14 * 864e5) { delete data.items[k]; ch = true; }
        if (!ch) { simpan(); return; }
        const r = await fetch(api, { method: 'PUT', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: 'komplain pembeli', branch: 'robux-status', sha, content: btoa(unescape(encodeURIComponent(JSON.stringify(data, null, 1)))) }) });
        if (r.ok) { simpan(); return; }
        await new Promise(res => setTimeout(res, 1500));
      }
    } catch (e) {}
  }
  // true = penjual sudah merespon komplain ini di VCGamers (dari mana pun: bot, HP, atau manual)
  async function kompDijawab(uuid) {
    try {
      const r = await fetch(`https://apis.vcgamers.com/api/moderation/${uuid}/messages`, { credentials: 'include', cache: 'no-store' });
      if (!r.ok) return false;
      const j = await r.json(), a = Array.isArray(j.data) ? j.data : ((j.data && (j.data.data || j.data.items || j.data.messages)) || []);
      return a.some(m => m.sender_type === 'SELLER' && /Respon Penjual|WAITING_BUYER_CONFIRMATION/i.test(String(m.message || '')));
    } catch (e) { return false; }
  }
  // 🔁 Muat ulang penuh tiap 1 jam: semua komplain "Dalam Proses" dicocokkan lagi dengan komplain.json → yang kelewat dimasukkan, yang sudah dijawab ditandai selesai
  async function kompAudit() {
    if (Date.now() - GM_getValue('kompAuditAt', 0) < 3600e3) return;
    GM_setValue('kompAuditAt', Date.now());
    try {
      const tok = GM_getValue('token', ''); if (!tok) return;
      const cur = await fetch(`https://api.github.com/repos/afriyoe/ornakuy-sales-robux/contents/komplain.json?ref=robux-status&t=${Date.now()}`, { headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' });
      let items = {}; if (cur.ok) { const j = await cur.json(); try { items = JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\n/g, ''))))).items || {}; } catch (e) {} }
      const kid = GM_getValue('kompIds2', {}), sebelum = Object.keys(items);
      GM_setValue('kompIds2', Object.fromEntries(Object.entries(kid).filter(([T, v]) => v === 'done' && items[T] && items[T].done)));   // cache lokal dikosongkan → dicek ulang semua
      window.__kompAt = 0; await kompTick();
      const map = GM_getValue('kompUuid', {}), now = GM_getValue('kompIds2', {});
      const kelewat = Object.keys(now).filter(T => now[T] !== 'done' && !sebelum.includes(T));
      say(`🔁 cek ulang komplain: ${kelewat.length ? kelewat.length + ' kelewat, sudah dimasukkan' : 'tidak ada yang kelewat'}`);
      if (kelewat.length) alertDc(`🔁 Cek ulang komplain: **${kelewat.length} komplain kelewat** dan sekarang sudah masuk dashboard/Tim Sales:\n` + kelewat.map(T => '• ' + T).join('\n'), 'kompaudit', 1);
      void map;
    } catch (e) { say('cek ulang komplain: ' + e.message); }
  }
  // komplain masuk SETELAH bukti terkirim → chat pembeli: robux sudah dikirim, mohon batalkan komplain (sekali per pesanan)
  async function kompMintaBatal(ids) {
    try {
      const mb = GM_getValue('kompMinta', {}), members = GM_getValue('members', {}), chatted = GM_getValue('chatted', []);
      if (!kqItems || !kqItems.length) await kqStatus();
      for (const T of ids) {
        if (mb[T]) continue;
        const x = (kqItems || []).find(o => String(o.order).toUpperCase() === T);
        if (!x || x.status !== 'terkirim') continue;                                         // belum terkirim → ikut pesan bukti nanti
        const m = (members[x.order] || members[T] || {}).m;
        if (!m || !chatted.some(k => String(k).toUpperCase().startsWith(T))) continue;     // bukti belum dikirim → digabung nanti
        const tp = await replyTemplates();
        const text = tutorSekali(tp, 'o' + x.order, pickReply(tp, 'minta_batal_komplain', 'k' + T, { user: x.timTo || x.user }));
        await apiChat(m, null, text);
        mb[T] = Date.now(); GM_setValue('kompMinta', mb);
        note(x.order, 'komplain-minta-batal', true, 'chat: ' + text.slice(0, 150));
      }
    } catch (e) { say('minta batal komplain: ' + e.message); }
  }
  async function kompTick() {
    if (Date.now() - (window.__kompAt || 0) < 120000) return;
    window.__kompAt = Date.now();
    // halaman komplain sedang terbuka → baca ID langsung dari halaman
    if (/complain|komplain|dispute/i.test(location.href)) { const ids = (document.body.innerText.match(TRX_RE) || []).map(x => x.toUpperCase()); if (ids.length) kompAdd([...new Set(ids)]); }
    // daftar komplain "Dalam Proses" langsung dari API VCGamers: id komplain ↔ ID transaksi
    try {
      const arr = []; let ok = true;
      for (let pg = 1; pg <= 6; pg++) {
        const r = await fetch(`https://apis.vcgamers.com/api/moderation/list?as=seller&status=1&page=${pg}&limit=25`, { credentials: 'include', cache: 'no-store' });
        const j = r.ok ? await r.json() : null, a = j && (Array.isArray(j.data) ? j.data : (j.data && (j.data.data || j.data.items)));
        if (!Array.isArray(a)) { ok = false; break; }
        arr.push(...a); if (a.length < 25) break;
      }
      const map = GM_getValue('kompUuid', {}), ids = [], aktif = {}, batas = {};
      for (const o of arr) { const t = (JSON.stringify(o).match(TRX_RE) || [])[0]; if (t && o.id) { const T = t.toUpperCase(); map[T] = o.id; aktif[T] = o.id; if (o.deadline_datetime) batas[T] = String(o.deadline_datetime); } }
      GM_setValue('kompUuid', map); GM_setValue('kompUrl', 'api'); if (ok) GM_setValue('kompAktif', Object.keys(aktif));
      // sudah dijawab penjual (ada pesan "Respon Penjual" di ruang komplain) atau sudah tidak ada di "Dalam Proses" → selesai
      const kid = GM_getValue('kompIds2', {}), sel = [];
      for (const T of Object.keys(aktif)) {
        if (kid[T] === 'done') continue;
        if (await kompDijawab(aktif[T])) sel.push(T); else ids.push(T);
      }
      if (ok) for (const T of Object.keys(kid)) if (kid[T] !== 'done' && !(T in aktif)) sel.push(T);
      if (ids.length || sel.length || Object.keys(batas).length || Object.keys(aktif).length) await kompAdd(ids, sel, batas, aktif);
      if (ids.length) await kompMintaBatal(ids);
    } catch (e) {}
  }
  (function learnChatApi() {
    const W = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window), seenApi = {};
    const shape = (v, d = 0) => Array.isArray(v) ? (v.length ? [shape(v[0], d + 1)] : []) : (v && typeof v === 'object' && d < 4)
      ? Object.fromEntries(Object.keys(v).slice(0, 40).map(k => [k, shape(v[k], d + 1)])) : (v === null ? 'null' : typeof v);
    const rec = (method, url, body, status, json) => {
      try {
        if (!/chat|room|message|inbox|conversation/i.test(url) || /storage\/upload/.test(url)) return;
        const u = new URL(url, location.href), key = method + ' ' + u.host + u.pathname.replace(/\/[0-9a-f-]{8,}|\/\d{3,}/gi, '/:id');
        if (seenApi[key]) return;
        let b = null; try { b = body && typeof body === 'string' ? shape(JSON.parse(body)) : null; } catch (e) {}
        seenApi[key] = { method, path: u.host + u.pathname.replace(/\/[0-9a-f-]{8,}|\/\d{3,}/gi, '/:id'), query: [...u.searchParams.keys()], body: b, status, resp: json ? shape(json) : null, at: new Date().toISOString() };
        const all = Object.assign(GM_getValue('chatApi', {}), seenApi); GM_setValue('chatApi', all);
        clearTimeout(rec.t); rec.t = setTimeout(() => saveChatApi(all), 4000);
      } catch (e) {}
    };
    const of = W.fetch;
    W.fetch = async function (input, init) {
      const r = await of.apply(this, arguments);
      try { const url = typeof input === 'string' ? input : input.url; const m = (init && init.method) || (input && input.method) || 'GET';
        if (/complain|komplain|dispute/i.test(url)) r.clone().json().then(j => kompSeen(url, j, m)).catch(() => {});
        if (/chat|room|message|inbox|conversation/i.test(url)) r.clone().json().then(j => rec(m.toUpperCase(), url, init && init.body, r.status, j)).catch(() => rec(m.toUpperCase(), url, init && init.body, r.status, null)); } catch (e) {}
      return r;
    };
    const oo = W.XMLHttpRequest.prototype.open, os = W.XMLHttpRequest.prototype.send;
    W.XMLHttpRequest.prototype.open = function (m, u) { this.__o = [m, u]; return oo.apply(this, arguments); };
    W.XMLHttpRequest.prototype.send = function (body) {
      this.addEventListener('load', () => { try { let j = null; try { j = JSON.parse(this.responseText); } catch (e) {} if (/complain|komplain|dispute/i.test(String(this.__o[1]))) kompSeen(String(this.__o[1]), j, String(this.__o[0])); rec(String(this.__o[0]).toUpperCase(), String(this.__o[1]), body, this.status, j); } catch (e) {} });
      return os.apply(this, arguments);
    };
    const OWS = W.WebSocket;
    if (OWS) W.WebSocket = function (url, p) { const ws = p ? new OWS(url, p) : new OWS(url); try { rec('WS', String(url), null, 0, null);
      ws.addEventListener('message', ev => { try { rec('WSMSG', String(url) + '#' + (JSON.parse(ev.data).type || JSON.parse(ev.data).event || 'msg'), null, 0, JSON.parse(ev.data)); } catch (e) {} }); } catch (e) {} return ws; };
    if (OWS) { W.WebSocket.prototype = OWS.prototype; Object.assign(W.WebSocket, OWS); }
  })();
  async function saveChatApiPath(path, obj) {
    try {
      const tok = GM_getValue('token', ''); if (!tok) return;
      const api = `https://api.github.com/repos/afriyoe/ornakuy-sales-robux/contents/${path}`;
      const cur = await fetch(api + '?ref=robux-status&t=' + Date.now(), { headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' });
      const sha = cur.ok ? (await cur.json()).sha : undefined;
      await fetch(api, { method: 'PUT', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'diagnosa chat', branch: 'robux-status', sha, content: btoa(unescape(encodeURIComponent(JSON.stringify(obj, null, 1)))) }) });
    } catch (e) {}
  }
  async function saveChatApi(all) {
    try {
      const tok = GM_getValue('token', ''); if (!tok) return;
      const api = `https://api.github.com/repos/afriyoe/ornakuy-sales-robux/contents/vcg-chat-api.json`;
      const cur = await fetch(api + '?ref=robux-status&t=' + Date.now(), { headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' });
      const sha = cur.ok ? (await cur.json()).sha : undefined;
      await fetch(api, { method: 'PUT', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'struktur API chat VCGamers', branch: 'robux-status', sha, content: btoa(unescape(encodeURIComponent(JSON.stringify(all, null, 1)))) }) });
    } catch (e) {}
  }
  // Notifikasi Discord (webhook diisi lewat menu Tampermonkey → "Isi webhook Discord")
  GM_registerMenuCommand('🚨 Jawab komplain otomatis: ' + (GM_getValue('kompAuto', true) ? 'ON' : 'OFF'), () => { GM_setValue('kompAuto', !GM_getValue('kompAuto', true)); location.reload(); });
  GM_registerMenuCommand('🚨 Status deteksi komplain', () => alert(GM_getValue('kompUrl', '') ? 'Deteksi komplain AKTIF (dicek tiap 2 menit).\nKomplain tercatat: ' + Object.keys(GM_getValue('kompIds2', {})).length : 'Belum aktif — buka sekali halaman KOMPLAIN di seller VCGamers supaya bot belajar alamat datanya.'));
  GM_registerMenuCommand('Isi webhook Discord', () => { const t = prompt('URL webhook Discord untuk notifikasi:', GM_getValue('hook', '')); if (t != null) GM_setValue('hook', t.trim()); });
  const alertDc = (text, key, everyMin = 30, mention = '') => {
    const hook = GM_getValue('hook', ''); if (!hook) return;
    const sent = GM_getValue('alerted', {}); if (key && Date.now() - (sent[key] || 0) < everyMin * 60000 - 5000) return;
    if (key) { sent[key] = Date.now(); GM_setValue('alerted', sent); }
    fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: (mention ? `<@${mention}> ` : '') + '🤖 ORNA KUY (VCGamers): ' + text,
      allowed_mentions: { parse: [], users: mention ? [mention] : [] } }) }).catch(() => {});
  };
  // seller ter-logout → spam webhook utama tiap 5 menit + mention pemilik sampai login lagi
  const OWNER_DC = '808316680631615528';
  // tiap 5 menit tetap dikirim, tapi mention pemilik paling sering 1x tiap 30 menit (tidak spam)
  const logoutAlert = msg => {
    const m = Date.now() - GM_getValue('logoutMentionAt', 0) >= 30 * 60000;
    const sent = GM_getValue('alerted', {}); if (Date.now() - (sent.logout || 0) < 5 * 60000 - 5000) return;
    if (m) GM_setValue('logoutMentionAt', Date.now());
    alertDc('⚠️ ' + msg, 'logout', 5, m ? OWNER_DC : '');
  };

  GM_registerMenuCommand('Tandai chat dibaca otomatis (tab Percakapan): ON/OFF', () => { const v = !GM_getValue('autoRead', true); GM_setValue('autoRead', v); alert('Tandai dibaca otomatis: ' + (v ? 'ON' : 'OFF')); });
  async function readClicker() { await readOnce(); setTimeout(readClicker, 45000); }
  async function readOnce() {
    const A = 'https://apis.vcgamers.com', get = async p => { const r = await fetch(A + p, { credentials: 'include', cache: 'no-store' }); return r.ok ? r.json() : null; };
    const tag = (() => { let b = document.getElementById('ornaReadBadge'); if (!b) { b = document.createElement('div'); b.id = 'ornaReadBadge';
      b.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:99999;background:#1f2937;color:#fff;font:12px system-ui;padding:6px 10px;border-radius:8px;opacity:.85'; document.body.appendChild(b); } return b; })();
    const visible = e => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
    const findByText = t => [...document.querySelectorAll('body *')].filter(e => e.children.length === 0 && (e.textContent || '').trim() === t && visible(e));
    try {
      // tandai dibaca lewat API VCGamers (POST /api/chat/messages/read) — dulu dengan klik nama room, sering tidak kena
      let rooms = [];
      for (let pg = 1; pg <= 3; pg++) { const d = ((await get(`/api/chat/seller/rooms?page=${pg}&limit=30`)) || {}).data || []; rooms.push(...d); if (d.length < 30) break; }
      rooms = rooms.filter(r => +r.unread_count > 0);
      let clicked = 0;
      for (const r of rooms) {
        const det = (await get('/api/chat/seller/rooms/detail/' + r.id)) || {}, buyer = ((det.data || {}).buyer || {}).id;
        const msgs = (((await get(`/api/chat/messages/list/${r.id}?page=1&limit=15`)) || {}).data || []).slice().sort((a, b) => (Date.parse(a.sent_at) || 0) - (Date.parse(b.sent_at) || 0));
        const last = msgs[msgs.length - 1];
        if (!last || !buyer || String(last.sender_id) === String(buyer)) continue;      // pesan terakhir dari pembeli (belum dibalas) → biarkan
        const res = await fetch(A + '/api/chat/messages/read', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room_id: r.id, requester: 'SELLER' }) });
        if (res.ok) clicked++;
        await new Promise(res2 => setTimeout(res2, 400));
      }
      tag.textContent = `🤖 ORNA: tandai dibaca — ${rooms.length} room berangka merah, ${clicked} ditandai dibaca (${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })})`;
    } catch (e) { tag.textContent = '🤖 ORNA: tandai dibaca gagal — ' + e.message; }
  }
  // ===== 3 TAB, dibedakan dari HALAMAN =====
  //  Daftar Penjualan → proses pesanan · Obrolan/Percakapan → balas chat + tandai dibaca · Komplain → deteksi komplain
  const PAGE = /\/seller\/toko\/daftar-penjualan/.test(location.pathname) ? 'order'
    : /komplain|complain|dispute/i.test(location.pathname) ? 'komplain'
    : /percakapan|obrolan|chat|inbox|message/i.test(location.pathname) ? 'chat' : 'other';
  // halaman login / halaman seller lain: beri tahu kalau seller ter-logout, selain itu diam
  if (PAGE === 'other') {
    if (/login|masuk|signin|auth/i.test(location.href)) {
      const m = 'Seller VCGamers ter-logout — login ulang supaya pesanan tetap diproses';
      logoutAlert(m); setInterval(() => logoutAlert(m), 60000);   // diulang (tiap 5 menit) selama masih di halaman login
      return;
    }
    // TAB KEDUA (Percakapan): klik otomatis room chat yang masih berangka merah TAPI sudah dibalas (pesan terakhir dari toko),
    // supaya tanda "belum dibaca" hilang. Room yang pesan terakhirnya dari pembeli tidak disentuh (biar dibalas bot dulu).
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
  const MSG_NK1_DEF = 'Hai kak, username kakak gak ketemu nih 🙏 boleh kirim screenshot akun Roblox yang memperlihatkan username dan nickname-nya ya kak';
  const MSG_NK2_DEF = 'Kak, masih gak ketemu nih 🙏 aku coba tunggu dulu beberapa saat ya kak';
  GM_registerMenuCommand('Ubah pesan username tidak ketemu', () => { const t = prompt('Chat pertama kalau username tidak ketemu:', GM_getValue('msgNk1', MSG_NK1_DEF)); if (t) GM_setValue('msgNk1', t); });
  GM_registerMenuCommand('Ubah pesan masih tidak ketemu', () => { const t = prompt('Chat kalau setelah dicoba lagi masih tidak ketemu:', GM_getValue('msgNk2', MSG_NK2_DEF)); if (t) GM_setValue('msgNk2', t); });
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
  // GET memakai ETag → jawaban 304 tidak memakan kuota GitHub (?t=… diabaikan untuk kunci cache)
  const ghCache = new Map();
  async function gh(path, opt) {
    const url = `https://api.github.com/repos/${REPO}/contents/${path}`, H = { Authorization: 'Bearer ' + GM_getValue('token', ''), Accept: 'application/vnd.github+json' };
    if (opt && opt.method && opt.method !== 'GET') return fetch(url, { ...opt, headers: H });
    const key = url.replace(/([?&])t=\d+&?/, '$1').replace(/[?&]$/, ''), c = ghCache.get(key);
    if (c) H['If-None-Match'] = c.etag;
    const r = await fetch(url, { ...(opt || {}), headers: H, cache: 'no-store' });
    if (r.status === 304 && c) return new Response(c.body, { status: 200, headers: { 'content-type': 'application/json' } });
    const et = r.headers.get('etag');
    if (r.ok && et) { const body = await r.clone().text(); if (body.length < 3e6) { ghCache.set(key, { etag: et, body }); if (ghCache.size > 300) ghCache.delete(ghCache.keys().next().value); } }
    return r;
  }
  // BUKTI PESANAN: screenshot kotak "Username Roblox / Display Name" dari halaman Daftar Penjualan → <order>/vcg.png
  // (dipakai dashboard sebagai bukti asli data dari pembeli, untuk pesanan yang username salah / terkendala)
  async function vcgShot(order) {
    const flat = t => String(t || '').replace(/\s+/g, '');
    const hit = [...document.querySelectorAll('td, div, span, p, a')].filter(e => flat(e.innerText).includes(order) && flat(e.innerText).length < 400);
    if (!hit.length) return 'tidak tampil di halaman';
    let row = hit.sort((a, b) => flat(a.innerText).length - flat(b.innerText).length)[0];
    while (row && !/Username Roblox/i.test(row.innerText || '')) row = row.parentElement;
    if (!row || flat(row.innerText).length > 3000) return 'baris pesanan tidak ketemu';
    const box = [...row.querySelectorAll('*')].filter(e => /Username Roblox/i.test(e.innerText || '') && /Display Name/i.test(e.innerText || ''))
      .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length)[0];
    if (!box) return 'kotak username tidak ketemu';
    const target = box.parentElement && (box.parentElement.innerText || '').length < (box.innerText || '').length + 120 ? box.parentElement : box;
    const cv = await html2canvas(target, { backgroundColor: '#ffffff', scale: 2, logging: false, useCORS: true });
    const data = cv.toDataURL('image/png').split(',')[1];
    const r = await gh(`${safeId(order)}/vcg.png`, { method: 'PUT', body: JSON.stringify({ message: 'bukti pesanan ' + order, content: data, branch: BRANCH }) });
    if (!r.ok && r.status !== 422) throw new Error('upload ' + r.status);
    return 'ok';
  }
  // SS AKUN DARI CHAT PEMBELI: untuk pesanan username bermasalah, gambar yang dikirim pembeli di chat (setelah pesanan dibuat)
  // diunggah ke <order>/ss_akun_1..3.jpg → tampil di dashboard sebagai bukti akun asli
  const gmBlob = url => new Promise((ok, no) => GM_xmlhttpRequest({ method: 'GET', url, responseType: 'blob', timeout: 30000,
    onload: r => r.status < 400 && r.response ? ok(r.response) : no(new Error('unduh ' + r.status)), onerror: () => no(new Error('unduh gagal')), ontimeout: () => no(new Error('unduh timeout')) }));
  const blobB64 = b => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(String(f.result).split(',')[1]); f.onerror = no; f.readAsDataURL(b); });
  async function ssAkunTick() {
    if (Date.now() - (window.__ssAkunAt || 0) < 60000) return;
    window.__ssAkunAt = Date.now();
    const members = GM_getValue('members', {}), done = GM_getValue('ssAkun', {}), seller = GM_getValue('sellerId', '');
    const want = kqItems.filter(x => !x.test && (['tidak_ketemu', 'tim', 'periksa'].includes(x.status) || /tidak (ketemu|cocok)/i.test(x.msg || '')) && members[x.order]);
    const dbg = [];
    for (const x of want.slice(0, 4)) {
      const d = done[x.order] || { ids: [], t: Date.now() };
      if (d.ids.length >= 3) continue;
      try {
        const room = ((await vreq('/api/chat/seller/rooms/get-id/' + encodeURIComponent(members[x.order].m))).data || {}).id;
        if (!room) continue;
        const ts = +((x.order.match(/-(\d{9,11})-/) || [])[1] || 0) * 1000;
        const msgs = ((await vreq(`/api/chat/messages/list/${room}?page=1&limit=30`)).data || [])
          .filter(m => m.type === 'IMAGE' && (!seller || String(m.sender_id) !== seller) && (Date.parse(m.sent_at) || 0) >= ts - 600000 && !d.ids.includes(m.id))
          .sort((a, b) => (Date.parse(a.sent_at) || 0) - (Date.parse(b.sent_at) || 0));
        for (const m of msgs) {
          if (d.ids.length >= 3) break;
          const url = /^https?:/i.test(m.message || '') ? m.message : (m.attachment || m.url || '');
          if (!/^https?:/i.test(url)) { dbg.push({ order: x.order, msgKeys: Object.keys(m), sample: String(m.message || '').slice(0, 40) }); d.ids.push(m.id); continue; }
          const b64 = await blobB64(await gmBlob(url));
          const n = d.ids.length + 1;
          const r = await gh(`${safeId(x.order)}/ss_akun_${n}.jpg`, { method: 'PUT', body: JSON.stringify({ message: 'ss akun pembeli ' + x.order, content: b64, branch: BRANCH }) });
          if (!r.ok && r.status !== 422) throw new Error('upload ' + r.status);
          d.ids.push(m.id); note(x.order, 'ss-akun', true, `SS akun dari chat pembeli tersimpan (#${n})`);
        }
      } catch (e) { dbg.push({ order: x.order, err: e.message }); }
      d.t = Date.now(); done[x.order] = d;
    }
    for (const k of Object.keys(done)) if (Date.now() - done[k].t > 7 * 864e5) delete done[k];
    GM_setValue('ssAkun', done);
    const sig = JSON.stringify(dbg.map(d => [d.order, d.err || d.sample]));
    if (dbg.length && sig !== GM_getValue('ssAkunSig', '')) {   // diagnosa (tanpa isi chat teks) — hanya kalau berubah, hemat kuota GitHub
      GM_setValue('ssAkunSig', sig);
      GM_setValue('ssAkunDbg', dbg.slice(-10));
      try {
        const g = await gh(`vcg-ssakun-debug.json?ref=${BRANCH}&t=${Date.now()}`); const sha = g.ok ? (await g.json()).sha : undefined;
        await gh('vcg-ssakun-debug.json', { method: 'PUT', body: JSON.stringify({ message: 'diagnosa ss akun', content: b64(JSON.stringify({ at: new Date().toISOString(), dbg }, null, 1)), branch: BRANCH, sha }) });
      } catch (e) {}
    }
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
  // status pesanan di antrian dashboard (kq.json): { order: status }
  let kqItems = [];
  async function kqStatus() {
    try {
      const r = await fetch(`https://api.github.com/repos/${REPO}/contents/kq.json?ref=${BRANCH}&t=${Date.now()}`,
        { headers: { Authorization: 'Bearer ' + GM_getValue('token', ''), Accept: 'application/vnd.github.raw+json' }, cache: 'no-store' });
      if (!r.ok) return {};
      const d = await r.json(), L = Array.isArray(d) ? d : (d.items || []);
      kqItems = L;
      return Object.fromEntries(L.map(x => [String(x.order || '').toUpperCase(), x.status]).concat(L.map(x => [x.order, x.status])));
    } catch (e) { return {}; }
  }
  // ===== JAWAB KOMPLAIN OTOMATIS (tab Komplain) =====
  // Setelah tim mengunggah SS history di dashboard: buka komplain → "Tolak Komplain" → unggah SS history,
  // isi keterangan, centang pernyataan, klik kirim. Hanya pesanan yang SS history-nya sudah diunggah tim.
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const byText = (re, root = document) => [...root.querySelectorAll('button, a, div, span, p, label')].filter(e => vis(e) && re.test((e.innerText || '').trim()) && (e.innerText || '').trim().length < 60)
    .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
  // klik tombol seperti jari sungguhan: tombol induknya, digeser ke tengah layar, rangkaian event lengkap
  const klik = e => { const b = (e && e.closest('button')) || e; if (!b) return; b.scrollIntoView({ block: 'center' });
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) b.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, { bubbles: true, cancelable: true })); };
  // Tab di belakang (tidak dilihat): Chrome menghentikan requestAnimationFrame → animasi jendela VCGamers (Mantine) tidak pernah selesai,
  // jendela "Lampirkan Bukti" tidak muncul. Di tab Komplain, rAF diganti timer biasa saat tab tidak terlihat.
  (function rafHidup() {
    try {
      if (!/komplain/i.test(location.pathname)) return;
      const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
      if (W.__ornaRaf) return; W.__ornaRaf = 1;
      const asli = W.requestAnimationFrame.bind(W), batal = W.cancelAnimationFrame.bind(W), map = new Map(); let n = 1e9;
      W.requestAnimationFrame = cb => { if (!document.hidden) return asli(cb); const id = ++n; map.set(id, W.setTimeout(() => { map.delete(id); cb(W.performance.now()); }, 16)); return id; };
      W.cancelAnimationFrame = id => { if (map.has(id)) { W.clearTimeout(map.get(id)); map.delete(id); } else batal(id); };
    } catch (e) {}
  })();
  // tutup jendela yang masih terbuka lalu kembali ke daftar komplain (supaya tab tidak nyangkut di satu komplain)
  async function kompKembali() {
    try {
      for (const d of [...document.querySelectorAll('[role="dialog"]')].filter(vis)) {
        const b = [...d.querySelectorAll('button')].find(x => /^batal$/i.test((x.innerText || '').trim())) || d.querySelector('button.mantine-Modal-close, button[class*="close"]');
        if (b) { b.click(); await sleep(800); }
      }
    } catch (e) {}
    if (/\/komplain\/[0-9a-f-]{36}/.test(location.pathname)) location.href = '/seller/obrolan/komplain';
  }
  async function kompRespond() {
    if (!GM_getValue('kompAuto', true)) return;
    await kqStatus();
    const done = GM_getValue('kompResp5', {});
    // tab sedang membuka komplain yang sudah selesai/ditutup → kembali ke daftar komplain supaya tidak nyangkut
    const akt0 = GM_getValue('kompAktif', null), um = GM_getValue('kompUuid', {}), here = location.pathname.match(/\/komplain\/([0-9a-f-]{36})/);
    if (akt0 && here && !akt0.some(T => um[T] === here[1]) && /Komplain sudah diselesaikan|KOMPLAIN SELESAI/i.test(document.body.innerText || '')) { say('komplain ini sudah selesai — kembali ke daftar komplain'); location.href = '/seller/obrolan/komplain'; return; }
    // hanya komplain yang masih "Dalam Proses"; yang batas waktunya paling dekat didahulukan
    const aktifNow = GM_getValue('kompAktif', null), uu = GM_getValue('kompUuid', {});
    const VER = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '';
    for (const k of Object.keys(done)) if (done[k].stop && done[k].v !== VER) delete done[k];   // berhenti di versi lama → coba lagi di versi baru
    const list = kqItems.filter(x => x.komplain && x.komplainDone && x.komplainDone.file && x.status === 'terkirim' && !done[String(x.order).toUpperCase()])
      .filter(x => !aktifNow || aktifNow.includes(String(x.order).toUpperCase()) || (done[String(x.order).toUpperCase()] = { at: Date.now(), tutup: true }, GM_setValue('kompResp5', done), false))
      .sort((a, b) => (+a.komplain || 0) - (+b.komplain || 0));
    let kerja = 0;
    for (const x of list) {
      if (kerja >= 1) break;
      const id = String(x.order).toUpperCase();
      try {
        // 1) buka komplain pesanan ini (klik teks ID transaksi di daftar)
        const uuid = GM_getValue('kompUuid', {})[id];
        if (!uuid) { say(`komplain ${id.slice(6, 16)}: id komplain belum diketahui`); continue; }
        const akt = GM_getValue('kompAktif', null);
        if (akt && !akt.includes(id)) { done[id] = { at: Date.now(), tutup: true }; GM_setValue('kompResp5', done); say(`komplain ${id.slice(6, 16)} sudah ditutup VCGamers`); continue; }
        if (await kompDijawab(uuid)) { done[id] = { at: Date.now(), sudah: true }; GM_setValue('kompResp5', done); say(`komplain ${id.slice(6, 16)} sudah dijawab sebelumnya`); continue; }
        kerja++;
        if (!location.pathname.endsWith('/' + uuid)) { say(`membuka komplain ${id.slice(6, 16)}…`); location.href = '/seller/obrolan/komplain/' + uuid; return; }
        // tunggu halaman siap (maks 20 dtk)
        let tolak = null;
        for (let w = 0; w < 20 && !tolak; w++) { await sleep(1000); if ((document.body.innerText || '').toUpperCase().includes(id)) tolak = [...document.querySelectorAll('button')].find(b => vis(b) && !b.disabled && /^Tolak Komplain$/i.test((b.innerText || '').trim())) || byText(/^Tolak Komplain$/i)[0] || null; }
        if (!(document.body.innerText || '').toUpperCase().includes(id)) throw new Error('halaman komplain tidak cocok');
        // 2) Tolak Komplain
        if (!tolak) throw new Error('tombol "Tolak Komplain" tidak muncul');
        await sleep(1500); klik(tolak);
        // tunggu jendela bukti (maks 15 dtk); kolom catatan bisa textarea atau input teks
        const isiKet = d => d.querySelector('textarea') || d.querySelector('input[type="text"], input:not([type])');
        let modal = null;
        for (let w = 0; w < 15 && !modal; w++) {
          await sleep(1000);
          const dl = [...document.querySelectorAll('[role="dialog"], section, .modal, div')].filter(d => vis(d) && d.querySelector('input[type="file"]') && isiKet(d));
          modal = dl.sort((a, b) => a.innerHTML.length - b.innerHTML.length)[0] || null;
          if (!modal && (w === 5 || w === 10)) { const t2 = [...document.querySelectorAll('button')].find(b => vis(b) && /^Tolak Komplain$/i.test((b.innerText || '').trim())); if (t2) { if (w === 5) klik(t2); else t2.click(); } }   // klik sekali lagi kalau belum terbuka
        }
        if (!modal) {
          const dlg = [...document.querySelectorAll('[role="dialog"]')].filter(vis).map(d => (d.innerText || '').replace(/\s+/g, ' ').slice(0, 120)).join(' || ');
          throw new Error('jendela bukti tidak muncul' + (dlg ? ' — yang terbuka: ' + dlg : ' — tidak ada jendela terbuka'));
        }
        // 3) unggah SS history dari dashboard
        const f = x.komplainDone.file, r = await fetch(`https://raw.githubusercontent.com/${REPO}/${BRANCH}/${safeId(x.order)}/${f}?t=${Date.now()}`);
        if (!r.ok) throw new Error('SS history tidak bisa diunduh');
        const blob = await r.blob(), file = new File([blob], 'history_' + f, { type: blob.type || 'image/jpeg' });
        const inp = modal.querySelector('input[type="file"]'), dt = new DataTransfer(); dt.items.add(file);
        inp.files = dt.files; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(4000);
        // 4) keterangan
        const ta = isiKet(modal), ket = `Robux sudah terkirim ${x.robux} ke akun @${x.timTo || x.user}`;
        const setter = Object.getOwnPropertyDescriptor(ta.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set; setter.call(ta, ket);
        ta.dispatchEvent(new Event('input', { bubbles: true })); ta.dispatchEvent(new Event('change', { bubbles: true }));
        // 5) centang pernyataan
        const cb = modal.querySelector('input[type="checkbox"]');
        if (cb && !cb.checked) { (cb.closest('label') || cb).click(); await sleep(500); if (!cb.checked) cb.click(); }
        await sleep(800);
        // 6) kirim
        const btn = [...modal.querySelectorAll('button')].filter(b => vis(b) && !b.disabled && !/batal|cancel/i.test(b.innerText)).pop();
        if (!btn) throw new Error('tombol kirim tidak aktif (cek unggahan/centang)');
        btn.click(); await sleep(5000);
        if (!(await kompDijawab(uuid))) { await sleep(5000); if (!(await kompDijawab(uuid))) throw new Error('sudah klik kirim tapi VCGamers belum mencatat respon'); }
        done[id] = { at: Date.now(), ok: true }; GM_setValue('kompResp5', done);
        note(x.order, 'komplain-jawab', true, 'komplain dijawab otomatis: Tolak Komplain + SS history');
        say(`✅ komplain ${id.slice(6, 16)} dijawab (Tolak Komplain + SS history)`);
        try { await flushLog(); } catch (e2) {}
        await kompKembali(); return;
      } catch (e) {
        say(`komplain ${id.slice(6, 16)} gagal dijawab: ${e.message}`);
        note(x.order, 'komplain-jawab', false, e.message);
        const FK = 'kompFail-' + ((typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || ''), fl = GM_getValue(FK, {}); fl[id] = (fl[id] || 0) + 1; GM_setValue(FK, fl);
        try { await flushLog(); } catch (e2) {}
        if (fl[id] >= 3) { done[id] = { at: Date.now(), stop: true, v: (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '' }; GM_setValue('kompResp5', done); alertDc(`🚨 Komplain ${x.order} (@${x.timTo || x.user}) GAGAL dijawab otomatis 3x — jawab manual di VCGamers: Tolak Komplain + SS history`, 'kompstop' + id, 60); }   // 3x gagal → berhenti, jawab manual
        await kompKembali(); return;   // gagal → tutup jendela & kembali ke daftar; dicoba lagi di putaran berikutnya
      }
    }
    if (!kerja) await kompKembali();   // tidak ada yang perlu dijawab → jangan diam di halaman satu komplain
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
  // ===== Jalur API VCGamers (cepat & tidak bergantung tampilan halaman) =====
  const VAPI = 'https://apis.vcgamers.com';
  async function vreq(path, opt = {}) {
    const r = await fetch(VAPI + path, { credentials: 'include', cache: 'no-store', ...opt });
    if (r.status === 401) throw new Error('sesi seller VCGamers habis — login ulang');
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || (j.code && +j.code >= 400)) throw new Error(`VCGamers ${r.status}: ${(j && (j.message || j.msg)) || ''}`.trim());
    return j;
  }
  // batas waktu "Potensi Batal" (Proses Kilat): dari data API kalau ada, kalau tidak dari hitung mundur merah di halaman
  function deadlineOf(x) {
    for (const [k, v] of Object.entries(x || {})) {
      if (!/cancel|expire|deadline|batas|due|sla/i.test(k) || v == null || v === '') continue;
      const t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
      if (t && t > Date.now() - 864e5 && t < Date.now() + 864e5) return t;
    }
    return 0;
  }
  function remainingOf(o) {
    if (o.deadline) return o.deadline - Date.now();
    try {
      const row = rowOf(o.order, () => true);
      const m = row && (row.textContent || '').replace(/\s+/g, ' ').match(/Batal\s*:?\s*(\d{1,2}):(\d{2})/i);
      if (m) return (+m[1] * 60 + +m[2]) * 1000;
    } catch (e) {}
    return Infinity;
  }
  async function apiOrders() {
    const j = await vreq('/seller/transaction/transaction?page=1&limit=50&status=2&search=&search_by=code&date_start=&date_end=&sort=-date');
    return ((j.data && j.data.data) || []).map(x => {
      const n = x.notes || '', rb = (x.product_name || '').match(/(\d{1,3}(?:[.,]\d{3})+|\d+)\s*Robux/i), q = +x.qty || 1;
      return { order: x.code, user: ((n.match(/Username Roblox\s*:\s*([^;]+)/i) || [])[1] || '').trim().split(/\s+/)[0],
        display: ((n.match(/Display Name\s*:\s*([^;]+)/i) || [])[1] || '').trim(),
        robux: rb ? toNum(rb[1]) * q : 0, pendapatan: Math.round((+x.price || 0) * q * 0.96),
        tdid: x.transaction_detail_id, member: x.member_id, buyer: x.member_name, deadline: deadlineOf(x) };
    }).filter(o => o.user && o.robux);
  }
  // Proses pesanan (sama dengan klik Proses → Kirim Pesanan)
  const apiProcess = o => vreq(`/seller/transaction/transaction/process?transaction_detail_id=${encodeURIComponent(o.tdid)}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ delivery_data: [''] }) });
  // Chat ke pembeli: room → upload gambar bukti → kirim gambar → kirim teks
  // kirim chat + pelajari ID pengirim milik toko (dipakai membedakan pesan pembeli vs pesan kita)
  async function vreqSend(path, opt) {
    const j = await vreq(path, opt), d = (j && j.data) || {};
    const sid = d.sender_id || (d.message && d.message.sender_id) || (d.data && d.data.sender_id);
    if (sid && sid !== GM_getValue('sellerId', '')) GM_setValue('sellerId', String(sid));
    return j;
  }
  async function apiChat(member, blob, text) {
    const room = ((await vreq('/api/chat/seller/rooms/get-id/' + encodeURIComponent(member))).data || {}).id;
    if (!room) throw new Error('room chat pembeli tidak ditemukan');
    const send = b => vreqSend('/api/chat/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...b, requester: 'SELLER', room_id: room, receiver: member }) });
    if (blob) {
      const fd = new FormData(); fd.append('file', new File([blob], 'bukti.jpg', { type: blob.type || 'image/jpeg' })); fd.append('module', 'chat');
      const key = ((await vreq('/api/storage/upload', { method: 'POST', body: fd })).data || {}).key;
      if (!key) throw new Error('upload gambar bukti gagal');
      await send({ type: 'IMAGE', message: '', attachment: key });
    }
    await send({ type: 'TEXT', message: text });
  }
  const BOT_ID = GM_getValue('botId', '') || (() => { const v = Math.random().toString(36).slice(2); GM_setValue('botId', v); return v; })();
  let leadAt = 0, leadOk = false;
  async function vcgLeader() {
    if (Date.now() - leadAt < 45000) return leadOk;
    leadAt = Date.now();
    try {
      const g = await gh(`vcg-leader.json?ref=${BRANCH}&t=${Date.now()}`, { cache: 'no-store' });
      let cur = null, sha;
      if (g.ok) { const j = await g.json(); sha = j.sha; try { cur = JSON.parse(atob(j.content.replace(/\n/g, ''))); } catch (e) {} }
      if (cur && cur.id !== BOT_ID && Date.now() - (+cur.at || 0) < 300000) return (leadOk = false);
      if (cur && cur.id === BOT_ID && Date.now() - (+cur.at || 0) < 150000) return (leadOk = true);   // hemat kuota: tanda hidup cukup tiap ±2,5 menit
      const p = await gh('vcg-leader.json', { method: 'PUT', body: JSON.stringify({ message: 'bot VCGamers aktif', branch: BRANCH, sha, content: b64(JSON.stringify({ id: BOT_ID, at: Date.now(), ua: navigator.userAgent.slice(0, 60) })) }) });
      leadOk = p.ok;
    } catch (e) { leadOk = false; }
    return leadOk;
  }
  // chat yang sudah pernah sukses (dari komputer mana pun) dibaca dari vcg-log.json → tidak dikirim dua kali
  async function chattedShared() {
    try {
      const g = await gh(`vcg-log.json?ref=${BRANCH}&t=${Date.now()}`, { cache: 'no-store' });
      if (!g.ok) return new Set();
      const j = await g.json();
      const arr = JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\n/g, '')))));
      return new Set(arr.filter(x => x.step === 'chat' && x.ok).map(x => x.order));
    } catch (e) { return new Set(); }
  }
  // langkah chat yang sudah sukses di komputer mana pun: "nk1|ORDER", "nk2|ORDER"
  async function sharedSteps() {
    try {
      const g = await gh(`vcg-log.json?ref=${BRANCH}&t=${Date.now()}`, { cache: 'no-store' });
      if (!g.ok) return new Set();
      const j = await g.json();
      const arr = JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\n/g, '')))));
      return new Set(arr.filter(x => x.ok && /^chat-(nk|ulang|lim|komp)/.test(x.step)).map(x => x.step.slice(5) + '|' + x.order));
    } catch (e) { return new Set(); }
  }
  async function ghHead() {
    const r = await fetch(`https://api.github.com/repos/${REPO}/commits/${BRANCH}?t=${Date.now()}`, { headers: { Authorization: 'Bearer ' + GM_getValue('token', ''), Accept: 'application/vnd.github.sha' }, cache: 'no-store' });
    return r.ok ? r.text() : '';
  }

  const LOAD = Date.now(), TAB = sessionStorage.ornaTab || (sessionStorage.ornaTab = Math.random().toString(36).slice(2));
  // peran tab: "proses" (Pesanan Masuk — memproses pesanan, TIDAK pernah membuka chat) atau "chat" (Pesanan Dikirim — buka/tandai chat)
  // peran ikut tab VCGamers yang diklik: "Perlu Diproses" → proses pesanan, "Dikirim" → tab chat
  let CHAT_TAB = false;   // peran tab sekarang ditentukan HALAMAN (PAGE), bukan klik Perlu Diproses/Dikirim
  const setRole = r => { return;   // tidak dipakai lagi (3 tab per halaman)
    if ((r === 'chat') === CHAT_TAB && sessionStorage.ornaRole) return;
    sessionStorage.ornaRole = r; CHAT_TAB = r === 'chat';
    if (CHAT_TAB) { const lk = GM_getValue('lock', {}); if (lk.tab === TAB) GM_setValue('lock', {}); }   // lepas kunci proses supaya tab Perlu Diproses yang ambil
  };
  document.addEventListener('click', e => {
    for (let el = e.target, i = 0; el && i < 5; el = el.parentElement, i++) {
      const t = (el.innerText || '').trim();
      if (!t || t.length > 40) continue;
      if (/^Perlu Diproses/i.test(t)) { setRole('proses'); break; }
      if (/^Dikirim/i.test(t)) { setRole('chat'); break; }
    }
  }, true);
  if (false) GM_registerMenuCommand('', () => {
  });
  let lastHead = '', lastFull = 0;
  // =====================================================================================================
  // BALAS CHAT OTOMATIS: chat pembeli yang belum dibalas (pesan terakhir dari pembeli, sudah ≥ 60 dtk) dibalas singkat
  // sesuai konteks pesanannya. Variasi kalimat dari tools/balasan-chat.json, tidak diulang dalam 1 room.
  // Pesan yang tidak dikenali → balasan umum ("oke siap kak…") + notifikasi Discord supaya dicek manual.
  // =====================================================================================================
  GM_registerMenuCommand('Balas chat otomatis: ON/OFF', () => { const v = !GM_getValue('autoReply', true); GM_setValue('autoReply', v); alert('Balas chat otomatis: ' + (v ? 'ON' : 'OFF')); });
  const REPLY_DEF = {
    nk_belum_ss: ['kak bantu kirim ss akun robloxnya ya, yg keliatan username sama nickname nya 🙏', 'boleh minta ss profil roblox nya kak? yg ada username & nickname nya'],
    nk_sudah_ss: ['oke kak ss nya udh masuk, lg kita cek ya 🙏', 'siap kak, bentar ya lg dicek akunnya'],
    limit_pembeli: ['kak akun @{user} kena limit dr roblox jd robuxnya blm kita kirim. coba aktifin 2FA di akun robloxnya ya, kabarin kalo udh biar kita coba ulang 🙏'],
    minta_komplain_refund: ['kak akun @{user} msh limit, robux tetep gk bisa masuk. bantu ajukan komplain di VCGamers ya, nanti dananya kita balikin full 🙏'],
    terkirim_belum_masuk: ['udh dikirim ya kak sesuai username, coba cek lg di riwayat transaksi robux'],
    diproses: ['lg diproses ya kak, bentar lg masuk 🙏', 'siap kak, antrian dikit, ditunggu ya'],
    terima_kasih: ['sama2 kak 🙏', 'makasih jg kak, jgn lupa bintang 5 nya ya hehe'],
    lainnya: ['oke siap kak, tunggu sebentar ya 🙏', 'siap kak, bentar ya'],
  };
  let replyTpl = null, replyTplAt = 0, replyAt = 0;
  const buyerCache = {};
  async function replyTemplates() {
    if (replyTpl && Date.now() - replyTplAt < 10 * 60000) return replyTpl;
    try {
      const r = await fetch(`https://raw.githubusercontent.com/${REPO}/main/tools/balasan-chat.json?t=${Date.now()}`, { cache: 'no-store' });
      if (r.ok) { replyTpl = await r.json(); replyTplAt = Date.now(); }
    } catch (e) {}
    return replyTpl || REPLY_DEF;
  }
  function pickReply(tpl, cat, room, vars) {
    const list = (tpl[cat] && tpl[cat].length ? tpl[cat] : REPLY_DEF[cat]) || REPLY_DEF.lainnya;
    const used = GM_getValue('replyUsed', {}), mine = used[room] || [];
    const fresh = list.filter(t => !mine.includes(t));
    const t = (fresh.length ? fresh : list)[Math.floor(Math.random() * (fresh.length || list.length))];
    used[room] = [...mine.filter(x => x !== t), t].slice(-40);
    for (const k of Object.keys(used)) if (!used[k].length) delete used[k];
    GM_setValue('replyUsed', used);
    return t.replace(/\{user\}/g, vars.user || 'username kakak');
  }
  // tutorial cek riwayat transaksi Roblox — ditempel sekali per room supaya tidak berulang
  function tutorSekali(tpl, key, text) {
    const tu = GM_getValue('tutorDone', {});
    if (tu[key]) return text;
    const list = (tpl && tpl.tutor_cek_riwayat) || [];
    if (!list.length) return text;
    tu[key] = Date.now();
    for (const k of Object.keys(tu)) if (Date.now() - tu[k] > 7 * 864e5) delete tu[k];
    GM_setValue('tutorDone', tu);
    return text + '\n\n' + list[Math.floor(Math.random() * list.length)];
  }
  // ===== BALASAN NATURAL (AI Gemini + data pesanan) =====
  // Kunci API Gemini diisi sendiri lewat menu Tampermonkey (tersimpan di browser ini saja, tidak masuk GitHub).
  // Jatah harian & per room dibatasi; kalau AI gagal / jatah habis → kembali ke balasan bot biasa.
  const LIMIT_WAIT = 2 * 3600e3;   // tunggu pembeli limit maks 2 jam sebelum pesanan diproses & pembeli diminta komplain
  const AI_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'];
  GM_registerMenuCommand('🤖 Isi API key Gemini (balasan chat AI)', () => { const t = prompt('API key Google AI Studio (Gemini). Kosongkan untuk mematikan AI:', ''); if (t != null) { GM_setValue('geminiKey', t.trim()); alert(t.trim() ? 'API key tersimpan di browser ini.' : 'AI dimatikan (pakai balasan bot biasa).'); } });
  GM_registerMenuCommand('🤖 Balasan AI: ON/OFF', () => { const v = !GM_getValue('aiOn', true); GM_setValue('aiOn', v); alert('Balasan AI: ' + (v ? 'ON' : 'OFF')); });
  GM_registerMenuCommand('🤖 Pemakaian AI hari ini', () => { const u = GM_getValue('aiUse', {}); alert(`AI chat hari ini: ${u.d === new Date().toLocaleDateString('sv') ? u.n : 0} / ${GM_getValue('aiPerDay', 600)}\nKunci: ${GM_getValue('geminiKey', '') ? 'terisi' : 'BELUM diisi'} · AI ${GM_getValue('aiOn', true) ? 'ON' : 'OFF'}`); });
  GM_registerMenuCommand('🤖 Ubah batas AI per hari', () => { const t = prompt('Maksimal balasan AI per hari:', GM_getValue('aiPerDay', 600)); if (t && +t > 0) GM_setValue('aiPerDay', +t); });
  const AI_SYS = `Kamu admin toko Robux "ROBLOXKU" di marketplace VCGamers yang lagi bales chat pembeli.
Gaya: bahasa sehari-hari yang santai tapi sopan, panggil "kak", boleh singkatan wajar (udh, blm, yg, bntr, gk, aja, kok), 1-3 kalimat pendek, maks 1 emoji, jangan kaku, jangan formal, jangan pakai daftar/poin/format template.
Aturan:
- Jawab spesifik sesuai pertanyaan/pesan terakhir pembeli dan pakai fakta dari DATA PESANAN (username, jumlah Robux, status). Jangan ulang kalimat yang sama dengan balasan toko sebelumnya.
- Jangan mengarang fakta, jam, nominal, atau janji yang tidak ada di DATA. Kalau gak bisa dijawab dari DATA, bilang mau dicek admin dulu.
- Jangan pernah bilang kamu bot/AI. Jangan minta password, kode verifikasi, atau data pribadi. Jangan ajak transaksi di luar VCGamers, jangan kasih nomor WA/link.
- Tulis isi balasannya saja.`;
  function gmPost(url, headers, body) {
    return new Promise((res, rej) => GM_xmlhttpRequest({ method: 'POST', url, headers, data: JSON.stringify(body), timeout: 20000,
      onload: r => res(r), onerror: () => rej(new Error('jaringan')), ontimeout: () => rej(new Error('timeout')) }));
  }
  function orderFacts(x, order) {
    if (!x || !(x.order || order)) return 'Pembeli ini tidak punya pesanan aktif yang tercatat (mungkin pesanan lama/sudah selesai).';
    const st = x.status || 'baru', lim = GM_getValue('limAt', {})[x.order || order];
    const ket = st === 'terkirim' ? 'Robux SUDAH terkirim ke akun pembeli' + (x.msg ? ` (${String(x.msg).slice(0, 80)})` : '')
      : st === 'tertahan' ? `akun pembeli kena LIMIT penerimaan Robux dari Roblox, Robux BELUM terkirim & pesanan belum diproses${lim ? `; sudah ditunggu ${Math.round((Date.now() - lim) / 60000)} menit dari maks ${Math.round(LIMIT_WAIT / 60000)} menit, robot coba kirim ulang berkala` : ''}. Solusi: aktifkan keamanan 2 langkah (2FA) di akun Roblox lalu kabari; kalau tetap limit sampai batas waktu, pesanan diproses lalu pembeli ajukan komplain dan dana dikembalikan penuh`
      : ['tidak_ketemu', 'tim'].includes(st) ? 'username Roblox pembeli tidak ketemu saat dicari / sedang dicek tim, perlu screenshot profil Roblox yang kelihatan username & nickname'
      : ['baru', 'menyiapkan', 'mengirim', 'siap'].includes(st) ? 'pesanan lagi di antrian pengiriman, Robux belum terkirim tapi sedang diproses (biasanya beberapa menit)'
      : 'pesanan lagi dicek admin (ada kendala teknis), Robux belum dipastikan terkirim';
    return `ID pesanan: ${x.order || order}\nUsername Roblox: @${x.user || '-'}${x.display ? ` (nickname ${x.display})` : ''}\nJumlah: ${x.robux || '-'} Robux\nStatus: ${ket}`;
  }
  // task = apa yang harus disampaikan; convo = riwayat chat (opsional); fallback = balasan bot biasa
  async function aiReply(task, facts, convo, fallback, room) {
    const key = GM_getValue('geminiKey', '');
    if (!key || !GM_getValue('aiOn', true)) return fallback;
    const day = new Date().toLocaleDateString('sv'), hr = Math.floor(Date.now() / 3600e3);
    let u = GM_getValue('aiUse', {}); if (u.d !== day) u = { d: day, n: 0, r: {} };
    const rk = room + '|' + hr;
    if (u.n >= +GM_getValue('aiPerDay', 600) || (u.r[rk] || 0) >= 12) return fallback;
    const prompt = `DATA PESANAN:\n${facts}\n\n${convo ? 'CHAT TERAKHIR (lama → baru):\n' + convo + '\n\n' : ''}TUGAS: ${task}`;
    for (const m of AI_MODELS) {
      try {
        const r = await gmPost(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          { systemInstruction: { parts: [{ text: AI_SYS }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature: 0.9, maxOutputTokens: 220 } });
        if (r.status !== 200) continue;
        const j = JSON.parse(r.responseText || '{}');
        let t = (((j.candidates || [])[0] || {}).content || {}).parts;
        t = (t || []).map(p => p.text || '').join('').trim().replace(/^["'“]+|["'”]+$/g, '').replace(/\*\*/g, '').replace(/\n{3,}/g, '\n\n');
        if (t.length < 4 || t.length > 420 || /https?:|www\.|wa\.me|whatsapp|\bwa\b|rekening|password|kata sandi|\b(ai|bot|chatbot|gemini)\b/i.test(t)) continue;
        u.n++; u.r = Object.fromEntries(Object.entries(u.r).filter(([k]) => k.endsWith('|' + hr))); u.r[rk] = (u.r[rk] || 0) + 1;
        GM_setValue('aiUse', u);
        return t;
      } catch (e) {}
    }
    return fallback;
  }
  function classify(text, hasImage, ctx) {
    const s = String(text || '').toLowerCase();
    if (/(makasih|terima ?kasih|trims|thanks|thx|\btq\b|mksh|maaci|makasi)/.test(s) && !/(belum|blm|gak|ga |tidak|nggak|kok)/.test(s)) return 'terima_kasih';
    if (ctx && ['tidak_ketemu', 'tim'].includes(ctx.status)) return hasImage ? 'nk_sudah_ss' : 'nk_belum_ss';
    if (ctx && ctx.status === 'tertahan') return 'limit_pembeli';
    if (ctx && ctx.status === 'terkirim') return ctx.komplain ? 'minta_batal_komplain' : 'terkirim_belum_masuk';
    if (ctx && ['baru', 'menyiapkan', 'mengirim', 'siap', 'gagal', 'akun_limit', 'saldo_kurang', 'periksa'].includes(ctx.status)) return 'diproses';
    if (!ctx && /(kapan|lama|belum|blm|proses|masuk|udah|sudah|cepet|cepat)/.test(s)) return 'diproses';
    return 'lainnya';
  }
  async function chatReplyTick(orders, early) {
    if (!GM_getValue('autoReply', true) || Date.now() - replyAt < 20000) return;
    replyAt = Date.now();
    const rooms = ((await vreq('/api/chat/seller/rooms?page=1&limit=20')).data || []);
    const diag = [];
    const state = GM_getValue('roomState', {});
    let kqm = null, tpl = null, n = 0;
    for (const r of rooms) {
      const ld = Date.parse(r.last_message_date || '') || 0;
      if (!ld || Date.now() - ld > 24 * 3600e3) continue;                         // hanya chat 24 jam terakhir
      const st = state[r.id] || {};
      if (st.date === r.last_message_date && !(+r.unread_count > 0)) continue;     // tidak ada pesan baru
      const buyer = buyerCache[r.id] || (buyerCache[r.id] = (((await vreq('/api/chat/seller/rooms/detail/' + r.id)).data || {}).buyer || {}).id);
      const msgs = ((await vreq(`/api/chat/messages/list/${r.id}?page=1&limit=15`)).data || [])
        .slice().sort((a, b) => (Date.parse(a.sent_at) || 0) - (Date.parse(b.sent_at) || 0));
      const last = msgs[msgs.length - 1];
      if (!last) continue;
      // pesan pembeli = pengirimnya bukan toko (ID toko dipelajari dari pesan yang kita kirim); cadangan: sama dengan buyer.id room
      const seller = GM_getValue('sellerId', '');
      const fromBuyer = m => seller ? String(m.sender_id) !== seller : (buyer ? String(m.sender_id) === String(buyer) : false);
      diag.push({ room: r.id, unread: r.unread_count, buyer: buyer || null, seller: seller || null, last: { sender: last.sender_id, type: last.type, auto: last.is_auto_reply, ageMin: Math.round((Date.now() - (Date.parse(last.sent_at) || 0)) / 60000) }, fromBuyer: fromBuyer(last) });
      if (!fromBuyer(last) || last.id === st.done) { state[r.id] = { ...st, date: r.last_message_date, done: !fromBuyer(last) ? last.id : st.done }; continue; }
      if (Date.now() - (Date.parse(last.sent_at) || 0) < 60000) continue;         // beri waktu 1 menit (mungkin masih mengetik / dibalas manual)
      // pesan pembeli sejak balasan penjual terakhir
      const tail = []; for (let i = msgs.length - 1; i >= 0 && fromBuyer(msgs[i]); i--) tail.unshift(msgs[i]);
      const text = tail.filter(m => m.type === 'TEXT').map(m => m.message).join(' '), hasImage = tail.some(m => m.type === 'IMAGE');
      // konteks pesanan pembeli ini (pesanan terbaru miliknya)
      kqm = kqm || await kqStatus();
      const mine = [...orders, ...Object.values(early || {}).map(v => v.o)].filter(o => o && o.member && String(o.member) === String(buyer));
      const ord = mine.sort((a, b) => (b.order > a.order ? 1 : -1))[0];
      const ctx = ord ? { status: kqm[ord.order] || 'baru', order: ord.order, user: ord.user, komplain: !!GM_getValue('kompIds2', {})[String(ord.order).toUpperCase()] } : null;
      const cat = classify(text, hasImage, ctx);
      tpl = tpl || await replyTemplates();
      let reply = pickReply(tpl, cat, r.id, { user: ctx && ctx.user });
      // balasan natural: AI baca riwayat chat + data pesanan; balasan bot di atas jadi cadangan
      const kx = ctx ? ((kqItems || []).find(x => String(x.order).toUpperCase() === String(ctx.order).toUpperCase()) || { order: ctx.order, user: ctx.user, status: ctx.status }) : null;
      const convo = msgs.slice(-8).map(m => `${fromBuyer(m) ? 'Pembeli' : 'Toko'}: ${m.type === 'TEXT' ? String(m.message || '').slice(0, 200) : '[gambar]'}`).join('\n');
      const hint = { nk_belum_ss: 'minta screenshot profil Roblox yang kelihatan username & nickname', nk_sudah_ss: 'screenshot sudah diterima, bilang lagi dicek', terima_kasih: 'balas ucapan terima kasih',
        minta_batal_komplain: 'Robux sudah terkirim tapi pembeli komplain → minta komplain dibatalkan & cek riwayat transaksi Roblox', limit_pembeli: 'jelaskan akunnya limit & solusinya (2FA, ditunggu, kalau tetap limit diproses lalu komplain → dana balik)',
        terkirim_belum_masuk: 'Robux sudah terkirim → arahkan cek riwayat transaksi Roblox (Robux masuk / pending)', diproses: 'jelaskan pesanan lagi diproses/antri', lainnya: 'jawab sesuai pesannya' }[cat] || 'jawab sesuai pesannya';
      reply = await aiReply(`Balas pesan terakhir pembeli. Arah jawaban: ${hint}.`, orderFacts(kx, ctx && ctx.order), convo, reply, r.id);
      if (['terkirim_belum_masuk', 'minta_batal_komplain'].includes(cat)) reply = tutorSekali(tpl, r.id, reply);
      // pembeli limit bilang sudah aktifkan 2FA / minta coba lagi → minta robot coba kirim ulang sekarang
      if (ctx && ctx.status === 'tertahan' && /(udah|sudah|udh|dah|done|aktif|2fa|verifikasi|keamanan|coba lagi|kirim lagi|ulang|sekarang)/i.test(text || '')) {
        const rq = GM_getValue('limRetry', {}); rq[ctx.order] = Date.now(); GM_setValue('limRetry', rq);
      }
      await vreqSend('/api/chat/send', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'TEXT', message: reply, requester: 'SELLER', room_id: r.id, receiver: buyer || last.sender_id }) });
      state[r.id] = { date: r.last_message_date, done: last.id, at: Date.now() };
      note(ctx ? ctx.order : 'chat-' + (r.name || r.id), 'balas-chat', true, `${cat}: ${reply}`);
      if (cat === 'lainnya') alertDc(`💬 Chat dari **${r.name || 'pembeli'}**: "${String(text || (hasImage ? '[gambar]' : '')).slice(0, 120)}" — sudah dibalas "${reply}", cek & jawab manual bila perlu`, 'chat-' + last.id, 1);
      if (++n >= 5) break;                                                          // maks 5 balasan per putaran
    }
    for (const k of Object.keys(state)) if (Date.now() - (state[k].at || Date.parse(state[k].date || '') || 0) > 3 * 864e5) delete state[k];
    GM_setValue('roomState', state);
    say(`balas chat: ${diag.length} room dicek, ${n} dibalas`);
    // catatan diagnosa (tanpa isi chat) tiap 10 menit → vcg-chat-debug.json
    if (diag.length && Date.now() - GM_getValue('diagAt', 0) > 10 * 60000) {
      GM_setValue('diagAt', Date.now());
      saveChatApiPath('vcg-chat-debug.json', { at: new Date().toISOString(), ver: '2.8', rooms: rooms.slice(0, 10).map(r => ({ id: r.id, unread: r.unread_count, last: r.last_message_date, type: r.thumbnail_message_type })), diag });
    }
  }
  async function tick() {
    try {
      // TAB CHAT (mis. "Pesanan Dikirim"): tidak memproses pesanan, cuma menandai chat yang sudah dibalas jadi dibaca
      const chatOnly = () => {
        if (GM_getValue('autoRead', true) && Date.now() - (window.__ornaReadAt || 0) > 60000) { window.__ornaReadAt = Date.now(); readOnce().catch(() => {}); }
        setTimeout(tick, 10000);
      };
      if (PAGE === 'chat') {
        GM_setValue('chatTabAt', Date.now());
        if (!(await vcgLeader())) { say('💬 TAB OBROLAN — bot VCGamers di komputer lain yang aktif, di sini diam'); setTimeout(tick, 20000); return; }
        say('💬 TAB OBROLAN — balas chat otomatis & tandai dibaca (tidak memproses pesanan)');
        try {
          const orders = await apiOrders().catch(() => []);
          const early = Object.fromEntries(Object.entries(GM_getValue('early', {})).filter(([, v]) => Date.now() - v.t < 7 * 864e5));
          await chatReplyTick(orders, early);
        } catch (e) { say('balas chat: ' + e.message); }
        return chatOnly();
      }
      if (PAGE === 'komplain') {
        GM_setValue('kompTabAt', Date.now());
        say('🚨 TAB KOMPLAIN — cek daftar komplain tiap 30 detik (tidak memproses pesanan)');
        window.__kompAt = 0; try { await kompTick(); } catch (e) {}
        try { await kompAudit(); } catch (e) {}
        try { await kompRespond(); } catch (e) { say('jawab komplain: ' + e.message); }
        try { await flushLog(); } catch (e) {}
        setTimeout(tick, 30000); return;
      }
      // hanya 1 tab VCGamers yang boleh memproses pesanan; tab lain otomatis jadi tab chat
      const lk = GM_getValue('lock', {});
      if (lk.tab && lk.tab !== TAB && Date.now() - lk.at < 60000) { say('tab VCGamers lain sedang memproses pesanan — tab ini diam'); setTimeout(tick, 10000); return; }
      GM_setValue('lock', { tab: TAB, at: Date.now() });
      // antar komputer (VPS, laptop, Mac): hanya 1 bot yang bekerja — dikunci lewat GitHub (vcg-leader.json)
      if (!(await vcgLeader())) { say('bot VCGamers di komputer lain sedang bekerja — di sini diam'); setTimeout(tick, 15000); return; }

      const orders = await apiOrders();
      // pesanan yang SUDAH diproses lebih awal (saat robot mulai menyiapkan) tapi Robux-nya belum selesai:
      // sudah hilang dari "Perlu Diproses", tapi tetap dikirim ke antrian dashboard sampai hasilnya keluar → chat menyusul
      let early = GM_getValue('early', {});
      early = Object.fromEntries(Object.entries(early).filter(([, v]) => Date.now() - v.t < 7 * 864e5));
      // balas chat sekarang di TAB OBROLAN — tab ini hanya membalas kalau tab Obrolan tidak terbuka (cadangan)
      if (Date.now() - GM_getValue('chatTabAt', 0) > 90000) { try { await chatReplyTick(orders, early); } catch (e) { say('balas chat: ' + e.message); } }
      const liveIds = new Set(orders.map(o => o.order));
      const all = [...orders, ...Object.values(early).map(v => v.o).filter(o => !liveIds.has(o.order))];
      // pembeli limit yang bilang "udah aktif 2FA" → tanda retry ikut terkirim ke dashboard (robot coba kirim ulang)
      const limRetry = Object.fromEntries(Object.entries(GM_getValue('limRetry', {})).filter(([, t]) => Date.now() - t < 3 * 3600e3));
      GM_setValue('limRetry', limRetry);
      const sig = JSON.stringify(all.map(o => o.order + (limRetry[o.order] || '')).sort());
      if (sig !== GM_getValue('lastSig', '') || Date.now() - GM_getValue('lastAt', 0) > 10 * 60000) {
        await write(all.map(({ tdid, member, buyer, ...o }) => limRetry[o.order] ? { ...o, retry: limRetry[o.order] } : o));
        GM_setValue('lastSig', sig); GM_setValue('lastAt', Date.now());
      }
      const chatQ = GM_getValue('chatQ', {});
      // id pembeli per pesanan disimpan 7 hari (dipakai untuk chat bukti "Kirim ulang" setelah pesanan hilang dari daftar)
      const members = GM_getValue('members', {});
      for (const o of orders) if (o.member) members[o.order] = { m: o.member, t: Date.now() };
      for (const [k, v] of Object.entries(early)) if (v.o && v.o.member && !members[k]) members[k] = { m: v.o.member, t: Date.now() };
      for (const k of Object.keys(members)) if (Date.now() - members[k].t > 7 * 864e5) delete members[k];
      GM_setValue('members', members);
      // KIRIM ULANG (pesanan tertahan yang dikirim ulang dari panel utama) → setelah terkirim, chat bukti SS terbaru + pesan sukses
      if (Date.now() - (window.__ornaUlangAt || 0) > 20000) {
        window.__ornaUlangAt = Date.now();
        await kqStatus();
        const ud = GM_getValue('ulangDone', {});
        for (const x of kqItems.filter(x => x.resend && x.status === 'terkirim' && !x.test && !ud[x.order] && !liveIds.has(x.order))) {
          const st = await statusOf(x.order).catch(() => null);
          if (!st || st.state !== 'terkirim') continue;
          ud[x.order] = Date.now();
          chatQ[x.order + '|ulang'] = { ord: x.order, state: 'terkirim', bukti: st.bukti || '', member: (members[x.order] || {}).m, n: 0, t: Date.now() };
          note(x.order, 'kirim-ulang', true, 'terkirim setelah kirim ulang → chat bukti terbaru diantrikan');
        }
        for (const k of Object.keys(ud)) if (Date.now() - ud[k] > 7 * 864e5) delete ud[k];
        GM_setValue('ulangDone', ud);
      }
      try { await ssAkunTick(); } catch (e) {}
      if (Date.now() - GM_getValue('kompTabAt', 0) > 90000) { try { await kompTick(); await kompAudit(); } catch (e) {} }   // cadangan kalau tab Komplain tidak dibuka
      let done = GM_getValue('marked2', {});
      // status robot hanya dicek kalau ada perubahan di GitHub (hemat kuota) atau tiap 30 dtk
      const head = await ghHead().catch(() => '');
      if (all.length && (head !== lastHead || Date.now() - lastFull > 15000)) {
        lastHead = head; lastFull = Date.now();
        const kqm = await kqStatus();   // status antrian dashboard: menyiapkan / mengirim / siap …
        // a) pesanan yang sudah diproses lebih awal: tunggu hasil robot → baru chat bukti + pesan
        for (const [order, v] of Object.entries(early)) {
          if (liveIds.has(order)) continue;
          const st = await statusOf(order).catch(() => null);
          if (st && ['terkirim', 'tertahan'].includes(st.state)) {
            if (!GM_getValue('chatted', []).includes(order) && !chatQ[order])
              chatQ[order] = { state: st.state, bukti: st.bukti || '', member: v.o.member, n: 0, t: Date.now() };
            delete early[order];
          }
        }
        const seen = GM_getValue('seen', {});
        for (const o of orders) if (!seen[o.order]) seen[o.order] = Date.now();
        for (const k of Object.keys(seen)) if (Date.now() - seen[k] > 3 * 864e5) delete seen[k];
        GM_setValue('seen', seen);
        // c) username tidak cocok (setelah percobaan otomatis habis) → chat minta screenshot akun.
        //    Kalau sudah dicoba lagi (data diperbaiki / klik Coba lagi) dan masih tidak cocok → chat kedua (sekali saja).
        if (!GM_getValue('chatOff', false)) {
          const nk = GM_getValue('nkChat', {});
          const fin = kqItems.filter(x => x.status === 'tidak_ketemu' && !x.test && (!x.auto || (x.nkTries || 0) >= 3));
          const memberOf = ord => ((orders.find(o => o.order === ord) || (early[ord] || {}).o || {}).member);
          let shared = null;
          for (const x of fin) {
            const r = nk[x.order] || {};
            const step = !r.n ? 1 : (r.n === 1 && x.nonce && x.nonce !== r.nonce) ? 2 : 0;
            if (!step) continue;
            const member = memberOf(x.order);
            if (!member) continue;
            shared = shared || await sharedSteps();
            if (shared.has(`nk${step}|${x.order}`)) { nk[x.order] = { n: step, nonce: x.nonce, t: Date.now() }; continue; }
            try {
              await apiChat(member, null, step === 1 ? GM_getValue('msgNk1', MSG_NK1_DEF) : GM_getValue('msgNk2', MSG_NK2_DEF));
              nk[x.order] = { n: step, nonce: x.nonce, t: Date.now() };
              note(x.order, 'chat-nk' + step, true, step === 1 ? 'chat: username tidak ketemu, minta screenshot akun' : 'chat: masih tidak ketemu, minta tunggu');
            } catch (e) { note(x.order, 'chat-nk' + step, false, e.message); }
          }
          for (const k of Object.keys(nk)) if (Date.now() - nk[k].t > 7 * 864e5) delete nk[k];
          GM_setValue('nkChat', nk);
        }
        for (const o of orders.slice().sort((a, b) => remainingOf(a) - remainingOf(b)).slice(0, 10)) {
          const d = done[o.order];
          // tidak diproses dua kali: yang sudah berhasil ditunggu 2 menit (daftar VCGamers kadang terlambat diperbarui)
          if (d && Date.now() - d.t < (d.ok ? 120000 : 20000)) continue;
          const st = await statusOf(o.order).catch(() => null);
          const fin = st && ['terkirim', 'tertahan'].includes(st.state);
          // ATURAN VCGamers: pesanan baru di-Proses SETELAH Robux benar-benar terkirim (tidak boleh "dikirim dulu baru diproses").
          // Akun pembeli limit → kabari pembeli dulu (minta aktifkan 2FA), JANGAN Proses; robot mencoba kirim ulang berkala.
          // Kalau setelah LIMIT_WAIT masih limit → baru Proses + minta pembeli ajukan komplain (refund dari kita).
          const limAt = GM_getValue('limAt', {});
          if (st && st.state === 'tertahan' && !limAt[o.order]) { limAt[o.order] = Date.now(); GM_setValue('limAt', limAt); }
          const limLama = !!(st && st.state === 'tertahan' && Date.now() - limAt[o.order] >= LIMIT_WAIT);
          if (st && st.state === 'tertahan' && !limLama) {
            if (!GM_getValue('chatted', []).includes(o.order + '|lim') && !chatQ[o.order + '|lim'])
              chatQ[o.order + '|lim'] = { ord: o.order, kind: 'lim', state: 'tertahan', bukti: st.bukti || '', member: o.member, n: 0, t: Date.now() };
            continue;
          }
          const sent = (st && st.state === 'terkirim') || kqm[o.order] === 'terkirim';   // robot / tim / ditandai terkirim manual
          if (!sent && !limLama) continue;
          // 1) Proses lewat API (juga untuk yang tertahan, menjaga kecepatan kirim toko)
          let pok = false;
          try { await apiProcess(o); pok = true; note(o.order, 'proses', true, (limLama ? 'limit > ' + Math.round(LIMIT_WAIT / 60000) + ' mnt, diproses → pembeli diminta komplain · ' : 'Robux sudah terkirim → ') + 'diproses (API)' + (d ? ` · percobaan ${d.n + 1}` : '')); }
          catch (e) {
            note(o.order, 'proses', false, `API: ${e.message} — coba lewat tombol`);
            try { note(o.order, 'proses', true, await markShipped(o.order)); pok = true; } catch (e2) { note(o.order, 'proses', false, e2.message); }
          }
          done[o.order] = { t: Date.now(), n: (d ? d.n : 0) + 1, ok: pok };
          if (limLama) {
            if (pok && !GM_getValue('chatted', []).includes(o.order + '|komp') && !chatQ[o.order + '|komp'])
              chatQ[o.order + '|komp'] = { ord: o.order, kind: 'komp', state: 'tertahan', bukti: '', member: o.member, n: 0, t: Date.now() };
            continue;
          }
          if (!GM_getValue('chatted', []).includes(o.order) && !chatQ[o.order])
            chatQ[o.order] = { state: 'terkirim', bukti: (st && st.bukti) || '', member: o.member, n: 0, t: Date.now() };
        }
        done = Object.fromEntries(Object.entries(done).filter(([, v]) => Date.now() - v.t < 3 * 864e5));
        GM_setValue('marked2', done);
        GM_setValue('early', early);
      }
      // 2) SS bukti + pesan ke pembeli (wajib, dicoba terus)
      if (!GM_getValue('chatOff', false) && Object.keys(chatQ).length) {
        const shared = await chattedShared();
        const sharedU = Object.keys(chatQ).some(k => /\|(ulang|lim|komp)$/.test(k)) ? await sharedSteps() : new Set();
        for (const [key, q] of Object.entries(chatQ)) {
          const kind = q.kind || (q.ord ? 'ulang' : ''), order = q.ord || key, step = kind ? 'chat-' + kind : 'chat';
          if (kind ? sharedU.has(kind + '|' + order) : shared.has(order)) { delete chatQ[key]; continue; }   // sudah dikirim dari komputer lain
          if (q.next && Date.now() < q.next) continue;
          try {
            const blob = q.bukti ? await shotBlob(order, q.bukti) : null;
            const ku = (kqItems || []).find(x => String(x.order).toUpperCase() === String(order).toUpperCase()) || {};
            const tp = await replyTemplates();
            const facts = orderFacts(ku, order);
            let text;
            if (kind === 'komp') {
              text = await aiReply(`Sudah ditunggu ${Math.round(LIMIT_WAIT / 60000)} menit tapi akun @${ku.user || ''} masih limit, jadi Robux tetap TIDAK terkirim. Pesanan sekarang diproses di sistem. Minta pembeli ajukan komplain di VCGamers (pilih Robux tidak masuk), nanti dana dikembalikan penuh oleh toko. Minta maaf singkat.`,
                facts, '', pickReply(tp, 'minta_komplain_refund', 'c' + order, { user: ku.user }), 'o' + order);
            } else if (q.state !== 'terkirim') {   // akun pembeli limit → jelaskan spesifik, minta aktifkan 2FA, kita tunggu & coba ulang
              text = await aiReply(`Beri tahu pembeli: akun Roblox @${ku.user || ''} kena limit penerimaan Robux dari Roblox, jadi ${ku.robux || ''} Robux BELUM terkirim dan pesanan belum diproses. Sarankan aktifkan keamanan 2 langkah (2FA) di Pengaturan > Keamanan akun Roblox lalu kabari di chat ini, nanti kita coba kirim ulang. Jelaskan kalau sampai sekitar ${Math.round(LIMIT_WAIT / 3600e3)} jam masih limit, pesanan diproses lalu kakak ajukan komplain biar dana balik penuh.`,
                facts, '', pickReply(tp, 'limit_pembeli', 'l' + order, { user: ku.user }), 'o' + order);
            } else if (GM_getValue('kompIds2', {})[String(order).toUpperCase()]) {   // pesanan ini dikomplain → minta batalkan komplain
              text = tutorSekali(tp, 'o' + order, await aiReply(`Robux SUDAH terkirim (bukti screenshot dilampirkan). Pembeli sedang mengajukan komplain; minta dengan sopan komplainnya dibatalkan karena Robux sudah masuk, dan sarankan cek riwayat transaksi Roblox.`,
                facts, '', pickReply(tp, 'minta_batal_komplain', 'k' + order, { user: ku.timTo || ku.user }), 'o' + order));
              const mb = GM_getValue('kompMinta', {}); mb[String(order).toUpperCase()] = Date.now(); GM_setValue('kompMinta', mb);
            } else {
              text = await aiReply(`Kabari pembeli Robux SUDAH terkirim ke akunnya (bukti screenshot dilampirkan). Ucapkan terima kasih dan minta bantu bintang 5 untuk toko ROBLOXKU.`,
                facts, '', GM_getValue('msgOk', MSG_OK_DEF), 'o' + order);
            }
            if (q.member) await apiChat(q.member, blob, text);
            else await chatSend(order, blob, text);
            const c = GM_getValue('chatted', []); c.push(key); GM_setValue('chatted', c.slice(-400));
            delete chatQ[key];
            note(order, step, true, (q.ord ? 'kirim ulang: ' : '') + (blob ? 'bukti + pesan terkirim' : 'pesan terkirim (tanpa bukti)'));
          } catch (e) {
            q.n++; q.next = Date.now() + Math.min(60000, 5000 * q.n);
            const tooLong = Date.now() - q.t > 2 * 3600e3;
            if (q.n === 1 || q.n % 5 === 0 || tooLong) note(order, step, false, `SS BELUM TERKIRIM (percobaan ${q.n}): ${e.message}` + (tooLong ? ' — sudah 2 jam, kirim manual!' : ' — dicoba lagi otomatis'));
            if (tooLong) delete chatQ[key];
          }
        }
      }
      GM_setValue('chatQ', chatQ);
      await flushLog().catch(() => {});
      say(`${orders.length} perlu diproses · ${Object.keys(GM_getValue("early", {})).length} diproses awal (menunggu robot) · ${Object.keys(chatQ).length} chat antre · ${new Date().toLocaleTimeString('id-ID')}`);
    } catch (e) {
      say('gagal: ' + e.message);
      if (/sesi seller/.test(e.message)) logoutAlert(e.message);
    }
    if (Date.now() - LOAD > 30 * 60000) location.reload();   // segarkan halaman tiap 30 menit (sesi tetap hidup)
    else setTimeout(tick, 5000);                             // cek tiap 5 detik
  }
  say('menunggu halaman…');
  setTimeout(tick, 5000);
})();
