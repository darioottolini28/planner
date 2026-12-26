/* Planner — app.js
   Dati: localStorage sul dispositivo + file nascosto su Google Drive (appDataFolder) per sincronizzare.
   Calendario: Google Calendar API con accesso OAuth (flusso con redirect, funziona anche come app nella Home di iPhone/iPad). */
{
'use strict';

/* ---------- utilità ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-5);
const pad = n => String(n).padStart(2, '0');
const key = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const parse = k => { const [y,m,d] = k.split('-').map(Number); return new Date(y, m-1, d); };
const addDays = (k, n) => { const d = parse(k); d.setDate(d.getDate()+n); return key(d); };
const monday = k => { const d = parse(k); d.setDate(d.getDate() - (d.getDay()+6)%7); return key(d); };
const diff = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
const mdiff = (a, b) => { const A = parse(a), B = parse(b); return (B.getFullYear()-A.getFullYear())*12 + B.getMonth()-A.getMonth(); };
const sameDom = (s, t) => { const S = parse(s), T = parse(t); return T.getDate() === Math.min(S.getDate(), new Date(T.getFullYear(), T.getMonth()+1, 0).getDate()); };
const today = () => key(new Date());
const fmt = (k, o) => parse(k).toLocaleDateString('it-IT', o);
const hhmm = d => pad(d.getHours()) + ':' + pad(d.getMinutes());
const COLORS = ['#ff7a59','#ffc145','#5cc8ff','#4fd1a5','#b79cff','#ff8fb8','#a3e05c'];
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Rome';
const okColor = c => /^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#5cc8ff';
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};

/* ---------- stato e dati ---------- */
const LS = 'planner-v2', LSG = 'planner-google';
const DEV = ls.get('planner-dev') || (() => { const d = uid(); ls.set('planner-dev', d); return d; })();
const S = {
  items: new Map(), day: today(), open: new Set(), menu: false,
  g: ls.get(LSG, {}), cals: null,
  ev: { wk: null, list: [], state: 'off' },
  sync: { state: '', at: 0 }
};
// ID client OAuth del progetto Google «planner» (non è un segreto: identifica solo l'app)
const DEFAULT_CLIENT_ID = '246691034620-e7caqu10qu1t2e1utc79c5c3trkod9nh.apps.googleusercontent.com';
if (!S.g.clientId) S.g.clientId = DEFAULT_CLIENT_ID;
ls.get(LS, []).forEach(i => S.items.set(i.id, i));
const saveLocal = () => ls.set(LS, [...S.items.values()]);
const saveG = () => ls.set(LSG, S.g);

function put(it, noRender) {
  it.upd = Date.now();
  S.items.set(it.id, it);
  saveLocal(); schedSync();
  if (it.kind === 'task' && it.gsync) schedGcal();
  if (!noRender) render();
}
function del(id) {
  const o = S.items.get(id);
  const t = { id, kind: 'x', upd: Date.now() };
  if (o && o.gevent) { t.gevent = o.gevent; t.gsync = true; t.gsyncBy = DEV; }
  S.items.set(id, t); saveLocal(); schedSync();
  if (t.gsync) schedGcal();
}
const all = k => [...S.items.values()].filter(i => i.kind === k);
const byOrder = (a, b) => (a.order||0) - (b.order||0);
const macros = () => all('macro').sort(byOrder);
const bigs = () => all('big').sort(byOrder);
const kids = pid => all('sub').filter(s => s.parent === pid).sort(byOrder);
const subsOf = mid => all('sub').filter(s => s.macro === mid);
const tasksOf = (mid, sid) => all('task').filter(t => t.tagMacro === mid && (sid === undefined || (t.tagSub || null) === sid));
const markG = t => { if (t.gcal || t.gevent) { t.gsync = true; t.gsyncBy = DEV; } return t; };

/* ---------- ripetizioni ---------- */
const isRep = t => t.repeat && t.repeat.type && t.repeat.type !== 'none';
function dayOcc(t, d) {
  if (!t.date || d < t.date || t.skip?.[d]) return false;
  if (!isRep(t) && t.endDate && t.endDate > t.date) return d <= t.endDate;
  const r = t.repeat || { type: 'none' }, dd = diff(t.date, d), n = Math.max(1, +r.every || 1);
  let idx = -1;
  switch (r.type) {
    case 'daily': idx = dd; break;
    case 'weekly': if (dd % 7 === 0) idx = dd / 7; break;
    case 'monthly': if (sameDom(t.date, d)) idx = mdiff(t.date, d); break;
    case 'custom':
      if (r.unit === 'weeks') { if (dd % (7*n) === 0) idx = dd / (7*n); }
      else if (r.unit === 'months') { if (sameDom(t.date, d) && mdiff(t.date, d) % n === 0) idx = mdiff(t.date, d) / n; }
      else if (dd % n === 0) idx = dd / n;
      break;
    default: return dd === 0;
  }
  if (idx < 0) return false;
  if (r.end === 'count' && idx >= Math.max(1, +r.count || 1)) return false;
  if (r.end === 'until' && r.until && d > r.until) return false;
  return true;
}
const occurs = dayOcc;
const isMulti = t => !isRep(t) && !!t.endDate && t.endDate > t.date;
const occKey = (t, d) => isMulti(t) ? t.date : d;
const fmtIT = k => { const d = parse(k); return `${d.toLocaleDateString('it-IT', { weekday: 'short' })} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`; };
function timeLabel(t, d) {
  if (!t.time || (d && d !== t.date)) return '';
  return t.endTime && !isMulti(t) && t.endTime > t.time ? `${t.time}–${t.endTime}` : t.time;
}
function spanLabel(t) {
  if (!isMulti(t)) return '';
  const a = parse(t.date), b = parse(t.endDate);
  const f = (d, m) => d.toLocaleDateString('it-IT', m ? { day: 'numeric', month: 'short' } : { day: 'numeric' });
  return (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear() ? f(a) : f(a, 1)) + '–' + f(b, 1);
}
function occList(t) {
  if (!isRep(t)) return t.date ? [t.date] : [];
  const r = t.repeat, finite = r.end === 'count' || (r.end === 'until' && r.until);
  const out = [];
  let from = t.date, to = finite ? (r.end === 'until' ? r.until : addDays(t.date, 4000)) : addDays(today(), 13);
  if (!finite) { const f = addDays(today(), -6); if (f > from) from = f; }
  for (let d = from, i = 0; d <= to && i < 4100; d = addDays(d, 1), i++) {
    if (dayOcc(t, d)) { out.push(d); if (out.length >= (finite ? 400 : 40)) break; }
  }
  return out;
}
function repLabel(t) {
  const r = t.repeat || {}; const n = +r.every || 1;
  const u = { days: ['giorno','giorni'], weeks: ['settimana','settimane'], months: ['mese','mesi'] }[r.unit || 'days'];
  let s = { daily: 'Ogni giorno', weekly: 'Ogni settimana', monthly: 'Ogni mese', custom: n === 1 ? 'Ogni ' + u[0] : `Ogni ${n} ${u[1]}` }[r.type] || 'Una volta';
  if (isRep(t) && r.end === 'count') s += ` · ${r.count} volte`;
  if (isRep(t) && r.end === 'until' && r.until) s += ` · fino al ${fmt(r.until, { day: 'numeric', month: 'short' })}`;
  return s;
}
function tagLabel(t) {
  const m = t.tagMacro && S.items.get(t.tagMacro), s = t.tagSub && S.items.get(t.tagSub);
  return m && m.kind === 'macro' ? { c: okColor(m.color), txt: m.title + (s && s.kind === 'sub' ? ' › ' + s.title : '') } : null;
}

/* ---------- render ---------- */
const app = $('#app');
const BURGER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
const ARROW = '<svg class="to" viewBox="0 0 30 20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10h22M18 3l7 7-7 7"/></svg>';

function render() {
  const a = document.activeElement, k = a && a.dataset && a.dataset.k;
  let s0 = null, s1 = null; try { s0 = a.selectionStart; s1 = a.selectionEnd; } catch {}
  const h = location.hash.slice(1);
  const m = h.startsWith('goal-') && S.items.get(h.slice(5));
  app.innerHTML = m && m.kind === 'macro' ? goalView(m) : homeView();
  const fk = S.focusK || k; S.focusK = null;
  if (fk) {
    const e = app.querySelector(`[data-k="${fk}"]`);
    if (e) { e.focus({ preventScroll: true }); try { if (fk === k && s0 != null) e.setSelectionRange(s0, s1); else if (S.sel) e.select(); } catch {} }
  }
  S.sel = false;
  sizeBigs();
}
function sizeBigs() { app.querySelectorAll('.big input').forEach(i => i.style.setProperty('--w', Math.max(9, i.value.length + 1) + 'ch')); }

function gStatus() {
  if (!S.g.clientId) return { c: '', t: 'Collega Google' };
  if (!gOk()) return { c: 'warn', t: S.g.was ? 'Riconnetti Google' : 'Collega Google' };
  if (S.sync.state === 'busy') return { c: 'ok', t: 'Sincronizzo…' };
  if (S.sync.state === 'err') return { c: 'warn', t: 'Sincronizzazione non riuscita' };
  return { c: 'ok', t: S.sync.at ? 'Sincronizzato ' + hhmm(new Date(S.sync.at)) : 'Google collegato' };
}
function statusBtn() { const s = gStatus(); return `<button class="gstat ${s.c}" id="gstat" data-act="gbtn"><i></i>${esc(s.t)}</button>`; }
function renderStatus() { const b = $('#gstat'); if (b) b.outerHTML = statusBtn(); }

function homeView() {
  const d = S.day, t0 = today();
  const dd = diff(t0, d);
  const rel = dd === 0 ? 'Oggi' : dd === 1 ? 'Domani' : dd === -1 ? 'Ieri' : dd > 0 ? `Fra ${dd} giorni` : `${-dd} giorni fa`;
  const ts = all('task');
  const dn = t => !!t.done?.[occKey(t, d)], tl = t => timeLabel(t, d);
  const dayT = ts.filter(t => occurs(t, d)).sort((a, b) =>
    dn(a) - dn(b) || (tl(a) ? 0 : 1) - (tl(b) ? 0 : 1) || tl(a).localeCompare(tl(b)) || (a.created||0) - (b.created||0));
  const late = d === t0 ? ts.filter(t => !isRep(t) && (t.endDate && t.endDate > t.date ? t.endDate : t.date) < t0 && !t.done?.[t.date]) : [];
  const bs = bigs();
  return `<header class="band"><div class="wrap">
    <div class="top"><h1>Planner</h1><div class="tools">${statusBtn()}<button class="burger" data-act="settings" aria-label="Impostazioni">${BURGER}</button></div></div>
    <div class="chain scroll">${bs.map((b, i) => `${i ? ARROW : ''}<div class="big" data-bid="${b.id}"><input data-k="b-${b.id}" data-f="big" value="${esc(b.title)}" placeholder="Traguardo" aria-label="Traguardo"><button class="x" data-act="delbig" aria-label="Elimina traguardo">×</button></div>`).join('')}<button class="addbig" data-act="addbig">+ Traguardo</button></div>
    <div class="lab">Progress</div>
    <div class="boxes">${macros().map(boxHTML).join('')}<button class="box add" data-act="newmacro">+ Nuovo obiettivo</button></div>
  </div></header>
  <main class="wrap home">
    <section class="day" aria-label="Giornata">
      ${!S.items.size ? `<div class="start"><p><b>Il Planner è vuoto.</b> Scrivi in alto i tuoi traguardi, crea gli obiettivi in «Progress» e aggiungi qui le attività della giornata.</p><button class="ghost" data-act="sample">Carica un esempio</button></div>` : ''}
      <div class="datebar"><button class="nav" data-act="prev" aria-label="Giorno precedente">‹</button>
        <button class="dlabel" data-act="cal" aria-label="Apri il calendario"><b>${esc(fmt(d, { weekday: 'long', day: 'numeric', month: 'long' }))}</b><small>${esc(rel)} · cambia data</small></button>
        <button class="nav" data-act="next" aria-label="Giorno successivo">›</button>${d !== t0 ? '<button class="pill" data-act="today">Oggi</button>' : ''}</div>
      ${late.length ? `<div class="late"><h3>Rimasti indietro</h3><ul>${late.map(t => `<li data-id="${t.id}"><span>${esc(t.title)} <span class="note">${esc(fmt(t.date, { day: 'numeric', month: 'short' }))}</span></span><button class="ghost" data-act="carry">Sposta a oggi</button></li>`).join('')}</ul></div>` : ''}
      <div class="dayh"><h2>To-do di oggi</h2><small>${dayT.filter(dn).length}/${dayT.length}</small></div>
      <ul id="daylist">${dayT.map(t => taskRow(t, occKey(t, d), d)).join('') || '<li class="empty">Niente in programma per questo giorno.</li>'}</ul>
      <input class="in quick" data-k="q-day" data-f="quick" placeholder="Aggiungi attività e premi Invio" aria-label="Nuova attività" enterkeyhint="done">
      ${noDateHTML(d)}
    </section>
    <section class="week" id="week" aria-label="Settimana">${weekInner()}</section>
  </main>`;
}
function boxHTML(m) {
  const s = subsOf(m.id), open = s.filter(x => !x.done).length;
  const td = tasksOf(m.id).filter(t => occurs(t, today()) && !t.done?.[today()]).length;
  return `<button class="box" data-act="goto" data-id="${m.id}" style="--c:${okColor(m.color)}"><b>${esc(m.title)}</b><span>${s.length ? `${open} da fare su ${s.length}` : 'To-do list vuota'}${td ? ` · ${td} oggi` : ''}</span></button>`;
}
function taskRow(t, o, day) {
  const done = !!t.done?.[o], list = t.list || [], ld = (t.ldone?.[o] || []).filter(x => list.some(l => l.id === x)), open = S.open.has(t.id + o), tg = tagLabel(t);
  return `<li class="task${done ? ' done' : ''}" data-id="${t.id}" data-occ="${o}">
   <div class="trow"><button class="chk" data-act="toggle" aria-pressed="${done}" aria-label="Fatto"><i></i></button>
   <button class="tt" data-act="edit">${timeLabel(t, day) ? `<time>${esc(timeLabel(t, day))}</time>` : ''}${esc(t.title)}${isMulti(t) ? ` <span class="span">${esc(spanLabel(t))}</span>` : ''}</button>
   <div class="meta">${isRep(t) ? `<span class="ico" title="${esc(repLabel(t))}" aria-label="${esc(repLabel(t))}">↻</span>` : ''}${t.gcal ? '<span class="ico g" title="Anche su Google Calendar">Google</span>' : ''}
   <button class="cnt" data-act="expand" aria-expanded="${open}" aria-label="Sotto-elenco">${list.length ? ld.length + '/' + list.length : '☰'}</button>
   <button class="tag${tg ? ' on' : ''}" data-act="tag" style="--c:${tg ? tg.c : 'transparent'}">${tg ? esc(tg.txt) : '+ obiettivo'}</button></div></div>
   ${open ? `<ul class="subl">${list.map(x => { const ok = ld.includes(x.id); return `<li class="${ok ? 'ok' : ''}" data-li="${x.id}"><button class="chk s" data-act="litem" aria-pressed="${ok}" aria-label="Fatto"><i></i></button><span>${esc(x.t)}</span><button class="rm" data-act="rmli" aria-label="Togli voce">×</button></li>`; }).join('')}<li><input class="in" data-k="li-${t.id}" data-f="li" placeholder="Aggiungi voce e premi Invio" aria-label="Nuova voce del sotto-elenco" enterkeyhint="done"></li></ul>` : ''}
  </li>`;
}

/* --- senza data: obiettivi settimanali con caselline e cose da fare finché non le fai --- */
const openVisible = (o, d) => (o.createdDay || '') <= d && (!o.doneOn || o.doneOn >= d);
function noDateHTML(d) {
  const wk = monday(d);
  const ws = all('weekly').sort(byOrder);
  const os = all('open').filter(o => openVisible(o, d)).sort((a, b) => (!!a.doneOn) - (!!b.doneOn) || byOrder(a, b));
  const n = S.wkn || 3;
  return `<div class="nod">
    <div class="dayh"><h2>Senza data</h2></div>
    <h3 class="nh">Ogni settimana <span class="note">${esc(fmt(wk, { day: 'numeric', month: 'short' }))} – ${esc(fmt(addDays(wk, 6), { day: 'numeric', month: 'short' }))}</span></h3>
    <ul>${ws.map(w => {
      const c = Math.min(w.done?.[wk] || 0, w.times);
      return `<li class="wk${c >= w.times ? ' full' : ''}" data-wid="${w.id}"><button class="wt" data-act="editnd">${esc(w.title)}</button><span class="nc">${c}/${w.times}</span>
        <div class="bxs">${[...Array(w.times)].map((_, i) => `<button class="bx" data-act="wbox" data-i="${i}" aria-pressed="${i < c}" aria-label="${esc(w.title)}: volta ${i + 1} di ${w.times}"></button>`).join('')}</div></li>`;
    }).join('') || '<li class="empty">Es. 5 sessioni di palestra, 4 di greco.</li>'}</ul>
    <div class="row2 quick"><input class="in" data-k="q-wk" data-f="qwk" placeholder="Aggiungi e premi Invio" aria-label="Nuova attività settimanale" enterkeyhint="done">
      <select class="in wkn" id="q-wkn" aria-label="Volte a settimana">${[...Array(14)].map((_, i) => `<option value="${i + 1}"${i + 1 === n ? ' selected' : ''}>${i + 1} ${i ? 'volte' : 'volta'}</option>`).join('')}</select></div>
    <hr class="sep">
    <h3 class="nh">Finché non le fai</h3>
    <ul>${os.map(o => `<li class="task${o.doneOn ? ' done' : ''}" data-oid="${o.id}"><div class="trow"><button class="chk" data-act="otog" aria-pressed="${!!o.doneOn}" aria-label="Fatto"><i></i></button><button class="tt" data-act="editnd">${esc(o.title)}</button></div></li>`).join('') || '<li class="empty">Le cose da fare prima o poi: restano qui finché non le spunti.</li>'}</ul>
    <input class="in quick" data-k="q-open" data-f="qopen" placeholder="Aggiungi e premi Invio" aria-label="Nuova cosa da fare senza data" enterkeyhint="done">
  </div>`;
}
function editNoDate(it) {
  const wk = it.kind === 'weekly';
  openDlg(`<form class="dl" id="nf"><h3>${wk ? 'Ogni settimana' : 'Senza data'}</h3>
    <label>Titolo<input class="in" id="n-title" required value="${esc(it.title)}"></label>
    ${wk ? `<label>Volte a settimana<select class="in" id="n-times">${[...Array(14)].map((_, i) => `<option value="${i + 1}"${i + 1 === it.times ? ' selected' : ''}>${i + 1}</option>`).join('')}</select></label>` : ''}
    <div class="acts"><button type="button" class="danger" id="n-del">Elimina</button><button type="button" class="ghost" id="n-x">Annulla</button><button class="primary">Salva</button></div></form>`, () => {
    $('#n-x').onclick = () => dlg.close();
    $('#n-del').onclick = () => { dlg.close(); removeWithUndo([it.id], [], 'Eliminata'); };
    $('#nf').onsubmit = e => { e.preventDefault(); const c = structuredClone(it); c.title = $('#n-title').value.trim() || c.title; if (wk) c.times = +$('#n-times').value; put(c, 1); dlg.close(); };
  });
}

/* --- settimana --- */
function weekInner() {
  const wk = monday(S.day), t0 = today();
  const days = [...Array(7)].map((_, i) => addDays(wk, i));
  const tasks = all('task'), pids = new Set(tasks.map(t => t.id));
  const evs = S.ev.wk === wk ? S.ev.list : [];
  let banner = '';
  if (!gOk()) banner = `<div class="banner"><span>${S.g.was ? 'Il collegamento con Google è scaduto.' : 'Collega Google per vedere qui i tuoi eventi di Google Calendar e sincronizzare iPhone e iPad.'}</span><button class="primary" data-act="gbtn">${S.g.was ? 'Riconnetti' : 'Collega Google'}</button></div>`;
  else if (S.ev.state === 'err') banner = `<div class="banner"><span>Non riesco a leggere il calendario.</span><button class="ghost" data-act="wreload">Riprova</button></div>`;
  return `<div class="whead"><h2>Settimana</h2><span>${esc(fmt(wk, { day: 'numeric', month: 'short' }))} – ${esc(fmt(addDays(wk, 6), { day: 'numeric', month: 'short' }))}${S.ev.state === 'loading' ? ' · carico…' : ''}</span>
    <div class="wnav"><button data-act="wprev" aria-label="Settimana precedente">‹</button><button data-act="wnext" aria-label="Settimana successiva">›</button></div></div>
    ${banner}
    <div class="wgrid">${days.map(d => {
      const ds = parse(d), de = parse(addDays(d, 1));
      const ge = evs.filter(e => !(e.pid && pids.has(e.pid)) && e.s < de && e.e > ds);
      const pt = tasks.filter(t => occurs(t, d));
      const timed = [
        ...ge.filter(e => !e.ad).map(e => ({ k: e.s < ds ? '00:00' : hhmm(e.s), h: evHTML(e, e.s < ds ? '' : hhmm(e.s)) })),
        ...pt.filter(t => timeLabel(t, d)).map(t => ({ k: t.time, h: plHTML(t, d) }))
      ].sort((a, b) => a.k.localeCompare(b.k));
      const items = [...ge.filter(e => e.ad).map(e => evHTML(e, '')), ...pt.filter(t => !timeLabel(t, d)).sort((a, b) => isMulti(b) - isMulti(a)).map(t => plHTML(t, d)), ...timed.map(x => x.h)];
      return `<div class="wday${d === t0 ? ' td' : ''}${d === S.day ? ' sel' : ''}"><button class="wd" data-act="pick" data-d="${d}" aria-label="${esc(fmt(d, { weekday: 'long', day: 'numeric', month: 'long' }))}"><span>${esc(fmt(d, { weekday: 'short' }))}</span><b>${ds.getDate()}</b></button>
        <div class="evs">${items.join('') || '<span class="none">—</span>'}</div></div>`;
    }).join('')}</div>`;
}
function evHTML(e, time) {
  const link = /^https:\/\//.test(e.link || '') ? e.link : null;
  const inner = `${time ? `<b>${time}</b>` : ''}${esc(e.title)}`;
  return link ? `<a class="ev${e.ad ? ' ad' : ''}" href="${esc(link)}" target="_blank" rel="noopener" style="--c:${okColor(e.color)}">${inner}</a>` : `<span class="ev${e.ad ? ' ad' : ''}" style="--c:${okColor(e.color)}">${inner}</span>`;
}
function plHTML(t, d) {
  const tg = tagLabel(t);
  const o = occKey(t, d), tm = timeLabel(t, d);
  return `<button class="ev pl${t.gcal ? ' gc' : ''}${t.done?.[o] ? ' done' : ''}" data-act="edit" data-tid="${t.id}" data-occ="${o}" style="--c:${tg ? tg.c : 'var(--acc)'}"><span>${tm ? `<b>${esc(tm)}</b>` : ''}${esc(t.title)}${isMulti(t) && d !== t.date ? ' <em>(continua)</em>' : ''}</span></button>`;
}
function renderWeek() { const w = $('#week'); if (w) w.innerHTML = weekInner(); }

/* --- pagina obiettivo --- */
function goalView(m) {
  const top = kids(m.id), direct = tasksOf(m.id, null), linked = tasksOf(m.id);
  return `<header class="band gband" style="--c:${okColor(m.color)}"><div class="wrap">
    <div class="gtop"><a class="back" href="#">‹ Planner</a><button class="burger" data-act="gmenu" aria-label="Opzioni obiettivo" aria-expanded="${S.menu}">${BURGER}</button></div>
    <input class="gtitle" data-k="gt" data-f="gtitle" data-id="${m.id}" value="${esc(m.title)}" aria-label="Nome dell'obiettivo">
    ${S.menu ? `<div class="menu" id="gmenu"><h4>Colore</h4><div class="sw">${COLORS.map(c => `<button style="--c:${c}" data-act="color" data-c="${c}" aria-pressed="${c === m.color}" aria-label="Colore ${c}"></button>`).join('')}</div><button class="danger" data-act="delmacro">Elimina obiettivo</button></div>` : ''}
  </div></header>
  <main class="wrap gmain" data-mid="${m.id}">
    <div class="bar"><h2>To-do list</h2><button class="ghost" data-act="addtop">+ Aggiungi</button></div>
    ${top.length ? `<ul class="tree">${top.map(nodeHTML).join('')}</ul>` : '<p class="empty">La lista è vuota. Con «Aggiungi» scrivi le voci principali; poi con il + accanto a ogni voce la dividi in sotto-voci o le colleghi attività con data e ripetizione.</p>'}
    ${direct.length ? `<div class="bar"><h2>Attività senza voce</h2></div>${direct.map(actHTML).join('')}` : ''}
    <div class="bar"><h2>Attività collegate</h2><button class="ghost" data-act="newact" data-sid="">+ Attività</button></div>
    ${linked.length ? `<div class="links">${linked.map(t => { const c = Object.values(t.done || {}).filter(Boolean).length, s = t.tagSub && S.items.get(t.tagSub); return `<button class="link" data-act="edit" data-tid="${t.id}">${isRep(t) ? '↻ ' : ''}${esc(t.title)} <em>· ${s && s.kind === 'sub' ? esc(s.title) + ' · ' : ''}${esc(repLabel(t).toLowerCase())} · fatta ${c} ${c === 1 ? 'volta' : 'volte'}</em></button>`; }).join('')}</div>` : '<p class="empty">Le attività del giorno collegate a questo obiettivo compaiono qui.</p>'}
  </main>`;
}
function nodeHTML(n) {
  const ks = kids(n.id), acts = tasksOf(n.macro, n.id);
  const dn = ks.filter(k => k.done).length;
  return `<li data-sid="${n.id}"><div class="nrow${n.done ? ' done' : ''}"><button class="chk" data-act="subdone" aria-pressed="${!!n.done}" aria-label="Fatto"><i></i></button>
   <input class="nt" data-k="n-${n.id}" data-f="sub" value="${esc(n.title)}" aria-label="Voce della to-do list" enterkeyhint="done">
   ${ks.length ? `<span class="nc">${dn}/${ks.length}</span>` : ''}
   <button class="mini" data-act="addin" aria-label="Aggiungi dentro questa voce">+</button><button class="mini" data-act="delsub" aria-label="Elimina voce">×</button></div>
   ${acts.map(actHTML).join('')}
   ${ks.length ? `<ul>${ks.map(nodeHTML).join('')}</ul>` : ''}</li>`;
}
function actHTML(t) {
  const occ = occList(t), t0 = today(), done = occ.filter(d => t.done?.[d]).length;
  const finite = !isRep(t) || t.repeat.end === 'count' || t.repeat.end === 'until';
  return `<div class="act" data-tid="${t.id}"><div class="ahead"><button data-act="edit" data-tid="${t.id}">${isRep(t) ? '↻ ' : ''}${esc(t.title)} <em>${isMulti(t) ? esc(spanLabel(t)) : esc(repLabel(t).toLowerCase())}${timeLabel(t) ? ' · ' + esc(timeLabel(t)) : ''}</em></button><span class="nc">${done}/${occ.length}${finite ? '' : ' (2 sett.)'}</span></div>
    <div class="occ">${occ.map(d => `<button class="oc${d === t0 ? ' td' : ''}" data-act="otoggle" data-tid="${t.id}" data-occ="${d}" aria-pressed="${!!t.done?.[d]}"><i></i>${esc(fmt(d, { weekday: 'short', day: 'numeric', month: 'short' }))}</button>`).join('')}</div></div>`;
}

/* ---------- toast ---------- */
let toastT;
function toast(msg, undo) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button id="undo">Annulla</button>' : ''}`;
  el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => el.hidden = true, 6000);
  if (undo) $('#undo').onclick = () => { undo(); el.hidden = true; render(); };
}
function removeWithUndo(ids, changed, msg) {
  const saved = ids.map(i => S.items.get(i)).filter(x => x && x.kind !== 'x').map(x => structuredClone(x));
  const before = changed.map(x => structuredClone(x));
  ids.forEach(del); render();
  toast(msg, () => { saved.forEach(x => { if (x.kind === 'task' && x.gcal) { x.gsync = true; x.gsyncBy = DEV; } put(x, 1); }); before.forEach(x => put(x, 1)); });
}

