import { FUEL_LEVELS } from '../shared/fuel';
import { get, post, put, del, uuid, HttpError } from './api';
import { compress } from './image';
import { SigPad } from './sig';
import { enqueue, onQueue, pending, kick, uploadingNow, isOffline, type Job } from './queue';
import { t, lang, setLang, LANG_LABELS } from './i18n';
import { ZONES, ZONE_COUNT, LANGS, type Lang } from '../shared/zones';
import { accName } from '../shared/accessories';

// ---------------------------------------------------------------- helpers
const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const zname = (z: number) => ZONES[z - 1][lang()];
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const fmtDate = (d?: string | null) => { if (!d) return '—'; const [y, m, x] = d.slice(0, 10).split('-'); return `${x}.${m}.${y}`; };
const fmtTs = (d?: string | null) => (d ? new Date(d).toLocaleString(lang() === 'en' ? 'en-GB' : lang(), { dateStyle: 'short', timeStyle: 'short' }) : '—');
// the demo page swaps in its own photo source
const photoHook = () => (window as any).__photoUrl as ((id: string, s: string) => string) | undefined;
const thumbUrl = (id: string) => photoHook()?.(id, 'thumb') ?? `/api/photos/${id}/thumb`;
const fullUrl = (id: string) => photoHook()?.(id, 'full') ?? `/api/photos/${id}/full`;
/** Short readable PDF link: /pdf/PRG-0001234 or /pdf/PRG-0001234-return */
const pdfUrl = (i: { id: string; contract?: string; plate?: string }, kind: 'out' | 'ret') => {
  const ref = (i.contract || i.plate || '').replace(/\s+/g, '');
  if (!ref) return `/api/protocols/${i.id}/pdf?kind=${kind}`;
  return `/pdf/${encodeURIComponent(ref)}${kind === 'ret' ? '-return' : ''}`;
};
const pref = (k: string, d: string) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const setPref = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

let toastTimer = 0;
function toast(msg: string, ms = 3200) {
  const e = $('#toast');
  e.textContent = msg; e.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (e.style.display = 'none'), ms);
}
function showBig(src: string) { ($('#bigimg') as HTMLImageElement).src = src; $('#big').hidden = false; }
$('#big').addEventListener('click', () => { $('#big').hidden = true; ($('#bigimg') as HTMLImageElement).src = ''; });

function errText(e: unknown): string {
  if (e instanceof HttpError) {
    const k = `err_${e.body?.error}`;
    const s = t(k);
    return s !== k ? s : `${t('err_generic')} (${e.status})`;
  }
  return t('err_network');
}

// ---------------------------------------------------------------- state
interface Me { id: number; username: string; name: string; role: 'manager' | 'worker'; branch?: 'CZ' | 'PL' | null }
const S = {
  me: null as Me | null,
  ai: false,
  mail: false,
  branch: pref('cp_branch', 'CZ') as 'CZ' | 'PL',
  tab: 'all' as 'all' | 'saved' | 'ready' | 'out' | 'review' | 'closed',
};

const app = $('#app');
let cleanup: (() => void) | null = null;

// ---------------------------------------------------------------- camera
let camCb: ((f: File) => void) | null = null;
const cam = $('#cam') as HTMLInputElement;
cam.addEventListener('change', () => {
  const f = cam.files?.[0];
  const cb = camCb; camCb = null;
  cam.value = '';
  if (f && cb) cb(f);
});
function openCamera(cb: (f: File) => void) { camCb = cb; cam.click(); }

// ---------------------------------------------------------------- queue events
onQueue((ev) => {
  if (ev.type === 'change') updateUploadBadge();
  if (ev.type === 'auth') { toast(t('session_expired')); go('#/login'); }
  if (ev.type === 'failed') {
    if (ev.job.type === 'photo' && !ev.error) toast(t('photo_lost', { zone: `${ev.job.zone}. ${zname(ev.job.zone)}` }), 8000);
    else toast(`${t('upload_failed')}: ${errText(ev.error)}`, 6000);
  }
  if (ev.type === 'done' && ev.job.type === 'save') reportSave(ev.job, ev.result);
});

function reportSave(job: Job & { type: 'save' }, r: any) {
  const name = (job.body as any)?.plate || (job.body as any)?.contract || '';
  if (job.what === 'handover') {
    if (r.status === 'out') {
      if ((job.body as any).send) toast(r.sent ? t('handed_sent', { email: (job.body as any).email }) : `${t('handed_out')} ${t('mail_not_sent')}: ${mailErr(r.mailError)}`, 7000);
      else toast(`${name} — ${t('handed_out')}`, 4000);
    } else if (r.status === 'ready') {
      toast(`${name} — ${t('saved_ready')}`, 6000);
    } else {
      const more = (job.body as any).send ? ` ${t('mail_not_sent')}: ${mailErr('photos_missing')}` : '';
      toast(`${t('saved_to_saved', { n: r.photos })}${more}`, 7000);
    }
  } else {
    if (r.status === 'closed') toast(r.sent ? t('return_closed_sent') : `${t('return_closed')} ${r.mailError ? `${t('mail_not_sent')}: ${mailErr(r.mailError)}` : ''}`, 7000);
    else toast(t('return_saved'), 4000);
  }
  if (location.hash.startsWith('#/home') || location.hash === '' || location.hash === '#/') void renderHomeData();
}
function mailErr(code?: string) {
  if (!code) return '';
  const k = `mail_${code}`; const s = t(k);
  return s !== k ? s : code;
}

function updateUploadBadge() {
  const b = document.getElementById('upbadge');
  if (!b) return;
  const n = pending().filter((j) => j.type === 'photo').length;
  const saves = pending().filter((j) => j.type === 'save').length;
  b.hidden = n + saves === 0;
  b.classList.toggle('off', isOffline());
  b.classList.toggle('busy', uploadingNow() > 0);
  b.innerHTML = isOffline() ? `<span class="dot"></span>${n || saves}` : `<span class="spin"></span>${n || saves}`;
  b.title = isOffline() ? t('offline_wait') : t('uploading');
}

