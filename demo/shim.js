// Demo backend for ACE Protocol: answers the app's /api calls in memory, with sample cars.
(function () {
  'use strict';
  var uid = function () { return (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); })); };
  var iso = function (d) { return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  var day = function (n) { var d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
  var ago = function (h) { return new Date(Date.now() - h * 3600e3).toISOString(); };

  var users = [
    { id: 1, username: 'nazar', name: 'Nazar', role: 'manager', branch: null, created_at: ago(400) },
    { id: 2, username: 'petr', name: 'Petr Novák', role: 'worker', branch: 'CZ', created_at: ago(300) },
    { id: 3, username: 'ola', name: 'Ola Kowalska', role: 'worker', branch: 'PL', created_at: ago(200) },
  ];
  var me = users[0], loggedIn = true;
  var protocols = [], photos = [], damages = [];
  var hues = [205, 0, 140, 30, 260, 180, 50, 320];

  function car(branch, status, plate, contract, out, back, nOut, nRet, by, hrs, extra) {
    var p = Object.assign({ id: uid(), branch: branch, status: status, plate: plate, contract: contract, email: 'client@example.com',
      date_out: day(out), date_back: day(back), updated_at: ago(hrs), handed_at: status !== 'saved' ? ago(hrs + 2) : null,
      returned_at: status === 'closed' ? ago(hrs) : null, fuel: status === 'closed' || status === 'review' ? '3/4' : '', fuel_out: status === 'draft' || status === 'saved' ? '' : '100%', km: status === 'closed' || status === 'review' ? 48210 : null,
      sig_out: null, sig_ret: null, ai_result: null, accessories: [], acc_note: '', acc_ret: null, checked_at: null, check_kind: null, checked_name: null, checking_name: null, created_by: by, updated_by: by, hue: hues[protocols.length % hues.length] }, extra || {});
    protocols.push(p);
    for (var z = 1; z <= nOut; z++) photos.push({ id: uid(), protocol_id: p.id, side: 'out', zone: z, kind: 'main' });
    for (var r = 1; r <= nRet; r++) photos.push({ id: uid(), protocol_id: p.id, side: 'ret', zone: r, kind: 'main' });
    return p;
  }
  var a = car('CZ', 'out', '5AB 1234', 'PRG-0001234', -3, 2, 30, 0, 2, 50);
  car('CZ', 'out', '9H0 6520', 'PRG-0001241', -6, -1, 30, 0, 1, 120);
  var r1 = car('CZ', 'review', '4SK 2908', 'PRG-0001229', -8, 0, 30, 30, 2, 3);
  car('CZ', 'saved', '1AZ 7731', 'PRG-0001250', 0, 5, 11, 0, 1, 1);
  car('CZ', 'ready', '3BC 5512', 'PRG-0001252', 0, 3, 30, 0, 2, 0.5, { email: '', acc_note: 'Детское кресло, аптечка, жилет' });
  car('PL', 'ready', 'WA 55120', 'WAW-000327', 0, 7, 30, 0, 3, 0.7, { email: '' });
  car('CZ', 'closed', '7T2 4410', 'PRG-0001198', -12, -5, 30, 30, 2, 110);
  car('CZ', 'closed', '2BE 0912', 'PRG-0001187', -20, -14, 30, 30, 1, 300);
  car('PL', 'out', 'WX 4821K', 'WAW-000318', -2, 4, 30, 0, 3, 30);
  car('PL', 'saved', 'KR 77310', 'WAW-000325', 1, 6, 6, 0, 3, 2);
  car('PL', 'closed', 'WE 1902M', 'WAW-000301', -15, -9, 30, 30, 3, 200);
  damages.push({ protocol_id: a.id, side: 'out', zone: 3, note: 'Царапина 10 см на крыле' });
  protocols.forEach(function (pp) {
    if (['ready', 'out', 'review', 'closed'].indexOf(pp.status) >= 0 && pp.hue % 2 === 0 || pp === a || pp === r1 || pp.status === 'ready') photos.push({ id: uid(), protocol_id: pp.id, side: 'out', zone: 1, kind: 'acc' });
    if ((pp.status === 'closed' || pp === r1) && photos.some(function (x) { return x.protocol_id === pp.id && x.kind === 'acc'; })) photos.push({ id: uid(), protocol_id: pp.id, side: 'ret', zone: 1, kind: 'acc' });
  });
  a.acc_note = 'Детское кресло, навигация'; r1.acc_note = 'Бустер';
  damages.push({ protocol_id: r1.id, side: 'ret', zone: 15, note: 'Скол на заднем бампере' });
  r1.ai_result = null; var unusedAi = { zones: [{ zone: 15, new_damage: true, text: 'Новый скол краски на заднем бампере слева, около 2 см.' }], summary: 'Найдено одно возможное новое повреждение: задний бампер слева.' };

  // ---- sample photos drawn on a canvas (a car in a different colour per protocol)
  var cache = {};
  function draw(ph, w) {
    var p = protocols.find(function (x) { return x.id === ph.protocol_id; }) || { hue: 200 };
    var c = document.createElement('canvas'); c.width = w; c.height = Math.round(w * 0.75);
    var g = c.getContext('2d'), H = c.height, W = w, s = w / 640;
    var bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#9fb3c2'); bg.addColorStop(0.55, '#d9dfe3'); bg.addColorStop(0.56, '#6d7277'); bg.addColorStop(1, '#4a4e52');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    if (ph.kind === 'acc') {
      g.fillStyle = '#5b5f63'; g.fillRect(0, 0, W, H);
      var items = [['#2f6fb0', 40, 70, 200, 230, 'Child seat'], ['#c0392b', 280, 170, 150, 130, 'First aid'], ['#e6b800', 460, 150, 140, 150, 'Vest'], ['#26292c', 300, 60, 120, 80, 'Key']];
      g.save(); g.scale(s, s);
      items.forEach(function (it) { g.fillStyle = it[0]; g.fillRect(it[1], it[2], it[3], it[4]); g.fillStyle = '#fff'; g.font = 'bold 20px -apple-system,Segoe UI,sans-serif'; g.fillText(it[5], it[1] + 10, it[2] + 30); });
      g.restore();
      g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, H - 34 * s, W, 34 * s);
      g.fillStyle = '#fff'; g.font = 'bold ' + Math.round(18 * s) + 'px -apple-system,Segoe UI,sans-serif';
      g.fillText((p.plate || '') + '  ·  ACC', 12 * s, H - 11 * s);
      return c.toDataURL('image/jpeg', 0.8);
    }
    var tilt = (ph.zone * 37) % 80 - 40;
    g.save(); g.translate(W / 2 + tilt * s, H * 0.6); g.scale(s, s);
    g.fillStyle = 'hsl(' + p.hue + ',55%,' + (ph.side === 'ret' ? 40 : 45) + '%)';
    g.beginPath(); g.moveTo(-250, 40); g.lineTo(-250, -10); g.quadraticCurveTo(-240, -40, -170, -48); g.lineTo(-110, -110); g.quadraticCurveTo(-90, -125, -40, -125);
    g.lineTo(80, -125); g.quadraticCurveTo(120, -122, 150, -60); g.lineTo(230, -45); g.quadraticCurveTo(260, -35, 260, 0); g.lineTo(260, 40); g.closePath(); g.fill();
    g.fillStyle = 'rgba(30,40,50,.75)'; g.beginPath(); g.moveTo(-95, -55); g.lineTo(-50, -110); g.lineTo(15, -110); g.lineTo(15, -55); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(30, -55); g.lineTo(30, -110); g.lineTo(80, -110); g.quadraticCurveTo(105, -105, 128, -55); g.closePath(); g.fill();
    [[-150, 40], [160, 40]].forEach(function (wpos) { g.fillStyle = '#1b1d1f'; g.beginPath(); g.arc(wpos[0], wpos[1], 46, 0, 7); g.fill(); g.fillStyle = '#8d9398'; g.beginPath(); g.arc(wpos[0], wpos[1], 20, 0, 7); g.fill(); });
    g.restore();
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, H - 34 * s, W, 34 * s);
    g.fillStyle = '#fff'; g.font = 'bold ' + Math.round(18 * s) + 'px -apple-system,Segoe UI,sans-serif';
    g.fillText((p.plate || '') + '  ·  ' + ph.zone + '/30', 12 * s, H - 11 * s);
    return c.toDataURL('image/jpeg', 0.8);
  }
  window.__photoUrl = function (id, size) {
    var ph = photos.find(function (x) { return x.id === id; });
    if (!ph) return '';
    if (ph.url) return ph.url;
    var k = id + size;
    return cache[k] || (cache[k] = draw(ph, size === 'thumb' ? 240 : 960));
  };


  // The demo keeps its upload queue in memory (the viewer may not allow browser storage).
  (function () {
    var rows = [], next = 1;
    var reqOf = function (fn) { var r = {}; setTimeout(function () { r.result = fn(); if (r.onsuccess) r.onsuccess(); }, 0); return r; };
    var st = {
      getAll: function () { return reqOf(function () { return rows.slice(); }); },
      add: function (v) { return reqOf(function () { var id = next++; v.id = id; rows.push(v); return id; }); },
      delete: function (id) { return reqOf(function () { rows = rows.filter(function (x) { return x.id !== id; }); }); },
    };
    var dbo = { transaction: function () { return { objectStore: function () { return st; } }; }, createObjectStore: function () {} };
    try { Object.defineProperty(window, 'indexedDB', { configurable: true, value: { open: function () { return reqOf(function () { return dbo; }); } } }); } catch (e) {}
  })();

  // ---- the API
  var json = function (data, status) { return new Response(JSON.stringify(data), { status: status || 200, headers: { 'Content-Type': 'application/json' } }); };
  var nameOf = function (id) { var u = users.find(function (x) { return x.id === id; }); return u ? u.name : ''; };
  var cnt = function (p, side) { return photos.filter(function (x) { return x.protocol_id === p.id && x.side === side && x.kind === 'main'; }).length; };
  function listItem(p) {
    var first = photos.filter(function (x) { return x.protocol_id === p.id && x.side === 'out' && x.kind === 'main'; }).sort(function (x, y) { return x.zone - y.zone; })[0];
    return { id: p.id, status: p.status, plate: p.plate, contract: p.contract, date_out: p.date_out, date_back: p.date_back, updated_at: p.updated_at,
      handed_at: p.handed_at, returned_at: p.returned_at, photos_out: cnt(p, 'out'), photos_ret: cnt(p, 'ret'), thumb: first ? first.id : null,
      checking_name: p.checking_name, updated_name: nameOf(p.updated_by) };
  }
  function find(id) { return protocols.find(function (x) { return x.id === id; }); }
  function setDamages(id, side, list) {
    damages = damages.filter(function (d) { return !(d.protocol_id === id && d.side === side); });
    (list || []).forEach(function (d) { damages.push({ protocol_id: id, side: side, zone: d.zone, note: d.note || '' }); });
  }

  async function handle(method, url, body) {
    var u = new URL(url, location.href), path = u.pathname, qs = u.searchParams, m;
    if (path === '/api/setup') return json({ needsSetup: false });
    if (path === '/api/login') { loggedIn = true; return json({ ok: true }); }
    if (path === '/api/logout') { loggedIn = false; return json({ ok: true }); }
    if (!loggedIn) return json({ error: 'unauthorized' }, 401);
    if (path === '/api/me') return json({ user: me, ai: true, mail: true });
    if (path === '/api/summary') {
      var b = qs.get('branch') === 'PL' ? 'PL' : 'CZ', c = { saved: 0, ready: 0, out: 0, review: 0, closed: 0 }, today = iso(new Date());
      var mine = protocols.filter(function (p) { return p.branch === b && p.status !== 'draft'; });
      mine.forEach(function (p) { c[p.status]++; });
      return json({ counts: c, review: mine.filter(function (p) { return p.status === 'review'; }),
        overdue: mine.filter(function (p) { return p.status === 'out' && p.date_back < today; }) });
    }
    if (path === '/api/protocols' && method === 'GET') {
      var br = qs.get('branch') === 'PL' ? 'PL' : 'CZ', st = (qs.get('status') || '').split(',').filter(Boolean);
      var s = (qs.get('q') || '').toUpperCase().replace(/\s+/g, ''), off = +qs.get('offset') || 0, lim = +qs.get('limit') || 20;
      var rows = protocols.filter(function (p) {
        return p.branch === br && p.status !== 'draft' && (!st.length || st.indexOf(p.status) >= 0) &&
          (!s || (p.plate || '').replace(/\s+/g, '').indexOf(s) >= 0 || (p.contract || '').replace(/\s+/g, '').indexOf(s) >= 0);
      }).sort(function (x, y) { return y.updated_at < x.updated_at ? -1 : 1; });
      return json({ items: rows.slice(off, off + lim).map(listItem), more: rows.length > off + lim });
    }
    if ((m = path.match(/^\/api\/protocols\/([^/]+)$/))) {
      var p = find(m[1]);
      if (method === 'DELETE') { protocols = protocols.filter(function (x) { return x.id !== m[1]; }); return json({ ok: true }); }
      if (!p) return json({ error: 'not_found' }, 404);
      return json({ protocol: Object.assign({}, p, { created_name: nameOf(p.created_by), updated_name: nameOf(p.updated_by) }),
        photos: photos.filter(function (x) { return x.protocol_id === p.id; }).map(function (x) { return { id: x.id, side: x.side, zone: x.zone, kind: x.kind }; }),
        damages: damages.filter(function (d) { return d.protocol_id === p.id; }) });
    }
    if ((m = path.match(/^\/api\/protocols\/([^/]+)\/photos$/))) {
      var side = body.get('side') === 'ret' ? 'ret' : 'out', kind = body.get('kind') === 'close' ? 'close' : body.get('kind') === 'acc' ? 'acc' : 'main', zone = +body.get('zone');
      var pp = find(m[1]);
      if (!pp && side === 'out') { pp = { id: m[1], branch: body.get('branch') === 'PL' ? 'PL' : 'CZ', status: 'draft', plate: '', contract: '', email: '', created_by: me.id, updated_by: me.id, updated_at: new Date().toISOString(), hue: 200 }; protocols.push(pp); }
      if (!pp) return json({ error: 'not_found' }, 404);
      photos = photos.filter(function (x) { return !(x.protocol_id === pp.id && x.side === side && x.zone === zone && x.kind === kind); });
      var f = body.get('full'), id = uid();
      photos.push({ id: id, protocol_id: pp.id, side: side, zone: zone, kind: kind, url: f ? URL.createObjectURL(f) : '' });
      if (side === 'ret') { pp.checked_at = null; pp.check_kind = null; }
      await new Promise(function (r) { setTimeout(r, 250); });
      return json({ id: id });
    }
    if ((m = path.match(/^\/api\/protocols\/([^/]+)\/handover$/))) {
      var h = find(m[1]);
      if (!body.plate && !body.contract) return json({ error: 'need_plate_or_contract' }, 400);
      if (!h || cnt(h, 'out') < 30) return json({ error: 'photos_missing' }, 409);
      if (!h) { h = { id: m[1], branch: body.branch === 'PL' ? 'PL' : 'CZ', created_by: me.id, hue: 200 }; protocols.push(h); }
      setDamages(h.id, 'out', body.damages);
      var n = cnt(h, 'out'), status = (body.send || h.status === 'out') ? 'out' : 'ready';
      Object.assign(h, { date_out: body.dateOut || null, date_back: body.dateBack || null, plate: String(body.plate || '').toUpperCase(), contract: String(body.contract || '').toUpperCase(),
        email: body.email || '', sig_out: body.sig || null, status: status, accessories: body.accessories || [], acc_note: body.accNote || '', fuel_out: body.fuel || '', handed_at: status === 'out' ? (h.handed_at || new Date().toISOString()) : null, updated_by: me.id, updated_at: new Date().toISOString() });
      var sent = !!body.send && status === 'out' && !!h.email;
      return json({ status: status, photos: n, sent: sent, mailError: body.send && status !== 'out' ? 'photos_missing' : undefined });
    }
    if ((m = path.match(/^\/api\/protocols\/([^/]+)\/check$/))) { var ck = find(m[1]); if (ck) ck.checking_name = me.name; return json({ ok: true }); }
    if ((m = path.match(/^\/api\/protocols\/([^/]+)\/return$/))) {
      var rp = find(m[1]); if (!rp) return json({ error: 'not_found' }, 404);
      if (cnt(rp, 'ret') < 30) return json({ error: 'photos_missing' }, 409);
      setDamages(rp.id, 'ret', body.damages);
      var fin = !!body.finish;
      if (fin && (rp.status !== 'review' || !rp.checked_at)) return json({ error: 'analysis_missing' }, 409);
      Object.assign(rp, { fuel: body.fuel || '', km: body.km ? +body.km : null, sig_ret: body.sig || null, acc_ret: body.accRet || [], status: fin ? 'closed' : 'review',
        returned_at: fin ? new Date().toISOString() : rp.returned_at, checking_name: fin ? null : rp.checking_name, updated_by: me.id, updated_at: new Date().toISOString() });
      return json({ status: rp.status, sent: fin && !!rp.email });
    }
    if ((m = path.match(/^\/api\/protocols\/([^/]+)\/analysis$/))) {
      var mp = find(m[1]); if (!mp || mp.status !== 'review') return json({ error: 'save_first' }, 409);
      mp.checked_at = new Date().toISOString(); mp.check_kind = mp.ai_result ? 'ai' : 'manual'; mp.checked_name = me.name;
      return json({ ok: true, checked_at: mp.checked_at, check_kind: mp.check_kind });
    }
    if ((m = path.match(/^\/api\/protocols\/([^/]+)\/ai$/))) {
      var sp = find(m[1]); if (!sp || sp.status !== 'review') return json({ error: 'save_first' }, 409);
      await new Promise(function (r) { setTimeout(r, 1500); });
      var ap = find(m[1]), z = ap && damages.find(function (d) { return d.protocol_id === ap.id && d.side === 'ret'; });
      var res = z ? { zones: [{ zone: z.zone, new_damage: true, text: 'Похоже на новое повреждение: ' + (z.note || 'проверьте эту часть') }], summary: 'Найдено возможных новых повреждений: 1. Проверьте отмеченную часть.' }
        : { zones: [], summary: 'Новых повреждений не найдено: машина выглядит так же, как при выдаче.' };
      if (ap) ap.ai_result = res;
      return json(res);
    }
    if (path === '/api/users' && method === 'GET') return json({ users: users });
    if (path === '/api/users' && method === 'POST') { users.push({ id: users.length + 1, username: body.username, name: body.name || body.username, role: body.role === 'manager' ? 'manager' : 'worker', branch: body.role === 'manager' ? null : (body.branch || null), created_at: new Date().toISOString() }); return json({ ok: true }); }
    if ((m = path.match(/^\/api\/users\/(\d+)$/)) && method === 'DELETE') { users = users.filter(function (x) { return x.id !== +m[1]; }); return json({ ok: true }); }
    if ((m = path.match(/^\/api\/users\/(\d+)\/branch$/))) { var wu = users.find(function (x) { return x.id === +m[1]; }); if (wu) wu.branch = body.branch || null; return json({ ok: true }); }
    if (path.match(/^\/api\/users\/\d+\/password$/)) return json({ ok: true });
    if (path === '/api/admin/health') return json({ server: { ok: true, uptime: 7260, version: 'demo' }, db: { ok: true, ms: 3 }, storage: { ok: true, ms: 41 }, storageType: 's3', mail: { ok: true, provider: 'resend' }, ai: { ok: true }, lastBackup: ago(20) });
    return json({ error: 'demo' }, 404);
  }

  window.fetch = async function (input, init) {
    init = init || {};
    var url = typeof input === 'string' ? input : input.url, method = (init.method || 'GET').toUpperCase(), body = init.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    await new Promise(function (r) { setTimeout(r, 120); });
    return handle(method, url, body || {});
  };

  // Browser dialogs are blocked inside the viewer: answer them in place.
  window.confirm = function () { return true; };
  window.prompt = function () { return null; };
  window.alert = function () {};

  // PDFs and backups are made on the real server only.
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href^="/pdf/"], a[href^="/api/"], #b_dl, #b_restore');
    if (!a) return;
    e.preventDefault(); e.stopPropagation();
    var t = document.getElementById('toast');
    if (t) { t.textContent = 'В демо PDF и копии не создаются — на настоящем сайте откроется готовый файл.'; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(function () { t.style.display = 'none'; }, 3500); }
  }, true);
})();