/* ---------- dialoghi ---------- */
const dlg = $('#dlg');
function openDlg(html, setup) { dlg.innerHTML = html; if (!dlg.open) dlg.showModal(); setup && setup(); }
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
dlg.addEventListener('close', () => render());

function newMacro(title) { const m = { id: uid(), kind: 'macro', title, color: COLORS[macros().length % COLORS.length], order: Date.now() }; put(m, 1); return m; }
function newSub(mid, parent, title) { const s = { id: uid(), kind: 'sub', macro: mid, parent, title, done: false, order: Date.now() }; put(s, 1); return s; }
function newTask(o) { return Object.assign({ id: uid(), kind: 'task', title: '', date: S.day, time: '', dur: 60, repeat: { type: 'none' }, list: [], done: {}, ldone: {}, created: Date.now() }, o); }

function treeOpts(mid) {
  const out = [];
  const walk = (pid, dep) => kids(pid).forEach(s => { out.push({ s, dep }); walk(s.id, dep + 1); });
  walk(mid, 0); return out;
}

/* scelta obiettivo: prima il macro-obiettivo, poi la voce (anche nuova, anche annidata) */
function pickTag(cur, cb, back) {
  const done = (m, s) => { cb(m, s); if (!back) dlg.close(); };
  const step1 = () => openDlg(`<div class="dl"><h3>Collega a un obiettivo</h3><div class="pick">
     ${macros().map(m => `<button data-m="${m.id}" style="--c:${okColor(m.color)}"><i></i>${esc(m.title)}</button>`).join('') || '<p class="note">Non hai ancora obiettivi: creane uno qui sotto.</p>'}
     ${cur.m ? '<button data-m="">Nessun obiettivo</button>' : ''}</div>
     <div class="row2"><input class="in" id="t-newm" placeholder="Nuovo obiettivo"><button class="ghost" id="t-addm">Crea</button></div>
     <div class="acts"><button class="ghost" id="t-x">${back ? '‹ Indietro' : 'Annulla'}</button></div></div>`, () => {
      dlg.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { const id = b.dataset.m; if (!id) done(null, null); else step2(id); });
      $('#t-x').onclick = () => back ? back() : dlg.close();
      const add = () => { const v = $('#t-newm').value.trim(); if (!v) return; step2(newMacro(v).id); };
      $('#t-addm').onclick = add; $('#t-newm').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    });
  const step2 = mid => {
    const m = S.items.get(mid), tree = treeOpts(mid);
    openDlg(`<div class="dl"><h3>${esc(m.title)}</h3><p class="note" style="margin:0">Scegli la voce della to-do list, se vuoi.</p><div class="pick">
      <button data-s="" style="--c:${okColor(m.color)}"><i></i>Solo l'obiettivo</button>
      ${tree.map(({ s, dep }) => `<button data-s="${s.id}" style="padding-left:${14 + dep * 22}px">${dep ? '↳ ' : ''}${esc(s.title)}</button>`).join('')}</div>
      <h4>Nuova voce</h4>
      <div class="row2"><input class="in" id="t-news" placeholder="Es. Ripassare tutto"><select class="in" id="t-par" aria-label="Dove"><option value="${mid}">In cima alla lista</option>${tree.map(({ s, dep }) => `<option value="${s.id}">${'· '.repeat(dep + 1)}dentro «${esc(s.title)}»</option>`).join('')}</select><button class="ghost" id="t-adds">Crea</button></div>
      <div class="acts"><button class="ghost" id="t-back">‹ Indietro</button></div></div>`, () => {
      dlg.querySelectorAll('[data-s]').forEach(b => b.onclick = () => done(mid, b.dataset.s || null));
      $('#t-back').onclick = step1;
      const add = () => { const v = $('#t-news').value.trim(); if (!v) return; const s = newSub(mid, $('#t-par').value, v); done(mid, s.id); };
      $('#t-adds').onclick = add; $('#t-news').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    });
  };
  if (cur.m && S.items.get(cur.m)?.kind === 'macro' && cur.direct) step2(cur.m); else step1();
}