// ---------------------------------------------------------------- layout
const IC = {
  out: '<path d="M7 17 17 7M9 7h8v8"/>',
  ret: '<path d="M17 7 7 17M15 17H7V9"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  hist: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  sun: '<circle cx="12" cy="12" r="4.2" fill="currentColor"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="currentColor"/>',
};
const icon = (k: keyof typeof IC, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${IC[k]}</svg>`;

type Nav = 'home' | 'return' | 'workers' | 'admin';
// Top bar on every screen; with `nav` also the branch / language / theme controls, the user row and the 2×2 menu.
function header(nav?: Nav, active?: string): string {
  const me = S.me!;
  const mgr = me.role === 'manager';
  const initials = me.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  const tb = (k: keyof typeof IC, go: string, title: string, on = false) =>
    `<button class="tbi ${on ? 'on' : ''}" data-go="${go}" title="${esc(title)}" aria-label="${esc(title)}">${icon(k)}</button>`;
  const top = `<header>
    <span class="logo" data-go="#/home">ACE <b>Protocol</b></span>
    <nav class="tbn">
      ${tb('out', '#/handover/new', t('new_handover'), active === 'out')}
      ${tb('ret', '#/return', t('return_btn'), active === 'ret')}
      ${tb('check', '#/home/review', t('tab_review'), active === 'review')}
      ${tb('hist', '#/home/closed', t('nav_history'), active === 'closed')}
    </nav>
    <span class="hsp"></span>
    <button id="upbadge" class="up" hidden></button>
    <button id="h_br" class="hbr ${me.branch ? 'locked' : ''}" title="${esc(t('branch'))}">${S.branch === 'PL' ? '🇵🇱 Polska' : '🇨🇿 Česko'}</button>
    ${mgr ? `<button class="tbi gear" data-go="#/admin" title="${esc(t('management'))}" aria-label="${esc(t('management'))}">${icon('gear')}</button>` : ''}
  </header>`;
  if (!nav) return top;
  const nb = (n: Nav, go: string, label: string, ic = '') => `<button class="navb ${nav === n ? 'on' : ''}" data-go="${go}">${ic}${esc(label)}</button>`;
  return `${top}<section class="ctl">
    <div class="lbl">${esc(t('branch'))}</div>
    ${me.branch ? `<div class="seg br" id="h_branch"><button class="on" disabled><span class="flag">${me.branch === 'PL' ? '🇵🇱' : '🇨🇿'}</span>${me.branch === 'PL' ? 'Polska' : 'Česko'}</button></div>
      <div class="brlock">🔒 ${esc(t('branch_locked'))}</div>` : `<div class="seg br" id="h_branch">
      <button data-v="CZ" class="${S.branch === 'CZ' ? 'on' : ''}"><span class="flag">🇨🇿</span>Česko</button>
      <button data-v="PL" class="${S.branch === 'PL' ? 'on' : ''}"><span class="flag">🇵🇱</span>Polska</button>
    </div>`}
    <div class="ctlrow">
      <div class="seg" id="h_lang">${LANGS.map((l) => `<button data-v="${l}" class="${l === lang() ? 'on' : ''}">${LANG_LABELS[l]}</button>`).join('')}</div>
      <div class="seg th" id="h_theme" aria-label="${esc(t('theme'))}">
        <button data-v="light" class="${isDark() ? '' : 'on'}" aria-label="light">${icon('sun')}</button><button data-v="dark" class="${isDark() ? 'on' : ''}" aria-label="dark">${icon('moon')}</button>
      </div>
    </div>
    <div class="userrow">
      <span class="ava">${esc(initials)}</span><span class="uname">${esc(me.name)}</span>
      <button class="pill" id="h_logout">${esc(t('logout'))}</button>
    </div>
    <div class="navgrid ${mgr ? '' : 'two'}">
      ${nb('home', '#/home', t('nav_protocols'))}
      ${nb('return', '#/return', t('return_btn'))}
      ${mgr ? nb('workers', '#/admin/workers', t('adm_workers')) + nb('admin', '#/admin/contracts', t('management'), icon('gear')) : ''}
    </div>
  </section>`;
}
const isDark = () => document.documentElement.classList.contains('dark');

function bindHeader(rerender: () => void) {
  const seg = (id: string, fn: (v: string) => void) => {
    const el = document.getElementById(id);
    el?.querySelectorAll<HTMLElement>('button[data-v]').forEach((b) => (b.onclick = () => fn(b.dataset.v!)));
  };
  seg('h_branch', (v) => { S.branch = v as any; setPref('cp_branch', S.branch); rerender(); });
  seg('h_lang', (v) => { setLang(v as Lang); rerender(); });
  seg('h_theme', (v) => {
    document.documentElement.classList.toggle('dark', v === 'dark');
    setPref('cp_theme', v);
    document.querySelectorAll('#h_theme button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.v === v));
  });
  $('#h_br').onclick = () => {
    if (S.me?.branch) return toast(t('branch_locked'));
    S.branch = S.branch === 'PL' ? 'CZ' : 'PL'; setPref('cp_branch', S.branch);
    if (/^#\/(handover|return)\/./.test(location.hash)) go('#/home'); else rerender();
  };
  const lo = document.getElementById('h_logout');
  if (lo) lo.onclick = async () => {
    if (pending().length && !confirm(t('logout_pending'))) return;
    await post('/api/logout').catch(() => {});
    S.me = null; go('#/login');
  };
  $('#upbadge').onclick = () => {
    const n = pending().filter((j) => j.type === 'photo').length;
    toast(isOffline() ? t('offline_wait') : t('uploading_n', { n }), 4000);
  };
  updateUploadBadge();
}

document.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest('[data-go]') as HTMLElement | null;
  if (el) { e.preventDefault(); go(el.dataset.go!); }
});

function go(hash: string) {
  if (location.hash === hash) route(); else location.hash = hash;
}

// ---------------------------------------------------------------- router
async function route() {
  cleanup?.(); cleanup = null;
  document.querySelector('.menu')?.remove();
  window.scrollTo(0, 0);
  const h = location.hash || '#/home';
  if (!S.me && h !== '#/login' && h !== '#/setup') {
    try {
      const r = await get('/api/me');
      S.me = r.user; S.ai = r.ai; S.mail = r.mail;
      if (r.user.branch) S.branch = r.user.branch;
    } catch {
      const s = await get('/api/setup').catch(() => ({ needsSetup: false }));
      return go(s.needsSetup ? '#/setup' : '#/login');
    }
  }
  const parts = h.slice(2).split('/');
  switch (parts[0]) {
    case 'setup': return screenSetup();
    case 'login': return screenLogin();
    case 'handover': return screenHandover(parts[1] === 'new' ? null : parts[1]);
    case 'return': return parts[1] ? screenReturn(parts[1]) : screenReturnSearch();
    case 'admin': return screenAdmin(parts[1] || 'workers');
    default:
      if (parts[0] === 'home' && ['all', 'saved', 'ready', 'out', 'review', 'closed'].includes(parts[1])) S.tab = parts[1] as any;
      return screenHome();
  }
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------- setup / login
function screenSetup() {
  document.title = 'ACE Protocol';
  app.innerHTML = `<main><div class="loginhero"><img src="/icon-192.png" alt="" width="96" height="96"><div class="loginbrand">ACE <b>Protocol</b></div><div class="tagline">${esc(t('tagline'))}</div></div><h2>${esc(t('setup_title'))}</h2>
    <div class="card">
      <div class="infobox">${esc(t('setup_warn'))}</div>
      <label>${esc(t('your_name'))}</label><input id="s_name" autocomplete="name">
      <label>${esc(t('username'))}</label><input id="s_user" autocapitalize="none" autocomplete="username">
      <label>${esc(t('password'))}</label><input id="s_pw" type="password" autocomplete="new-password">
      <label>${esc(t('password_again'))}</label><input id="s_pw2" type="password" autocomplete="new-password">
      <div class="err" id="s_err"></div>
      <button class="btn lime" id="s_go">${esc(t('create_manager'))}</button>
    </div>
    <div class="seg big langseg">${LANGS.map((l) => `<button data-lang="${l}" class="${l === lang() ? 'on' : ''}">${LANG_LABELS[l]}</button>`).join('')}</div></main>`;
  app.querySelectorAll<HTMLElement>('[data-lang]').forEach((b) => (b.onclick = () => { setLang(b.dataset.lang as Lang); screenSetup(); }));
  $('#s_go').onclick = async () => {
    const name = $<HTMLInputElement>('#s_name').value.trim();
    const username = $<HTMLInputElement>('#s_user').value.trim();
    const pw = $<HTMLInputElement>('#s_pw').value, pw2 = $<HTMLInputElement>('#s_pw2').value;
    const err = $('#s_err');
    if (!username || pw.length < 6) return void (err.textContent = t('pw_short'));
    if (pw !== pw2) return void (err.textContent = t('pw_mismatch'));
    try { await post('/api/setup', { name, username, password: pw }); S.me = null; go('#/home'); }
    catch (e) { err.textContent = errText(e); }
  };
}

function screenLogin() {
  app.innerHTML = `<main><div class="loginhero"><img src="/icon-192.png" alt="" width="96" height="96"><div class="loginbrand">ACE <b>Protocol</b></div><div class="tagline">${esc(t('tagline'))}</div></div>
    <form class="card" id="l_form">
      <label>${esc(t('username'))}</label><input id="l_user" autocapitalize="none" autocomplete="username" required>
      <label>${esc(t('password'))}</label><input id="l_pw" type="password" autocomplete="current-password" required>
      <div class="err" id="l_err"></div>
      <button class="btn lime" type="submit">${esc(t('login'))}</button>
    </form>
    <div class="seg big langseg">${LANGS.map((l) => `<button data-lang="${l}" class="${l === lang() ? 'on' : ''}">${LANG_LABELS[l]}</button>`).join('')}</div></main>`;
  app.querySelectorAll<HTMLElement>('[data-lang]').forEach((b) => (b.onclick = () => { setLang(b.dataset.lang as Lang); screenLogin(); }));
  $('#l_form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await post('/api/login', { username: $<HTMLInputElement>('#l_user').value, password: $<HTMLInputElement>('#l_pw').value });
      S.me = null; kick(); go('#/home');
    } catch (er) { $('#l_err').textContent = er instanceof HttpError && er.status === 401 ? t('bad_login') : errText(er); }
  };
}

// ---------------------------------------------------------------- home
const STATUS_LABEL = (s: string) => t(`st_${s}`);
const branchName = () => (S.branch === 'PL' ? 'Polska' : 'Česko');
const branchFlag = () => (S.branch === 'PL' ? '🇵🇱' : '🇨🇿');

function itemCard(i: any): string {
  const late = i.status === 'out' && i.date_back && i.date_back < today();
  const pdfA = (k: 'out' | 'ret', label: string) => `<a class="btn ghost small" href="${pdfUrl(i, k)}" target="_blank" rel="noopener">${esc(label)}</a>`;
  const btn =
    i.status === 'saved' ? `<button class="btn mint" data-go="#/handover/${i.id}">${esc(t('open_add_photos'))}</button>` :
    i.status === 'ready' ? `<button class="btn lime" data-go="#/handover/${i.id}">🔑 ${esc(t('give_to_client'))}</button>` :
    i.status === 'out' ? `<button class="btn mint" data-go="#/return/${i.id}">${esc(t('take_return'))}</button>` :
    i.status === 'review' ? `<button class="btn mint" data-go="#/return/${i.id}">${esc(t('check_protocol'))}</button>` :
    `<button class="btn mint" data-go="#/return/${i.id}">⇆ ${esc(t('compare_photos'))}</button>
     <div class="row">${pdfA('ret', t('pdf_both'))}</div>`;
  const badge = late ? `<span class="badge bad">${esc(t('late_badge'))}</span>` :
    i.thumb ? `<span class="ithumb" style="background-image:url(${thumbUrl(i.thumb)})"></span>` : '';
  return `<div class="item s-${i.status}">
    <div class="ihead"><div class="imain">
      <div class="eb">${esc(STATUS_LABEL(i.status))}</div>
      <div class="title"><span class="nw">${esc(i.plate || '—')}</span> · <span class="nw">${esc(i.contract || '—')}</span></div>
    </div>${badge}</div>
    ${i.contract ? `<div class="sub">${esc(t('contract_no', { n: i.contract }))}</div>` : ''}
    <div class="meta">${fmtDate(i.date_out)} → <span class="${late ? 'late' : ''}">${fmtDate(i.date_back)}</span>
      · ${esc(t('photos_n', { n: i.photos_out }))}${i.status === 'review' || i.status === 'closed' ? ` · ${esc(t('photos_ret_n', { n: i.photos_ret }))}` : ''}</div>
    ${i.checking_name && (i.status === 'review' || i.status === 'out') ? `<div class="meta">👤 ${esc(t('checking_now', { name: i.checking_name }))}</div>` : ''}
    ${i.updated_name ? `<div class="meta">${esc(fmtTs(i.updated_at))} · ${esc(i.updated_name)}</div>` : ''}
    ${btn}
    ${S.me?.role === 'manager' ? `<button class="linkbtn" data-del="${i.id}" data-name="${esc(i.plate || i.contract || '—')}">${esc(t('remove'))}</button>` : ''}
  </div>`;
}

// Manager-only delete straight from a card.
function bindDeletes(box: HTMLElement, after: () => void) {
  box.querySelectorAll<HTMLElement>('[data-del]').forEach((b) => (b.onclick = async () => {
    if (!confirm(t('confirm_delete_protocol', { name: b.dataset.name! }))) return;
    try { await del(`/api/protocols/${b.dataset.del}`); after(); } catch (e) { toast(errText(e)); }
  }));
}

function statTiles(sum: any): string {
  return `
    <button class="stat" data-tab="review"><span class="num g">${sum.counts.review ?? 0}</span><span class="lbl">${esc(t('stat_review_short'))}</span></button>
    <button class="stat" data-tab="out"><span class="num o">${sum.overdue.length}</span><span class="lbl">${esc(t('stat_overdue_short'))}</span></button>`;
}

let homeOffset = 0;

// Saves still on the way to the server show up at once, so nothing looks lost.
function renderPendingSaves() {
  const box = document.getElementById('pendingSaves');
  if (!box) return;
  const saves = pending().filter((j) => j.type === 'save' && (j.body as any)?.branch === S.branch) as (Job & { type: 'save' })[];
  box.innerHTML = saves.map((j) => {
    const b = j.body as any;
    const photos = pending(j.protocolId).filter((x) => x.type === 'photo').length;
    return `<div class="item pendingitem">
      <div class="eb"><span class="spinmini"></span> ${esc(t('st_sending'))}</div>
      <div class="title">${esc(b.plate || '—')} · ${esc(b.contract || '—')}</div>
      <div class="meta">${esc(isOffline() ? t('offline_wait') : photos ? t('uploading_n', { n: photos }) : t('saving'))}</div>
    </div>`;
  }).join('');
}
onQueue((ev) => { if (ev.type === 'change') renderPendingSaves(); });

function screenHome() {
  document.title = 'ACE Protocol';
  const active = S.tab === 'review' || S.tab === 'closed' ? S.tab : undefined;
  app.innerHTML = `${header('home', active)}<main>
    <div class="eyebrow">${esc(t('eyebrow'))}</div>
    <h1>${esc(t('home_title'))}</h1>
    <div class="stats" id="stats">${statTiles({ counts: {}, overdue: [] })}</div>
    <button class="btn lime xl" data-go="#/handover/new">+ ${esc(t('new_handover'))} · ${branchName()}</button>
    <p class="hint">${esc(t('hint_new'))}</p>
    <input id="q" type="search" placeholder="${esc(t('search_ph'))}" autocapitalize="characters">
    <div class="chips" id="tabs"></div>
    <div class="sect" id="sect"></div>
    <div id="pendingSaves"></div>
    <div id="list"></div>
    <button class="btn ghost small more" id="more" hidden>${esc(t('show_more'))}</button>
  </main>`;
  bindHeader(screenHome);
  let timer = 0;
  $('#q').oninput = () => { clearTimeout(timer); timer = window.setTimeout(() => renderHomeData(), 250); };
  $('#more').onclick = () => renderHomeData(true);
  void renderHomeData();
}

async function renderHomeData(append = false) {
  const list = document.getElementById('list');
  if (!list) return;
  const qv = ($('#q') as HTMLInputElement).value.trim();
  if (!append) homeOffset = 0;
  const st = qv || S.tab === 'all' ? '' : `&status=${S.tab}`;
  try {
    const [sum, res] = await Promise.all([
      append ? null : get(`/api/summary?branch=${S.branch}`),
      get(`/api/protocols?branch=${S.branch}&offset=${homeOffset}&limit=20${qv ? `&q=${encodeURIComponent(qv)}` : ''}${st}`),
    ]);
    if (sum) {
      $('#stats').innerHTML = statTiles(sum);
      $('#stats').querySelectorAll<HTMLElement>('.stat').forEach((b) => (b.onclick = () => {
        S.tab = b.dataset.tab as any; ($('#q') as HTMLInputElement).value = ''; renderHomeData();
      }));
      const total = ['saved', 'ready', 'out', 'review', 'closed'].reduce((a, k) => a + (sum.counts[k] ?? 0), 0);
      const tabs: (typeof S.tab)[] = ['all', 'saved', 'ready', 'out', 'review', 'closed'];
      $('#tabs').innerHTML = tabs.filter((k) => k !== 'saved' || (sum.counts.saved ?? 0) > 0 || S.tab === 'saved').map((k) => `<button class="${k === S.tab && !qv ? 'on' : ''}" data-tab="${k}">${esc(t(`tab_${k}`))} · ${k === 'all' ? total : sum.counts[k] ?? 0}</button>`).join('');
      $('#tabs').querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab as any; ($('#q') as HTMLInputElement).value = ''; renderHomeData(); }));
      $('#sect').textContent = `${qv ? t('search_ph').split(':')[0] : S.tab === 'all' ? t('list_all') : t(`tab_${S.tab}`)} · ${branchFlag()} ${branchName()}`;
    }
    const html = res.items.map(itemCard).join('');
    if (append) list.insertAdjacentHTML('beforeend', html);
    else list.innerHTML = html || `<p class="empty">${esc(t('empty'))}</p>`;
    bindDeletes(list, () => renderHomeData());
    renderPendingSaves();
    homeOffset += res.items.length;
    $('#more').hidden = !res.more;
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) return go('#/login');
    if (!append) list.innerHTML = `<p class="err">${esc(errText(e))}</p>`;
  }
}

// ---------------------------------------------------------------- photo model shared by handover and return
interface Shot { id?: string; local?: string }
type Shots = Record<string, Shot>; // key: `${side}-${zone}-${kind}`
const key = (side: string, zone: number, kind: string) => `${side}-${zone}-${kind}`;
const shotSrc = (s?: Shot, size: 'thumb' | 'full' = 'thumb') => (s?.local ? s.local : s?.id ? (size === 'thumb' ? thumbUrl(s.id) : fullUrl(s.id)) : '');
const isPending = (protocolId: string, side: string, zone: number, kind: string) =>
  pending(protocolId).some((j) => j.type === 'photo' && j.side === side && j.zone === zone && j.kind === kind);

async function takePhoto(file: File, protocolId: string, side: 'out' | 'ret', zone: number, kind: 'main' | 'close' | 'acc', shots: Shots, branch: string) {
  try {
    const { full, thumb } = await compress(file);
    const k = key(side, zone, kind);
    if (shots[k]?.local) URL.revokeObjectURL(shots[k].local!);
    shots[k] = { ...shots[k], local: URL.createObjectURL(thumb) };
    await enqueue({ type: 'photo', protocolId, side, zone, kind, branch, full, thumb });
  } catch {
    toast(t('photo_error'));
  }
}

// Show photos still waiting in the queue for this protocol (e.g. after reopening offline).
function mergePendingShots(protocolId: string, shots: Shots) {
  for (const j of pending(protocolId)) {
    if (j.type !== 'photo') continue;
    const k = key(j.side, j.zone, j.kind);
    if (!shots[k]?.local) shots[k] = { ...shots[k], local: URL.createObjectURL(new Blob([j.thumb], { type: 'image/jpeg' })) };
  }
}

// ---------------------------------------------------------------- handover (one screen)
// Unsaved form state, so switching language/branch or a reload of the route keeps what was typed.
const drafts = new Map<string, { p: any; damages: Record<number, string> }>();

async function screenHandover(id: string | null) {
  if (!id) {
    const nid = uuid();
    drafts.set(nid, { p: { date_out: today(), date_back: '', plate: '', contract: '', email: '', sig_out: null, branch: S.branch, status: 'new', accessories: [], acc_note: '' }, damages: {} });
    history.replaceState(null, '', `#/handover/${nid}`);
    id = nid;
  }
  const pid = id;
  let p: any = { date_out: today(), date_back: '', plate: '', contract: '', email: '', sig_out: null, branch: S.branch, status: 'new', accessories: [], acc_note: '' };
  const shots: Shots = {};
  let damages: Record<number, string> = {};
  try {
    const r = await get(`/api/protocols/${pid}`);
    p = r.protocol;
    for (const ph of r.photos) shots[key(ph.side, ph.zone, ph.kind)] = { id: ph.id };
    for (const d of r.damages) if (d.side === 'out') damages[d.zone] = d.note;
  } catch (e) {
    // 404 = new protocol or not on the server yet; no connection = keep working from what this phone has
    const known = drafts.has(pid) || pending(pid).length > 0;
    const offlineOr404 = !(e instanceof HttpError) || e.status === 404;
    if (!known || !offlineOr404) { toast(errText(e)); return go('#/home'); }
  }
  const draft = drafts.get(pid);
  if (draft) { p = { ...p, ...draft.p, status: p.status }; damages = { ...damages, ...draft.damages }; }
  drafts.set(pid, { p, damages });
  {
    if (p.status === 'review' || p.status === 'closed') return go(`#/return/${pid}`);
  }
  mergePendingShots(pid, shots);

  const openDmg = new Set<number>(Object.keys(damages).map(Number));
  app.innerHTML = `${header(undefined, 'out')}<main>
    <div class="eyebrow">${esc(t('handover'))} · ${p.branch === 'PL' ? '🇵🇱 Polska' : '🇨🇿 Česko'}</div>
    <h1>${p.plate ? esc(p.plate) : esc(t('new_handover'))}</h1>
    ${p.status === 'ready' ? `<div class="infocard ready">🔑 ${esc(t('ready_info'))}</div>` : ''}
    <div class="card">
      <label for="f_out">1. ${esc(t('date_out'))}</label><input type="date" id="f_out" value="${esc(p.date_out || '')}">
      <label for="f_back">2. ${esc(t('date_back'))}</label><input type="date" id="f_back" value="${esc(p.date_back || '')}">
      <label for="f_plate">3. ${esc(t('plate'))}</label><input id="f_plate" value="${esc(p.plate)}" placeholder="5AB 1234" autocapitalize="characters" autocomplete="off">
      <label for="f_contract">4. ${esc(t('contract'))}</label><input id="f_contract" value="${esc(p.contract)}" placeholder="PRG-0001234" autocapitalize="characters" autocomplete="off">
      <label for="f_email">5. ${esc(t('email'))}</label><input type="email" id="f_email" value="${esc(p.email)}" placeholder="client@example.com" autocapitalize="none" autocomplete="off" inputmode="email">
      <label for="f_fuel">6. ${esc(t('fuel'))}</label>${fuelSelect('f_fuel', p.fuel_out)}
    </div>
    <h3>${esc(t('accessories'))}</h3>
    <div class="card"><div class="accph" id="h_accph"></div>
      <input id="f_accnote" value="${esc(p.acc_note || '')}" placeholder="${esc(t('acc_note_ph'))}" style="margin-top:12px" autocomplete="off"></div>
    <h3>${esc(t('photos'))}</h3>
    <div class="progress" id="h_prog"></div><div class="bar"><i id="h_bar"></i></div>
    <div id="h_rows"></div>
    <div class="card">
      <label style="margin-top:0">${esc(t('client_sig'))}</label>
      <canvas class="sig" id="h_sig"></canvas>
      <button class="btn ghost small" id="h_sigclr">${esc(t('clear_sig'))}</button>
    </div>
  </main>
  <div class="bottom"><div class="inner">
    <button class="btn ghost" id="h_save">${esc(t('save'))}</button>
    <button class="btn lime" id="h_send">${esc(t('save_send'))}</button>
  </div></div>`;
  bindHeader(() => { readForm(); route(); });
  const sig = new SigPad($('#h_sig') as HTMLCanvasElement, p.sig_out);
  $('#h_sigclr').onclick = () => sig.clear();

  function readForm() {
    p.fuel_out = $<HTMLSelectElement>('#f_fuel').value;
    p.date_out = $<HTMLInputElement>('#f_out').value; p.date_back = $<HTMLInputElement>('#f_back').value;
    p.plate = $<HTMLInputElement>('#f_plate').value.trim(); p.contract = $<HTMLInputElement>('#f_contract').value.trim();
    p.email = $<HTMLInputElement>('#f_email').value.trim();
    p.sig_out = sig.data();
    p.acc_note = $<HTMLInputElement>('#f_accnote').value.trim();
  }
  function renderAccPh() {
    const a = shots[key('out', 1, 'acc')];
    const pend = isPending(pid, 'out', 1, 'acc');
    $('#h_accph').innerHTML = `<div class="pair one"><div class="ph" id="h_accshoot" style="${a ? `background-image:url(${shotSrc(a)})` : ''}">${a ? `${pend ? '<span class="pend" style="position:absolute;top:6px;left:8px">⏳</span>' : ''}<span class="zoom" data-big="${esc(shotSrc(a, 'full'))}">🔍</span>` : `📷 ${esc(t('acc_photo'))}`}</div></div>
      <div class="meta" style="margin-top:8px">${esc(a ? t('acc_photo_retake') : t('acc_photo_hint'))}</div>`;
  }
  renderAccPh();
  $('#h_accph').addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    const big = el.closest('[data-big]') as HTMLElement | null;
    if (big) return showBig(big.dataset.big!);
    if (el.closest('#h_accshoot')) openCamera(async (f) => { await takePhoto(f, pid, 'out', 1, 'acc', shots, p.branch); renderAccPh(); });
  });
  const has = (z: number) => !!(shots[key('out', z, 'main')]);
  const nextMissing = () => { for (let z = 1; z <= ZONE_COUNT; z++) if (!has(z)) return z; return 0; };

  function renderRows() {
    const nx = nextMissing();
    const n = Array.from({ length: ZONE_COUNT }, (_, i) => i + 1).filter(has).length;
    $('#h_prog').textContent = t('progress', { n }) + (n < ZONE_COUNT ? ` ${t('tap_row')}` : '');
    ($('#h_bar') as HTMLElement).style.width = `${(n / ZONE_COUNT) * 100}%`;
    $('#h_rows').innerHTML = Array.from({ length: ZONE_COUNT }, (_, i) => i + 1).map((z) => {
      const s = shots[key('out', z, 'main')];
      const c = shots[key('out', z, 'close')];
      const dmg = z in damages;
      const pend = isPending(pid, 'out', z, 'main');
      return `<div class="prow ${s ? 'done' : ''} ${z === nx ? 'next' : ''}" id="hz${z}" data-shoot="${z}">
        <span class="n">${z}</span>
        <span class="thumb" style="${s ? `background-image:url(${shotSrc(s)})` : ''}">${s ? '' : '📷'}${pend ? '<span class="pend">⏳</span>' : ''}</span>
        <span class="name">${esc(zname(z))}${dmg ? `<small>⚠ ${esc(damages[z] || t('damage'))}</small>` : ''}</span>
        <button class="dmgbtn ${dmg ? 'on' : ''}" data-dmg="${z}" aria-label="${esc(t('damage'))}">⚠</button>
      </div>
      ${openDmg.has(z) && dmg ? `<div class="dmg">
        <input data-note="${z}" value="${esc(damages[z])}" placeholder="${esc(t('damage_ph'))}">
        <div class="row" style="margin-top:6px;align-items:center">
          <button class="btn ghost small" data-close="${z}">📷 ${esc(t('closeup'))}</button>
          ${c ? `<span class="thumb" data-big="${esc(shotSrc(c, 'full'))}" style="background-image:url(${shotSrc(c)});flex:none"></span>` : ''}
          <button class="btn ghost small" data-dmgoff="${z}" style="flex:none;width:auto">✕ ${esc(t('remove_mark'))}</button>
        </div></div>` : ''}`;
    }).join('');
  }
  renderRows();

  $('#h_rows').addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    const big = el.closest('[data-big]') as HTMLElement | null;
    if (big) return showBig(big.dataset.big!);
    const dmgBtn = el.closest('[data-dmg]') as HTMLElement | null;
    if (dmgBtn) {
      const z = Number(dmgBtn.dataset.dmg);
      if (!(z in damages)) { damages[z] = ''; openDmg.add(z); }
      else if (openDmg.has(z)) openDmg.delete(z); else openDmg.add(z);
      renderRows();
      if (openDmg.has(z)) ($(`[data-note="${z}"]`) as HTMLInputElement)?.focus();
      return;
    }
    const off = el.closest('[data-dmgoff]') as HTMLElement | null;
    if (off) { const z = Number(off.dataset.dmgoff); delete damages[z]; openDmg.delete(z); delete shots[key('out', z, 'close')]; renderRows(); return; }
    const close = el.closest('[data-close]') as HTMLElement | null;
    if (close) {
      const z = Number(close.dataset.close);
      return openCamera(async (f) => { await takePhoto(f, pid, 'out', z, 'close', shots, p.branch); renderRows(); });
    }
    if (el.closest('.dmg')) return;
    const row = el.closest('[data-shoot]') as HTMLElement | null;
    if (row) {
      const z = Number(row.dataset.shoot);
      openCamera(async (f) => {
        await takePhoto(f, pid, 'out', z, 'main', shots, p.branch);
        renderRows();
        const nx = nextMissing();
        if (nx) setTimeout(() => document.getElementById(`hz${nx}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
        else toast(t('all_24_done'));
      });
    }
  });
  $('#h_rows').addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.note) damages[Number(el.dataset.note)] = el.value;
  });
  const off = onQueue((ev) => { if (ev.type === 'change') { renderRowsKeepFocus(); renderAccPh(); } });
  function renderRowsKeepFocus() {
    const a = document.activeElement as HTMLInputElement | null;
    if (a?.dataset?.note) return; // do not disturb typing
    renderRows();
  }
  cleanup = () => off();

  const save = async (send: boolean) => {
    readForm();
    if (!p.plate && !p.contract) { toast(t('need_plate_or_contract')); $('#f_plate').focus(); return; }
    if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) { toast(t('err_bad_email')); $('#f_email').focus(); return; }
    if (send && !p.email) { toast(t('need_email')); $('#f_email').focus(); return; }
    if (!p.fuel_out) { toast(t('need_fuel')); $('#f_fuel').focus(); return; }
    const miss = nextMissing();
    if (miss) {
      const left = ZONE_COUNT - Array.from({ length: ZONE_COUNT }, (_, i) => i + 1).filter(has).length;
      toast(t('need_all_photos', { n: left }), 5000);
      document.getElementById(`hz${miss}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const body = {
      branch: p.branch || S.branch, dateOut: p.date_out, dateBack: p.date_back, plate: p.plate, contract: p.contract, email: p.email,
      sig: sig.data(), damages: Object.entries(damages).map(([zone, note]) => ({ zone: Number(zone), note })), send,
      accessories: p.accessories, accNote: p.acc_note, fuel: p.fuel_out,
    };
    await enqueue({ type: 'save', protocolId: pid, method: 'PUT', url: `/api/protocols/${pid}/handover`, body, what: 'handover' });
    drafts.delete(pid);
    const n = Array.from({ length: ZONE_COUNT }, (_, i) => i + 1).filter(has).length;
    S.tab = send || p.status === 'out' ? 'out' : 'ready';
    toast(navigator.onLine ? t('saved_local') : t('saving_offline'));
    go('#/home');
  };
  $('#h_save').onclick = () => save(false);
  $('#h_send').onclick = () => save(true);
}

// ---------------------------------------------------------------- return
function screenReturnSearch() {
  app.innerHTML = `${header('return', 'ret')}<main>
    <div class="eyebrow">${esc(t('eyebrow'))}</div>
    <h1>${esc(t('return_title'))}</h1>
    <div class="stats" id="stats">${statTiles({ counts: {}, overdue: [] })}</div>
    <div class="infocard">${esc(t('return_info'))}</div>
    <input id="rq" type="search" placeholder="${esc(t('search_ph'))}" autocapitalize="characters">
    <div class="sect">${esc(t('awaiting_return'))} · ${branchFlag()} ${branchName()}</div>
    <div id="rlist"></div></main>`;
  bindHeader(screenReturnSearch);
  get(`/api/summary?branch=${S.branch}`).then((sum) => {
    const box = document.getElementById('stats'); if (!box) return;
    box.innerHTML = statTiles(sum);
    box.querySelectorAll<HTMLElement>('.stat').forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab as any; go('#/home'); }));
  }).catch(() => {});
  let timer = 0;
  const run = async () => {
    const qv = ($('#rq') as HTMLInputElement).value.trim();
    try {
      const r = await get(`/api/protocols?branch=${S.branch}&status=out,review&limit=30${qv ? `&q=${encodeURIComponent(qv)}` : ''}`);
      $('#rlist').innerHTML = r.items.length ? r.items.map(itemCard).join('') : `<p class="empty">${esc(t('return_none'))}</p>`;
      bindDeletes($('#rlist'), run);
    } catch (e) { $('#rlist').innerHTML = `<p class="err">${esc(errText(e))}</p>`; }
  };
  $('#rq').oninput = () => { clearTimeout(timer); timer = window.setTimeout(run, 250); };
  void run();
}

