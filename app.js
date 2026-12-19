/* Mes animés — suivi d'animés, données et synchronisation par AniList (https://anilist.co). */
(() => {
'use strict';
const API = 'https://graphql.anilist.co';
const CLIENT_ID_DEFAULT = '60722';           // l'ID du client API AniList de l'app (sa Redirect URL est HOME)
const HOME = 'https://claud-goat.github.io/mes-animes/';                        // l'adresse où l'app est en ligne, ex. https://pseudo.github.io/mes-animes/
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => Date.now();
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } },
  del(k) { try { localStorage.removeItem(k); } catch { } },
};

const CATS = [
  { k: 'watching', l: 'En cours', d: "Tu es en train de le regarder." },
  { k: 'waiting', l: 'À suivre', d: "Tu as tout vu, mais d'autres saisons arrivent ou sont probables." },
  { k: 'todo', l: 'À regarder', d: 'Pas encore commencé.' },
  { k: 'done', l: 'Fini', d: "Tout vu, et aucune suite n'est prévue." },
];
const CAT = Object.fromEntries(CATS.map(c => [c.k, c]));
const GENRES = { Action: 'Action', Adventure: 'Aventure', Comedy: 'Comédie', Drama: 'Drame', Ecchi: 'Ecchi', Fantasy: 'Fantasy', Horror: 'Horreur', 'Mahou Shoujo': 'Magical girl', Mecha: 'Mecha', Music: 'Musique', Mystery: 'Mystère', Psychological: 'Psychologique', Romance: 'Romance', 'Sci-Fi': 'Science-fiction', 'Slice of Life': 'Tranche de vie', Sports: 'Sport', Supernatural: 'Surnaturel', Thriller: 'Thriller' };
const MAIN = new Set(['TV', 'TV_SHORT', 'ONA', 'MOVIE']);
const FIELDS = 'id title{romaji english userPreferred} format status episodes seasonYear startDate{year month day} nextAiringEpisode{episode airingAt} coverImage{extraLarge large color} bannerImage genres description(asHtml:false) isAdult siteUrl externalLinks{site type language url} relations{edges{relationType node{id type format status}}}';

/* ---------- state ---------- */
let token = LS.get('ma.token', null), viewer = LS.get('ma.viewer', null), clientId = CLIENT_ID_DEFAULT || LS.get('ma.client', '');
let media = LS.get('ma.media', {});          // id -> fiche AniList (allégée)
let entries = LS.get('ma.entries', {});      // mediaId -> {id, status, progress, notes, updatedAt}
let filter = 'all', openRoot = null, syncing = false, lastPull = 0, syncErr = '';
const saveMedia = () => LS.set('ma.media', media), saveEntries = () => LS.set('ma.entries', entries);