function macroDlg() {
  openDlg(`<form class="dl" id="mf"><h3>Nuovo obiettivo</h3><label>Nome<input class="in" id="m-title" required placeholder="Es. Esame di CF"></label>
   <div class="acts"><button type="button" class="ghost" id="m-x">Annulla</button><button class="primary">Crea</button></div></form>`, () => {
    $('#m-x').onclick = () => dlg.close();
    $('#mf').onsubmit = e => { e.preventDefault(); const v = $('#m-title').value.trim(); if (v) { newMacro(v); dlg.close(); } };
    setTimeout(() => $('#m-title').focus());
  });
}

/* editor attività */
/* selettori di data (gg/mm/aaaa) e di ora (24 ore), uguali su ogni dispositivo */
function monthHTML(m0, sel) {
  const first = parse(m0), start = monday(m0), t0 = today();
  return `<div class="mhead"><button type="button" class="nav" data-mv="-1" aria-label="Mese precedente">‹</button><b>${esc(first.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' }))}</b><button type="button" class="nav" data-mv="1" aria-label="Mese successivo">›</button></div>
    <div class="mcal">${['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'].map(x => `<span>${x}</span>`).join('')}${[...Array(42)].map((_, i) => { const d = addDays(start, i); return `<button type="button" data-d="${d}" class="${parse(d).getMonth() !== first.getMonth() ? 'o ' : ''}${d === t0 ? 'td ' : ''}${d === sel ? 'sel' : ''}">${parse(d).getDate()}</button>`; }).join('')}</div>`;
}
const dateField = id => `<button type="button" class="in dbtn" id="${id}"></button><div class="icl" id="${id}-cal" hidden></div>`;
function bindDate(id, get, set, onchange) {
  const b = $('#' + id), c = $('#' + id + '-cal'); let m = null;
  const show = () => { b.textContent = fmtIT(get()); };
  const draw = () => { c.innerHTML = monthHTML(m, get()); };
  b.onclick = () => { dlg.querySelectorAll('.icl').forEach(x => { if (x !== c) x.hidden = true; }); if (c.hidden) { m = get().slice(0, 8) + '01'; draw(); c.hidden = false; } else c.hidden = true; };
  c.onclick = e => {
    const x = e.target.closest('button'); if (!x) return;
    if (x.dataset.mv) { const d = parse(m); d.setMonth(d.getMonth() + +x.dataset.mv); m = key(d); draw(); }
    else if (x.dataset.d) { set(x.dataset.d); show(); c.hidden = true; onchange && onchange(); }
  };
  show(); return show;
}
function timeField(id, v) {
  const [h, mi] = (v || '').split(':');
  const mins = [...Array(12)].map((_, i) => pad(i * 5)); if (mi && !mins.includes(mi)) mins.push(mi);
  return `<div class="tsel"><select class="in" id="${id}-h" aria-label="Ora"><option value="">--</option>${[...Array(24)].map((_, i) => `<option${pad(i) === h ? ' selected' : ''}>${pad(i)}</option>`).join('')}</select><span>:</span><select class="in" id="${id}-m" aria-label="Minuti">${mins.sort().map(x => `<option${x === (mi || '00') ? ' selected' : ''}>${x}</option>`).join('')}</select></div>`;
}
const readTime = id => { const h = $('#' + id + '-h').value; return h ? h + ':' + $('#' + id + '-m').value : ''; };