async function screenReturn(id: string) {
  let r: any;
  try { r = await get(`/api/protocols/${id}`); } catch (e) { toast(errText(e)); return go('#/home'); }
  const p = r.protocol;
  if (p.status === 'saved' || p.status === 'ready' || p.status === 'draft') return go(`#/handover/${id}`);
  const closed = p.status === 'closed';
  if (!closed) post(`/api/protocols/${id}/check`).catch(() => {});
  const shots: Shots = {};
  for (const ph of r.photos) shots[key(ph.side, ph.zone, ph.kind)] = { id: ph.id };
  mergePendingShots(id, shots);
  const dmgOut: Record<number, string> = {}, dmgRet: Record<number, string> = {};
  for (const d of r.damages) (d.side === 'out' ? dmgOut : dmgRet)[d.zone] = d.note;
  const openDmg = new Set<number>(Object.keys(dmgRet).map(Number));
  let ai: any = p.ai_result;

  app.innerHTML = `${header(undefined, 'ret')}<main>
    <div class="eyebrow">${esc(t('return_title'))} · ${p.branch === 'PL' ? '🇵🇱 Polska' : '🇨🇿 Česko'}</div>
    <h1><span class="nw">${esc(p.plate || '—')}</span> · <span class="nw">${esc(p.contract || '—')}</span></h1>
    <div class="meta" style="margin:-4px 0 14px">${fmtDate(p.date_out)} → ${fmtDate(p.date_back)} · ${esc(p.email || '')}</div>
    ${closed ? '' : '<div class="steps" id="r_steps"></div>'}
    ${closed ? `<div class="infobox">${esc(t('st_closed'))} · ${esc(fmtTs(p.returned_at))} · <a href="${pdfUrl(p, 'ret')}" target="_blank" rel="noopener">PDF</a></div>` : ''}
    <div class="card"><div class="row">
      <div><label style="margin-top:0" for="r_fuel">${esc(t('fuel'))}</label>${fuelSelect('r_fuel', p.fuel, closed)}${p.fuel_out ? `<div class="meta" style="margin-top:6px">${esc(t('fuel_at_out'))}: <b>${esc(p.fuel_out)}</b></div>` : ''}</div>
      <div><label style="margin-top:0" for="r_km">${esc(t('km'))}</label><input id="r_km" type="number" inputmode="numeric" value="${p.km ?? ''}" placeholder="48210" ${closed ? 'disabled' : ''}></div>
    </div></div>
    ${shots[key('out', 1, 'acc')] || shots[key('ret', 1, 'acc')] || p.acc_note || (p.accessories || []).length ? `<h3>${esc(t('acc_check'))}</h3><div class="card"><div id="r_accph"></div>
      ${(p.accessories || []).length ? `<div class="meta" style="margin-top:8px">${(p.accessories as string[]).map((k) => esc(accName(k, lang()))).join(', ')}</div>` : ''}
      ${p.acc_note ? `<div class="meta" style="margin-top:8px">${esc(p.acc_note)}</div>` : ''}</div>` : ''}
    <div id="r_aisum"></div>
    <div class="progress" id="r_prog"></div><div class="bar"><i id="r_bar"></i></div>
    <div class="colhead"><div>${esc(t('col_out'))}</div><div>${esc(t('col_ret'))}</div></div>
    <div id="r_rows"></div>
    ${closed ? '' : `<h3>${esc(t('an_title'))}</h3><div class="card" id="r_an"></div>`}
    <div class="card">
      <label style="margin-top:0">${esc(t('return_sig'))}</label>
      <canvas class="sig" id="r_sig"></canvas>
      ${closed ? '' : `<button class="btn ghost small" id="r_sigclr">${esc(t('clear_sig'))}</button>`}
    </div>
  </main>
  ${closed ? '' : `<div class="bottom"><div class="inner">
    <button class="btn ghost" id="r_save">${esc(t('save'))}</button>
    <button class="btn lime" id="r_finish">${esc(t('finish_pdf'))}</button>
  </div></div>`}`;
  bindHeader(() => route());
  const sig = new SigPad($('#r_sig') as HTMLCanvasElement, p.sig_ret);
  function renderAccPh() {
    const box = document.getElementById('r_accph'); if (!box) return;
    const a = shots[key('out', 1, 'acc')], b = shots[key('ret', 1, 'acc')];
    const pend = isPending(id, 'ret', 1, 'acc');
    box.innerHTML = `<div class="pair"><div class="ph" ${a ? `data-big="${esc(shotSrc(a, 'full'))}" style="background-image:url(${shotSrc(a)})"` : ''}>${a ? '' : esc(t('no_photo'))}</div>
      <div class="ph" ${closed ? (b ? `data-big="${esc(shotSrc(b, 'full'))}"` : '') : 'id="r_accshoot"'} style="${b ? `background-image:url(${shotSrc(b)})` : ''}">${b ? `${pend ? '<span class="pend" style="position:absolute;top:4px;left:6px">⏳</span>' : ''}${closed ? '' : `<span class="zoom" data-big="${esc(shotSrc(b, 'full'))}">🔍</span>`}` : closed ? esc(t('no_photo')) : `📷 ${esc(t('shoot'))}`}</div></div>
      ${closed ? '' : `<div class="meta" style="margin-top:8px">${esc(t('acc_check_hint'))}</div>`}`;
  }
  renderAccPh();
  document.getElementById('r_accph')?.addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    const big = el.closest('[data-big]') as HTMLElement | null;
    if (big) return showBig(big.dataset.big!);
    if (!closed && el.closest('#r_accshoot')) openCamera(async (f) => { await takePhoto(f, id, 'ret', 1, 'acc', shots, p.branch); renderAccPh(); });
  });
  if (!closed) $('#r_sigclr').onclick = () => sig.clear();

  const has = (z: number) => !!shots[key('ret', z, 'main')];
  const nextMissing = () => { for (let z = 1; z <= ZONE_COUNT; z++) if (!has(z)) return z; return 0; };
  const aiZone = (z: number) => ai?.zones?.find((x: any) => x.zone === z);

  function renderRows() {
    const nx = closed ? 0 : nextMissing();
    const n = Array.from({ length: ZONE_COUNT }, (_, i) => i + 1).filter(has).length;
    $('#r_prog').textContent = t('progress_ret', { n });
    ($('#r_bar') as HTMLElement).style.width = `${(n / ZONE_COUNT) * 100}%`;
    $('#r_aisum').innerHTML = ai?.summary ? `<div class="infobox">🤖 ${esc(ai.summary)}</div>` : '';
    $('#r_rows').innerHTML = Array.from({ length: ZONE_COUNT }, (_, i) => i + 1).map((z) => {
      const a = shots[key('out', z, 'main')], b = shots[key('ret', z, 'main')];
      const ac = shots[key('out', z, 'close')], bc = shots[key('ret', z, 'close')];
      const az = aiZone(z);
      const dmg = z in dmgRet;
      const pend = isPending(id, 'ret', z, 'main');
      return `<div class="rrow ${b ? 'done' : ''} ${z === nx ? 'next' : ''}" id="rz${z}">
        <div class="head"><span>${z}. ${esc(zname(z))}</span>${closed ? '' : `<button class="dmgbtn ${dmg ? 'on' : ''}" data-dmg="${z}" aria-label="${esc(t('damage'))}">⚠</button>`}</div>
        <div class="pair">
          <div class="ph" ${a ? `data-big="${esc(shotSrc(a, 'full'))}" style="background-image:url(${shotSrc(a)})"` : ''}>${a ? '' : esc(t('no_photo'))}</div>
          <div class="ph" ${closed ? (b ? `data-big="${esc(shotSrc(b, 'full'))}"` : '') : `data-shoot="${z}"`} style="${b ? `background-image:url(${shotSrc(b)})` : ''}">${b ? `${pend ? '<span class="pend" style="position:absolute;top:4px;left:6px">⏳</span>' : ''}${closed ? '' : `<span class="zoom" data-big="${esc(shotSrc(b, 'full'))}" aria-label="${esc(t('view'))}">🔍</span>`}` : `📷 ${esc(t('shoot'))}`}</div>
        </div>
        ${z in dmgOut ? `<div class="note">⚠ ${esc(t('at_handover'))}: ${esc(dmgOut[z] || t('damage'))}${ac ? ` · <a href="#" data-big="${esc(shotSrc(ac, 'full'))}">${esc(t('closeup'))}</a>` : ''}</div>` : ''}
        ${dmg && !openDmg.has(z) ? `<div class="note" style="color:var(--red)">⚠ ${esc(t('at_return'))}: ${esc(dmgRet[z] || t('damage'))}${bc ? ` · <a href="#" data-big="${esc(shotSrc(bc, 'full'))}">${esc(t('closeup'))}</a>` : ''}</div>` : ''}
        ${az ? `<div class="ai ${az.new_damage ? 'bad' : 'ok'}">🤖 ${esc(az.text)}</div>` : ''}
      </div>
      ${!closed && dmg && openDmg.has(z) ? `<div class="dmg">
        <input data-note="${z}" value="${esc(dmgRet[z])}" placeholder="${esc(t('damage_ph'))}">
        <div class="row" style="margin-top:6px;align-items:center">
          <button class="btn ghost small" data-close="${z}">📷 ${esc(t('closeup'))}</button>
          ${bc ? `<span class="thumb" data-big="${esc(shotSrc(bc, 'full'))}" style="background-image:url(${shotSrc(bc)});flex:none"></span>` : ''}
          <button class="btn ghost small" data-dmgoff="${z}" style="flex:none;width:auto">✕ ${esc(t('remove_mark'))}</button>
        </div></div>` : ''}`;
    }).join('');
  }
  renderRows();

  $('#r_rows').addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    const big = el.closest('[data-big]') as HTMLElement | null;
    if (big) { e.preventDefault(); return showBig(big.dataset.big!); }
    const dmgBtn = el.closest('[data-dmg]') as HTMLElement | null;
    if (dmgBtn) {
      const z = Number(dmgBtn.dataset.dmg);
      if (!(z in dmgRet)) { dmgRet[z] = ''; openDmg.add(z); } else if (openDmg.has(z)) openDmg.delete(z); else openDmg.add(z);
      renderRows();
      if (openDmg.has(z)) ($(`[data-note="${z}"]`) as HTMLInputElement)?.focus();
      return;
    }
    const off = el.closest('[data-dmgoff]') as HTMLElement | null;
    if (off) { const z = Number(off.dataset.dmgoff); delete dmgRet[z]; openDmg.delete(z); delete shots[key('ret', z, 'close')]; renderRows(); return; }
    const close = el.closest('[data-close]') as HTMLElement | null;
    if (close) { const z = Number(close.dataset.close); return openCamera(async (f) => { await takePhoto(f, id, 'ret', z, 'close', shots, p.branch); renderRows(); }); }
    const sh = el.closest('[data-shoot]') as HTMLElement | null;
    if (sh) {
      const z = Number(sh.dataset.shoot);
      openCamera(async (f) => {
        await takePhoto(f, id, 'ret', z, 'main', shots, p.branch);
        renderRows();
        const nx = nextMissing();
        if (nx) setTimeout(() => document.getElementById(`rz${nx}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
        else toast(t('all_24_ret_done'));
      });
    }
  });
  $('#r_rows').addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.note) dmgRet[Number(el.dataset.note)] = el.value;
  });
  const off = onQueue((ev) => { if (ev.type === 'change' && !(document.activeElement as HTMLElement)?.dataset?.note) { renderRows(); renderAccPh(); } });
  cleanup = () => off();

  const saved = () => p.status === 'review';
  const checked = () => saved() && !!p.checked_at;
  function renderAnalysis() {
    if (closed) return;
    const st = (n: number, label: string, ok: boolean, now: boolean) => `<span class="step ${ok ? 'ok' : now ? 'now' : ''}"><b>${ok ? '✓' : n}</b>${esc(label)}</span>`;
    $('#r_steps').innerHTML = st(1, t('step_save'), saved(), !saved()) + st(2, t('step_analysis'), checked(), saved() && !checked()) + st(3, t('step_send'), false, checked());
    const box = $('#r_an');
    if (!saved()) box.innerHTML = `<p class="meta" style="margin:0">${esc(t('an_need_save'))}</p>`;
    else box.innerHTML = `
      ${checked() ? `<div class="andone">✓ ${esc(p.check_kind === 'ai' ? t('an_done_ai') : t('an_done'))} · ${esc(p.checked_name || S.me!.name)} · ${esc(fmtTs(p.checked_at))}</div>` : `<p class="meta" style="margin:0 0 10px">${esc(t('an_choose'))}</p>`}
      ${checked() ? '' : `<button class="btn lime" id="r_manual">✓ ${esc(t('an_manual'))}</button>`}
      <button class="btn ghost small" id="r_ai">🤖 ${esc(ai ? t('an_ai_again') : t('an_ai'))}</button>`;
    const fin = document.getElementById('r_finish');
    if (fin) fin.classList.toggle('locked', !checked());
    if (!saved()) return;
    $('#r_ai').onclick = async () => {
      if (!S.ai) return toast(t('ai_not_configured'), 5000);
      if (pending(id).some((j) => j.type === 'photo')) return toast(t('ai_wait_upload'), 5000);
      const b = $('#r_ai') as HTMLButtonElement;
      b.disabled = true; b.textContent = `🤖 ${t('ai_running')}`;
      try {
        ai = await post(`/api/protocols/${id}/ai`, { lang: lang() });
        const bad = ai.zones.filter((z: any) => z.new_damage).length;
        toast(bad ? t('ai_found', { n: bad }) : t('ai_none'), 6000);
        renderRows(); renderAnalysis();
      } catch (e) { toast(`${t('ai_failed')}: ${errText(e)}`, 6000); b.disabled = false; b.textContent = `🤖 ${t('an_ai')}`; }
    };
    const mb = document.getElementById('r_manual');
    if (mb) mb.onclick = async () => {
      if (!confirm(t('an_confirm_manual'))) return;
      try {
        const r = await post(`/api/protocols/${id}/analysis`);
        p.checked_at = r.checked_at; p.check_kind = r.check_kind; p.checked_name = S.me!.name;
        renderAnalysis(); toast(t('an_done'));
      } catch (e) { toast(errText(e), 5000); }
    };
  }

  if (closed) return;
  const save = async (finish: boolean) => {
    const n = Array.from({ length: ZONE_COUNT }, (_, i) => i + 1).filter(has).length;
    if (n < ZONE_COUNT) {
      toast(t('need_all_photos', { n: ZONE_COUNT - n }), 5000);
      document.getElementById(`rz${nextMissing()}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const fuel = $<HTMLSelectElement>('#r_fuel').value;
    if (!fuel) { toast(t('need_fuel')); $('#r_fuel').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('#r_fuel').focus(); return; }
    const body = {
      fuel, km: $<HTMLInputElement>('#r_km').value.trim(), sig: sig.data(),
      damages: Object.entries(dmgRet).map(([zone, note]) => ({ zone: Number(zone), note })), finish,
      plate: p.plate, contract: p.contract, branch: p.branch,
      accRet: p.acc_ret ?? p.accessories ?? [],
    };
    if (finish && !checked()) { toast(saved() ? t('finish_locked') : t('an_need_save'), 5000); document.getElementById('r_an')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    // after «Сохранить» stay here and open the analysis step as soon as the server has the return
    const back = !finish && navigator.onLine ? new Promise<boolean>((res) => {
      const offQ = onQueue((ev) => {
        if ((ev.type === 'done' || ev.type === 'failed') && ev.job.type === 'save' && ev.job.protocolId === id) { offQ(); res(ev.type === 'done'); }
      });
      setTimeout(() => { offQ(); res(false); }, 20000);
    }) : null;
    await enqueue({ type: 'save', protocolId: id, method: 'PUT', url: `/api/protocols/${id}/return`, body, what: 'return' });
    if (back) {
      toast(t('saving'));
      if (await back) { if (location.hash === `#/return/${id}`) { toast(t('saved_now_analyse'), 5000); route(); return; } }
    }
    S.tab = finish ? 'closed' : 'review';
    toast(navigator.onLine ? t('saved_local') : t('saving_offline'));
    go('#/home');
  };
  $('#r_save').onclick = () => save(false);
  $('#r_finish').onclick = () => save(true);
  renderAnalysis();
}

// ---------------------------------------------------------------- management (manager only)
async function screenAdmin(tab: string) {
  if (S.me?.role !== 'manager') return go('#/home');
  const tabs = ['workers', 'contracts', 'backup', 'health'];
  app.innerHTML = `${header(tab === 'workers' ? 'workers' : 'admin')}<main>
    <div class="eyebrow">${esc(t('management'))}</div>
    <h1>${esc(t(`adm_${tab}`))}</h1>
    <div class="chips">${tabs.map((k) => `<button class="${k === tab ? 'on' : ''}" data-go="#/admin/${k}">${esc(t(`adm_${k}`))}</button>`).join('')}</div>
    <div id="adm"></div></main>`;
  bindHeader(() => screenAdmin(tab));
  const box = $('#adm');
  try {
    if (tab === 'workers') await admWorkers(box);
    else if (tab === 'contracts') await admContracts(box);
    else if (tab === 'backup') admBackup(box);
    else await admHealth(box);
  } catch (e) { box.innerHTML = `<p class="err">${esc(errText(e))}</p>`; }
}

async function admWorkers(box: HTMLElement) {
  const { users } = await get('/api/users');
  box.innerHTML = `
    ${users.map((u: any) => `<div class="item"><div class="body">
      <div class="title">${esc(u.name)} <span class="note">@${esc(u.username)} · ${esc(t(`role_${u.role}`))}</span></div>
      ${u.role === 'worker' ? `<div class="seg wbr" data-ubr="${u.id}">${[['CZ', '🇨🇿 Česko'], ['PL', '🇵🇱 Polska'], ['', t('branch_both')]].map(([v, l]) => `<button data-v="${v}" class="${(u.branch || '') === v ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>` : ''}
      <div class="row">
        <button class="btn ghost small" data-pw="${u.id}" data-name="${esc(u.name)}">🔑 ${esc(t('reset_pw'))}</button>
        ${u.id !== S.me!.id ? `<button class="btn ghost small" data-rm="${u.id}" data-name="${esc(u.name)}" style="color:var(--red);border-color:var(--red)">✕ ${esc(t('remove'))}</button>` : ''}
      </div></div></div>`).join('')}
    <div class="card"><h3 style="margin-top:0">+ ${esc(t('add_worker'))}</h3>
      <label>${esc(t('worker_name'))}</label><input id="u_name">
      <label>${esc(t('username'))}</label><input id="u_user" autocapitalize="none" autocomplete="off">
      <label>${esc(t('password'))}</label><input id="u_pw" autocomplete="off">
      <label>${esc(t('role'))}</label><select class="big" id="u_role"><option value="worker">${esc(t('role_worker'))}</option><option value="manager">${esc(t('role_manager'))}</option></select>
      <label>${esc(t('branch'))}</label><select class="big" id="u_branch"><option value="${S.branch}">${S.branch === 'PL' ? '🇵🇱 Polska' : '🇨🇿 Česko'}</option><option value="${S.branch === 'PL' ? 'CZ' : 'PL'}">${S.branch === 'PL' ? '🇨🇿 Česko' : '🇵🇱 Polska'}</option><option value="">${esc(t('branch_both'))}</option></select>
      <div class="err" id="u_err"></div>
      <button class="btn green" id="u_add">${esc(t('add'))}</button></div>`;
  $('#u_add').onclick = async () => {
    try {
      await post('/api/users', { name: $<HTMLInputElement>('#u_name').value, username: $<HTMLInputElement>('#u_user').value, password: $<HTMLInputElement>('#u_pw').value, role: $<HTMLSelectElement>('#u_role').value, branch: $<HTMLSelectElement>('#u_branch').value || null });
      toast(t('done')); admWorkers(box);
    } catch (e) { $('#u_err').textContent = e instanceof HttpError && e.status === 400 ? t('user_invalid') : errText(e); }
  };
  box.querySelectorAll<HTMLElement>('[data-ubr]').forEach((g) => g.querySelectorAll<HTMLElement>('button').forEach((b) => (b.onclick = async () => {
    try { await put(`/api/users/${g.dataset.ubr}/branch`, { branch: b.dataset.v || null }); g.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); toast(t('done')); } catch (e) { toast(errText(e)); }
  })));
  box.querySelectorAll<HTMLElement>('[data-pw]').forEach((b) => (b.onclick = async () => {
    const pw = prompt(t('new_pw_for', { name: b.dataset.name! }));
    if (pw == null) return;
    if (pw.length < 6) return toast(t('pw_short'));
    try { await put(`/api/users/${b.dataset.pw}/password`, { password: pw }); toast(t('done')); } catch (e) { toast(errText(e)); }
  }));
  box.querySelectorAll<HTMLElement>('[data-rm]').forEach((b) => (b.onclick = async () => {
    if (!confirm(t('confirm_remove', { name: b.dataset.name! }))) return;
    try { await del(`/api/users/${b.dataset.rm}`); admWorkers(box); } catch (e) { toast(errText(e)); }
  }));
}

async function admContracts(box: HTMLElement) {
  let offset = 0;
  box.innerHTML = `<input id="c_q" type="search" placeholder="${esc(t('search_ph'))}" autocapitalize="characters"><div id="c_list" style="margin-top:8px"></div>
    <button class="btn ghost small more" id="c_more" hidden>${esc(t('show_more'))}</button>`;
  const load = async (append: boolean) => {
    if (!append) offset = 0;
    const qv = ($('#c_q') as HTMLInputElement).value.trim();
    const r = await get(`/api/protocols?branch=${S.branch}&offset=${offset}&limit=30${qv ? `&q=${encodeURIComponent(qv)}` : ''}`);
    const html = r.items.map((i: any) => `<div class="item"><div class="body">
      <div class="st ${i.status}">${esc(STATUS_LABEL(i.status))}</div>
      <div class="title"><span class="nw">${esc(i.plate || '—')}</span> · <span class="nw">${esc(i.contract || '—')}</span></div>
      <div class="note">${fmtDate(i.date_out)} → ${fmtDate(i.date_back)} · ${esc(t('photos_n', { n: i.photos_out }))} · ${esc(i.updated_name || '')}</div>
      <div class="row">
        <a class="btn ghost small" style="text-align:center;line-height:40px;text-decoration:none" href="${pdfUrl(i, i.status === 'closed' || i.status === 'review' ? 'ret' : 'out')}" target="_blank" rel="noopener">PDF</a>
        <button class="btn ghost small" data-open="${i.id}" data-st="${i.status}">${esc(t('open'))}</button>
        <button class="btn ghost small" data-delp="${i.id}" data-name="${esc(i.plate || i.contract)}" style="color:var(--red);border-color:var(--red)">✕</button>
      </div></div></div>`).join('');
    const list = $('#c_list');
    if (append) list.insertAdjacentHTML('beforeend', html); else list.innerHTML = html || `<p class="note">${esc(t('empty'))}</p>`;
    offset += r.items.length;
    $('#c_more').hidden = !r.more;
  };
  let timer = 0;
  $('#c_q').oninput = () => { clearTimeout(timer); timer = window.setTimeout(() => load(false), 250); };
  $('#c_more').onclick = () => load(true);
  box.addEventListener('click', async (e) => {
    const el = e.target as HTMLElement;
    const o = el.closest('[data-open]') as HTMLElement | null;
    if (o) return go(o.dataset.st === 'saved' ? `#/handover/${o.dataset.open}` : `#/return/${o.dataset.open}`);
    const d = el.closest('[data-delp]') as HTMLElement | null;
    if (d && confirm(t('confirm_delete_protocol', { name: d.dataset.name! }))) {
      try { await del(`/api/protocols/${d.dataset.delp}`); load(false); } catch (er) { toast(errText(er)); }
    }
  });
  await load(false);
}

function admBackup(box: HTMLElement) {
  box.innerHTML = `<div class="card"><h3 style="margin-top:0">${esc(t('backup_title'))}</h3>
      <p class="note">${esc(t('backup_hint'))}</p>
      <a class="btn green" href="/api/admin/backup" style="text-align:center;line-height:56px;text-decoration:none">⬇ ${esc(t('backup_download'))}</a></div>
    <div class="card"><h3 style="margin-top:0">${esc(t('restore_title'))}</h3>
      <div class="warnbox">${esc(t('restore_warn'))}</div>
      <input type="file" id="b_file" accept=".zip,application/zip">
      <button class="btn red" id="b_restore">${esc(t('restore_btn'))}</button>
      <div id="b_res" class="note"></div></div>`;
  $('#b_restore').onclick = async () => {
    const f = ($('#b_file') as HTMLInputElement).files?.[0];
    if (!f) return toast(t('choose_file'));
    if (!confirm(t('restore_confirm'))) return;
    const fd = new FormData(); fd.append('file', f);
    $('#b_res').textContent = t('restoring');
    try {
      const r = await post('/api/admin/restore', fd);
      $('#b_res').textContent = t('restore_done', { n: r.protocols });
      S.me = null; setTimeout(() => go('#/login'), 1500);
    } catch (e) { $('#b_res').textContent = errText(e); }
  };
}

async function admHealth(box: HTMLElement) {
  const h = await get('/api/admin/health');
  const okc = (ok: boolean) => `<span class="${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✕'}</span>`;
  box.innerHTML = `<div class="card"><table class="kv">
    <tr><td>${esc(t('h_server'))}</td><td>${okc(true)} ${esc(h.server.version)} · ${Math.round(h.server.uptime / 60)} min</td></tr>
    <tr><td>${esc(t('h_db'))}</td><td>${okc(h.db.ok)} ${h.db.ok ? `${h.db.ms} ms` : esc(h.db.error)}</td></tr>
    <tr><td>${esc(t('h_storage'))}</td><td>${okc(h.storage.ok)} ${esc(h.storageType)} ${h.storage.ok ? `${h.storage.ms} ms` : esc(h.storage.error)}</td></tr>
    <tr><td>${esc(t('h_mail'))}</td><td>${okc(h.mail.ok)} ${esc(h.mail.provider)}</td></tr>
    <tr><td>AI</td><td>${okc(h.ai.ok)} ${h.ai.ok ? '' : esc(t('ai_not_configured'))}</td></tr>
    <tr><td>${esc(t('h_backup'))}</td><td>${h.lastBackup ? esc(fmtTs(h.lastBackup)) : `<span class="bad">${esc(t('never'))}</span>`}</td></tr>
    <tr><td>${esc(t('h_queue'))}</td><td>${pending().length}</td></tr>
  </table></div>
  <button class="btn ghost small" id="h_re">↻ ${esc(t('refresh'))}</button>`;
  $('#h_re').onclick = () => admHealth(box);
}

// ---------------------------------------------------------------- start
document.documentElement.lang = lang();
void route();
kick();

function fuelSelect(id: string, val: string | null | undefined, disabled = false): string {
  return `<select class="big" id="${id}" ${disabled ? 'disabled' : ''}><option value="">${esc(t('fuel_pick'))}</option>${FUEL_LEVELS.map((f) => `<option value="${f}" ${val === f ? 'selected' : ''}>${f}</option>`).join('')}</select>`;
}