/* ---------- AniList ---------- */
// AniList takes about 30 requests a minute. Keep under that, and when it still asks for a pause
// (its refusal comes without CORS headers, so the browser only sees a failed fetch), wait and retry.
const sent = [];
let onWait = null;          // called with the seconds left while waiting, then with 0
async function pace() {
  for (;;) {
    while (sent.length && now() - sent[0] > 60e3) sent.shift();
    if (sent.length < 25) { sent.push(now()); return; }
    await pause(Math.ceil((60e3 - (now() - sent[0])) / 1000) + 1);
  }
}
async function pause(s) {
  for (let left = s; left > 0; left--) { onWait?.(left); await sleep(1000); }
  onWait?.(0);
}
async function gql(query, variables = {}) {
  for (let t = 0; t < 5; t++) {
    await pace();
    let r;
    try {
      r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ query, variables }) });
    } catch {
      if (navigator.onLine === false || t === 4) throw { code: navigator.onLine === false ? 'net' : 'rate' };
      await pause(30); continue;
    }
    if (r.status === 429) { await pause(Math.min(+(r.headers.get('Retry-After') || 30), 65)); continue; }
    const j = await r.json().catch(() => null);
    const errs = j?.errors || [];
    if (r.status === 401 || errs.some(e => e.status === 401 || /invalid token|unauthorized/i.test(e.message || ''))) throw { code: 'auth' };
    if (!r.ok || errs.length) throw { code: 'api', message: errs[0]?.message || 'HTTP ' + r.status };
    return j.data;
  }
  throw { code: 'rate' };
}
function errText(e) {
  return e?.code === 'net' ? "Pas de connexion à internet." : e?.code === 'auth' ? "Ta connexion AniList a expiré : reconnecte cet appareil." : e?.code === 'rate' ? "AniList demande de patienter un peu : réessaie dans une minute." : "AniList n'a pas répondu correctement : réessaie.";
}
function plainText(s) { if (!s) return ''; const d = new DOMParser().parseFromString(String(s).replace(/<br\s*\/?>/gi, '\n'), 'text/html'); return (d.body.textContent || '').split(/\n\s*\n/).map(p => p.trim()).filter(p => p && !/^\(?(source|sources)\s*:/i.test(p) && !/^note\s*:/i.test(p) && !/^\[written by/i.test(p)).join('\n\n').replace(/\s*\((source|sources)\s*:[^)]*\)\s*$/i, '').trim(); }
const short = t => t.length > 30 && t.includes(': ') ? t.slice(0, t.indexOf(': ')) : t;
function slim(m) {
  const edges = m.relations?.edges || [];
  return {
    id: m.id, title: m.title?.english || m.title?.userPreferred || m.title?.romaji || '?', romaji: m.title?.romaji || '',
    format: m.format, status: m.status, episodes: m.episodes || null, year: m.startDate?.year || m.seasonYear || null,
    start: m.startDate || {}, next: m.nextAiringEpisode || null,
    cover: m.coverImage?.extraLarge || m.coverImage?.large || '', color: m.coverImage?.color || '', banner: m.bannerImage || '',
    genres: (m.genres || []).filter(g => GENRES[g]).map(g => GENRES[g]), adult: !!m.isAdult, url: m.siteUrl || ('https://anilist.co/anime/' + m.id),
    desc: plainText(m.description).slice(0, 1600),
    links: (m.externalLinks || []).filter(l => l.type === 'STREAMING' && /^https:\/\//.test(l.url || '')).map(l => ({ site: l.site, lang: l.language || '', url: l.url })),
    rel: edges.filter(e => e.node?.type === 'ANIME' && (e.relationType === 'SEQUEL' || e.relationType === 'PREQUEL')).map(e => ({ t: e.relationType, id: e.node.id, f: e.node.format })),
    src: (edges.find(e => e.relationType === 'SOURCE' || (e.relationType === 'ADAPTATION' && e.node?.type === 'MANGA'))?.node?.status) || '',
    at: now(),
  };
}
async function fetchMedia(ids) {
  ids = [...new Set(ids.map(Number))].filter(Boolean);
  for (let i = 0; i < ids.length; i += 50) {
    const d = await gql(`query($ids:[Int]){Page(perPage:50){media(id_in:$ids,type:ANIME){${FIELDS}}}}`, { ids: ids.slice(i, i + 50) });
    for (const m of d.Page.media) media[m.id] = slim(m);
  }
  saveMedia();
}
const links = m => (m?.rel || []).filter(r => MAIN.has(r.f)).map(r => r.id);
// Fetch the seasons around these ones that are not known yet, or are old, until the chain is whole.
async function expand(seeds, maxAge = 12 * 3600e3) {
  const done = new Set();
  for (let round = 0; round < 10; round++) {
    const want = new Set(), seen = new Set(), stack = seeds.map(Number);
    while (stack.length) {
      const x = stack.pop(); if (seen.has(x)) continue; seen.add(x);
      const m = media[x];
      if (!m || (now() - (m.at || 0) > maxAge && !done.has(x))) { want.add(x); continue; }
      for (const n of links(m)) stack.push(n);
    }
    if (!want.size) break;
    await fetchMedia([...want]); want.forEach(x => done.add(x));
  }
}

/* ---------- groups (one per franchise) ---------- */
const dateKey = m => (m.start?.year || 9999) * 1e4 + (m.start?.month || 12) * 100 + (m.start?.day || 31);
const aired = m => m.status === 'RELEASING' ? (m.next?.episode ? m.next.episode - 1 : m.episodes || 0) : (m.episodes || 0);
function seasonState(m) { return m.status === 'NOT_YET_RELEASED' ? 'ann' : m.status === 'RELEASING' ? 'air' : 'out'; }
function isSeen(m, e) {
  if (!e) return false;
  if (e.status === 'COMPLETED' || e.status === 'REPEATING') return true;
  if (m.status === 'RELEASING' && e.status === 'CURRENT') { const a = aired(m); return a > 0 && (e.progress || 0) >= a; }
  return false;
}
function buildGroups() {
  const seen = new Set(), out = [];
  for (const id of Object.keys(entries).map(Number)) {
    if (seen.has(id) || !media[id]) continue;
    const comp = [], stack = [id];
    while (stack.length) {
      const x = stack.pop(); if (seen.has(x)) continue;
      const m = media[x]; if (!m) continue;
      if (x !== id && !MAIN.has(m.format)) continue;
      seen.add(x); if (m.status !== 'CANCELLED' || entries[x]) comp.push(m);
      for (const n of links(m)) if (!seen.has(n)) stack.push(n);
    }
    if (comp.length) out.push(makeGroup(comp));
  }
  return out;
}
function makeGroup(comp) {
  comp.sort((a, b) => dateKey(a) - dateKey(b));
  let tv = 0;
  const seasons = comp.map(m => {
    const e = entries[m.id], st = seasonState(m);
    const label = m.format === 'MOVIE' ? 'Film' : 'Saison ' + (++tv);
    return { m, e, st, label, seen: st !== 'ann' && isSeen(m, e), part: !!e && (e.progress || 0) > 0 && !isSeen(m, e) };
  });
  const first = seasons[0].m, rel = seasons.filter(s => s.st !== 'ann');
  const seenN = rel.filter(s => s.seen).length, started = rel.some(s => s.seen || s.part);
  const ann = seasons.find(s => s.st === 'ann'), air = seasons.find(s => s.st === 'air');
  const probable = !ann && !air && seasons.some(s => s.m.src === 'RELEASING');
  const cat = !started ? 'todo' : seenN < rel.length ? 'watching' : (ann || air || probable) ? 'waiting' : 'done';
  const updated = Math.max(0, ...seasons.map(s => s.e?.updatedAt || 0));
  const genres = [...new Set(comp.flatMap(m => m.genres))].slice(0, 5);
  return { root: first.id, title: first.title, romaji: first.romaji, cover: first.cover, color: first.color, banner: first.banner || '', seasons, rel, seenN, ann, air, probable, cat, updated, genres, years: yearsOf(comp) };
}
function yearsOf(comp) { const ys = comp.map(m => m.year).filter(Boolean); if (!ys.length) return ''; const a = Math.min(...ys), b = Math.max(...ys); return a === b ? String(a) : a + '–' + b; }
const fmtDate = ts => new Date(ts * 1000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
const fmtStart = s => s?.year ? (s.month ? new Date(s.year, s.month - 1, s.day || 1).toLocaleDateString('fr-FR', s.day ? { day: 'numeric', month: 'long', year: 'numeric' } : { month: 'long', year: 'numeric' }) : String(s.year)) : '';
function badge(g) {
  if (g.cat === 'watching') {
    const s = g.seasons.find(x => x.st !== 'ann' && !x.seen);
    if (s && s.st === 'air' && s.e && (s.e.progress || 0) > 0) { const n = aired(s.m) - (s.e.progress || 0); if (n > 0) return n + ' nouvel' + (n > 1 ? 's épisodes' : ' épisode') + ' à voir'; }
    return `${g.seenN} sur ${g.rel.length} vu${g.seenN > 1 ? 's' : ''}`;
  }
  if (g.cat === 'todo') return g.rel.length + (g.rel.length > 1 ? ' saisons à voir' : ' saison à voir');
  if (g.cat === 'done') return 'Terminé';
  if (g.air) return 'En cours de diffusion' + (g.air.m.next ? ', ép. ' + g.air.m.next.episode + ' le ' + fmtDate(g.air.m.next.airingAt) : '');
  if (g.ann) return g.ann.label + ' annoncée' + (fmtStart(g.ann.m.start) ? ' pour ' + fmtStart(g.ann.m.start) : '');
  return 'Suite pas encore annoncée';
}
function strip(g, big) {
  const segs = g.seasons.slice(0, 16).map(s => `<span class="seg ${s.st === 'ann' ? 'ann' : s.seen ? 'seen' : s.st === 'air' ? 'air' : ''}"></span>`);
  if (g.probable) segs.push('<span class="seg maybe"></span>');
  return `<div class="strip ${big ? 'big' : ''}" aria-hidden="true">${segs.join('')}</div>`;
}
const onCR = g => g.seasons.some(s => s.m.links.some(l => /crunchyroll/i.test(l.site)));

/* ---------- writes ---------- */
async function saveEntry(mid, patch) {
  const prev = entries[mid], next = { ...(prev || {}), ...patch, updatedAt: Math.floor(now() / 1000) };
  entries[mid] = next; saveEntries();
  if (!token) return;
  try {
    const d = await gql('mutation($m:Int,$s:MediaListStatus,$p:Int,$n:String){SaveMediaListEntry(mediaId:$m,status:$s,progress:$p,notes:$n){id status progress notes updatedAt}}', { m: +mid, s: next.status, p: next.progress || 0, n: next.notes || '' });
    entries[mid] = { ...next, ...d.SaveMediaListEntry }; saveEntries();
  } catch (e) {
    if (prev) entries[mid] = prev; else delete entries[mid];
    saveEntries(); render(); toast(errText(e)); if (e.code === 'auth') logout(true);
    throw e;
  }
}
async function removeEntry(mid) {
  const e = entries[mid]; delete entries[mid]; saveEntries();
  if (token && e?.id) { try { await gql('mutation($id:Int){DeleteMediaListEntry(id:$id){deleted}}', { id: e.id }); } catch (err) { entries[mid] = e; saveEntries(); toast(errText(err)); throw err; } }
}
function seenPatch(m) { return m.status === 'RELEASING' ? { status: 'CURRENT', progress: aired(m) } : { status: 'COMPLETED', progress: m.episodes || 0 }; }
async function toggleSeason(root, mid, on) {
  const g = buildGroups().find(x => x.root === root), m = media[mid]; if (!g || !m) return;
  const before = g.cat;
  try {
    if (on) await saveEntry(mid, seenPatch(m));
    else await saveEntry(mid, { status: 'PLANNING', progress: 0 });
  } catch { return; }
  render(); drawDetail();
  const after = buildGroups().find(x => x.root === root)?.cat;
  if (after && after !== before) toast(`Rangé dans « ${CAT[after].l} »`);
}
// Add a franchise: the seasons ticked as seen, else the first one as « à regarder ».
async function addFranchise(ids, seenIds) {
  const seenSet = new Set(seenIds.map(Number));
  for (const id of ids) if (seenSet.has(id)) await saveEntry(id, seenPatch(media[id]));
  if (!ids.some(id => seenSet.has(id))) await saveEntry(ids[0], { status: 'PLANNING', progress: 0 });
}
function chainOf(id) {
  const comp = [], seen = new Set(), stack = [Number(id)];
  while (stack.length) { const x = stack.pop(); if (seen.has(x)) continue; seen.add(x); const m = media[x]; if (!m) continue; if (x !== +id && !MAIN.has(m.format)) continue; if (m.status !== 'CANCELLED') comp.push(m); for (const n of links(m)) stack.push(n); }
  return comp.sort((a, b) => dateKey(a) - dateKey(b));
}

/* ---------- sync ---------- */
async function pull(quiet) {
  if (syncing) return; syncing = true; setSync();
  try {
    if (token) {
      if (!viewer) { const v = await gql('{Viewer{id name}}'); viewer = v.Viewer; LS.set('ma.viewer', viewer); }
      const d = await gql(`query($u:Int){MediaListCollection(userId:$u,type:ANIME){lists{isCustomList entries{id mediaId status progress notes updatedAt media{${FIELDS}}}}}}`, { u: viewer.id });
      const ne = {};
      for (const l of d.MediaListCollection.lists || []) if (!l.isCustomList) for (const e of l.entries) {
        ne[e.mediaId] = { id: e.id, status: e.status, progress: e.progress, notes: e.notes || '', updatedAt: e.updatedAt };
        media[e.mediaId] = slim(e.media);
      }
      entries = ne; saveEntries(); saveMedia();
    }
    await expand(Object.keys(entries));
    lastPull = now(); syncErr = '';
  } catch (e) {
    syncErr = errText(e); if (e.code === 'auth') logout(true);
    if (!quiet) toast(syncErr);
  } finally { syncing = false; setSync(); render(); if (openRoot) drawDetail(); }
}
function setSync() {
  const dot = $('dot'), n = buildGroups().length;
  dot.className = 'dot' + (syncing ? ' busy' : token && !syncErr ? '' : ' off');
  $('sync').textContent = syncing ? 'Synchronisation…' : syncErr ? syncErr : token ? `Synchronisée avec AniList (${viewer?.name || 'ton compte'}), ${n} animé${n > 1 ? 's' : ''}` : `Sur cet appareil seulement, ${n} animé${n > 1 ? 's' : ''} : touche ici pour synchroniser`;
}
function logout(expired) {
  token = null; viewer = null; LS.del('ma.token'); LS.del('ma.viewer');
  if (expired) syncErr = 'Connexion AniList expirée : touche ici pour reconnecter.';
  setSync();
}

/* ---------- board ---------- */
function visible() {
  const q = $('q').value.trim().toLowerCase();
  let gs = buildGroups();
  if (q) gs = gs.filter(g => (g.title + ' ' + g.romaji).toLowerCase().includes(q));
  gs.sort($('sort').value === 'az' ? (a, b) => a.title.localeCompare(b.title, 'fr') : (a, b) => b.updated - a.updated);
  return gs;
}
function poster(g, small) {
  return `<div class="poster" style="--pc:${esc(g.color || '#2b3a5e')}">${g.cover ? `<img src="${esc(g.cover)}" alt="" loading="lazy" onerror="this.remove()">` : ''}${small ? '' : `<span class="yr">${esc(g.years)}</span><span class="ttl">${esc(short(g.title))}</span>`}</div>`;
}
function card(g) {
  return `<button class="card" type="button" data-root="${g.root}" style="--c:var(--c-${g.cat})">${poster(g)}
    <div class="meta">${strip(g)}<small>${esc(badge(g))}</small><div class="tags">${onCR(g) ? '<span class="tag cr">Crunchyroll</span>' : ''}</div></div></button>`;
}
function render() {
  const all = buildGroups(), cnt = Object.fromEntries(CATS.map(c => [c.k, 0]));
  for (const g of all) cnt[g.cat]++;
  $('tabs').innerHTML = `<button class="tab" type="button" data-f="all" aria-pressed="${filter === 'all'}">Tout<sup>${all.length}</sup></button>` +
    CATS.map(c => `<button class="tab" type="button" data-f="${c.k}" aria-pressed="${filter === c.k}" style="--c:var(--c-${c.k})"><span class="sw"></span>${c.l}<sup>${cnt[c.k]}</sup></button>`).join('');
  if (!all.length) {
    $('board').innerHTML = syncing && token ? '<div class="empty"><div class="wait" style="justify-content:center"><span class="spin"></span> Chargement de ta liste…</div></div>'
      : `<div class="empty"><div class="strip"><span class="seg seen"></span><span class="seg seen"></span><span class="seg air"></span><span class="seg ann"></span></div>
      <h2>Ta liste est vide</h2><p>Ajoute ton premier animé, ou colle d'un coup la liste que tu gardes dans tes notes.</p>
      <div class="row" style="justify-content:center;margin-top:22px"><button class="btn main" type="button" data-add="one">Ajouter un animé</button><button class="btn ghost" type="button" data-add="many">Coller ma liste</button></div>
      ${token ? '' : '<p style="margin-top:18px"><button class="btn ghost sm" type="button" data-account>Synchroniser avec mes autres appareils</button></p>'}</div>`;
  } else {
    const gs = visible(), cats = filter === 'all' ? CATS : CATS.filter(c => c.k === filter);
    $('board').innerHTML = cats.map(c => {
      const xs = gs.filter(g => g.cat === c.k); if (!xs.length && filter === 'all') return '';
      return `<section class="cat" style="--c:var(--c-${c.k})"><div class="cat-h"><h2>${c.l}</h2><span class="n">${xs.length}</span><small>${c.d}</small></div>
      ${xs.length ? `<div class="grid">${xs.map(card).join('')}</div>` : "<p class=\"muted\">Rien ici pour l'instant.</p>"}</section>`;
    }).join('') || '<p class="empty muted">Aucun animé ne correspond à ta recherche.</p>';
  }
  setSync();
}

/* ---------- detail ---------- */
function openDetail(root) { openRoot = +root; drawDetail(); if (!$('detail').open) $('detail').showModal(); }
function drawDetail() {
  const g = buildGroups().find(x => x.root === openRoot), d = $('detail');
  if (!g) { if (d.open) d.close(); return; }
  const focused = document.activeElement?.id === 'dNotes', old = $('dNotes')?.value;
  const rootM = media[g.root], noteMid = (g.seasons.find(s => s.e) || g.seasons[0]).m.id;
  const sites = new Map();
  for (const s of g.seasons) for (const l of s.m.links) {
    const k = l.site.toLowerCase(); if (!sites.has(k)) sites.set(k, { site: l.site, url: l.url, langs: new Set(), seasons: [] });
    const x = sites.get(k); if (l.lang) x.langs.add(l.lang); if (!x.seasons.includes(s.label)) x.seasons.push(s.label);
  }
  const where = [...sites.values()].sort((a, b) => (/crunchyroll/i.test(b.site) ? 1 : 0) - (/crunchyroll/i.test(a.site) ? 1 : 0));
  const LANG = { French: 'français', English: 'anglais', Japanese: 'japonais', Spanish: 'espagnol', German: 'allemand', Italian: 'italien', Portuguese: 'portugais' };
  const nextTxt = g.air ? `${g.air.label} en diffusion` + (g.air.m.next ? `, épisode ${g.air.m.next.episode} le ${fmtDate(g.air.m.next.airingAt)}` : '')
    : g.ann ? `${g.ann.label} annoncée` + (fmtStart(g.ann.m.start) ? ` pour ${fmtStart(g.ann.m.start)}` : ', date pas encore connue')
    : g.probable ? "Pas encore annoncée, mais l'œuvre originale continue" : 'Aucune suite prévue';
  const desc = rootM?.desc || '';
  d.innerHTML = `<div class="dh ${g.banner || g.cover ? 'photo' : ''}" style="--c:#fff">${g.banner || g.cover ? `<img class="bg" src="${esc(g.banner || g.cover)}" alt="">` : ''}
    <h2 id="dTitle">${esc(g.title)}</h2><p>${esc([g.romaji !== g.title ? g.romaji : '', g.years].filter(Boolean).join('  /  '))}</p>${strip(g, true)}
    <button class="x" type="button" data-close aria-label="Fermer">×</button></div>
  <div class="db" style="--c:var(--c-${g.cat})">
    <div class="row"><span class="pill">${CAT[g.cat].l}</span><span class="muted">${esc(badge(g))}</span></div>
    ${desc ? `<div><p style="margin:0;white-space:pre-line">${esc(desc)}</p><p class="muted" style="margin:6px 0 0">Résumé d'AniList, en anglais. <a href="https://translate.google.com/?sl=en&tl=fr&op=translate&text=${encodeURIComponent(desc.slice(0, 1400))}" target="_blank" rel="noopener">Le traduire en français</a></p></div>` : ''}
    <div><div class="row" style="justify-content:space-between;margin-bottom:10px"><h3 style="margin:0">Saisons</h3>
      ${g.rel.length > 1 ? '<div class="row"><button class="btn sm ghost" type="button" id="dAll">Tout cocher</button></div>' : ''}</div>
      <div class="seasons">${g.seasons.map(s => {
        const sub = [s.m.title !== g.title ? s.m.title : '', s.m.year, s.m.episodes ? s.m.episodes + ' épisodes' : ''].filter(Boolean).join(', ');
        const tag = s.st === 'ann' ? 'Annoncée' + (fmtStart(s.m.start) ? '<br>' + esc(fmtStart(s.m.start)) : '') : s.st === 'air' ? 'En diffusion' + (s.m.next ? `<br>ép. ${s.m.next.episode} le ${esc(fmtDate(s.m.next.airingAt))}` : '') : '';
        return `<label class="season ${s.st === 'ann' ? 'ann' : ''} ${s.st === 'air' ? 'air' : ''}"><input type="checkbox" data-mid="${s.m.id}" ${s.seen ? 'checked' : ''} ${s.st === 'ann' ? 'disabled' : ''} aria-label="${esc(s.label)} vue">
        ${s.m.cover ? `<img src="${esc(s.m.cover)}" alt="" loading="lazy">` : ''}<span><span class="sn">${esc(s.label)}</span><span class="sd">${esc(sub)}</span></span><span class="st">${tag}</span></label>`;
      }).join('')}</div>
      <p class="legend">La frise sous l'affiche : barre pleine, saison vue ; à moitié pleine, saison en cours de diffusion pas encore cochée ; vide, sortie mais pas vue ; en tirets, annoncée ; en pointillés, suite probable mais pas encore annoncée.</p>
    </div>
    <dl class="info">
      <dt>Suite</dt><dd>${esc(nextTxt)}</dd>
      <dt>Catégorie</dt><dd>${esc(g.genres.join(', ') || 'Inconnue')}</dd>
    </dl>
    <div><h3>Où regarder</h3>${where.length ? `<div class="where">${where.map(w => `<a class="${/crunchyroll/i.test(w.site) ? 'cr' : ''}" href="${esc(w.url)}" target="_blank" rel="noopener">${esc(w.site)}<span>${esc(w.seasons.join(', '))}${w.langs.size ? ', ' + esc([...w.langs].map(l => LANG[l] || l).join(', ')) : ''}</span></a>`).join('')}</div>
      <p class="muted" style="margin:8px 0 0">La VF et les sous-titres dépendent de la plateforme et de ton pays : vérifie sur la page de l'animé.</p>` : '<p class="muted" style="margin:0">Aucune plateforme de streaming connue pour cet animé.</p>'}</div>
    <div><h3><label for="dNotes">Mes notes</label></h3><textarea id="dNotes" data-mid="${noteMid}" placeholder="Où j'en suis, mon avis…"></textarea></div>
    <div class="row">
      <a class="btn sm ghost" href="${esc(rootM?.url || 'https://anilist.co')}" target="_blank" rel="noopener">Voir sur AniList</a>
      <button class="btn sm ghost" type="button" id="dDel" style="margin-inline-start:auto">Retirer de ma liste</button>
    </div>
  </div>`;
  const n = $('dNotes'); n.value = focused ? old : (entries[noteMid]?.notes || ''); if (focused) n.focus();
}
let noteT;
$('detail').addEventListener('input', e => {
  if (e.target.id !== 'dNotes') return;
  clearTimeout(noteT); const mid = +e.target.dataset.mid, v = e.target.value;
  noteT = setTimeout(() => saveNote(mid, v), 900);
});
async function saveNote(mid, v) {
  const e = entries[mid]; if ((e?.notes || '') === v) return;
  try { await saveEntry(mid, e ? { notes: v } : { status: 'PLANNING', progress: 0, notes: v }); } catch { }
}
$('detail').addEventListener('change', e => { const t = e.target; if (t.dataset.mid && t.type === 'checkbox') toggleSeason(openRoot, +t.dataset.mid, t.checked); });
$('detail').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.close != null) { $('detail').close(); return; }
  if (t.id === 'dAll') {
    const g = buildGroups().find(x => x.root === openRoot); if (!g) return;
    t.disabled = true;
    try { for (const s of g.seasons) if (s.st !== 'ann' && !s.seen) await saveEntry(s.m.id, seenPatch(s.m)); } catch { }
    render(); drawDetail(); toast('Toutes les saisons sont cochées');
  }
  if (t.id === 'dDel') {
    if (!t.dataset.sure) { t.dataset.sure = '1'; t.textContent = 'Confirmer : retirer'; t.style.borderColor = 'var(--shu)'; t.style.color = 'var(--shu)'; return; }
    const g = buildGroups().find(x => x.root === openRoot); if (!g) return;
    t.disabled = true;
    try { for (const s of g.seasons) if (entries[s.m.id]) await removeEntry(s.m.id); toast(`« ${g.title} » retiré de ta liste`); $('detail').close(); } catch { }
    render();
  }
});
$('detail').addEventListener('close', () => { const n = $('dNotes'); if (n) { clearTimeout(noteT); saveNote(+n.dataset.mid, n.value); } openRoot = null; });

/* ---------- add one ---------- */
let cands = [], picked = null, reqN = 0;
const wait = t => `<div class="wait"><span class="spin"></span>${esc(t)}</div>`;
async function search(q) {
  const d = await gql('query($s:String){Page(perPage:12){media(search:$s,type:ANIME,isAdult:false,sort:SEARCH_MATCH){id title{romaji english userPreferred} format status episodes seasonYear startDate{year} coverImage{large color} studios(isMain:true){nodes{name}} relations{edges{relationType node{type format}}}}}}', { s: q });
  const all = d.Page.media.map(m => ({ id: m.id, title: m.title.english || m.title.userPreferred || m.title.romaji, romaji: m.title.romaji, year: m.startDate?.year || m.seasonYear, format: m.format, status: m.status, cover: m.coverImage?.large || '', studio: m.studios?.nodes?.[0]?.name || '', sequel: (m.relations?.edges || []).some(e => e.relationType === 'PREQUEL' && e.node?.type === 'ANIME' && MAIN.has(e.node.format)) }));
  const firsts = all.filter(x => !x.sequel);
  return (firsts.length ? firsts : all).slice(0, 8);
}
const FORMAT = { TV: 'série', TV_SHORT: 'série courte', ONA: 'série web', MOVIE: 'film', OVA: 'OAV', SPECIAL: 'spécial' };
$('oneForm').addEventListener('submit', async e => {
  e.preventDefault(); const q = parseLine($('oneTitle').value).title; if (!q) return;
  const my = ++reqN; $('oneGo').disabled = true; picked = null;
  $('oneOut').innerHTML = wait('Je cherche sur AniList…');
  try { cands = await search(q); if (my === reqN) drawCands(q); }
  catch (err) { if (my === reqN) $('oneOut').innerHTML = `<p class="warn">${esc(errText(err))}</p>`; }
  finally { if (my === reqN) $('oneGo').disabled = false; }
});
function drawCands(q) {
  if (!cands.length) { $('oneOut').innerHTML = `<p class="warn">Aucun animé trouvé pour « ${esc(q)} ».</p><p class="muted">Essaie le titre anglais ou japonais.</p>`; return; }
  $('oneOut').innerHTML = `<p class="muted" style="margin:0 0 10px">Lequel est le tien ?</p><div class="cands">${cands.map((c, i) => `<button class="cand" type="button" data-cand="${i}">
    ${c.cover ? `<img src="${esc(c.cover)}" alt="" loading="lazy">` : ''}<span><b>${esc(c.title)}</b><span>${esc([c.romaji !== c.title ? c.romaji : '', c.year, FORMAT[c.format] || '', c.studio].filter(Boolean).join(', '))}</span></span></button>`).join('')}</div>`;
}
async function pick(i) {
  const c = cands[i]; if (!c) return; const my = ++reqN;
  $('oneOut').innerHTML = wait(`Je récupère toutes les saisons de « ${c.title} »…`);
  try {
    await expand([c.id], 0);
    if (my !== reqN) return;
    const chain = chainOf(c.id);
    picked = { ids: chain.map(m => m.id), seen: new Set(chain.filter(m => entries[m.id] && isSeen(m, entries[m.id])).map(m => m.id)) };
    drawPicked();
  } catch (err) { if (my === reqN) $('oneOut').innerHTML = `<p class="warn">${esc(errText(err))}</p>`; }
}
function drawPicked() {
  const chain = picked.ids.map(id => media[id]), g = makeGroup(chain.slice()), dup = chain.some(m => entries[m.id]);
  $('oneOut').innerHTML = `<div style="display:grid;gap:14px;--c:var(--shu)">
    <div class="row" style="flex-wrap:nowrap;align-items:flex-start;gap:14px"><div style="width:96px;flex:none">${poster(g, true)}</div>
      <div><h3 style="font-size:22px;margin:0">${esc(g.title)}</h3><span class="muted">${esc([g.romaji !== g.title ? g.romaji : '', g.years, g.genres.slice(0, 3).join(', ')].filter(Boolean).join('  /  '))}</span></div></div>
    ${dup ? '<p class="warn">Cet animé est déjà dans ta liste : ce que tu coches ici remplace tes saisons vues.</p>' : ''}
    <p class="muted" style="margin:0">Coche ce que tu as déjà vu :</p>
    <div class="seasons">${g.seasons.map(s => `<label class="season ${s.st === 'ann' ? 'ann' : ''} ${s.st === 'air' ? 'air' : ''}"><input type="checkbox" data-pick="${s.m.id}" ${picked.seen.has(s.m.id) ? 'checked' : ''} ${s.st === 'ann' ? 'disabled' : ''}>${s.m.cover ? `<img src="${esc(s.m.cover)}" alt="">` : ''}<span><span class="sn">${esc(s.label)}</span><span class="sd">${esc([s.m.year, s.m.episodes ? s.m.episodes + ' épisodes' : ''].filter(Boolean).join(', '))}</span></span><span class="st">${s.st === 'ann' ? 'Annoncée' : s.st === 'air' ? 'En diffusion' : ''}</span></label>`).join('')}</div>
    <div class="row"><button class="btn sm ghost" type="button" id="pAll">J'ai tout vu</button><button class="btn sm ghost" type="button" id="pNone">Rien vu</button></div>
    <div class="row"><button class="btn main" type="button" id="pAdd">Ajouter à ma liste</button><button class="btn ghost" type="button" id="pBack">Retour aux résultats</button></div></div>`;
}
$('oneOut').addEventListener('change', e => { const id = +e.target.dataset.pick; if (id && picked) e.target.checked ? picked.seen.add(id) : picked.seen.delete(id); });
$('oneOut').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.cand != null) pick(+t.dataset.cand);
  if (t.id === 'pBack') drawCands($('oneTitle').value.trim());
  if (t.id === 'pAll') { picked.ids.forEach(id => media[id].status !== 'NOT_YET_RELEASED' && picked.seen.add(id)); drawPicked(); }
  if (t.id === 'pNone') { picked.seen.clear(); drawPicked(); }
  if (t.id === 'pAdd') {
    t.disabled = true; t.innerHTML = '<span class="spin"></span> Ajout…';
    try {
      for (const id of picked.ids) if (entries[id] && !picked.seen.has(id)) await saveEntry(id, { status: 'PLANNING', progress: 0 });
      await addFranchise(picked.ids, [...picked.seen]);
      const g = buildGroups().find(x => x.seasons.some(s => s.m.id === picked.ids[0]));
      $('add').close(); render(); if (g) toast(`« ${g.title} » ajouté dans « ${CAT[g.cat].l} »`);
    } catch { t.disabled = false; t.textContent = 'Ajouter à ma liste'; }
  }
});
$('add').addEventListener('close', () => { reqN++; cands = []; picked = null; $('oneTitle').value = ''; $('oneOut').innerHTML = ''; $('oneGo').disabled = false; });

/* ---------- add many ---------- */
// A line of a pasted list: drops the tick boxes ([], [ ], [v], (x), ☐, ☑, ✓…) wherever they stand;
// a ticked one ([v], [x], ☑, ✓…) means « seen ».
const MARK = /\[\s*([xXvV✓✔]?)\s*\]|\(\s*([xXvV✓✔]?)\s*\)|[☐☑✅✓✔]\uFE0F?/g;
function parseLine(l) {
  let seen = false;
  let title = l.replace(MARK, (m, a, b) => { if (a || b || /[☑✅✓✔]/.test(m)) seen = true; return ' '; });
  title = title.replace(/^\s*[-*•]\s*/, '');
  title = title.replace(/\s+/g, ' ').trim();
  return { seen, title };
}
let importing = false;
$('manyGo').addEventListener('click', async () => {
  if (importing) return;
  const lines = $('manyText').value.split(/\n/).map(l => l.trim()).filter(Boolean); if (!lines.length) return;
  importing = true; $('manyGo').disabled = true;
  const rows = lines.map(parseLine).filter(r => r.title);
  $('manyOut').innerHTML = rows.map((r, i) => `<div id="mi${i}">${esc(r.title)} <span class="muted">en attente</span></div>`).join('');
  let ok = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], row = $('mi' + i);
    $('manyInfo').innerHTML = `<span class="spin"></span> ${i + 1} sur ${rows.length}`;
    onWait = sec => { $('manyInfo').innerHTML = sec ? `<span class="spin"></span> ${i + 1} sur ${rows.length} : AniList demande une pause, reprise dans ${sec} s` : `<span class="spin"></span> ${i + 1} sur ${rows.length}`; };
    try {
      const res = await search(r.title);
      if (!res.length) { row.innerHTML = `${esc(r.title)} <span class="warn">introuvable</span>`; continue; }
      await expand([res[0].id], 0);
      const chain = chainOf(res[0].id), ids = chain.map(m => m.id);
      await addFranchise(ids, r.seen ? chain.filter(m => m.status !== 'NOT_YET_RELEASED').map(m => m.id) : []);
      const g = buildGroups().find(x => x.seasons.some(s => s.m.id === ids[0]));
      row.innerHTML = `${esc(r.title)} → ${esc(g?.title || res[0].title)} <span class="muted">${esc(g ? CAT[g.cat].l : '')}</span>`; ok++;
      render();
    } catch (err) { row.innerHTML = `${esc(r.title)} <span class="warn">${esc(errText(err))}</span>`; if (err.code === 'net' || err.code === 'auth') break; }
  }
  onWait = null;
  $('manyInfo').textContent = `Terminé : ${ok} sur ${rows.length} ajouté${ok > 1 ? 's' : ''}.`;
  if (ok === rows.length) $('manyText').value = '';
  importing = false; $('manyGo').disabled = false;
});

/* ---------- recommendations ---------- */
$('recBtn').addEventListener('click', async () => {
  const gs = buildGroups(), mine = new Set(gs.flatMap(g => g.seasons.map(s => s.m.id)));
  const base = gs.filter(g => g.cat !== 'todo').sort((a, b) => b.updated - a.updated).slice(0, 6);
  if (!base.length) { $('recOut').innerHTML = '<p class="muted" style="margin-top:16px">Coche d\'abord quelques saisons que tu as vues : les propositions partent de là.</p>'; return; }
  $('recBtn').disabled = true; $('recOut').innerHTML = `<div style="margin-top:18px">${wait('Je cherche…')}</div>`;
  try {
    const ids = base.map(g => (g.rel.at(-1) || g.seasons[0]).m.id);
    const d = await gql('query($ids:[Int]){Page(perPage:10){media(id_in:$ids){id recommendations(sort:RATING_DESC,perPage:10){nodes{rating mediaRecommendation{id title{romaji english userPreferred} format seasonYear startDate{year} coverImage{large color} isAdult genres externalLinks{site} relations{edges{relationType node{type format}}}}}}}}}', { ids });
    const score = new Map();
    for (const m of d.Page.media) {
      const from = base.find(g => g.seasons.some(s => s.m.id === m.id))?.title || '';
      for (const n of m.recommendations?.nodes || []) {
        const r = n.mediaRecommendation; if (!r || r.isAdult || mine.has(r.id)) continue;
        if (!(r.externalLinks || []).some(l => /crunchyroll/i.test(l.site))) continue;
        if ((r.relations?.edges || []).some(e => e.relationType === 'PREQUEL' && e.node?.type === 'ANIME' && MAIN.has(e.node.format))) continue;
        const x = score.get(r.id) || { r, s: 0, from: [] }; x.s += Math.max(1, n.rating || 0); if (from && !x.from.includes(from)) x.from.push(from); score.set(r.id, x);
      }
    }
    const list = [...score.values()].sort((a, b) => b.s - a.s).slice(0, 12);
    if (!list.length) { $('recOut').innerHTML = '<p class="muted" style="margin-top:16px">Rien trouvé sur Crunchyroll pour l\'instant : coche d\'autres animés et réessaie.</p>'; return; }
    $('recOut').innerHTML = `<div class="rgrid">${list.map(({ r, from }) => {
      const g = { title: r.title.english || r.title.userPreferred || r.title.romaji, cover: r.coverImage?.large || '', color: r.coverImage?.color || '', years: r.startDate?.year || '' };
      return `<div class="rec">${poster(g)}<span class="why">Parce que tu as aimé ${esc(from.slice(0, 2).map(t => short(t).replace(/\.$/, '')).join(' et '))}</span><span class="why">${esc((r.genres || []).filter(x => GENRES[x]).slice(0, 3).map(x => GENRES[x]).join(', '))}</span><button class="btn sm ghost" type="button" data-rec="${r.id}">Ajouter à « À regarder »</button></div>`;
    }).join('')}</div>`;
  } catch (err) { $('recOut').innerHTML = `<p class="warn" style="margin-top:16px">${esc(errText(err))}</p>`; }
  finally { $('recBtn').disabled = false; }
});
$('recOut').addEventListener('click', async e => {
  const t = e.target.closest('[data-rec]'); if (!t) return;
  t.disabled = true; t.innerHTML = '<span class="spin"></span>';
  try { await expand([+t.dataset.rec], 0); const ids = chainOf(+t.dataset.rec).map(m => m.id); await addFranchise(ids, []); t.textContent = 'Ajouté'; render(); }
  catch { t.disabled = false; t.textContent = 'Ajouter à « À regarder »'; }
});

/* ---------- account ---------- */
const authUrl = () => clientId ? `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(clientId)}&response_type=token` : '';
// One-tap login works where AniList can send the code straight back: the app's own address, HOME.
const direct = () => !!(CLIENT_ID_DEFAULT && HOME && location.href.startsWith(HOME));
function drawAccount() {
  const b = $('accountBody');
  if (token) {
    b.innerHTML = `<p style="margin:0">Cet appareil est connecté au compte AniList <b>${esc(viewer?.name || '')}</b>. Tout ce que tu coches ici apparaît sur tes autres appareils connectés.</p>
      <div class="row"><button class="btn main" type="button" id="accSync">Synchroniser maintenant</button><button class="btn ghost" type="button" id="accOut">Déconnecter cet appareil</button></div>`;
    return;
  }
  if (direct()) {
    b.innerHTML = `<ol class="steps">
      <li><b>Un compte AniList</b><span class="muted">Si tu n'en as pas encore, crée-en un gratuitement, puis reviens ici.</span><a class="btn ghost sm" href="https://anilist.co/signup" target="_blank" rel="noopener" style="justify-self:start">Créer un compte AniList</a></li>
      <li><b>Connexion</b><span class="muted">AniList te demande ton accord, puis te ramène ici, connecté.</span><button class="btn main" type="button" id="accDirect" style="justify-self:start">Se connecter à AniList</button><span class="muted" id="accInfo"></span></li></ol>`;
    return;
  }
  b.innerHTML = `<ol class="steps">
    <li><b>1. Un compte AniList</b><span class="muted">Si tu n'en as pas encore, crée-en un gratuitement, puis reviens ici.</span><a class="btn ghost sm" href="https://anilist.co/signup" target="_blank" rel="noopener" style="justify-self:start">Créer un compte AniList</a></li>
    <li><b>2. La clé de l'app</b><span class="muted">À faire une seule fois. Sur AniList, va dans Settings, Developer, « Create New Client ». Nom : Mes animés. Redirect URL : <code>https://anilist.co/api/v2/oauth/pin</code>. Enregistre, puis recopie ici le numéro affiché sous « ID ». Sur tes autres appareils, tu recopieras le même numéro.</span>
      <a class="btn ghost sm" href="https://anilist.co/settings/developer" target="_blank" rel="noopener" style="justify-self:start">Ouvrir la page Developer d'AniList</a>
      <input class="txt" id="accClient" inputmode="numeric" placeholder="ID du client, ex. 12345" aria-label="ID du client AniList" value="${esc(clientId)}" autocomplete="off"></li>
    <li><b>3. Connexion</b><span class="muted">Touche le bouton : AniList te demande d'autoriser Mes animés, puis affiche un long code. Copie-le en entier et colle-le ici.</span>
      <a class="btn main sm" id="accLogin" href="${esc(authUrl())}" target="_blank" rel="noopener" style="justify-self:start" ${clientId ? '' : 'aria-disabled="true"'}>Se connecter à AniList</a>
      <textarea id="accToken" rows="3" placeholder="Colle le code d'AniList ici" aria-label="Code de connexion AniList" autocomplete="off" spellcheck="false"></textarea>
      <button class="btn main" type="button" id="accGo" style="justify-self:start">Valider</button><span class="muted" id="accInfo"></span></li></ol>`;
}
// Check a login code, keep it, then send AniList what this device had before, if AniList does not have it yet.
async function connect(v) {
  const localBefore = { ...entries };
  token = v;
  try {
    const d = await gql('{Viewer{id name}}'); viewer = d.Viewer;
    LS.set('ma.token', token); LS.set('ma.viewer', viewer); syncErr = '';
  } catch (err) { token = null; throw err; }
  await pull(true);
  for (const [mid, x] of Object.entries(localBefore).filter(([mid]) => !entries[mid])) { try { await saveEntry(mid, { status: x.status, progress: x.progress || 0, notes: x.notes || '' }); } catch { break; } }
  render(); toast(`Connexion réussie : ${viewer.name}`);
}
$('account').addEventListener('input', e => {
  if (e.target.id === 'accClient') { clientId = e.target.value.replace(/\D/g, ''); LS.set('ma.client', clientId); $('accLogin').href = authUrl(); }
});
$('account').addEventListener('click', async e => {
  const t = e.target.closest('button,a'); if (!t) return;
  if (t.dataset.close != null) { $('account').close(); return; }
  if (t.id === 'accLogin' && !clientId) { e.preventDefault(); $('accClient').focus(); return; }
  if (t.id === 'accDirect') { t.disabled = true; location.href = authUrl(); return; }
  if (t.id === 'accSync') { $('account').close(); pull(); }
  if (t.id === 'accOut') { logout(); drawAccount(); render(); toast('Cet appareil est déconnecté. Ta liste reste sur AniList.'); }
  if (t.id === 'accGo') {
    const v = $('accToken').value.trim().replace(/\s+/g, '');
    if (v.length < 40) { $('accInfo').textContent = "Ce code semble incomplet : copie tout le texte affiché par AniList."; return; }
    t.disabled = true; $('accInfo').innerHTML = '<span class="spin"></span> Vérification…';
    try { await connect(v); $('accToken').value = ''; $('account').close(); }
    catch (err) { t.disabled = false; $('accInfo').textContent = err.code === 'auth' ? "AniList refuse ce code : recommence l'étape 3." : errText(err); }
  }
});

/* ---------- toast & events ---------- */
let toastT;
function toast(msg) { $('toastMsg').textContent = msg; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => $('toast').hidden = true, 3800); }
document.addEventListener('click', e => {
  const c = e.target.closest('.card'); if (c) { openDetail(c.dataset.root); return; }
  const f = e.target.closest('[data-f]'); if (f) { filter = f.dataset.f; render(); return; }
  const ad = e.target.closest('[data-add]'); if (ad) { openAdd(ad.dataset.add); return; }
  if (e.target.closest('[data-account]')) { drawAccount(); $('account').showModal(); }
});
for (const d of [$('add'), $('detail'), $('account')]) d.addEventListener('click', e => { if (e.target === d) d.close(); });
$('add').addEventListener('click', e => { if (e.target.closest('[data-close]')) $('add').close(); });
function openAdd(which) { setTab(which === 'many'); $('add').showModal(); (which === 'many' ? $('manyText') : $('oneTitle')).focus(); }
function setTab(many) { $('tabOne').setAttribute('aria-selected', !many); $('tabMany').setAttribute('aria-selected', many); $('paneOne').hidden = many; $('paneMany').hidden = !many; }
$('addBtn').addEventListener('click', () => openAdd('one'));
$('tabOne').addEventListener('click', () => setTab(false)); $('tabMany').addEventListener('click', () => setTab(true));
$('syncBtn').addEventListener('click', () => { drawAccount(); $('account').showModal(); });
$('q').addEventListener('input', render); $('sort').addEventListener('change', render);
// Stay in step with the other devices: on return to the app, and every 90 s while it is open.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && now() - lastPull > 20e3) pull(true); });
setInterval(() => { if (document.visibilityState === 'visible' && token && !$('detail').open) pull(true); }, 90e3);
// Back from AniList's login page: the code is in the address, after #.
const back = new URLSearchParams(location.hash.slice(1)).get('access_token');
if (back) {
  history.replaceState(null, '', location.pathname + location.search);
  render(); connect(back).catch(err => { syncErr = err.code === 'auth' ? 'AniList a refusé la connexion : touche ici pour réessayer.' : errText(err); setSync(); toast(syncErr); });
} else { render(); pull(true); }
})();