/* editor attività */
function editTask(t, occ, draft) {
  const dr = draft || (t ? structuredClone(t) : newTask());
  const isNew = !S.items.get(dr.id);
  dr.list = dr.list || []; dr.repeat = dr.repeat || { type: 'none' };
  const r = dr.repeat;
  const dv = { date: dr.date || S.day, end: dr.endDate && dr.endDate > dr.date ? dr.endDate : dr.date || S.day, until: r.until || addDays(dr.date || S.day, 9) };
  if (!dr.endTime && dr.time) { const [h, m] = dr.time.split(':').map(Number), x = h * 60 + m + (dr.dur || 60); if (x < 1440) dr.endTime = pad(Math.floor(x / 60)) + ':' + pad(x % 60); }
  const drawTag = () => { const tg = tagLabel(dr), b = $('#f-tag'); b.className = 'tag' + (tg ? ' on' : ''); b.style.setProperty('--c', tg ? tg.c : 'transparent'); b.textContent = tg ? tg.txt : '+ Collega a un obiettivo'; };
  const drawList = () => { $('#f-list').innerHTML = dr.list.map((x, i) => `<li><input class="in" data-i="${i}" value="${esc(x.t)}" aria-label="Voce"><button type="button" class="mini" data-rm="${i}" aria-label="Togli">×</button></li>`).join(''); };
  let showEnd = () => {};
  const sync = () => {
    const multi = dv.end > dv.date;
    $('#f-represt').hidden = multi;
    $('#f-multinote').hidden = !multi; $('#f-multihint').hidden = multi;
    const rep = $('#f-rep').value;
    $('#f-custom').hidden = multi || rep !== 'custom';
    $('#f-endrow').hidden = multi || rep === 'none';
    const end = $('#f-end').value;
    $('#f-count').closest('label').hidden = end !== 'count';
    $('#f-untilw').hidden = end !== 'until';
    $('#f-etimew').hidden = !$('#f-time-h').value;
  };
  openDlg(`<form class="dl" id="ef"><h3>${isNew ? 'Nuova attività' : 'Attività'}</h3>
    <label>Titolo<input class="in" id="f-title" required value="${esc(dr.title)}"></label>
    <div class="fld">Inizio<div class="dtrow">${dateField('f-date')}${timeField('f-time', dr.time)}</div></div>
    <div class="fld">Fine<div class="dtrow">${dateField('f-edate')}<span id="f-etimew">${timeField('f-etime', dr.endTime)}</span></div></div>
    <p class="note" id="f-multinote" style="margin:-6px 0 0">Attività di più giorni: compare in ogni giorno, da spuntare una volta sola.</p>
    <p class="note" id="f-multihint" style="margin:-6px 0 0">Per un’attività di più giorni (es. un viaggio) scegli come fine un altro giorno.</p>
    <div id="f-represt" class="dl" style="padding:0">
    <label>Ripeti<select class="in" id="f-rep"><option value="none">Non ripetere</option><option value="daily">Ogni giorno</option><option value="weekly">Ogni settimana (7 giorni)</option><option value="monthly">Ogni mese</option><option value="custom">Intervallo personalizzato…</option></select></label>
    <div class="two" id="f-custom"><label>Ogni<input class="in" type="number" min="1" inputmode="numeric" id="f-every" value="${+r.every || 2}"></label>
      <label>Unità<select class="in" id="f-unit"><option value="days">giorni</option><option value="weeks">settimane</option><option value="months">mesi</option></select></label></div>
    <div class="two" id="f-endrow"><label>Fine della ripetizione<select class="in" id="f-end"><option value="never">Mai</option><option value="count">Dopo un numero di volte</option><option value="until">Fino a una data</option></select></label>
      <label>Quante volte<input class="in" type="number" min="1" inputmode="numeric" id="f-count" value="${+r.count || 10}"></label>
      <div class="fld" id="f-untilw">Ultimo giorno${dateField('f-until')}</div></div>
    </div>
    <div class="fld">Obiettivo<div><button type="button" class="tag" id="f-tag"></button></div></div>
    <div class="fld">Sotto-elenco<ul id="f-list"></ul><input class="in" id="f-newli" placeholder="Aggiungi voce e premi Invio" enterkeyhint="done"></div>
    <label class="sw2"><input type="checkbox" id="f-gcal" ${dr.gcal ? 'checked' : ''}> Salva anche su Google Calendar</label>
    ${!gOk() ? '<p class="note" style="margin:-8px 0 0">Google non è collegato adesso: l’evento verrà creato appena ti colleghi.</p>' : ''}
    <div class="acts" id="f-acts">${isNew ? '' : '<button type="button" class="danger" id="f-del">Elimina</button>'}<button type="button" class="ghost" id="f-x">Annulla</button><button class="primary">Salva</button></div>
    <div class="acts" id="f-delopts" hidden><span class="note" style="margin-right:auto">Eliminare…</span><button type="button" class="ghost" id="f-del1">Solo questa volta</button><button type="button" class="danger" id="f-delall">Tutte le ripetizioni</button></div>
  </form>`, () => {
    $('#f-rep').value = r.type || 'none'; $('#f-unit').value = r.unit || 'days'; $('#f-end').value = r.end || 'never';
    bindDate('f-date', () => dv.date, v => { const sh = diff(dv.date, v); dv.date = v; dv.end = addDays(dv.end, sh); if (dv.until < v) dv.until = v; showEnd(); }, sync);
    showEnd = bindDate('f-edate', () => dv.end, v => { dv.end = v < dv.date ? dv.date : v; }, sync);
    bindDate('f-until', () => dv.until, v => { dv.until = v < dv.date ? dv.date : v; });
    sync(); drawTag(); drawList();
    ['#f-rep', '#f-end', '#f-time-h'].forEach(x => $(x).addEventListener('input', sync));
    $('#f-time-h').addEventListener('change', () => {
      const st = readTime('f-time'); if (!st || readTime('f-etime')) return;
      const [h, m] = st.split(':').map(Number), x = Math.min(h * 60 + m + 60, 23 * 60 + 55);
      $('#f-etime-h').value = pad(Math.floor(x / 60)); $('#f-etime-m').value = pad(x % 60 - x % 5);
    });
    $('#f-tag').onclick = () => { readForm(); pickTag({ m: dr.tagMacro }, (m, s) => { dr.tagMacro = m; dr.tagSub = s; editTask(t, occ, dr); }, () => editTask(t, occ, dr)); };
    $('#f-list').oninput = e => { const i = e.target.dataset.i; if (i != null) dr.list[i].t = e.target.value; };
    $('#f-list').onclick = e => { const i = e.target.dataset.rm; if (i != null) { dr.list.splice(+i, 1); drawList(); } };
    $('#f-newli').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const v = e.target.value.trim(); if (v) { dr.list.push({ id: uid(), t: v }); e.target.value = ''; drawList(); } } };
    $('#f-x').onclick = () => dlg.close();
    $('#ef').onsubmit = e => {
      e.preventDefault(); readForm(); if (!dr.title || !dr.date) return;
      dr.list = dr.list.filter(x => x.t.trim());
      put(markG(dr), 1); dlg.close();
    };
    if (!isNew) {
      const orig = S.items.get(dr.id);
      $('#f-del').onclick = () => { if (isRep(orig) && occ) { $('#f-acts').hidden = true; $('#f-delopts').hidden = false; } else { dlg.close(); removeWithUndo([orig.id], [], 'Attività eliminata'); } };
      $('#f-delall').onclick = () => { dlg.close(); removeWithUndo([orig.id], [], 'Attività eliminata'); };
      $('#f-del1').onclick = () => { const b = structuredClone(orig), c = structuredClone(orig); c.skip = { ...(c.skip || {}), [occ]: true }; dlg.close(); put(markG(c)); toast('Tolta solo per il ' + fmt(occ, { day: 'numeric', month: 'short' }), () => put(markG(b), 1)); };
    }
    if (isNew && !dr.title) setTimeout(() => $('#f-title').focus());
  });
  function readForm() {
    dr.title = $('#f-title').value.trim();
    dr.date = dv.date;
    dr.endDate = dv.end > dv.date ? dv.end : '';
    dr.time = readTime('f-time');
    const et = dr.time ? readTime('f-etime') : '';
    dr.endTime = et && (dr.endDate || et > dr.time) ? et : '';
    if (dr.time && dr.endTime && !dr.endDate) { const [a, b2] = dr.time.split(':').map(Number), [c, d] = dr.endTime.split(':').map(Number); dr.dur = c * 60 + d - (a * 60 + b2); }
    else dr.dur = 60;
    dr.repeat = dr.endDate ? { type: 'none' } : { type: $('#f-rep').value, every: Math.max(1, +$('#f-every').value || 1), unit: $('#f-unit').value, end: $('#f-end').value, count: Math.max(1, +$('#f-count').value || 1), until: dv.until };
    if (dr.repeat.end === 'until' && dr.repeat.until < dr.date) dr.repeat.until = dr.date;
    dr.gcal = $('#f-gcal').checked;
  }
}

/* aggiungi dentro una voce */
function addInDlg(n) {
  openDlg(`<div class="dl"><h3>Aggiungi in «${esc(n.title)}»</h3><div class="pick">
    <button id="a-sub">Sotto-voce</button><button id="a-act">Attività con giorno o ripetizione</button></div>
    <div class="acts"><button class="ghost" id="a-x">Annulla</button></div></div>`, () => {
    $('#a-x').onclick = () => dlg.close();
    $('#a-sub').onclick = () => { const s = newSub(n.macro, n.id, 'Nuova voce'); S.focusK = 'n-' + s.id; S.sel = true; dlg.close(); };
    $('#a-act').onclick = () => editTask(null, null, newTask({ date: today(), tagMacro: n.macro, tagSub: n.id }));
  });
}

/* mini calendario per saltare a una data */
function calDlg(month) {
  const m0 = month || S.day.slice(0, 7) + '-01', first = parse(m0), start = monday(m0), t0 = today();
  const ts = all('task');
  const cells = [...Array(42)].map((_, i) => addDays(start, i));
  openDlg(`<div class="dl"><div class="mhead"><button class="nav" id="c-p" aria-label="Mese precedente">‹</button><b>${esc(first.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' }))}</b><button class="nav" id="c-n" aria-label="Mese successivo">›</button></div>
    <div class="mcal">${['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'].map(x => `<span>${x}</span>`).join('')}
    ${cells.map(d => `<button data-d="${d}" class="${parse(d).getMonth() !== first.getMonth() ? 'o ' : ''}${d === t0 ? 'td ' : ''}${d === S.day ? 'sel ' : ''}${ts.some(t => occurs(t, d)) ? 'has' : ''}">${parse(d).getDate()}</button>`).join('')}</div>
    <div class="acts"><button class="ghost" id="c-t">Oggi</button><button class="ghost" id="c-x">Chiudi</button></div></div>`, () => {
    const mv = n => { const d = parse(m0); d.setMonth(d.getMonth() + n); calDlg(key(d)); };
    $('#c-p').onclick = () => mv(-1); $('#c-n').onclick = () => mv(1);
    $('#c-t').onclick = () => { S.day = today(); dlg.close(); loadWeek(); };
    $('#c-x').onclick = () => dlg.close();
    dlg.querySelectorAll('.mcal [data-d]').forEach(b => b.onclick = () => { S.day = b.dataset.d; dlg.close(); loadWeek(); });
  });
}

/* impostazioni: Google e backup */
function settingsDlg() {
  const s = gStatus();
  openDlg(`<div class="dl"><h3>Impostazioni</h3>
    <h4>Google</h4>
    <p style="margin:0">${gOk() ? 'Collegato: calendario e sincronizzazione tra dispositivi attivi.' : S.g.clientId ? (S.g.was ? 'Il collegamento è scaduto (dura circa un’ora): ricollegati con un tocco.' : 'Non collegato.') : 'Per collegare Google serve prima l’ID client (vedi la guida nel README del progetto).'}</p>
    <div class="acts" style="justify-content:flex-start">${gOk() ? '<button class="ghost" id="s-sync">Sincronizza ora</button><button class="danger" id="s-out">Disconnetti</button>' : `<button class="primary" id="s-in"${S.g.clientId ? '' : ' disabled'}>${esc(s.t)}</button>`}</div>
    <label>ID client OAuth di Google<input class="in" id="s-cid" value="${esc(S.g.clientId || '')}" placeholder="…apps.googleusercontent.com" autocomplete="off" spellcheck="false"></label>
    <p class="note" style="margin:0">In Google Cloud autorizza questo indirizzo sia come «origine JavaScript» (<code>${esc(location.origin)}</code>) sia come «URI di reindirizzamento» (<code>${esc(redirectUri())}</code>).</p>
    <h4>Backup</h4>
    <p class="note" style="margin:0">Con Google collegato i dati sono già salvati nel tuo Drive. Il backup è una copia in più.</p>
    <div class="acts" style="justify-content:flex-start"><button class="ghost" id="s-dl">Scarica backup</button><label class="ghost" style="display:inline-flex;align-items:center;color:var(--ink)">Ripristina da file<input type="file" id="s-file" accept="application/json,.json" hidden></label></div>
    <div class="acts"><button class="primary" id="s-x">Fatto</button></div></div>`, () => {
    const cid = $('#s-cid');
    cid.oninput = () => { S.g.clientId = cid.value.trim(); saveG(); const b = $('#s-in'); if (b) b.disabled = !S.g.clientId; };
    $('#s-x').onclick = () => dlg.close();
    if ($('#s-in')) $('#s-in').onclick = () => gLogin(false);
    if ($('#s-sync')) $('#s-sync').onclick = () => { syncDrive(); loadWeek(true); dlg.close(); };
    if ($('#s-out')) $('#s-out').onclick = () => {
      const tok = S.g.token; S.g.token = null; S.g.was = false; saveG(); S.ev = { wk: null, list: [], state: 'off' };
      if (tok) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(tok), { method: 'POST' }).catch(() => {});
      dlg.close(); toast('Google scollegato');
    };
    $('#s-dl').onclick = () => {
      const blob = new Blob([JSON.stringify({ app: 'planner', v: 2, items: [...S.items.values()] }, null, 1)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `planner-backup-${today()}.json`; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    };
    $('#s-file').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const j = JSON.parse(await f.text()); const arr = Array.isArray(j) ? j : j.items; if (!Array.isArray(arr)) throw 0;
        let n = 0; arr.forEach(i => { if (i && i.id && i.kind) { const l = S.items.get(i.id); if (!l || (i.upd || 0) >= (l.upd || 0)) { S.items.set(i.id, i); n++; } } });
        saveLocal(); schedSync(); dlg.close(); toast(`Ripristinati ${n} elementi`);
      } catch { toast('File non valido'); }
    };
  });
}

/* ---------- eventi ---------- */
document.addEventListener('click', e => {
  if (S.menu && !e.target.closest('#gmenu') && !e.target.closest('[data-act=gmenu]')) { S.menu = false; render(); return; }
  const b = e.target.closest('[data-act]'); if (!b || dlg.contains(b)) return;
  const act = b.dataset.act, li = b.closest('.task'), t = li && S.items.get(li.dataset.id), o = li && li.dataset.occ;
  const node = b.closest('[data-sid]'), n = node && S.items.get(node.dataset.sid);
  const mid = b.closest('[data-mid]')?.dataset.mid || (location.hash.startsWith('#goal-') ? location.hash.slice(6) : null), m = mid && S.items.get(mid);
  switch (act) {
    case 'prev': S.day = addDays(S.day, -1); render(); loadWeek(); break;
    case 'next': S.day = addDays(S.day, 1); render(); loadWeek(); break;
    case 'today': S.day = today(); render(); loadWeek(); break;
    case 'pick': S.day = b.dataset.d; render(); break;
    case 'wprev': S.day = addDays(S.day, -7); render(); loadWeek(); break;
    case 'wnext': S.day = addDays(S.day, 7); render(); loadWeek(); break;
    case 'wreload': loadWeek(true); break;
    case 'cal': calDlg(); break;
    case 'settings': settingsDlg(); break;
    case 'gbtn': if (gOk()) settingsDlg(); else if (S.g.clientId) gLogin(false); else settingsDlg(); break;
    case 'goto': location.hash = 'goal-' + b.dataset.id; break;
    case 'newmacro': macroDlg(); break;
    case 'addbig': { const x = { id: uid(), kind: 'big', title: '', order: Date.now() }; S.focusK = 'b-' + x.id; put(x); break; }
    case 'delbig': removeWithUndo([b.closest('[data-bid]').dataset.bid], [], 'Traguardo eliminato'); break;
    case 'toggle': { const c = structuredClone(t); c.done = c.done || {}; if (c.done[o]) delete c.done[o]; else c.done[o] = true; put(c); break; }
    case 'otoggle': { const c = structuredClone(S.items.get(b.dataset.tid)), d = b.dataset.occ; c.done = c.done || {}; if (c.done[d]) delete c.done[d]; else c.done[d] = true; put(c); break; }
    case 'expand': { const k = t.id + o; if (S.open.has(k)) S.open.delete(k); else S.open.add(k); render(); break; }
    case 'litem': {
      const c = structuredClone(t), id = b.closest('[data-li]').dataset.li; c.ldone = c.ldone || {}; c.done = c.done || {};
      const a = new Set(c.ldone[o] || []); a.has(id) ? a.delete(id) : a.add(id); c.ldone[o] = [...a];
      if (c.list.length && c.list.every(x => a.has(x.id))) c.done[o] = true; else delete c.done[o];
      put(c); break;
    }
    case 'rmli': { const c = structuredClone(t), id = b.closest('[data-li]').dataset.li; c.list = c.list.filter(x => x.id !== id); put(c); break; }
    case 'tag': pickTag({ m: t.tagMacro }, (mm, ss) => { const c = structuredClone(S.items.get(t.id)); c.tagMacro = mm; c.tagSub = ss; put(markG(c), 1); }); break;
    case 'edit': { const x = S.items.get(b.dataset.tid || (t && t.id)); if (x) editTask(x, b.dataset.occ || o); break; }
    case 'carry': { const c = structuredClone(S.items.get(b.closest('[data-id]').dataset.id)), sh = diff(c.date, today()); c.date = today(); if (c.endDate) c.endDate = addDays(c.endDate, sh); put(markG(c)); break; }
    case 'gmenu': S.menu = !S.menu; render(); break;
    case 'color': { const c = structuredClone(m); c.color = b.dataset.c; put(c); break; }
    case 'addtop': { const s = newSub(m.id, m.id, 'Nuova voce'); S.focusK = 'n-' + s.id; S.sel = true; render(); break; }
    case 'addin': addInDlg(n); break;
    case 'newact': editTask(null, null, newTask({ date: today(), tagMacro: m.id, tagSub: null })); break;
    case 'subdone': { const c = structuredClone(n); c.done = !c.done; put(c); break; }
    case 'delsub': {
      const ids = []; const walk = id => { ids.push(id); kids(id).forEach(k => walk(k.id)); }; walk(n.id);
      const ch = all('task').filter(x => ids.includes(x.tagSub)), bk = ch.map(x => structuredClone(x));
      ch.forEach(x => { const c = structuredClone(x); c.tagSub = null; put(c, 1); });
      removeWithUndo(ids, bk, 'Voce eliminata'); break;
    }
    case 'delmacro': {
      const ids = [m.id, ...subsOf(m.id).map(x => x.id)], ch = all('task').filter(x => x.tagMacro === m.id), bk = ch.map(x => structuredClone(x));
      ch.forEach(x => { const c = structuredClone(x); c.tagMacro = null; c.tagSub = null; put(markG(c), 1); });
      S.menu = false; location.hash = ''; removeWithUndo(ids, bk, 'Obiettivo eliminato'); break;
    }
    case 'sample': sample(); break;
    case 'wbox': {
      const c = structuredClone(S.items.get(b.closest('[data-wid]').dataset.wid)), wk = monday(S.day), i = +b.dataset.i, cur = c.done?.[wk] || 0;
      c.done = c.done || {}; c.done[wk] = cur > i ? i : i + 1; put(c); break;
    }
    case 'otog': { const c = structuredClone(S.items.get(b.closest('[data-oid]').dataset.oid)); c.doneOn = c.doneOn ? null : S.day; put(c); break; }
    case 'editnd': { const id = b.closest('[data-wid]')?.dataset.wid || b.closest('[data-oid]')?.dataset.oid; if (id) editNoDate(S.items.get(id)); break; }
  }
});
document.addEventListener('keydown', e => {
  const el = e.target; if (!el.dataset || !el.dataset.f || dlg.contains(el) || e.key !== 'Enter' || e.isComposing) return;
  const f = el.dataset.f, v = el.value.trim();
  if (f === 'quick') { e.preventDefault(); if (v) { S.focusK = 'q-day'; put(newTask({ title: v, date: S.day })); } }
  else if (f === 'qwk') { e.preventDefault(); if (v) { S.focusK = 'q-wk'; put({ id: uid(), kind: 'weekly', title: v, times: S.wkn || 3, done: {}, order: Date.now() }); } }
  else if (f === 'qopen') { e.preventDefault(); if (v) { S.focusK = 'q-open'; const t0 = today(); put({ id: uid(), kind: 'open', title: v, createdDay: S.day < t0 ? S.day : t0, doneOn: null, order: Date.now() }); } }
  else if (f === 'li') {
    e.preventDefault(); if (!v) return;
    const li = el.closest('.task'), c = structuredClone(S.items.get(li.dataset.id)); c.list = c.list || []; c.list.push({ id: uid(), t: v });
    if (c.done?.[li.dataset.occ]) delete c.done[li.dataset.occ]; put(c);
  }
  else { e.preventDefault(); el.blur(); }
});
document.addEventListener('input', e => { if (e.target.closest && e.target.closest('.big')) sizeBigs(); });
document.addEventListener('change', e => {
  if (e.target.id === 'q-wkn') { S.wkn = +e.target.value; return; }
  const el = e.target, f = el.dataset && el.dataset.f; if (!f || dlg.contains(el)) return;
  const v = el.value.trim();
  if (f === 'sub') { const c = structuredClone(S.items.get(el.closest('[data-sid]').dataset.sid)); c.title = v || 'Senza nome'; put(c); }
  else if (f === 'gtitle') { const c = structuredClone(S.items.get(el.dataset.id)); c.title = v || 'Senza nome'; put(c); }
  else if (f === 'big') { const c = structuredClone(S.items.get(el.closest('[data-bid]').dataset.bid)); c.title = v; put(c); }
});
addEventListener('hashchange', () => { if (/(access_token|error)=/.test(location.hash)) return; S.menu = false; scrollTo(0, 0); render(); });

function sample() {
  const T = today();
  ['Tirocinio', 'Laurea', 'Traineeship'].forEach((t, i) => put({ id: uid(), kind: 'big', title: t, order: i }, 1));
  const m1 = { id: uid(), kind: 'macro', title: 'Esame di CF', color: COLORS[2], order: 1 }; put(m1, 1);
  const q = (p, title, o, done) => { const s = { id: uid(), kind: 'sub', macro: m1.id, parent: p, title, done: !!done, order: o }; put(s, 1); return s; };
  const rip = q(m1.id, 'Ripassare tutto', 1); q(m1.id, 'Fare le flashcards', 2); const st = q(m1.id, 'Studiare tutto', 3); q(m1.id, 'Ripassare gli ultimi giorni', 4);
  q(st.id, 'Capitoli 1–4', 5, true); q(st.id, 'Capitoli 5–8', 6);
  const m2 = { id: uid(), kind: 'macro', title: 'Casa in ordine', color: COLORS[1], order: 2 }; put(m2, 1);
  const cam = { id: uid(), kind: 'sub', macro: m2.id, parent: m2.id, title: 'Camera sempre pulita', done: false, order: 1 }; put(cam, 1);
  put(newTask({ title: 'Studiare 10 pagine di CF', date: T, time: '09:30', dur: 90, repeat: { type: 'daily', end: 'count', count: 10 }, tagMacro: m1.id, tagSub: rip.id, created: 1 }), 1);
  put(newTask({ title: 'Sistemare la camera', date: T, repeat: { type: 'daily', end: 'never' }, list: [{ id: uid(), t: 'Pulire il comodino' }, { id: uid(), t: 'Sistemare il letto' }, { id: uid(), t: 'Pulire per terra' }], tagMacro: m2.id, tagSub: cam.id, created: 2 }), 1);
  put(newTask({ title: 'Fare la spesa', date: addDays(T, 2), time: '18:00', created: 3 }), 1);
  render();
}

/* ---------- Google: accesso ---------- */
const SCOPES = ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly', 'https://www.googleapis.com/auth/drive.appdata'].join(' ');
const redirectUri = () => location.origin + location.pathname;
const gOk = () => !!(S.g.token && Date.now() < (S.g.exp || 0));
function gLogin(silent) {
  if (!S.g.clientId) { settingsDlg(); return; }
  const st = uid();
  try { sessionStorage.setItem('planner-oauth', JSON.stringify({ st, hash: location.hash, silent: !!silent, day: S.day })); } catch {}
  const p = new URLSearchParams({ client_id: S.g.clientId, redirect_uri: redirectUri(), response_type: 'token', scope: SCOPES, include_granted_scopes: 'true', state: st });
  if (silent) p.set('prompt', 'none');
  location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + p;
}
function readOAuth() {
  const h = location.hash.slice(1); if (!/(access_token|error)=/.test(h)) return false;
  const p = new URLSearchParams(h); let sv = {};
  try { sv = JSON.parse(sessionStorage.getItem('planner-oauth') || '{}'); sessionStorage.removeItem('planner-oauth'); } catch {}
  history.replaceState(null, '', redirectUri() + (sv.hash || ''));
  if (sv.day) S.day = sv.day;
  if (!sv.st || p.get('state') !== sv.st) return true;
  if (p.get('access_token')) { S.g.token = p.get('access_token'); S.g.exp = Date.now() + ((+p.get('expires_in') || 3600) * 1000) - 60000; S.g.was = true; saveG(); }
  else if (!sv.silent) setTimeout(() => toast('Accesso a Google non riuscito (' + (p.get('error') || 'errore') + ')'), 300);
  return true;
}
async function gfetch(url, opt = {}) {
  if (!gOk()) throw new Error('auth');
  const headers = { Authorization: 'Bearer ' + S.g.token };
  if (typeof opt.body === 'string') headers['Content-Type'] = 'application/json';
  const r = await fetch(url, { ...opt, headers: { ...headers, ...(opt.headers || {}) } });
  if (r.status === 401) { S.g.token = null; saveG(); renderStatus(); renderWeek(); throw new Error('auth'); }
  return r;
}

/* ---------- Google Drive: sincronizzazione dei dati ---------- */
const DRV = 'https://www.googleapis.com/drive/v3/files', UPL = 'https://www.googleapis.com/upload/drive/v3/files';
async function driveFind() {
  if (S.g.fileId) return S.g.fileId;
  const r = await gfetch(DRV + '?spaces=appDataFolder&fields=files(id)&q=' + encodeURIComponent("name='planner.json'"));
  if (!r.ok) throw new Error('drive');
  const id = (await r.json()).files?.[0]?.id || null;
  if (id) { S.g.fileId = id; saveG(); }
  return id;
}
async function driveRead() {
  const id = await driveFind(); if (!id) return null;
  const r = await gfetch(DRV + '/' + id + '?alt=media');
  if (r.status === 404) { S.g.fileId = null; saveG(); return null; }
  if (!r.ok) throw new Error('drive');
  return r.json();
}
async function driveWrite(data) {
  const body = JSON.stringify(data);
  const id = await driveFind();
  if (id) {
    const r = await gfetch(UPL + '/' + id + '?uploadType=media', { method: 'PATCH', body });
    if (r.ok) return;
    if (r.status !== 404) throw new Error('drive');
    S.g.fileId = null;
  }
  const bd = 'planner' + uid();
  const multi = `--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: 'planner.json', parents: ['appDataFolder'] })}\r\n--${bd}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${bd}--`;
  const r = await gfetch(UPL + '?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + bd }, body: multi });
  if (!r.ok) throw new Error('drive');
  S.g.fileId = (await r.json()).id; saveG();
}
let syncT, syncing = false, again = false;
function schedSync() { clearTimeout(syncT); syncT = setTimeout(syncDrive, 1500); }
function purge() { const lim = Date.now() - 60 * 864e5; for (const [id, i] of S.items) if (i.kind === 'x' && !i.gsync && (i.upd || 0) < lim) S.items.delete(id); }
async function syncDrive() {
  if (!gOk()) { renderStatus(); return; }
  if (syncing) { again = true; return; }
  syncing = true; S.sync.state = 'busy'; renderStatus();
  try {
    const remote = await driveRead();
    const rm = new Map(((remote && remote.items) || []).map(i => [i.id, i]));
    let changed = false, up = !remote;
    rm.forEach((r, id) => { const l = S.items.get(id); if (!l || (r.upd || 0) > (l.upd || 0)) { S.items.set(id, r); changed = true; } });
    S.items.forEach((l, id) => { const r = rm.get(id); if (!r || (l.upd || 0) > (r.upd || 0)) up = true; });
    purge();
    if (up) await driveWrite({ app: 'planner', v: 2, items: [...S.items.values()] });
    if (changed) { saveLocal(); if (!dlg.open) render(); schedGcal(); }
    S.sync = { state: 'ok', at: Date.now() };
  } catch (e) { S.sync.state = e.message === 'auth' ? '' : 'err'; }
  syncing = false; renderStatus();
  if (again) { again = false; syncDrive(); }
}

/* ---------- Google Calendar: lettura della settimana ---------- */
const CAL = 'https://www.googleapis.com/calendar/v3';
async function loadCals() {
  if (S.cals) return S.cals;
  try {
    const r = await gfetch(CAL + '/users/me/calendarList?minAccessRole=reader&maxResults=250');
    if (!r.ok) throw new Error('list');
    const j = await r.json();
    S.cals = (j.items || []).filter(c => c.selected !== false && !c.hidden && !c.deleted).map(c => ({ id: c.id, color: okColor(c.backgroundColor) }));
  } catch (e) { if (e.message === 'auth') throw e; S.cals = null; }
  if (!S.cals || !S.cals.length) S.cals = [{ id: 'primary', color: '#5cc8ff' }];
  return S.cals;
}
function evParse(e, c) {
  const ad = !!(e.start && e.start.date);
  const s = ad ? parse(e.start.date) : new Date(e.start.dateTime);
  const en = ad ? parse(e.end.date) : new Date((e.end && e.end.dateTime) || e.start.dateTime);
  return { id: e.id, title: e.summary || '(senza titolo)', s, e: en > s ? en : new Date(+s + 1), ad, color: c.color, link: e.htmlLink, pid: e.extendedProperties?.private?.plannerId };
}
let wkReq = 0;
async function loadWeek(force) {
  const wk = monday(S.day);
  if (!gOk()) { if (S.ev.state !== 'off') { S.ev = { wk: null, list: [], state: 'off' }; renderWeek(); } return; }
  if (!force && S.ev.wk === wk && (S.ev.state === 'ok' || S.ev.state === 'loading')) return;
  const req = ++wkReq;
  S.ev = { wk, list: S.ev.wk === wk ? S.ev.list : [], state: 'loading' }; renderWeek();
  try {
    const cals = await loadCals();
    const tMin = encodeURIComponent(parse(wk).toISOString()), tMax = encodeURIComponent(parse(addDays(wk, 7)).toISOString());
    const res = await Promise.all(cals.map(c => gfetch(`${CAL}/calendars/${encodeURIComponent(c.id)}/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=${tMin}&timeMax=${tMax}`)
      .then(r => r.ok ? r.json() : { items: [] }).then(j => (j.items || []).filter(e => e.status !== 'cancelled' && e.start).map(e => evParse(e, c)))));
    if (req !== wkReq) return;
    S.ev = { wk, list: res.flat(), state: 'ok' };
  } catch (e) { if (req !== wkReq) return; S.ev = { wk, list: [], state: e.message === 'auth' ? 'off' : 'err' }; }
  renderWeek();
}

/* ---------- Google Calendar: scrittura delle attività ---------- */
const ymd = k => k.replace(/-/g, '');
function localDT(k, time, plusMin) {
  const [h, mi] = time.split(':').map(Number); const d = parse(k); d.setHours(h, mi + (plusMin || 0), 0, 0);
  return `${key(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
}
function rrule(t) {
  if (!isRep(t)) return null;
  const r = t.repeat, n = Math.max(1, +r.every || 1);
  let s = { daily: 'FREQ=DAILY', weekly: 'FREQ=WEEKLY', monthly: 'FREQ=MONTHLY' }[r.type];
  if (r.type === 'custom') s = `FREQ=${{ days: 'DAILY', weeks: 'WEEKLY', months: 'MONTHLY' }[r.unit || 'days']};INTERVAL=${n}`;
  if (r.end === 'count') s += ';COUNT=' + Math.max(1, +r.count || 1);
  if (r.end === 'until' && r.until) s += ';UNTIL=' + ymd(r.until) + (t.time ? 'T235959Z' : '');
  return 'RRULE:' + s;
}
function evBody(t) {
  const tg = tagLabel(t);
  const b = { summary: t.title, description: 'Dal Planner' + (tg ? ' · ' + tg.txt : '') + ((t.list || []).length ? '\n\n' + t.list.map(x => '• ' + x.t).join('\n') : ''), extendedProperties: { private: { plannerId: t.id } } };
  const ed = isMulti(t) ? t.endDate : t.date;
  if (t.time) {
    b.start = { dateTime: localDT(t.date, t.time), timeZone: TZ };
    const okEnd = t.endTime && (ed > t.date || t.endTime > t.time);
    b.end = { dateTime: okEnd ? `${ed}T${t.endTime}:00` : ed > t.date ? localDT(ed, t.time) : localDT(t.date, t.time, t.dur || 60), timeZone: TZ };
  } else { b.start = { date: t.date }; b.end = { date: addDays(ed, 1) }; }
  const rr = rrule(t);
  if (rr) {
    b.recurrence = [rr];
    const sk = Object.keys(t.skip || {}).filter(k => t.skip[k] && k >= t.date);
    if (sk.length) b.recurrence.push(t.time ? `EXDATE;TZID=${TZ}:` + sk.map(k => ymd(k) + 'T' + t.time.replace(':', '') + '00').join(',') : 'EXDATE;VALUE=DATE:' + sk.map(ymd).join(','));
  } else b.recurrence = [];
  return b;
}
let gcalT, gcalBusy = false;
function schedGcal() { clearTimeout(gcalT); gcalT = setTimeout(processGcal, 800); }
async function processGcal() {
  if (!gOk() || gcalBusy) return;
  gcalBusy = true; let touched = false, failed = false;
  const stale = Date.now() - 10 * 60e3;
  for (const it of [...S.items.values()]) {
    if (!it.gsync || (it.gsyncBy && it.gsyncBy !== DEV && (it.upd || 0) > stale)) continue;
    const c = structuredClone(it);
    try {
      const base = CAL + '/calendars/primary/events';
      if (c.kind !== 'task' || !c.gcal) {
        if (c.gevent) { const r = await gfetch(base + '/' + encodeURIComponent(c.gevent), { method: 'DELETE' }); if (!r.ok && r.status !== 404 && r.status !== 410) throw new Error('cal'); }
        delete c.gevent;
      } else {
        const body = JSON.stringify(evBody(c));
        let r = c.gevent ? await gfetch(base + '/' + encodeURIComponent(c.gevent), { method: 'PUT', body }) : null;
        if (!r || r.status === 404 || r.status === 410) r = await gfetch(base, { method: 'POST', body });
        if (!r.ok) throw new Error('cal');
        c.gevent = (await r.json()).id;
      }
      delete c.gsync; delete c.gsyncBy;
      const cur = S.items.get(c.id);
      if (cur && (cur.upd || 0) === (it.upd || 0)) { c.upd = Date.now(); S.items.set(c.id, c); }
      else if (cur) { cur.gevent = c.gevent; if (!cur.gevent) delete cur.gevent; }
      touched = true;
    } catch (e) { failed = true; if (e.message === 'auth') break; }
  }
  gcalBusy = false;
  if (touched) { saveLocal(); schedSync(); loadWeek(true); }
  if (touched && !failed && [...S.items.values()].some(i => i.gsync && i.gsyncBy === DEV)) schedGcal();
}

/* ---------- aggiornamento automatico ----------
   Quando su GitHub c'è una versione nuova (version.json), la pagina si ricarica da sola. */
const APP_VERSION = '202612261543';
async function checkUpdate() {
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const v = (await r.json()).v;
    if (!v || v === APP_VERSION || dlg.open) return;
    // al massimo un tentativo ogni 2 minuti, per non ricaricare a vuoto se il server manda ancora la pagina vecchia
    const last = +(sessionStorage.getItem('planner-upd-at') || 0);
    if (Date.now() - last < 120e3) return;
    sessionStorage.setItem('planner-upd-at', String(Date.now()));
    // un indirizzo nuovo (?v=…) scavalca la memoria del browser e dell'app nella Home
    location.replace(location.pathname + '?v=' + encodeURIComponent(v) + location.hash);
  } catch {}
}

/* ---------- avvio ---------- */
function boot() {
  if (location.search) history.replaceState(null, '', location.pathname + location.hash);
  const back = readOAuth();
  if (!back && S.g.clientId && S.g.was && !gOk()) {
    let tried = false; try { tried = sessionStorage.getItem('planner-silent') === '1'; sessionStorage.setItem('planner-silent', '1'); } catch { tried = true; }
    if (!tried) { gLogin(true); return; }
  }
  render();
  if (gOk()) { syncDrive(); loadWeek(); schedGcal(); }
  checkUpdate();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    checkUpdate();
    renderStatus(); if (gOk()) { syncDrive(); loadWeek(true); } else renderWeek();
  });
  setInterval(() => { if (document.visibilityState === 'visible' && gOk() && !dlg.open) syncDrive(); }, 60e3);
  setInterval(() => { if (!gOk()) { renderStatus(); } }, 30e3);
}
boot();
}
