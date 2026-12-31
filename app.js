/* Mes animés — suivi d'animés, données et synchronisation par AniList (https://anilist.co). */
(() => {
'use strict';
const API = 'https://graphql.anilist.co';
const CLIENT_ID_DEFAULT = '60722';           // l'ID du client API AniList de l'app (sa Redirect URL est HOME)
const HOME = 'https://claud-goat.github.io/mes-animes/';
const VERSION = '20261231151935';   // set by scripts/mettre-en-ligne.mjs at each publish                        // l'adresse où l'app est en ligne, ex. https://pseudo.github.io/mes-animes/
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
  { k: 'todo', l: 'À regarder', d: 'Pas encore commencé.' },
  { k: 'waiting', l: 'À suivre', d: "Tu as tout vu, mais d'autres saisons arrivent ou sont probables." },
  { k: 'done', l: 'Fini', d: "Tout vu, et aucune suite n'est prévue." },
];
const CAT = Object.fromEntries(CATS.map(c => [c.k, c]));
const GENRES = { Action: 'Action', Adventure: 'Aventure', Comedy: 'Comédie', Drama: 'Drame', Ecchi: 'Ecchi', Fantasy: 'Fantasy', Horror: 'Horreur', 'Mahou Shoujo': 'Magical girl', Mecha: 'Mecha', Music: 'Musique', Mystery: 'Mystère', Psychological: 'Psychologique', Romance: 'Romance', 'Sci-Fi': 'Science-fiction', 'Slice of Life': 'Tranche de vie', Sports: 'Sport', Supernatural: 'Surnaturel', Thriller: 'Thriller' };
const MAIN = new Set(['TV', 'TV_SHORT', 'ONA', 'MOVIE']);
const FIELDS = 'id title{romaji english userPreferred} format status episodes seasonYear startDate{year month day} nextAiringEpisode{episode airingAt} coverImage{extraLarge large color} bannerImage duration trailer{id site} genres tags{name rank isMediaSpoiler isAdult} description(asHtml:false) isAdult siteUrl externalLinks{site type language url notes isDisabled} relations{edges{relationType node{id type format status}}}';

/* ---------- state ---------- */
let token = LS.get('ma.token', null), viewer = LS.get('ma.viewer', null), clientId = CLIENT_ID_DEFAULT || LS.get('ma.client', '');
let media = LS.get('ma.media', {});          // id -> fiche AniList (allégée)
let entries = LS.get('ma.entries', {});      // mediaId -> {id, status, progress, notes, updatedAt}
const PAGES = new Set(['cal', 'discover', 'me']);   // pages of their own, beside the list
let filter = 'all', listFilter = 'all', openRoot = null, syncing = false, lastPull = 0, syncErr = '';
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
// Streaming links, kept only for platforms that exist in Belgium (YouTube anime playlists are mostly blocked outside Asia), each pointing at the anime's own page there.
const BE_SITES = /^(crunchyroll|netflix|amazon prime video|prime video|disney plus|disney\+|adn|animation digital network|hidive|max|hbo max|apple tv\+?)$/i;
function fixLink(l) {
  let u; try { u = new URL(String(l.url || '').replace(/^http:\/\//i, 'https://')); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const site = /crunchyroll/i.test(l.site) ? 'Crunchyroll' : l.site;
  if (!BE_SITES.test(site) || l.isDisabled) return null;
  if (/crunchyroll\.com$/i.test(u.hostname)) u.hostname = 'www.crunchyroll.com';                      // beta.crunchyroll.com is gone
  if (/netflix\.com$/i.test(u.hostname)) u.pathname = u.pathname.replace(/^\/[a-z]{2}(-[a-z]{2})?\//i, '/').replace(/^\/watch\//, '/title/'); // the Belgian catalogue, not another country's
  return { site, lang: l.language || '', url: u.href };
}
// The main themes of an anime (AniList tags such as Gore, Survival, Vampire), without spoilers.
const topTags = m => (m.tags || []).filter(t => !t.isMediaSpoiler && !t.isAdult && (t.rank || 0) >= 60).sort((a, b) => b.rank - a.rank).slice(0, 10).map(t => t.name);
function slim(m) {
  const edges = m.relations?.edges || [];
  return {
    id: m.id, title: m.title?.english || m.title?.userPreferred || m.title?.romaji || '?', romaji: m.title?.romaji || '',
    format: m.format, status: m.status, episodes: m.episodes || null, year: m.startDate?.year || m.seasonYear || null,
    start: m.startDate || {}, next: m.nextAiringEpisode || null,
    cover: m.coverImage?.extraLarge || m.coverImage?.large || '', color: m.coverImage?.color || '', banner: m.bannerImage || '',
    genres: (m.genres || []).filter(g => GENRES[g]).map(g => GENRES[g]), tags: topTags(m), adult: !!m.isAdult, url: m.siteUrl || ('https://anilist.co/anime/' + m.id),
    desc: plainText(m.description).slice(0, 1600),
    links: (m.externalLinks || []).filter(l => l.type === 'STREAMING').map(fixLink).filter(Boolean), v: 5, dur: m.duration || 0, trailer: m.trailer?.id ? { id: String(m.trailer.id), site: m.trailer.site } : null,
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
// Long series that go on under another name are their own anime: Naruto, Naruto Shippuden and Boruto,
// Dragon Ball and Dragon Ball Z, Yu-Gi-Oh! and Yu-Gi-Oh! GX. A cut falls between a series of 100 episodes
// or more and a released sequel whose name differs once years and season numbers are set aside;
// « Gintama' », « Fairy Tail (2014) » or « Attack on Titan Season 2 » stay with the series they continue.
const baseName = t => norm(t).replace(/\b(19|20)\d\d\b/g, ' ').replace(/\b(\d+(st|nd|rd|th) )?(final )?season( \d+)?\b|\b(part|cour) \d+\b/g, ' ')
  .replace(/\s+(\d+|ii|iii|iv|v)$/, '').replace(/\s+/g, ' ').trim();
const apart = (a, b) => !!(a && b && SERIES.has(a.format) && SERIES.has(b.format) && (a.episodes || 0) >= 100 && b.status !== 'NOT_YET_RELEASED'
  && baseName(a.title) !== baseName(b.title) && baseName(a.romaji) !== baseName(b.romaji));
// A one-off special filed by AniList as the start of a very long series (MONSTERS before ONE PIECE) is
// another work: it is not part of that series at all.
// Episodes of a season so far: a long series still on air (ONE PIECE) has no total yet.
const span = x => x.episodes || (x.next?.episode ? x.next.episode - 1 : 0);
const stray = (a, b) => !!(a && b && Math.max(span(a), span(b)) >= 100
  && [a, b].some(x => x.format !== 'TV' && (x.episodes || 99) <= 3)
  && baseName(a.title) !== baseName(b.title) && baseName(a.romaji) !== baseName(b.romaji));
const allLinks = m => (m?.rel || []).filter(r => MAIN.has(r.f) && !stray(m, media[r.id])).map(r => r.id);
const links = m => (m?.rel || []).filter(r => MAIN.has(r.f) && !stray(m, media[r.id]) && !(r.t === 'SEQUEL' ? apart(m, media[r.id]) : apart(media[r.id], m))).map(r => r.id);
// Such a special that came along with its series when the series was added leaves the list. Nothing is ever
// added here: what you remove (Bleach: Thousand-Year Blood War beside Bleach) must stay removed.
async function dropSpecials() {
  for (const id of Object.keys(entries).map(Number)) {
    const m = media[id]; if (!m || m.format === 'TV' || span(m) > 3) continue;
    if ((m.rel || []).some(r => stray(m, media[r.id]) && (entries[r.id] || allLinks(media[r.id]).some(x => entries[x]))) && !allLinks(m).some(x => entries[x])) await removeEntry(id).catch(() => {});
  }
}
// Fetch the seasons around these ones that are not known yet, or are old, until the chain is whole.
async function expand(seeds, maxAge = 12 * 3600e3) {
  const done = new Set();
  for (let round = 0; round < 10; round++) {
    const want = new Set(), seen = new Set(), stack = seeds.map(Number);
    while (stack.length) {
      const x = stack.pop(); if (seen.has(x)) continue; seen.add(x);
      const m = media[x];
      if (!m || ((m.v !== 5 || now() - (m.at || 0) > maxAge) && !done.has(x))) { want.add(x); continue; }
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
  const allGenres = [...new Set(comp.flatMap(m => m.genres))], genres = allGenres.slice(0, 5), tags = [...new Set(comp.flatMap(m => m.tags || []))];
  // The name on the cards drops a long subtitle, unless that leaves the name of the series it continues
  // (« BLEACH: Thousand-Year Blood War » beside « Bleach »).
  const twin = comp.some(m => (m.rel || []).some(r => r.t === 'PREQUEL' && media[r.id] && !comp.includes(media[r.id]) && norm(short(media[r.id].title)) === norm(short(first.title))));
  return { root: first.id, title: first.title, name: twin ? first.title : short(first.title), romaji: first.romaji, cover: first.cover, color: first.color, banner: first.banner || '', seasons, rel, seenN, ann, air, probable, cat, updated, genres, allGenres, tags, years: yearsOf(comp) };
}
function yearsOf(comp) { const ys = comp.map(m => m.year).filter(Boolean); if (!ys.length) return ''; const a = Math.min(...ys), b = Math.max(...ys); return a === b ? String(a) : a + '–' + b; }
const fmtDate = ts => new Date(ts * 1000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
const fmtStart = s => s?.year ? (s.month ? new Date(s.year, s.month - 1, s.day || 1).toLocaleDateString('fr-FR', s.day ? { day: 'numeric', month: 'long', year: 'numeric' } : { month: 'long', year: 'numeric' }) : String(s.year)) : '';
// The season you are at: the one begun last, else the first unseen after those you have seen.
function seasonAt(g) {
  const part = g.rel.filter(s => s.part && s.e.status !== 'DROPPED').sort((a, b) => (b.e.updatedAt || 0) - (a.e.updatedAt || 0))[0];
  return part || g.rel.slice(g.rel.findLastIndex(s => s.seen) + 1)[0] || g.rel.find(s => !s.seen);
}
function badge(g) {
  if (g.cat === 'watching') {
    const s = seasonAt(g), n = epsOut(s.m), p = epsSeenOf(s), film = s.m.format === 'MOVIE';
    if (!p) return s.label + (film ? ' à voir' : ' à commencer');
    if (s.st === 'air' && n > p) return n - p + (n - p > 1 ? ' nouveaux épisodes' : ' nouvel épisode') + ' à voir';
    return `${g.rel.length > 1 ? s.label + ' : ' : ''}${p} épisode${p > 1 ? 's' : ''} sur ${n}`;
  }
  if (g.cat === 'todo') return g.rel.length + (g.rel.length > 1 ? ' saisons à voir' : ' saison à voir');
  if (g.cat === 'done') return 'Terminé';
  if (g.air) return 'En cours de diffusion' + (g.air.m.next ? ', ép. ' + g.air.m.next.episode + ' le ' + fmtDate(g.air.m.next.airingAt) : '');
  if (g.ann) return g.ann.label + (g.ann.m.format === 'MOVIE' ? ' annoncé' : ' annoncée') + (fmtStart(g.ann.m.start) ? ' pour ' + fmtStart(g.ann.m.start) : '');
  return 'Suite pas encore annoncée';
}
function strip(g, big) {
  const segs = g.seasons.slice(0, 16).map(s => {
    const n = epsOut(s.m), p = s.part && n ? Math.max(8, Math.round(100 * epsSeenOf(s) / n)) : 0;   // begun: filled as far as you are
    return `<span class="seg ${s.st === 'ann' ? 'ann' : s.seen ? 'seen' : p ? 'part' : s.st === 'air' ? 'air' : ''}"${p ? ` style="--p:${p}%"` : ''}></span>`;
  });
  if (g.probable) segs.push('<span class="seg maybe"></span>');
  return `<div class="strip ${big ? 'big' : ''}" aria-hidden="true">${segs.join('')}</div>`;
}
/* ---------- Belgium: where each anime really is, from JustWatch ---------- */
// AniList lists the platforms of the whole world. JustWatch knows the catalogue of each country:
// the app asks it for Belgium, which gives the platforms, the direct link, and a summary in French.
// Web pages may not read JustWatch's answers: the phone app asks through Android, the PC app is allowed,
// the test server on this PC passes it on. In a plain browser, the app keeps AniList's information.
const JW = 'https://apis.justwatch.com/graphql', BE_DAYS = 14;
// The country whose catalogue is shown. A list made before this choice existed was made for Belgium.
const LANDS = { BE: ['Belgique', 'en Belgique', 'la Belgique'], FR: ['France', 'en France', 'la France'], CH: ['Suisse', 'en Suisse', 'la Suisse'], LU: ['Luxembourg', 'au Luxembourg', 'le Luxembourg'], CA: ['Canada', 'au Canada', 'le Canada'], MA: ['Maroc', 'au Maroc', 'le Maroc'], DZ: ['Algérie', 'en Algérie', "l'Algérie"], TN: ['Tunisie', 'en Tunisie', 'la Tunisie'], SN: ['Sénégal', 'au Sénégal', 'le Sénégal'] };
function guessLand() {
  if (Object.keys(entries).length || token) return 'BE';
  let z = ''; try { z = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { }
  const byZone = { 'Europe/Brussels': 'BE', 'Europe/Paris': 'FR', 'Europe/Zurich': 'CH', 'Europe/Luxembourg': 'LU', 'Africa/Casablanca': 'MA', 'Africa/Algiers': 'DZ', 'Africa/Tunis': 'TN', 'Africa/Dakar': 'SN' }[z];
  return byZone || (navigator.languages || []).map(l => l.slice(-2)).find(c => LANDS[c]) || 'FR';
}
let land = LANDS[LS.get('ma.land', '')] ? LS.get('ma.land', '') : guessLand();
const inLand = () => LANDS[land][1], ofLand = () => LANDS[land][2];
function drawLand() {
  for (const x of document.querySelectorAll('[data-in]')) x.textContent = inLand();
  for (const x of document.querySelectorAll('[data-of]')) x.textContent = ofLand();
  $('land').innerHTML = Object.entries(LANDS).map(([k, v]) => `<option value="${k}" ${k === land ? 'selected' : ''}>${v[0]}</option>`).join('');
}
// Another country: what was known of the platforms is asked again, there.
function setLand(k) {
  if (!LANDS[k]) return;
  const same = k === land; land = k; LS.set('ma.land', k); drawLand(); if (same) return;
  for (const id of Object.keys(be)) delete be[id];
  LS.set('ma.be', be); jwStop = 0; $('recOut').innerHTML = $('recTop').innerHTML = ''; render();
}
const be = LS.get('ma.be', {});   // AniList id -> { t: when, m: found on JustWatch, fr: summary in French, o: [{ k, n, u }] platforms in Belgium }
let jwStop = 0;   // after a failure, JustWatch is left alone until then: asking again at once would never end
async function jwPost(body) {
  const H = window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.CapacitorHttp;
  if (H) {
    const r = await H.request({ url: JW, method: 'POST', headers: { 'Content-Type': 'application/json' }, data: body });
    if (r.status !== 200) throw new Error('jw ' + r.status);
    return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  }
  const r = await fetch(/^(127\.0\.0\.1|localhost)$/.test(location.hostname) ? '/jw' : JW, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('jw ' + r.status);
  return r.json();
}
// The right title among JustWatch's results: same kind (series or film), same name, the same year give or take one.
function jwMatch(edges, x) {
  const bare = t => String(t || '').replace(/\(\d{4}\)|\(TV\)/gi, '');
  const names = new Set([x.title, x.alt, x.title.split(':')[0], x.alt?.split(':')[0], bare(x.title), bare(x.alt)].map(s => norm(s || '')).filter(n => n.length > 1));
  return edges.map(e => e.node).find(n => (n.objectType === 'MOVIE') === !!x.movie && (!x.year || !n.content?.originalReleaseYear || Math.abs(n.content.originalReleaseYear - x.year) <= 1)
    && [n.content?.title, n.content?.originalTitle, n.content?.title?.split(':')[0]].map(s => norm(s || '')).some(t => names.has(t)));
}
const fieldsJW = c => `edges{node{objectType content(country:${c},language:"fr"){title originalTitle originalReleaseYear shortDescription} offers(country:${c},platform:WEB){monetizationType package{clearName technicalName} standardWebURL} ... on Show{seasons{content(country:${c},language:"fr"){seasonNumber originalReleaseYear} totalEpisodeCount offers(country:${c},platform:WEB,filter:{packages:["prv"]}){standardWebURL}}}}}`;
// Ask for the anime not checked these last two weeks, 15 at a time. Returns how many it checked.
async function beLook(items) {
  if (now() < jwStop) return 0;
  const c = land;
  const fresh = Date.now() - BE_DAYS * 864e5, seen = new Set();
  const need = items.filter(x => x && x.id && x.title && !(be[x.id]?.t > fresh && (be[x.id].v === 2 || !be[x.id].o.some(y => y.k === PRIME))) && !seen.has(x.id) && seen.add(x.id));
  const parts = []; for (let i = 0; i < need.length; i += 15) parts.push(need.slice(i, i + 15));
  try {
    for (let i = 0; i < parts.length; i += 3) await Promise.all(parts.slice(i, i + 3).map(async part => {
      const q = `query(${part.map((_, j) => `$q${j}:String!`).join(',')}){${part.map((_, j) => `a${j}:popularTitles(country:${c},first:4,filter:{searchQuery:$q${j}}){${fieldsJW(c)}}`).join(' ')}}`;
      const d = await jwPost({ query: q, variables: Object.fromEntries(part.map((x, j) => [`q${j}`, x.title])) });
      if (c !== land) return;   // the country changed meanwhile
      part.forEach((x, j) => {
        const n = jwMatch(d.data?.[`a${j}`]?.edges || [], x), o = [];
        for (const f of n?.offers || []) {
          const k = f.package?.technicalName || '';
          if (!['FLATRATE', 'FREE', 'ADS'].includes(f.monetizationType) || (/^amazon/.test(k) && k !== 'amazonprimevideo') || /withads$/.test(k) || o.some(y => y.k === k)) continue;
          o.push({ k, n: f.package.clearName, u: f.standardWebURL });
        }
        const ss = !o.some(y => y.k === PRIME) ? [] : (n.seasons || []).filter(z => z.content?.seasonNumber > 0).sort((a, b) => a.content.seasonNumber - b.content.seasonNumber)
          .map(z => ({ n: z.content.seasonNumber, y: z.content.originalReleaseYear || 0, e: z.totalEpisodeCount || 0, u: z.offers?.[0]?.standardWebURL || '' }));
        be[x.id] = { v: 2, t: Date.now(), m: !!n, fr: n?.content?.shortDescription || '', o, ...(ss.some(z => z.u) ? { s: ss } : {}) };
      });
    }));
  } catch { jwStop = now() + 10 * 60e3; }
  finally {
    const keys = Object.keys(be); if (keys.length > 600) keys.sort((a, b) => be[a].t - be[b].t).slice(0, keys.length - 600).forEach(k => delete be[k]);
    LS.set('ma.be', be);
  }
  return need.length;
}
const beOf = id => (be[id]?.m ? be[id] : null);

/* ---------- streaming buttons: the page of the anime, never an episode ---------- */
// JustWatch's Crunchyroll link plays the first episode. AniList has the page of the series, often under an old
// address (crunchyroll.com/one-piece) that sends on to /series/…: for these, the page it leads to. Crunchyroll
// has no address for one season; Prime Video has one per season, Netflix and Disney+ one per anime.
const PRIME = 'amazonprimevideo';
const CR_PAGES = {
  'code-geass': 'GY2P9ED0Y',
  'arifureta-from-commonplace-to-worlds-strongest': 'G4PH0WXD1', 'attack-on-titan': 'GR751KNZY',
  'banished-from-the-heros-party-i-decided-to-live-a-quiet-life-in-the-countryside': 'G9VHN974E', 'black-butler': 'GYQ43P3E6',
  'blue-exorcist': 'G649PJ0JY', 'bofuri-i-dont-want-to-get-hurt-so-ill-max-out-my-defense': 'GKEH2G428',
  'bottom-tier-character-tomozaki': 'GDKHZEWP9', 'bungo-stray-dogs': 'GR5VXQ8PR', 'classroom-of-the-elite': 'GRVN8MNQY',
  'demon-slayer-kimetsu-no-yaiba': 'GY5P48XEY', 'dont-toy-with-me-miss-nagatoro': 'GQWH0M455', 'dr-stone': 'GYEXQKJG6',
  'fairy-tail': 'G6DQDD3WR', 'fire-force': 'GYQWNXPZY', 'goblin-slayer': 'G6VDMN306', 'haganai': 'GYX0PN4MR',
  'haikyu': 'GY8VM8MWY', 'horimiya': 'G9VHN9P43', 'hunter-x-hunter': 'GY3VKX1MR',
  'in-another-world-with-my-smartphone': 'GYQ4ZWV46', 'inspectre': 'GYZJEEQGR',
  'is-it-wrong-to-try-to-pick-up-girls-in-a-dungeon': 'G6DQN9KGR', 'jujutsu-kaisen': 'GRDV0019R',
  'kaguya-sama-love-is-war': 'GRJ0J828Y', 'link-click': 'GP5HJ8E81', 'masamune-kuns-revenge': 'GYX02P3MR',
  'mob-psycho-100': 'GY190DKQR', 'mushoku-tensei-jobless-reincarnation': 'G24H1N3MP', 'my-hero-academia': 'G6NQ5DWZ6',
  'naruto-shippuden': 'GYQ4MW246', 'one-piece': 'GRMG8ZQZR', 'one-punch-man': 'G63K98PZ6', 'rent-a-girlfriend': 'G6QWV3976',
  'saga-of-tanya-the-evil': 'GR9P57W96', 'science-fell-in-love-so-i-tried-to-prove-it': 'G6P5MMXV6',
  'skeleton-knight-in-another-world': 'G8DHV7WJP', 'solo-leveling': 'GDKHZEJ0K', 'spy-x-family': 'G4PH0WXVJ',
  'sword-art-online': 'GR49G9VP6', 'that-time-i-got-reincarnated-as-a-slime': 'GYZJ43JMR',
  'the-ancient-magus-bride': 'GRZXQJJ8Y', 'the-case-study-of-vanitas': 'GEXH3W8DG',
  'the-misfit-of-demon-king-academy': 'GY243NN0R', 'the-rising-of-the-shield-hero': 'G6W4QKX0R',
  'to-your-eternity': 'GG5H5XMWV', 'tokyo-ghoul': 'G6NV7Z50Y', 'tonikawa-over-the-moon-for-you': 'GRWMGGQ86',
  'tower-of-god': 'G6J0G49DR', 'trapped-in-a-dating-sim-the-world-of-otome-games-is-tough-for-mobs': 'G0XHWM0D3',
  'uzaki-chan-wants-to-hang-out': 'GNVHKN7KZ', 'welcome-to-demon-school-iruma-kun': 'G6NVG970Y',
};
function crPage(url) {
  let p; try { p = new URL(url).pathname.split('/').filter(Boolean); } catch { return null; }
  if (/^[a-z]{2}(-[a-z]{2})?$/i.test(p[0] || '')) p.shift();
  if (p[0] === 'series' && p[1]) return { u: 'https://www.crunchyroll.com/series/' + p.slice(1, 3).join('/'), sure: true };
  if (!p[0] || p[0] === 'watch' || p[0] === 'search') return null;
  const k = p[0].toLowerCase().replace(/-dubs$/, '');
  return CR_PAGES[k] ? { u: `https://www.crunchyroll.com/series/${CR_PAGES[k]}/${k}`, sure: true } : { u: 'https://www.crunchyroll.com/' + p[0], sure: false };
}
// The season you are at, or the last one when all is seen.
const seasonNow = g => seasonAt(g) || g.rel[g.rel.length - 1] || g.seasons[0];
function crUrl(g, watch) {
  const i = g.seasons.indexOf(seasonNow(g)), near = [...g.seasons.slice(0, i + 1).reverse(), ...g.seasons.slice(i + 1)];
  const xs = near.flatMap(s => s.m.links.filter(l => /crunchyroll/i.test(l.site))).map(l => crPage(l.url)).filter(Boolean);
  // A film has only its video. Without a known page, the search: better than an episode you did not ask for.
  return (xs.find(x => x.sure) || xs[0])?.u || (g.seasons.every(s => s.m.format === 'MOVIE') && watch) || 'https://www.crunchyroll.com/search?q=' + encodeURIComponent(g.title);
}
// Your season among those of the platform, which are not always cut like AniList's (two halves in one season):
// same number of seasons, else the episode you are at counted from the start, else the only season of that year, if you
// are not past its end.
function platSeason(g, ss) {
  const tv = g.rel.filter(s => s.m.format !== 'MOVIE'), all = g.rel, at = all.indexOf(seasonNow(g));
  const cur = all[at]?.m.format === 'MOVIE' ? all.slice(0, at).reverse().find(s => s.m.format !== 'MOVIE') || tv[0] : all[at];
  if (!cur || !ss?.length) return null;
  const i = tv.indexOf(cur); if (tv.length === ss.length) return ss[i];
  const sum = xs => xs.reduce((a, b) => a + b, 0), mine = sum(tv.map(s => epsOut(s.m))), theirs = sum(ss.map(z => z.e));
  if (mine && Math.abs(mine - theirs) <= mine * .1) {
    let left = sum(tv.slice(0, i).map(s => epsOut(s.m))) + Math.min(epsSeenOf(cur) + 1, epsOut(cur.m) || 1);
    return ss.find(z => (left -= z.e) <= 0) || ss[ss.length - 1];
  }
  const same = ss.filter(z => z.y && z.y === cur.m.year); return same.length === 1 && epsSeenOf(cur) < same[0].e ? same[0] : null;
}
function platLink(g, x) {
  if (x.k === 'crunchyroll') return { u: crUrl(g, x.u) };
  if (x.k === 'netflix') { const id = /\/title\/(\d+)/.exec(x.u)?.[1]; return { u: id ? 'https://www.netflix.com/title/' + id : x.u }; }
  if (x.k === PRIME) { const z = platSeason(g, beOf(g.root)?.s); if (z?.u) return { u: z.u, n: beOf(g.root).s.length > 1 ? z.n : 0 }; }
  return { u: x.u };
}
const beCR = id => { const b = beOf(id); return b ? b.o.some(x => x.k === 'crunchyroll') : null; };   // null : not known
const beItem = g => ({ id: g.root, title: g.title, alt: g.romaji, year: media[g.root]?.year, movie: media[g.root]?.format === 'MOVIE' });
const recItem = r => ({ id: r.id, title: r.title.english || r.title.userPreferred || r.title.romaji, alt: r.title.romaji, year: r.startDate?.year, movie: r.format === 'MOVIE' });
// After each drawing of the list: the anime of the list not checked yet; drawn again when something changed.
let beBusy = false;
async function fillBe() {
  if (beBusy || now() < jwStop) return;
  beBusy = true; let n = 0; const c = land;
  try { n = await beLook(buildGroups().map(beItem)); } finally { beBusy = false; }
  if (n || c !== land) render();
}
/* ---------- translation into French, inside the app ---------- */
// The summary from JustWatch is already in French. For the others, MyMemory translates in a few seconds
// (free, a limited amount each day). A translation is kept on this device.
const trDone = LS.get('ma.tr', {});
async function toFrench(key, text) {
  if (trDone[key]) return trDone[key];
  const parts = []; let cur = '';
  for (const s of text.match(/[^.!?]+[.!?]*\s*/g) || [text]) { if (cur && (cur + s).length > 450) { parts.push(cur); cur = ''; } cur += s; }
  if (cur) parts.push(cur);
  const out = [];
  for (const p of parts) {
    const r = await fetch('https://api.mymemory.translated.net/get?langpair=en%7Cfr&q=' + encodeURIComponent(p.trim().slice(0, 480)));
    const j = await r.json();
    if (j.responseStatus !== 200 || j.quotaFinished) throw new Error('quota');
    out.push(plainText(j.responseData.translatedText));
  }
  const keys = Object.keys(trDone); if (keys.length > 150) delete trDone[keys[0]];
  trDone[key] = out.join(' '); LS.set('ma.tr', trDone);
  return trDone[key];
}
// On Crunchyroll: in Belgium when JustWatch knows the anime, else from AniList's links.
const onCR = g => beCR(g.root) ?? g.seasons.some(s => s.m.links.some(l => /crunchyroll/i.test(l.site)));
// On a streaming platform of Belgium, all of which give French subtitles.
const platsOf = g => beOf(g.root) ? beOf(g.root).o.map(x => x.n) : [...new Set(g.seasons.flatMap(s => s.m.links.map(l => l.site)))];
const onBE = g => platsOf(g).length > 0;

/* ---------- my note, out of 20 ---------- */
// AniList keeps a score from 0 to 100 (shown in the format of the account: out of 10, 100, 5 stars…).
// The note out of 20 typed here is kept as typed, while AniList's score still agrees with it.
const noteOfEntry = e => !e || !e.score ? 0 : e.n20 && Math.abs(e.n20 * 5 - e.score) <= 10 ? e.n20 : Math.max(1, Math.round(e.score / 5));
// A series: the average of the notes of its seasons (one note is given to all of them here).
const noteOf = g => { const ns = g.seasons.map(s => noteOfEntry(s.e)).filter(Boolean); return ns.length ? Math.round(ns.reduce((a, b) => a + b, 0) / ns.length) : 0; };
async function setNote(root, n) {
  const g = buildGroups().find(x => x.root === root); if (!g) return;
  for (const s of g.seasons.filter(x => x.e)) await saveEntry(s.m.id, n ? { score: n * 5, n20: n } : { score: 0, n20: 0 });
}
// How much an anime counts in your taste: more when you loved it, little when you did not like it.
// Never nothing: an anime you did not like still says a bit about what you watch.
const noteW = n => !n ? 1 : n >= 16 ? 1.6 : n >= 13 ? 1.2 : n >= 10 ? 0.8 : 0.35;

/* ---------- writes ---------- */
async function saveEntry(mid, patch) {
  const prev = entries[mid], next = { ...(prev || {}), ...patch, updatedAt: Math.floor(now() / 1000) };
  entries[mid] = next; saveEntries();
  if (!token) return;
  try {
    const sc = next.score != null;
    const d = await gql(`mutation($m:Int,$s:MediaListStatus,$p:Int,$n:String${sc ? ',$r:Int' : ''}){SaveMediaListEntry(mediaId:$m,status:$s,progress:$p,notes:$n${sc ? ',scoreRaw:$r' : ''}){id status progress notes updatedAt}}`, { m: +mid, s: next.status, p: next.progress || 0, n: next.notes || '', ...(sc ? { r: next.score } : {}) });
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
// Episodes of a season that are out (for a season on air, those aired so far), and how many of them are seen.
const epsOut = m => m.status === 'NOT_YET_RELEASED' ? 0 : aired(m);
const epsSeenOf = s => { const n = epsOut(s.m); return s.seen ? n : Math.min(n, s.e?.progress || 0); };
// What is ticked as you watch is counted by year, for « Mon bilan » (adding an anime already seen does not count).
const eplog = LS.get('ma.log', {});
function logEps(mid, n) {
  const y = eplog[new Date().getFullYear()] ??= {}; if (!n) return;
  y[mid] = Math.max(0, (y[mid] || 0) + n); if (!y[mid]) delete y[mid]; LS.set('ma.log', eplog);
}
const seenOfMid = mid => { const m = media[mid], e = entries[mid]; return m ? epsSeenOf({ m, e, seen: m.status !== 'NOT_YET_RELEASED' && isSeen(m, e) }) : 0; };
const openEps = new Set();   // seasons whose episode grid is unfolded, kept open while the sheet redraws
// Seen up to episode k of season mid: all of it is « vue », part of it « en cours », none « à regarder ».
async function setProgress(root, mid, k) {
  const g = buildGroups().find(x => x.root === root), m = media[mid]; if (!g || !m) return;
  const before = g.cat, n = epsOut(m), had = seenOfMid(mid);
  try {
    if (k <= 0) await saveEntry(mid, { status: 'PLANNING', progress: 0 });
    else if (k >= n && m.status !== 'RELEASING') await saveEntry(mid, seenPatch(m));
    else await saveEntry(mid, { status: 'CURRENT', progress: k });
  } catch { return; }
  logEps(mid, seenOfMid(mid) - had);
  render(); drawDetail();
  const after = buildGroups().find(x => x.root === root)?.cat;
  if (after && after !== before) toast(`Rangé dans « ${CAT[after].l} »`);
}
// Season 4 seen means seasons 1 to 3 seen as well. A film is left alone: it can be skipped.
const isFilmS = s => s.m.format === 'MOVIE';
function seasonsUpTo(seasons, mid) {
  const i = seasons.findIndex(s => s.m.id === mid); if (i < 0) return [];
  return isFilmS(seasons[i]) ? [seasons[i]] : seasons.slice(0, i + 1).filter(s => s.st !== 'ann' && !isFilmS(s));
}
// Ticking a season ticks those before it; unticking one changes only that one.
async function toggleSeason(root, mid, on) {
  const g = buildGroups().find(x => x.root === root), m = media[mid]; if (!g || !m) return;
  const before = g.cat, todo = on ? seasonsUpTo(g.seasons, mid).filter(s => !s.seen) : [];
  for (const s of todo) { const b = $('detail').querySelector(`input[type=checkbox][data-mid="${s.m.id}"]`); if (b) b.checked = true; }   // shown at once, saved one by one
  try {
    if (on) for (const s of todo) { const had = seenOfMid(s.m.id); await saveEntry(s.m.id, seenPatch(s.m)); logEps(s.m.id, seenOfMid(s.m.id) - had); }
    else { const had = seenOfMid(mid); await saveEntry(mid, { status: 'PLANNING', progress: 0 }); logEps(mid, -had); }
  } catch { drawDetail(); return; }
  render(); drawDetail();
  const after = buildGroups().find(x => x.root === root)?.cat, moved = after && after !== before ? `rangé dans « ${CAT[after].l} »` : '';
  if (todo.length > 1) toast(`${todo.length} saisons cochées${moved ? ', ' + moved : ''}`);
  else if (moved) toast(moved[0].toUpperCase() + moved.slice(1));
}
// Add a franchise: the seasons ticked as seen, else the first one as « à regarder ».
// Never adds an anime twice: if any of its seasons is already in the list, it changes nothing and says « dup ».
async function addFranchise(ids, seenIds) {
  if (ids.some(id => entries[id])) return 'dup';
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
      const d = await gql(`query($u:Int){MediaListCollection(userId:$u,type:ANIME){lists{isCustomList entries{id mediaId status progress notes updatedAt score(format:POINT_100) media{isFavourite ${FIELDS}}}}}}`, { u: viewer.id });
      const ne = {}, nf = new Set();
      for (const l of d.MediaListCollection.lists || []) if (!l.isCustomList) for (const e of l.entries) {
        const old = entries[e.mediaId], score = e.score || 0;
        ne[e.mediaId] = { id: e.id, status: e.status, progress: e.progress, notes: e.notes || '', updatedAt: e.updatedAt, score, ...(old?.n20 && Math.abs(old.n20 * 5 - score) <= 10 ? { n20: old.n20 } : {}) };
        media[e.mediaId] = slim(e.media); if (e.media.isFavourite) nf.add(e.mediaId);
      }
      entries = ne; saveEntries(); saveMedia();
      if (!favBusy) { favs = nf; saveFavs(); }
    }
    await expand(Object.keys(entries));
    await dropSpecials();
    lastPull = now(); syncErr = '';
  } catch (e) {
    syncErr = errText(e); if (e.code === 'auth') logout(true);
    if (!quiet) toast(syncErr);
  } finally { syncing = false; setSync(); render(); if (openRoot) drawDetail(); if (filter === 'cal') openCal(); else if (LS.get('ma.notif', false)) loadCal().then(scheduleNotifs); }
}
function setSync() {
  const dot = $('dot'), n = buildGroups().length;
  dot.className = 'dot' + (syncing ? ' busy' : token && !syncErr ? '' : ' off');
  $('syncLine').hidden = !n || syncing || (!!token && !syncErr);
  $('syncLine').textContent = syncErr || 'Pas encore synchronisé : connecte ton compte AniList';
  $('syncBtn').title = $('sync').textContent = syncing ? 'Synchronisation…' : syncErr ? syncErr : token ? `Synchronisée avec AniList (${viewer?.name || 'ton compte'}), ${n} animé${n > 1 ? 's' : ''}` : `Sur cet appareil seulement, ${n} animé${n > 1 ? 's' : ''} : touche ici pour synchroniser`;
}
function logout(expired) {
  token = null; viewer = null; LS.del('ma.token'); LS.del('ma.viewer');
  if (expired) syncErr = 'Connexion AniList expirée : touche ici pour reconnecter.';
  setSync();
}

/* ---------- board ---------- */
// The boxes ticked in the filters. Languages add up: « VF » and « VA » shows those dubbed in either.
// Genres narrow down: « Action » and « Romance » shows those that are both. Each menu must be satisfied.
const F = { genre: new Set(), dub: new Set(), sub: new Set() };
const nF = () => F.genre.size + F.dub.size + F.sub.size;
function visible() {
  const q = $('q').value.trim().toLowerCase();
  let gs = buildGroups();
  if (q) gs = gs.filter(g => (g.title + ' ' + g.romaji).toLowerCase().includes(q));
  for (const x of F.genre) gs = gs.filter(g => g.allGenres.includes(x));
  if (F.dub.size) gs = gs.filter(g => g.seasons.some(x => [...F.dub].some(k => dubs[x.m.id]?.[k])));
  if (F.sub.size) gs = gs.filter(g => { const l = subsOf(platsOf(g)).toLowerCase(); return [...F.sub].some(w => l.includes(w)); });
  const so = $('sort').value;
  gs.sort(so === 'az' ? (a, b) => a.title.localeCompare(b.title, 'fr') : so === 'note' ? (a, b) => noteOf(b) - noteOf(a) || b.updated - a.updated : (a, b) => b.updated - a.updated);
  return gs;
}
function poster(g, small, note, fav) {
  return `<div class="poster" style="--pc:${esc(g.color || '#2b3a5e')}">${g.cover ? `<img src="${esc(g.cover)}" alt="" loading="lazy" onerror="this.remove()">` : ''}${small ? '' : `<span class="yr">${esc(g.years)}</span>${fav ? `<span class="hf" title="Favori">${HEART}<span class="vh">Favori</span></span>` : ''}${note ? `<span class="nt" aria-label="Ma note : ${note} sur 20">${note}<small>/20</small></span>` : ''}<span class="ttl">${esc(g.name || g.title)}</span>`}</div>`;
}
/* ---------- languages: dubbing and subtitles ---------- */
// AniList does not say which languages a platform offers, but it credits the voice actors of each dub.
// A French or English cast means that dub exists. Japanese is the original voice of every anime here.
// Subtitles: from the platforms of Belgium (see subsOf).
const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const SUBS = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 12h4M13 12h4M7 15.5h7"/></svg>';
const dubs = LS.get('ma.dubs', {});   // id -> { f: French cast, e: English cast, t: when it was checked }
const DUB_DAYS = 30;
const dubLine = ids => {
  const known = ids.filter(id => dubs[id]); if (!known.length) return '';
  const f = known.some(id => dubs[id].f), e = known.some(id => dubs[id].e);
  return ['Japonais', f && 'français', e && 'anglais'].filter(Boolean).join(', ');
};
// French on every platform but HIDIVE (English only); English on every platform but ADN (French only).
const subsOf = names => { const fr = names.some(n => !/^hidive$/i.test(n)), en = names.some(n => !/^(adn|animation digital network)$/i.test(n)); return [fr && 'Français', en && (fr ? 'anglais' : 'Anglais')].filter(Boolean).join(', '); };
const langBox = (ids, subs) => `<div class="lang" data-ids="${ids.join(',')}"${subs ? ` data-subs="${esc(subs)}"` : ''}>${langHtml(ids, subs)}</div>`;
function langHtml(ids, subs) {
  const d = dubLine(ids);
  return `<span class="ln" title="Doublage"${d ? '' : ' style="visibility:hidden"'}>${MIC}<span><span class="vh">Doublage : </span>${esc(d || 'Japonais')}</span></span>`
    + (subs ? `<span class="ln" title="Sous-titres">${SUBS}<span><span class="vh">Sous-titres : </span>${esc(subs)}</span></span>` : '');
}
// Ask AniList which dubs exist for the anime not checked this month. Returns how many it checked.
async function loadDubs(ids) {
  const fresh = Date.now() - DUB_DAYS * 864e5, need = [...new Set(ids)].filter(id => id && !(dubs[id]?.t > fresh));
  for (let i = 0; i < need.length; i += 25) {
    const part = need.slice(i, i + 25);
    const d = await gql(`query($ids:[Int]){Page(perPage:25){media(id_in:$ids){id characters(sort:ROLE,perPage:4){edges{f:voiceActors(language:FRENCH){id} e:voiceActors(language:ENGLISH){id}}}}}}`, { ids: part });
    for (const id of part) dubs[id] = { f: false, e: false, t: Date.now() };
    for (const m of d.Page.media) { const E = m.characters?.edges || []; dubs[m.id] = { f: E.some(x => x.f?.length), e: E.some(x => x.e?.length), t: Date.now() }; }
    LS.set('ma.dubs', dubs);
    for (const b of document.querySelectorAll('.lang[data-ids]')) b.innerHTML = langHtml(b.dataset.ids.split(',').map(Number), b.dataset.subs || '');
  }
  return need.length;
}
// After each drawing: the anime on screen, and every anime of your list, so that the « doublage » filter knows them all.
let dubBusy = false;
async function fillLangs() {
  if (dubBusy) return;
  dubBusy = true; let n = 0;
  try {
    const shown = [...document.querySelectorAll('.lang[data-ids]')].flatMap(b => b.dataset.ids.split(',').map(Number));
    n = await loadDubs([...shown, ...buildGroups().flatMap(g => g.seasons.map(x => x.m.id))]);
  } catch { /* no line this time; it is asked again next time */ }
  finally { dubBusy = false; }
  if (n && F.dub.size) render();
}
// The platforms under the poster: those of Belgium when JustWatch knows the anime, else Crunchyroll from AniList.
function platTags(g) {
  const b = beOf(g.root);
  if (!b) return onCR(g) ? '<span class="tag cr">Crunchyroll</span>' : '';
  return b.o.slice().sort((x, y) => (y.k === 'crunchyroll') - (x.k === 'crunchyroll')).slice(0, 3).map(x => `<span class="tag${x.k === 'crunchyroll' ? ' cr' : ''}">${esc(x.n)}</span>`).join('');
}
function card(g) {
  const n = noteOf(g);
  return `<button class="card" type="button" data-root="${g.root}" style="--c:var(--c-${g.cat})">${poster(g, false, n, isFav(g))}
    <div class="meta">${strip(g)}<small>${esc(badge(g))}</small><div class="tags">${platTags(g)}</div>${langBox(g.seasons.map(x => x.m.id), subsOf(platsOf(g)))}</div></button>`;
}
/* ---------- phone: search and filters behind their icons ---------- */
function showBar(k, on) {
  const b = document.body.classList;
  b.toggle('show-q', k === 'q' && on); b.toggle('show-f', k === 'f' && on);
  $('qBtn').setAttribute('aria-expanded', b.contains('show-q')); $('fBtn').setAttribute('aria-expanded', b.contains('show-f'));
  if (!b.contains('show-q') && $('q').value) { $('q').value = ''; render(); }   // no search left on without its field
  if (on && k === 'q') $('q').focus();
}
$('qBtn').addEventListener('click', () => showBar('q', !document.body.classList.contains('show-q')));
$('fBtn').addEventListener('click', () => showBar('f', !document.body.classList.contains('show-f')));
const DICE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><g fill="currentColor" stroke="none"><circle cx="8.7" cy="8.7" r="1.4"/><circle cx="15.3" cy="8.7" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="8.7" cy="15.3" r="1.4"/><circle cx="15.3" cy="15.3" r="1.4"/></g></svg>';
const catShut = new Set(LS.get('ma.catShut', []));
document.addEventListener('toggle', e => {
  const d = e.target; if (!d.matches?.('details.cat')) return;
  if (d.open) catShut.delete(d.dataset.cat); else catShut.add(d.dataset.cat);
  LS.set('ma.catShut', [...catShut]);
}, true);
let genreHtml = '';
// A menu of boxes says on its button what is ticked in it: « VF, VA », else its own name.
function menuLabels() {
  for (const d of document.querySelectorAll('.ms')) {
    const l = d.querySelector('[data-l]'), on = [...d.querySelectorAll('input:checked')].map(b => b.dataset.flt === 'genre' ? b.value : b.parentElement.querySelector('span').textContent.split(' (')[0]);
    l.textContent = d.id === 'calF' && on.length > 2 ? `${on.length} animés` : on.join(', ') || l.dataset.l; d.classList.toggle('on', on.length > 0);
  }
}
function render() {
  const all = buildGroups(), cnt = Object.fromEntries(CATS.map(c => [c.k, 0]));
  for (const g of all) cnt[g.cat]++;
  drawRecGenres();
  // Genre filter of the list: the genres found in it, the most frequent first.
  { const n = {}; for (const g of all) for (const x of g.allGenres) n[x] = (n[x] || 0) + 1;
    for (const x of F.genre) if (!n[x]) F.genre.delete(x);
    const html = Object.entries(n).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr')).map(([x, k]) => `<label class="ck"><input type="checkbox" data-flt="genre" value="${esc(x)}"><span>${esc(x)} <small>${k}</small></span></label>`).join('');
    if (html !== genreHtml) $('genreP').innerHTML = genreHtml = html;   // drawn again only when it changes: the box just ticked keeps the focus
    $('genre').hidden = !html;
    for (const b of document.querySelectorAll('[data-flt]')) b.checked = F[b.dataset.flt].has(b.value);
    menuLabels();
    $('fClear').hidden = !nF(); }
  // Totals over the whole list: seen = everything out is seen (Fini and À suivre), not seen = À regarder.
  const seenN = cnt.done + cnt.waiting, pl = (n, one, many) => `${n} ${n > 1 ? many : one}`;
  $('totals').innerHTML = all.length ? `<b>${pl(all.length, 'animé', 'animés')}</b><span><i class="dot" style="--c:var(--c-done)"></i>${pl(seenN, 'vu', 'vus')}</span><span><i class="dot" style="--c:var(--c-watching)"></i>${cnt.watching} en cours</span><span><i class="dot" style="--c:var(--c-todo)"></i>${pl(cnt.todo, 'pas vu', 'pas vus')}</span>` : '';
  $('tabs').innerHTML = `<button class="tab" type="button" data-f="all" aria-pressed="${listFilter === 'all'}">Tout<sup>${all.length}</sup></button>` +
    CATS.map(c => `<button class="tab" type="button" data-f="${c.k}" aria-pressed="${listFilter === c.k}" style="--c:var(--c-${c.k})"><span class="sw"></span>${c.l}<sup>${cnt[c.k]}</sup></button>`).join('');
  const favN = all.filter(isFav).length; if (!favN && listFilter === 'fav') { if (filter === 'fav') filter = 'all'; listFilter = 'all'; }
  if (favN) $('tabs').innerHTML += `<button class="tab" type="button" data-f="fav" aria-pressed="${listFilter === 'fav'}">${HEART}Favoris<sup>${favN}</sup></button>`;
  $('tabs').hidden = !all.length;
  // « Découvrir » is a page of its own: the suggestions, without the list.
  for (const p of PAGES) document.body.classList.toggle(p, filter === p);
  document.body.classList.toggle('page', PAGES.has(filter)); document.body.classList.toggle('none', !all.length);
  for (const b of document.querySelectorAll('[data-page]')) b.setAttribute('aria-pressed', b.dataset.f === (PAGES.has(filter) ? filter : 'list'));
  { const n = nF(); $('fN').textContent = n || ''; $('fN').hidden = !n; $('fBtn').setAttribute('aria-label', 'Filtres et tri' + (n ? `, ${n} actif${n > 1 ? 's' : ''}` : '')); }
  if (!all.length) {
    $('board').innerHTML = syncing && token ? '<div class="empty"><div class="wait" style="justify-content:center"><span class="spin"></span> Chargement de ta liste…</div></div>'
      : `<div class="empty"><div class="strip"><span class="seg seen"></span><span class="seg seen"></span><span class="seg air"></span><span class="seg ann"></span></div>
      <h2>Ta liste est vide</h2><p>Ajoute ton premier animé, ou colle d'un coup la liste que tu gardes dans tes notes.</p>
      <div class="row" style="justify-content:center;margin-top:22px"><button class="btn main" type="button" data-add="one">Ajouter un animé</button><button class="btn ghost" type="button" data-add="many">Coller ma liste</button></div>
      ${token ? '' : '<p style="margin-top:18px"><button class="btn ghost sm" type="button" data-account>Synchroniser avec mes autres appareils</button></p>'}</div>`;
  } else {
    const every = filter === 'all' || filter === 'fav', gs = visible().filter(g => filter !== 'fav' || isFav(g)), cats = every ? CATS : CATS.filter(c => c.k === filter);
    $('board').innerHTML = cats.map(c => {
      const xs = gs.filter(g => g.cat === c.k); if (!xs.length && every) return '';
      const dice = c.k === 'todo' && filter !== 'fav' && cnt.todo > 1 ? `<button class="btn ghost dice" type="button" data-lot>${DICE}On regarde quoi ?</button>` : '';
      const body = xs.length ? `${dice}<div class="grid">${xs.map(card).join('')}</div>` : "<p class=\"muted\">Rien ici pour l'instant.</p>";
      // In « Tout » each category folds away (and stays folded), so the list stays short.
      if (filter === 'all') return `<details class="cat" data-cat="${c.k}" style="--c:var(--c-${c.k})" ${catShut.has(c.k) ? '' : 'open'}><summary class="cat-h"><h2>${c.l}</h2><span class="n">${xs.length}</span><span class="chev" aria-hidden="true"></span><small>${c.d}</small></summary>${body}</details>`;
      return `<section class="cat" style="--c:var(--c-${c.k})"><div class="cat-h"><h2>${c.l}</h2><span class="n">${xs.length}</span><small>${c.d}</small></div>${body}</section>`;
    }).join('') || `<p class="empty muted">Aucun animé ne correspond${nF() > 1 ? ' à tous ces filtres à la fois. Décoches-en un' : nF() ? ' à ce filtre' : ' à ta recherche'}.</p>`;
  }
  drawCal(); drawMe();
  setSync(); fillLangs(); fillBe();
}

/* ---------- detail ---------- */
// Sections of the sheet that fold away. Which ones are open is remembered for every sheet.
const secOpen = { sum: true, seasons: true, info: false, where: true, notes: false, ...LS.get('ma.sections', {}) };
let sumOpen = false;
const sec = (key, title, sub, body) => `<details class="sec" data-sec="${key}" ${secOpen[key] ? 'open' : ''}><summary><span class="sec-t">${title}</span><span class="sec-s">${esc(sub)}</span><span class="chev" aria-hidden="true"></span></summary><div class="sec-b">${body}</div></details>`;
function openDetail(root, from) {
  const was = $('detail').open; if (+root !== openRoot) sumOpen = false; openRoot = +root; drawDetail(); openSheet($('detail')); fitSum(); if (!was) { flyFrom = null; if (from) flyIn(from); }
  const g = buildGroups().find(x => x.root === +root);
  if (g && !beOf(g.root)) beLook([beItem(g)]).then(n => { if (n && beOf(g.root) && openRoot === +root && $('detail').open) { const d = $('detail'), y = d.scrollTop; drawDetail(); d.scrollTop = y; fitSum(); render(); } });
}
function drawDetail() {
  const g = buildGroups().find(x => x.root === openRoot), d = $('detail');
  if (!g) { shut(d); return; }
  const focused = document.activeElement?.id === 'dNotes', old = $('dNotes')?.value;
  const at = $('detail').open ? [...$('detail').querySelectorAll('.eps[open]')].map(d => [d.dataset.eps, d.querySelector('.epgrid').scrollTop]) : [];
  const rootM = media[g.root], noteMid = (g.seasons.find(s => s.e) || g.seasons[0]).m.id;
  const sites = new Map();
  for (const s of g.seasons) for (const l of s.m.links) {
    const k = l.site.toLowerCase(); if (!sites.has(k)) sites.set(k, { site: l.site, url: l.url, langs: new Set(), seasons: [] });
    const x = sites.get(k); if (l.lang) x.langs.add(l.lang); if (!x.seasons.includes(s.label)) x.seasons.push(s.label);
  }
  if (!sites.has('crunchyroll')) sites.set('crunchyroll', { site: 'Crunchyroll', url: 'https://www.crunchyroll.com/search?q=' + encodeURIComponent(g.title), langs: new Set(), seasons: [], search: true });
  else sites.get('crunchyroll').url = crUrl(g, sites.get('crunchyroll').url);
  const where = [...sites.values()].sort((a, b) => (/crunchyroll/i.test(b.site) ? 1 : 0) - (/crunchyroll/i.test(a.site) ? 1 : 0));
  const LANG = { French: 'français', English: 'anglais', Japanese: 'japonais', Spanish: 'espagnol', German: 'allemand', Italian: 'italien', Portuguese: 'portugais' };
  const nextTxt = g.air ? `${g.air.label} en diffusion` + (g.air.m.next ? `, épisode ${g.air.m.next.episode} le ${fmtDate(g.air.m.next.airingAt)}` : '')
    : g.ann ? `${g.ann.label} ${g.ann.m.format === 'MOVIE' ? 'annoncé' : 'annoncée'}` + (fmtStart(g.ann.m.start) ? ` pour ${fmtStart(g.ann.m.start)}` : ', date pas encore connue')
    : g.probable ? "Pas encore annoncée, mais l'œuvre originale continue" : 'Aucune suite prévue';
  const bg = beOf(g.root), frDesc = bg?.fr || trDone['m' + g.root] || '', desc = frDesc || rootM?.desc || '';
  const epTot = g.rel.reduce((t, x) => t + epsOut(x.m), 0), epSeen = g.rel.reduce((t, x) => t + epsSeenOf(x), 0);
  d.innerHTML = `<div class="dh ${g.banner || g.cover ? 'photo' : ''}" style="--c:#fff">${g.banner || g.cover ? `<img class="bg" src="${esc(g.banner || g.cover)}" alt="">` : ''}
    <h2 id="dTitle">${esc(g.title)}</h2><p>${esc([g.romaji !== g.title ? g.romaji : '', g.years].filter(Boolean).join('  /  '))}</p>${strip(g, true)}
    <button class="x" type="button" data-close aria-label="Fermer">×</button></div>
  <div class="db" style="--c:var(--c-${g.cat})">
    <div class="row"><span class="pill">${CAT[g.cat].l}</span><span class="muted">${esc(badge(g))}</span></div>
    <div class="row favs"><button class="btn sm ghost fav" type="button" id="dFav" aria-pressed="${isFav(g)}">${HEART}<span>${isFav(g) ? 'Favori' : 'Mettre en favori'}</span></button>${trailerBtn(g.seasons.map(s => s.m.trailer).find(okTrailer), g.title)}</div>
    ${g.cat === 'todo' ? '' : (() => { const n = noteOf(g); return `<div class="rate"><div class="rh"><label for="dRate">Ma note</label><output id="dRateV" for="dRate">${n ? `${n}<small>/20</small>` : '<small>Pas encore noté</small>'}</output>
      <button class="more" type="button" id="dRateX" ${n ? '' : 'hidden'}>Effacer</button></div>
      <input type="range" id="dRate" min="0" max="20" step="1" value="${n}" data-root="${g.root}" aria-valuetext="${n ? n + ' sur 20' : 'Pas noté'}" class="${n ? '' : 'none'}"></div>`; })()}
    <div class="secs">
    ${sec('seasons', 'Saisons', `${g.seenN} sur ${g.rel.length} vue${g.seenN > 1 ? 's' : ''}${epTot ? `, ${epSeen} sur ${epTot} ép.` : ''}`, `
      <div class="row" style="justify-content:space-between;margin-bottom:10px">${epTot ? `<span class="muted">${epTot} épisodes sortis au total, ${epSeen} vu${epSeen > 1 ? 's' : ''}</span>` : '<span></span>'}
        ${g.rel.length > 1 ? '<button class="btn sm ghost" type="button" id="dAll">Tout cocher</button>' : ''}</div>
      <div class="seasons">${g.seasons.map(s => {
        const n = epsOut(s.m), p = epsSeenOf(s);
        const sub = [s.m.title !== g.title ? s.m.title : '', s.m.year, s.m.episodes ? s.m.episodes + ' épisode' + (s.m.episodes > 1 ? 's' : '') : '', n > 1 && p && !s.seen ? `${p} vu${p > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ');
        // Under the title, on a line of its own: a column at the right was too narrow on a phone.
        const tag = s.st === 'ann' ? (s.m.format === 'MOVIE' ? 'Annoncé' : 'Annoncée') + (fmtStart(s.m.start) ? ' pour ' + esc(fmtStart(s.m.start)) : '') : s.st === 'air' ? 'En diffusion' + (s.m.next ? `, ép. ${s.m.next.episode} le ${esc(fmtDate(s.m.next.airingAt))}` : '') : '';
        return `<div class="sea"><label class="season ${s.st === 'ann' ? 'ann' : ''} ${s.st === 'air' ? 'air' : ''}"><input type="checkbox" data-mid="${s.m.id}" ${s.seen ? 'checked' : ''} ${s.st === 'ann' ? 'disabled' : ''} aria-label="${esc(s.label)} vue">
        ${s.m.cover ? `<img src="${esc(s.m.cover)}" alt="" loading="lazy">` : ''}<span><span class="sn">${esc(s.label)}</span><span class="sd">${esc(sub)}</span>${tag ? `<span class="st">${tag}</span>` : ''}</span></label>
        ${n > 1 ? `<details class="eps" data-eps="${s.m.id}" ${openEps.has(s.m.id) ? 'open' : ''}><summary>Épisodes vus : <b>${p} sur ${n}</b><span class="chev" aria-hidden="true"></span></summary>
          <div class="epgrid" role="group" aria-label="Épisodes de ${esc(s.label)}">${Array.from({ length: n }, (_, k) => `<button type="button" class="ep ${k < p ? 'on' : ''}" data-ep="${k + 1}" data-emid="${s.m.id}" aria-pressed="${k < p}" aria-label="Épisode ${k + 1}">${k + 1}</button>`).join('')}</div>
          <p class="muted" style="margin:6px 0 0;font-size:13px">Touche le dernier épisode que tu as vu : ceux d'avant se cochent aussi.</p></details>` : ''}</div>`;
      }).join('')}</div>`)}
    ${desc ? sec('sum', 'Résumé', desc.split(/[.!?](\s|$)/)[0], `<div class="sum ${sumOpen ? 'open' : ''}"><p class="sumtxt" id="dSum" lang="${frDesc ? 'fr' : 'en'}">${esc(desc)}</p>
      <div class="sum-more">${frDesc ? '<span></span>' : '<button class="more" type="button" id="dTr">Traduire en français</button>'}
      <button class="more" type="button" id="dMore" aria-expanded="${sumOpen}" aria-controls="dSum" hidden>${sumOpen ? 'Réduire' : 'Lire la suite'}</button></div></div>`) : ''}
    ${sec('info', 'Infos', nextTxt, `
      <dl class="info">
        <dt>Suite</dt><dd>${esc(nextTxt)}</dd>
        <dt>Catégorie</dt><dd>${esc(g.genres.join(', ') || 'Inconnue')}</dd>
      </dl>
      <p class="legend">La frise sous l'affiche : barre pleine, saison vue ; remplie en partie, saison commencée ; vide, pas encore vue ; en tirets, annoncée ; en pointillés, suite probable mais pas encore annoncée.</p>`)}
    ${bg ? sec('where', 'Où regarder', bg.o.length ? bg.o.map(x => x.n).join(', ') : 'Pas en streaming ' + inLand(), bg.o.length
      ? `<div class="where">${bg.o.map(x => { const l = platLink(g, x); return `<a class="${x.k === 'crunchyroll' ? 'cr' : ''}" href="${esc(l.u)}" target="_blank" rel="noopener">${esc(x.n)}<span>${l.n ? `S'ouvre à la saison ${l.n}` : `Disponible ${inLand()}`}</span></a>`; }).join('')}</div>
      <p class="muted" style="margin:8px 0 0">D'après JustWatch, pour ${ofLand()}. La VF et les sous-titres dépendent de la plateforme : vérifie sur la page de l'animé.</p>`
      : `<p class="muted" style="margin:0">D'après JustWatch, cet animé n'est sur aucune plateforme de streaming ${inLand()} pour l'instant.</p><div class="where" style="margin-top:8px"><a class="cr" href="https://www.crunchyroll.com/search?q=${encodeURIComponent(g.title)}" target="_blank" rel="noopener">Crunchyroll<span>Chercher quand même</span></a></div>`)
    : sec('where', 'Où regarder', where.some(w => !w.search) ? where.filter(w => !w.search).map(w => w.site).join(', ') : 'Chercher sur Crunchyroll', where.length ? `<div class="where">${where.map(w => `<a class="${/crunchyroll/i.test(w.site) ? 'cr' : ''}" href="${esc(w.url)}" target="_blank" rel="noopener">${esc(w.site)}<span>${w.search ? 'Pas trouvé dans les infos d’AniList : chercher sur Crunchyroll' : esc(w.seasons.join(', '))}${w.langs.size ? ', ' + esc([...w.langs].map(l => LANG[l] || l).join(', ')) : ''}</span></a>`).join('')}</div>
      <p class="muted" style="margin:8px 0 0">La VF et les sous-titres dépendent de la plateforme et de ton pays : vérifie sur la page de l'animé.</p>` : '<p class="muted" style="margin:0">Aucune plateforme de streaming connue pour cet animé.</p>')}
    ${sec('notes', 'Mes notes', (entries[noteMid]?.notes || '').split('\n')[0] || 'Aucune note', `<textarea id="dNotes" data-mid="${noteMid}" aria-label="Mes notes" placeholder="Où j'en suis, mon avis…"></textarea>`)}
    </div>
    <div class="row">
      <a class="btn sm ghost" href="${esc(rootM?.url || 'https://anilist.co')}" target="_blank" rel="noopener">Voir sur AniList</a>
      <button class="btn sm ghost" type="button" id="dDel" style="margin-inline-start:auto">Retirer de ma liste</button>
    </div>
  </div>`;
  const n = $('dNotes'); n.value = focused ? old : (entries[noteMid]?.notes || ''); if (focused) n.focus();
  // Redrawn while open (an episode ticked): each grid of episodes stays where it was.
  for (const [id, y] of at) { const e = $('detail').querySelector(`.eps[data-eps="${id}"] .epgrid`); if (e) { e.scrollTop = y; e.dataset.kept = '1'; } }
  fitSum();
}
// « Lire la suite » shows only when the summary is really cut (measured once the sheet is on screen).
function fitSum() { const sm = $('dSum'); if (sm && sm.clientHeight) $('dMore').hidden = !sumOpen && sm.scrollHeight <= sm.clientHeight + 2; }
let noteT;
$('detail').addEventListener('input', e => {
  if (e.target.id !== 'dNotes') return;
  clearTimeout(noteT); const mid = +e.target.dataset.mid, v = e.target.value;
  noteT = setTimeout(() => saveNote(mid, v), 900);
});
// « Ma note » : the number follows the slider, and the note is saved once the finger lets go.
const showNote = n => { const v = $('dRateV'), r = $('dRate'); if (!v) return; v.innerHTML = n ? `${n}<small>/20</small>` : '<small>Pas encore noté</small>'; r.value = n; r.classList.toggle('none', !n); r.setAttribute('aria-valuetext', n ? n + ' sur 20' : 'Pas noté'); $('dRateX').hidden = !n; };
$('detail').addEventListener('input', e => { if (e.target.id === 'dRate') showNote(+e.target.value); });
$('detail').addEventListener('change', async e => {
  if (e.target.id !== 'dRate') return;
  try { await setNote(+e.target.dataset.root, +e.target.value); } catch { }
  render();
});
$('detail').addEventListener('click', async e => {
  if (e.target.id !== 'dRateX') return;
  const r = $('dRate'); showNote(0);
  try { await setNote(+r.dataset.root, 0); } catch { }
  render(); r.focus();
});
async function saveNote(mid, v) {
  const e = entries[mid]; if ((e?.notes || '') === v) return;
  try { await saveEntry(mid, e ? { notes: v } : { status: 'PLANNING', progress: 0, notes: v }); } catch { }
}
$('detail').addEventListener('click', e => {
  const b = e.target.closest('[data-ep]'); if (!b) return;
  const k = +b.dataset.ep, mid = +b.dataset.emid, p = epsSeenOf(buildGroups().find(x => x.root === openRoot)?.seasons.find(s => s.m.id === mid) || {});
  setProgress(openRoot, mid, k === p ? k - 1 : k);   // the last seen one again: unticks it
});
$('detail').addEventListener('change', e => { const t = e.target; if (t.dataset.mid && t.type === 'checkbox') toggleSeason(openRoot, +t.dataset.mid, t.checked); });
// The grid of episodes scrolls to the last one seen, in its middle.
function toMyEp(grid) {
  const on = grid.querySelectorAll('.ep.on'), b = on[on.length - 1]; if (!b) return;
  const a = grid.getBoundingClientRect(), r = b.getBoundingClientRect();
  grid.scrollTop += r.top - a.top - (grid.clientHeight - r.height) / 2;
}
$('detail').addEventListener('toggle', e => {
  const em = +e.target.dataset?.eps;
  if (em) {
    const d = e.target; if (!d.open) { openEps.delete(em); return; }
    const mine = !openEps.has(em); openEps.add(em);   // unfolded by a touch, not drawn already open
    const grid = d.querySelector('.epgrid'); if (mine || !grid.dataset.kept) toMyEp(grid);
    // Then the sheet, once the grid is unfolded, so that all of it is in view.
    if (mine) setTimeout(() => {
      if (!d.isConnected || !d.open) return;
      const sh = $('detail'), more = d.getBoundingClientRect().bottom + 12 - sh.getBoundingClientRect().bottom;
      if (more > 0) sh.scrollBy({ top: more, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }, 320);
    return;
  }
  const k = e.target.dataset?.sec; if (!k) return;
  if (k === 'sum' && e.target.open) fitSum();
  secOpen[k] = e.target.open; LS.set('ma.sections', secOpen);
}, true);
$('detail').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.id === 'dTr') {
    // Translate the summary here, without leaving the app.
    const root = openRoot, m = media[root]; if (!m?.desc) return;
    t.disabled = true; t.textContent = 'Traduction…';
    try { await toFrench('m' + root, m.desc); if (openRoot === root) { const d = $('detail'), y = d.scrollTop; drawDetail(); d.scrollTop = y; fitSum(); } }
    catch { t.disabled = false; t.textContent = 'Traduction impossible pour l\'instant, réessayer'; }
    return;
  }
  if (t.id === 'dFav') { toggleFav(openRoot); return; }
  if (t.id === 'dMore') {
    // Unfold or fold the summary, its height eased from what it was to what it becomes.
    const p = $('dSum'), h0 = p.getBoundingClientRect().height;
    sumOpen = !sumOpen; p.parentElement.classList.toggle('open', sumOpen);
    t.textContent = sumOpen ? 'Réduire' : 'Lire la suite'; t.setAttribute('aria-expanded', sumOpen);
    const h1 = p.getBoundingClientRect().height;
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) p.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
    return;
  }
  if (t.dataset.close != null) { shut($('detail')); return; }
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
    try { for (const s of g.seasons) if (entries[s.m.id]) await removeEntry(s.m.id); toast(`« ${g.title} » retiré de ta liste`); shut($('detail')); } catch { }
    render();
  }
});
$('detail').addEventListener('close', () => { if ($('detail').open) return;   // a late signal: another anime is open already
  const n = $('dNotes'); if (n) { clearTimeout(noteT); saveNote(+n.dataset.mid, n.value); } openRoot = null; });

/* ---------- add one ---------- */
let cands = [], candsSure = true, picked = null, reqN = 0;
const wait = t => `<div class="wait"><span class="spin"></span>${esc(t)}</div>`;
const CAND = 'id title{romaji english userPreferred} synonyms format status episodes seasonYear startDate{year month} coverImage{large color} studios(isMain:true){nodes{name}} relations{edges{relationType node{type format status episodes title{romaji english} startDate{year month}}}} popularity';
const SERIES = new Set(['TV', 'TV_SHORT', 'ONA']), when = d => (d?.year || 9999) * 100 + (d?.month || 12);
// A sequel: a series (not a film or special) came out before it and AniList calls that one its prequel.
// A sequel is a later series following another one, unless it is an anime of its own (see apart):
// Naruto Shippuden is not hidden behind Naruto, nor Boruto behind Shippuden.
const shapeOf = x => ({ format: x.format, episodes: x.episodes, status: x.status, title: x.title?.english || x.title?.romaji, romaji: x.title?.romaji });
const isSequel = m => (m.relations?.edges || []).some(e => e.relationType === 'PREQUEL' && e.node?.type === 'ANIME' && SERIES.has(e.node.format) && when(e.node.startDate) <= when(m.startDate) && !apart(shapeOf(e.node), shapeOf(m)));
const toCand = m => ({ pop: m.popularity || 0, id: m.id, title: m.title.english || m.title.userPreferred || m.title.romaji, romaji: m.title.romaji, names: [m.title.english, m.title.romaji, ...(m.synonyms || [])].filter(Boolean), year: m.startDate?.year || m.seasonYear, format: m.format, status: m.status, cover: m.coverImage?.large || '', studio: m.studios?.nodes?.[0]?.name || '', sequel: isSequel(m) });
async function search(q) {
  const d = await gql(`query($s:String){Page(perPage:12){media(search:$s,type:ANIME,isAdult:false,sort:SEARCH_MATCH){${CAND}}}}`, { s: q });
  const all = d.Page.media.map(toCand), firsts = all.filter(x => !x.sequel || fitNames(q, x.names) >= 0.97);
  return (firsts.length ? firsts : all).slice(0, 8);
}

/* ---------- spelling: find the anime even when its name is misspelled ---------- */
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const headOf = s => norm(String(s || '').split(/\s*[:：–—]\s|\s-\s/)[0]);
function grams(s) { const t = ' ' + s + ' ', g = new Map(); for (let i = 0; i < t.length - 1; i++) { const k = t.slice(i, i + 2); g.set(k, (g.get(k) || 0) + 1); } return g; }
function dice(A, B, la, lb) { if (!la || !lb) return 0; let n = 0; for (const [k, v] of A) n += Math.min(v, B.get(k) || 0); return 2 * n / (la + lb); }
function lev(a, b) {
  if (a === b) return 0; let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[b.length];
}
// How alike two words are (0 to 1), allowing for typos. Short words must match exactly.
function wordSim(a, b) {
  if (a === b) return 1;
  if (a.length < 3 || b.length < 3) return 0;
  const m = Math.max(a.length, b.length);
  if (Math.abs(a.length - b.length) / m > 0.5) return 0;
  return 1 - lev(a, b) / m;
}
// A prepared name: its words and letter pairs, so many comparisons stay fast.
const prep = s => { const n = norm(s); return { n, w: n.split(' ').filter(Boolean), g: grams(n), l: n.length + 1 }; };
// How well what was typed (q, prepared) fits one name (t, prepared): 0 to 1. memo keeps word scores across names.
function fit(q, t, memo) {
  if (!q.n || !t.n) return 0;
  if (q.n === t.n) return 1;
  let words = 0;
  for (let k = 0; k < q.w.length; k++) {
    const a = q.w[k], seen = memo?.[k]; let best = 0;
    for (const b of t.w) {
      let v = seen?.get(b);
      if (v === undefined) { v = wordSim(a, b); seen?.set(b, v); }
      if (v > best) best = v;
    }
    words += best;
  }
  words = words / q.w.length * (0.75 + 0.25 * Math.min(1, q.w.length / t.w.length));
  return Math.max(dice(q.g, t.g, q.l, t.l), words);
}
// The start of a title (before « : » or « - ») counts a little less than the whole title.
function fitNames(q, names) { const pq = prep(q); let best = 0; for (const nm of names) { best = Math.max(best, fit(pq, prep(nm)), 0.96 * fit(pq, prep(headOf(nm)))); } return best; }
let titles = null;
async function loadTitles() {
  if (titles) return titles;
  try {
    const r = await fetch('titles.json', { cache: 'no-cache' });
    const raw = r.ok ? await r.json() : [];
    titles = raw.map(([id, ro, en, syn, sq], rank) => {
      const v = [], h = [], seen = new Set();
      for (const x of [ro, en, ...syn]) {
        if (!x) continue;
        const f = norm(x), hd = headOf(x);
        if (f && !seen.has(f)) { seen.add(f); v.push(prep(x)); }
        if (hd && !seen.has(hd)) { seen.add(hd); h.push(prep(hd)); }
      }
      return { id, sq, rank, v, h };
    });
  } catch { titles = []; }
  return titles;
}
// Names close to q in the list of well-known anime, the closest first; better-known ones win near-ties.
async function nearby(q, max = 6) {
  const list = await loadTitles(), pq = prep(q), memo = pq.w.map(() => new Map()), hits = [];
  if (!pq.n) return [];
  for (const t of list) {
    let best = 0;
    for (const v of t.v) { const x = fit(pq, v, memo); if (x > best) best = x; }
    for (const v of t.h) { const x = 0.96 * fit(pq, v, memo); if (x > best) best = x; }
    if (best >= 0.5) hits.push({ id: t.id, sq: t.sq && best < 0.97, s: best - t.rank / list.length * 0.15 });
  }
  hits.sort((a, b) => b.s - a.s);
  const firsts = hits.filter(h => !h.sq);
  return (firsts.length ? firsts : hits).slice(0, max);
}
// Looks q up on AniList. sure: the first result is plainly the one typed; otherwise cands holds
// the likeliest ones, misspellings included, for the person to choose.
// « aot s4 », « mha saison 2 », « kny season 3 » : the season is dropped, the whole series is added anyway.
const noSeason = q => q.replace(/[\s,:–-]*\b(?:s|saison|season|part|partie)\s*\d+\s*$/i, '').trim() || q;
// Best match first; names that fit equally well (« JJK » is also an obscure 2025 anime) go to the most popular.
const byFit = (a, b) => (Math.round(b.s * 50) - Math.round(a.s * 50)) || (b.c.pop - a.c.pop);
async function findAnime(q) {
  q = noSeason(q);
  const res = await search(q);
  const scored = res.map(c => ({ c, s: fitNames(q, c.names) })).sort(byFit);
  if (scored.length && scored[0].s >= 0.85) return { sure: true, cands: scored.map(x => x.c) };
  const near = await nearby(q);
  const known = new Set(res.map(c => c.id)), more = near.filter(h => !known.has(h.id)).map(h => h.id);
  let extra = [];
  if (more.length) { const d = await gql(`query($ids:[Int]){Page(perPage:12){media(id_in:$ids,type:ANIME){${CAND}}}}`, { ids: more }); extra = d.Page.media.map(toCand); }
  const all = [...scored, ...extra.map(c => ({ c, s: fitNames(q, c.names) }))].filter(x => x.s >= 0.4 || res.includes(x.c));
  all.sort(byFit);
  const top = all[0]?.s || 0;
  return { sure: false, cands: all.filter((x, k) => k < 2 || x.s >= top - 0.2).slice(0, 5).map(x => x.c) };
}
const FORMAT = { TV: 'série', TV_SHORT: 'série courte', ONA: 'série web', MOVIE: 'film', OVA: 'OAV', SPECIAL: 'spécial' };
$('oneForm').addEventListener('submit', async e => {
  e.preventDefault(); const q = parseLine($('oneTitle').value).title; if (!q) return;
  const my = ++reqN; $('oneGo').disabled = true; picked = null;
  $('oneOut').innerHTML = wait('Je cherche sur AniList…');
  try { const f = await findAnime(q); cands = f.cands; candsSure = f.sure; if (my === reqN) drawCands(q); }
  catch (err) { if (my === reqN) $('oneOut').innerHTML = `<p class="warn">${esc(errText(err))}</p>`; }
  finally { if (my === reqN) $('oneGo').disabled = false; }
});
const inList = () => new Set(buildGroups().flatMap(g => g.seasons.map(s => s.m.id)));
// « Ajouter les N » : every proposal that is not in the list yet, to discover the others too. Shown for 2 or more.
const notMine = cs => { const mine = inList(); return cs.filter(c => !mine.has(c.id)); };
const allBtn = (cs, attr) => { const n = notMine(cs).length; return n > 1 ? `<div class="row" style="margin-top:8px"><button class="btn sm main" type="button" ${attr}>Ajouter les ${n}</button><span class="muted" style="font-size:13px">dans « À regarder »</span></div>` : ''; };
async function addAll(cs, onStep) {
  const done = [], todo = notMine(cs);
  for (const c of todo) {
    if (inList().has(c.id)) continue;           // already came in with a proposal added just before (a film of the same series)
    onStep?.(c, done.length); const r = await addById(c.id, false); if (!r.dup) done.push(r.g?.title || c.title);
  }
  done.same = todo.length - done.length;          // proposals that were part of an anime added just before
  return done;
}
const candList = (cs, attr) => { const mine = inList(); return `<div class="cands">${cs.map((c, i) => `<button class="cand" type="button" ${attr(i, c)}>
    ${c.cover ? `<img src="${esc(c.cover)}" alt="" loading="lazy">` : ''}<span><b>${esc(c.title)}</b><span>${esc([c.romaji !== c.title ? c.romaji : '', c.year, FORMAT[c.format] || '', c.studio].filter(Boolean).join(', '))}</span>${mine.has(c.id) ? '<span class="have">Déjà dans ta liste</span>' : ''}</span></button>`).join('')}</div>`; };
function drawCands(q) {
  if (!cands.length) { $('oneOut').innerHTML = `<p class="warn">Aucun animé trouvé pour « ${esc(q)} ».</p><p class="muted">Vérifie l'orthographe, ou essaie le titre anglais ou japonais.</p>`; return; }
  $('oneOut').innerHTML = `${candsSure ? '<p class="muted" style="margin:0 0 10px">Lequel est le tien ?</p>' : `<p style="margin:0 0 10px"><b>Pas trouvé exactement « ${esc(q)} ».</b> <span class="muted">Tu voulais dire :</span></p>`}${candList(cands, i => `data-cand="${i}"`)}${allBtn(cands, 'id="candAll"')}`;
}
async function pick(i) {
  const c = cands[i]; if (!c) return; const my = ++reqN;
  $('oneOut').innerHTML = wait(`Je récupère toutes les saisons de « ${c.title} »…`);
  try {
    await expand([c.id], 0);
    if (my !== reqN) return;
    const chain = chainOf(c.id);
    picked = { ids: chain.map(m => m.id), seen: new Set(chain.filter(m => entries[m.id] && isSeen(m, entries[m.id])).map(m => m.id)) };
    step(); drawPicked();
  } catch (err) { if (my === reqN) $('oneOut').innerHTML = `<p class="warn">${esc(errText(err))}</p>`; }
}
function drawPicked() {
  const chain = picked.ids.map(id => media[id]), g = makeGroup(chain.slice()), dup = chain.some(m => entries[m.id]);
  $('oneOut').innerHTML = `<div style="display:grid;gap:14px;--c:var(--shu)">
    <div class="row" style="flex-wrap:nowrap;align-items:flex-start;gap:14px"><div style="width:96px;flex:none">${poster(g, true)}</div>
      <div><h3 style="font-size:22px;margin:0">${esc(g.title)}</h3><span class="muted">${esc([g.romaji !== g.title ? g.romaji : '', g.years, g.genres.slice(0, 3).join(', ')].filter(Boolean).join('  /  '))}</span></div></div>
    ${dup ? `<p class="warn">Déjà dans ta liste, dans « ${esc(CAT[(buildGroups().find(x => x.seasons.some(q => picked.ids.includes(q.m.id))) || g).cat].l)} ». Ouvre sa fiche pour changer les saisons vues.</p>
    <div class="row"><button class="btn main" type="button" id="pOpen">Ouvrir sa fiche</button><button class="btn ghost" type="button" id="pBack">Retour aux résultats</button></div></div>` : ''}
    ${dup ? '' : `<p class="muted" style="margin:0">Coche la dernière saison que tu as vue : celles d'avant se cochent aussi.</p>
    <div class="seasons">${g.seasons.map(s => `<label class="season ${s.st === 'ann' ? 'ann' : ''} ${s.st === 'air' ? 'air' : ''}"><input type="checkbox" data-pick="${s.m.id}" ${picked.seen.has(s.m.id) ? 'checked' : ''} ${s.st === 'ann' ? 'disabled' : ''}>${s.m.cover ? `<img src="${esc(s.m.cover)}" alt="">` : ''}<span><span class="sn">${esc(s.label)}</span><span class="sd">${esc([s.m.year, s.m.episodes ? s.m.episodes + (s.m.episodes > 1 ? ' épisodes' : ' épisode') : ''].filter(Boolean).join(', '))}</span></span><span class="st">${s.st === 'ann' ? 'Annoncée' : s.st === 'air' ? 'En diffusion' : ''}</span></label>`).join('')}</div>
    <div class="row"><button class="btn sm ghost" type="button" id="pAll">J'ai tout vu</button><button class="btn sm ghost" type="button" id="pNone">Rien vu</button></div>
    <div class="row"><button class="btn main" type="button" id="pAdd">Ajouter à ma liste</button><button class="btn ghost" type="button" id="pBack">Retour aux résultats</button></div></div>`}`;
}
$('oneOut').addEventListener('change', e => {
  const id = +e.target.dataset.pick; if (!id || !picked) return;
  if (!e.target.checked) { picked.seen.delete(id); return; }
  for (const s of seasonsUpTo(makeGroup(picked.ids.map(x => media[x])).seasons, id)) { picked.seen.add(s.m.id); const b = $('oneOut').querySelector(`input[data-pick="${s.m.id}"]`); if (b) b.checked = true; }
});
$('oneOut').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.cand != null) pick(+t.dataset.cand);
  if (t.id === 'candAll') {
    const q = $('oneTitle').value.trim(), all = cands.slice(), my = ++reqN;
    try {
      const done = await addAll(all, (c, k) => { $('oneOut').innerHTML = wait(`J'ajoute « ${c.title} »… `); });
      if (my !== reqN) return;
      $('oneOut').innerHTML = `<p style="margin:0"><b>${done.length} ajouté${done.length > 1 ? 's' : ''} dans « À regarder » :</b> ${esc(done.join(', '))}.</p>${done.same ? `<p class="muted" style="margin:8px 0 0">${done.same > 1 ? 'Les autres propositions faisaient' : "L'autre proposition faisait"} partie du même animé : ${done.same > 1 ? 'elles sont' : 'elle est'} dans sa fiche.</p>` : ''}<p class="muted" style="margin:8px 0 0">Ouvre leur fiche pour cocher ce que tu as déjà vu.</p>`;
      toast(`${done.length} animé${done.length > 1 ? 's' : ''} ajouté${done.length > 1 ? 's' : ''}`);
    } catch (err) { drawCands(q); toast(errText(err)); }
  }
  if (t.id === 'pBack') { unstep(); picked = null; drawCands($('oneTitle').value.trim()); }
  if (t.id === 'pAll') { picked.ids.forEach(id => media[id].status !== 'NOT_YET_RELEASED' && picked.seen.add(id)); drawPicked(); }
  if (t.id === 'pNone') { picked.seen.clear(); drawPicked(); }
  if (t.id === 'pOpen') {
    const g = buildGroups().find(x => x.seasons.some(q => picked.ids.includes(q.m.id)));
    shut($('add')); if (g) setTimeout(() => openDetail(g.root), 260);
  }
  if (t.id === 'pAdd') {
    t.disabled = true; t.innerHTML = '<span class="spin"></span> Ajout…';
    try {
      await addFranchise(picked.ids, [...picked.seen]);
      const g = buildGroups().find(x => x.seasons.some(s => s.m.id === picked.ids[0]));
      shut($('add')); render(); if (g) toast(`« ${g.title} » ajouté dans « ${CAT[g.cat].l} »`);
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
const fixes = {};             // rows of a pasted list that wait for the person to choose: index -> {title, seen, cands}
async function addById(id, seen) {
  await expand([id], 0);
  const chain = chainOf(id), ids = chain.map(m => m.id);
  const dup = await addFranchise(ids, seen ? chain.filter(m => m.status !== 'NOT_YET_RELEASED').map(m => m.id) : []) === 'dup';
  render();
  return { dup, g: buildGroups().find(x => x.seasons.some(s => ids.includes(s.m.id))) };
}
const doneRow = (i, typed, { g, dup }) => { $('mi' + i).innerHTML = `${esc(typed)} → ${esc(g?.title || '')} <span class="muted">${dup ? 'déjà dans ta liste' + (g ? ', « ' + esc(CAT[g.cat].l) + ' »' : '') : esc(g ? CAT[g.cat].l : '')}</span>`; return !dup; };
function drawFix(i) {
  const f = fixes[i], row = $('mi' + i); row.className = 'fix';
  row.innerHTML = `<p style="margin:0 0 8px"><b>« ${esc(f.title)} »</b> <span class="warn">${f.cands.length ? 'pas sûr : lequel est-ce ?' : 'introuvable : corrige le nom'}</span></p>
    ${f.cands.length ? candList(f.cands, (j, c) => `data-fix="${i}" data-id="${c.id}"`) + allBtn(f.cands, `data-all="${i}"`) : ''}
    <div class="row" style="margin-top:8px"><input class="txt" data-fixq="${i}" value="${esc(f.title)}" aria-label="Corriger le nom" style="flex:1 1 160px;min-height:40px">
      <button class="btn sm ghost" type="button" data-refind="${i}">Chercher</button><button class="btn sm ghost" type="button" data-skip="${i}">Ignorer</button></div>`;
}
function importInfo(ok, total) {
  const left = Object.keys(fixes).length;
  $('manyInfo').textContent = `${ok} sur ${total} ajouté${ok > 1 ? 's' : ''}` + (importDup ? `, ${importDup} déjà dans ta liste` : '') + (left ? `, ${left} à vérifier ci-dessous.` : '.');
}
let importOk = 0, importDup = 0, importTotal = 0;
// « Effacer » empties the pasted list and its results, to start a new one. Not while a list is being added.
const canClear = () => { $('manyClear').disabled = importing || !($('manyText').value.trim() || $('manyOut').innerHTML); };
$('manyText').addEventListener('input', canClear);
$('manyClear').addEventListener('click', () => {
  if (importing) return;
  for (const k of Object.keys(fixes)) delete fixes[k];
  $('manyText').value = ''; $('manyOut').innerHTML = ''; $('manyInfo').textContent = '';
  canClear(); $('manyText').focus();
});
$('manyGo').addEventListener('click', async () => {
  if (importing) return;
  const lines = $('manyText').value.split(/\n/).map(l => l.trim()).filter(Boolean); if (!lines.length) return;
  importing = true; $('manyGo').disabled = true; canClear();
  for (const k of Object.keys(fixes)) delete fixes[k];
  const rows = lines.map(parseLine).filter(r => r.title);
  $('manyOut').innerHTML = rows.map((r, i) => `<div id="mi${i}">${esc(r.title)} <span class="muted">en attente</span></div>`).join('');
  importOk = 0; importDup = 0; importTotal = rows.length;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], row = $('mi' + i);
    $('manyInfo').innerHTML = `<span class="spin"></span> ${i + 1} sur ${rows.length}`;
    onWait = sec => { $('manyInfo').innerHTML = sec ? `<span class="spin"></span> ${i + 1} sur ${rows.length} : AniList demande une pause, reprise dans ${sec} s` : `<span class="spin"></span> ${i + 1} sur ${rows.length}`; };
    try {
      const f = await findAnime(r.title);
      if (!f.sure || !f.cands.length) { fixes[i] = { ...r, cands: f.cands }; drawFix(i); continue; }
      if (doneRow(i, r.title, await addById(f.cands[0].id, r.seen))) importOk++; else importDup++;
    } catch (err) { row.innerHTML = `${esc(r.title)} <span class="warn">${esc(errText(err))}</span>`; if (err.code === 'net' || err.code === 'auth') break; }
  }
  onWait = null;
  importInfo(importOk, importTotal);
  $('manyOut').querySelector('.fix')?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  if (importOk + importDup === rows.length) $('manyText').value = '';
  importing = false; $('manyGo').disabled = false; canClear();
});
$('manyOut').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t) return;
  const i = t.dataset.fix ?? t.dataset.refind ?? t.dataset.skip ?? t.dataset.all, f = fixes[i]; if (!f) return;
  if (t.dataset.skip != null) { delete fixes[i]; $('mi' + i).className = ''; $('mi' + i).innerHTML = `${esc(f.title)} <span class="muted">ignoré</span>`; importInfo(importOk, importTotal); return; }
  if (t.dataset.all != null) {
    try {
      const done = await addAll(f.cands, c => { $('mi' + i).innerHTML = wait(`J'ajoute « ${c.title} »…`); });
      delete fixes[i]; $('mi' + i).className = '';
      $('mi' + i).innerHTML = `${esc(f.title)} → ${esc(done.join(', '))} <span class="muted">${done.length} ajouté${done.length > 1 ? 's' : ''}, « À regarder »${done.same ? ` (${done.same > 1 ? 'les autres sont dans leur fiche' : "l'autre est dans sa fiche"})` : ''}</span>`;
      importOk++; importInfo(importOk, importTotal);
    } catch (err) { drawFix(i); toast(errText(err)); }
    return;
  }
  if (t.dataset.fix != null) {
    $('mi' + i).innerHTML = wait('Ajout…');
    try { const r = await addById(+t.dataset.id, f.seen); delete fixes[i]; $('mi' + i).className = ''; if (doneRow(i, f.title, r)) importOk++; else importDup++; importInfo(importOk, importTotal); }
    catch (err) { drawFix(i); toast(errText(err)); }
    return;
  }
  const q = parseLine($('manyOut').querySelector(`[data-fixq="${i}"]`).value).title; if (!q) return;
  $('mi' + i).innerHTML = wait('Je cherche…');
  try {
    const r = await findAnime(q);
    if (r.sure && r.cands.length) { const a = await addById(r.cands[0].id, f.seen); delete fixes[i]; $('mi' + i).className = ''; if (doneRow(i, q, a)) importOk++; else importDup++; importInfo(importOk, importTotal); }
    else { fixes[i] = { ...f, title: q, cands: r.cands }; drawFix(i); }
  } catch (err) { drawFix(i); toast(errText(err)); }
});
$('manyOut').addEventListener('keydown', e => { const i = e.target.dataset?.fixq; if (i != null && e.key === 'Enter') { e.preventDefault(); $('manyOut').querySelector(`[data-refind="${i}"]`).click(); } });

/* ---------- recommendations ---------- */
// Your taste: the genres and themes (tags) of what you watch, weighted by how much of it you have seen.
// An anime you have finished counts most, one you are watching a little less, one you only plan to see a little.
// Your note changes that: see noteW.
function taste() {
  const g = {}, t = {}; let w0 = 0;
  for (const x of buildGroups()) {
    const w = (x.cat === 'todo' ? 0.3 : x.cat === 'watching' ? 1 : 1 + Math.min(x.seenN, 3) * 0.3) * noteW(noteOf(x));
    w0 += w;
    for (const k of x.allGenres) g[k] = (g[k] || 0) + w;
    for (const k of x.tags) t[k] = (t[k] || 0) + w;
  }
  for (const o of [g, t]) for (const k in o) o[k] /= w0 || 1;   // 0 to 1: share of your list that has it
  return { g, t };
}
// How well an anime fits your taste, and the two genres that make it fit.
function fitTaste(r, me) {
  const gs = (r.genres || []).filter(x => GENRES[x]).map(x => GENRES[x]), ts = topTags(r);
  const sg = gs.reduce((a, k) => a + (me.g[k] || 0), 0) / Math.max(2, gs.length);
  const st = ts.reduce((a, k) => a + (me.t[k] || 0), 0) / Math.max(3, ts.length);
  const why = gs.filter(k => me.g[k] >= 0.25).sort((a, b) => me.g[b] - me.g[a]).slice(0, 2);
  return { s: 0.6 * sg + 0.4 * st, why, gs };
}
const REC = 'id trailer{id site} title{romaji english userPreferred} format seasonYear startDate{year month} coverImage{large color} isAdult popularity genres tags{name rank isMediaSpoiler isAdult} externalLinks{site} relations{edges{relationType node{type format status episodes title{romaji english} startDate{year month}}}}';
const recGenre = new Set();   // empty: for you; else genres in French, all of them wanted
// Ask for the proposals again. While a search is running, the next one waits for it.
let recMore = false;
const recAgain = () => { if ($('recBtn').disabled) recMore = true; else $('recBtn').click(); };
function drawRecGenres() {
  const me = taste(), order = Object.values(GENRES).sort((a, b) => (me.g[b] || 0) - (me.g[a] || 0) || a.localeCompare(b, 'fr'));
  $('recGenres').innerHTML = ['', ...order].map(k => `<button class="chip" type="button" data-rg="${esc(k)}" aria-pressed="${k ? recGenre.has(k) : !recGenre.size}">${k ? esc(k) : 'Pour toi'}</button>`).join('');
}
$('recGenres').addEventListener('click', e => {
  const b = e.target.closest('[data-rg]'); if (!b) return;
  const k = b.dataset.rg, box = $('recGenres'), x = box.scrollLeft;
  if (!k) recGenre.clear(); else if (!recGenre.delete(k)) recGenre.add(k);
  drawRecGenres(); box.scrollLeft = x; box.querySelector(`[data-rg="${CSS.escape(k)}"]`)?.focus({ preventScroll: true }); recAgain();
});
// A card: the poster, the start of the summary (touch it to read more), and the button to add it.
const recCard = r => {
  const g = { title: r.title.english || r.title.userPreferred || r.title.romaji, cover: r.coverImage?.large || '', color: r.coverImage?.color || '', years: r.startDate?.year || '' };
  const fr = beOf(r.id)?.fr || trDone['m' + r.id] || '', syn = fr || plainText(r.description).replace(/\s+/g, ' ');
  return `<div class="rec" role="listitem">${poster(g)}${syn ? `<p class="syn" lang="${fr ? 'fr' : 'en'}" data-id="${r.id}" title="Toucher pour lire la suite">${esc(syn)}</p>` : ''}${(() => { const ps = recPlats(r); return `<div class="tags">${ps.slice(0, 3).map(n => `<span class="tag${/crunchyroll/i.test(n) ? ' cr' : ''}">${esc(n)}</span>`).join('')}</div>${langBox([r.id], subsOf(ps))}`; })()}<div class="ra"><button class="btn sm ghost" type="button" data-rec="${r.id}" aria-label="Ajouter à « À regarder »">+ À regarder</button>${trailerBtn(r.trailer && { id: String(r.trailer.id), site: r.trailer.site }, g.title, true)}</div></div>`;
};
const recDub = new Set();   // empty: every dub; 'f': dubbed in French; 'e': dubbed in English; both: those that have either
const aniBE = r => (r.externalLinks || []).filter(l => BE_SITES.test(/crunchyroll/i.test(l.site) ? 'Crunchyroll' : l.site)).map(l => /crunchyroll/i.test(l.site) ? 'Crunchyroll' : l.site);
const baseRec = (r, mine) => r && !r.isAdult && !mine.has(r.id) && aniBE(r).length > 0 && !isSequel(r);
// Where a proposal can be watched in Belgium: JustWatch's platforms, else AniList's. Crunchyroll first.
const recPlats = r => { const b = beOf(r.id), xs = b ? b.o.map(x => x.n) : [...new Set(aniBE(r))]; return xs.sort((a, c) => /crunchyroll/i.test(c) - /crunchyroll/i.test(a)); };
const keepRec = (r, mine) => baseRec(r, mine) && (!beOf(r.id) || beOf(r.id).o.length > 0) && (!recDub.size || [...recDub].some(k => dubs[r.id]?.[k]));
// Before showing the proposals: check them in Belgium (on Crunchyroll there, and their summary in French).
const beFirst = async (lists, mine) => { const xs = lists.flat().filter(r => baseRec(r, mine)); if (xs.some(r => !be[r.id])) $('recOut').innerHTML = `<div style="margin-top:18px">${wait(`Je vérifie ce qui est dispo ${inLand()}…`)}</div>`; await beLook(xs.map(recItem)); };
// With a dub chosen, check the dubs of every proposal first (once a month for each anime).
const dubFirst = async (lists, mine) => { if (!recDub.size) return; $('recOut').innerHTML = `<div style="margin-top:18px">${wait('Je vérifie les doublages…')}</div>`; await loadDubs(lists.flat().filter(r => baseRec(r, mine)).map(r => r.id)); };
$('recDub').addEventListener('change', e => { e.target.checked ? recDub.add(e.target.value) : recDub.delete(e.target.value); menuLabels(); recAgain(); });
const REC_D = REC + ' description(asHtml:false) bannerImage coverImage{extraLarge}';
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
// AniList's seasons: winter is January to March, spring April to June, summer July to September, fall October to December.
const seasonOf = d => ({ s: ['WINTER', 'SPRING', 'SUMMER', 'FALL'][Math.floor(d.getMonth() / 3)], y: d.getFullYear() });
// A theme for the time of year, like the shelves of Crunchyroll. Each is one AniList genre or tag.
function moment(month) {
  if (month === 11) return { t: 'Restez au chaud pour les fêtes', sub: 'Des séries douces et réconfortantes', f: 'tag:"Iyashikei"' };
  if (month === 1) return { t: 'Pour la Saint-Valentin', sub: 'Les plus belles romances', f: 'genre:"Romance"' };
  if (month === 0 || month === 2) return { t: 'Bien au chaud cet hiver', sub: 'Des séries douces et réconfortantes', f: 'tag:"Iyashikei"' };
  if (month === 9) return { t: 'Frissons d\'Halloween', sub: 'De quoi avoir peur', f: 'genre:"Horror"' };
  if (month === 8) return { t: 'C\'est la rentrée', sub: 'Des histoires au lycée', f: 'tag:"School"' };
  if (month === 10) return { t: 'Les longues soirées d\'automne', sub: 'Des mystères à résoudre', f: 'genre:"Mystery"' };
  if (month >= 5) return { t: 'L\'été des sports', sub: 'Pour se donner à fond', f: 'genre:"Sports"' };
  return { t: 'Le printemps pour se détendre', sub: 'Des séries douces et légères', f: 'genre:"Slice of Life"' };
}
// With a mouse, a row has an arrow at each side (style.css hides them on a touch screen, where the finger does it).
const railBtn = (n, l) => `<button class="rb ${n < 0 ? 'prev' : 'next'}" type="button" data-rail="${n}" aria-label="${l}" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${n < 0 ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'}"/></svg></button>`;
const rail = row => `<div class="rail">${row}${railBtn(-1, 'Revenir en arrière')}${railBtn(1, 'Voir la suite')}</div>`;
function fitRail(r) {
  const row = r.firstElementChild, w = row.clientWidth; if (!w) return;
  const [prev, next] = r.querySelectorAll(':scope>.rb'), end = row.scrollWidth - w, had = document.activeElement;
  prev.hidden = row.scrollLeft < 4; next.hidden = row.scrollLeft > end - 4;
  if (had === prev && prev.hidden) next.focus({ preventScroll: true }); else if (had === next && next.hidden) prev.focus({ preventScroll: true });
  const p = row.querySelector('.poster'); if (p) r.style.setProperty('--ry', p.offsetHeight / 2 + 'px');
}
const fitRails = box => box.querySelectorAll('.rail').forEach(fitRail);
{
  const sized = new ResizeObserver(es => es.forEach(e => fitRails(e.target))), drawn = new MutationObserver(ms => new Set(ms.map(m => m.target)).forEach(fitRails));
  for (const box of [$('recOut'), $('meOut')]) { sized.observe(box); drawn.observe(box, { childList: true }); }
}
document.addEventListener('scroll', e => { const r = e.target.parentElement; if (r?.classList.contains('rail')) fitRail(r); }, { capture: true, passive: true });
document.addEventListener('click', e => {
  const b = e.target.closest('[data-rail]'); if (!b) return;
  const row = b.parentElement.firstElementChild;
  row.scrollBy({ left: b.dataset.rail * Math.max(180, row.clientWidth * 0.8), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
});
// « À la une »: one proposal in large at the top of the tab. Another one each day, among the five best that have a wide picture.
function pickUne(list) { const xs = list.filter(r => r.bannerImage && r.coverImage?.extraLarge).slice(0, 5); return xs[Math.floor(Date.now() / 864e5) % xs.length] || null; }
function drawUne(r) {
  if (!r) { $('recTop').innerHTML = ''; return; }
  const t = r.title.english || r.title.userPreferred || r.title.romaji, fr = beOf(r.id)?.fr || trDone['m' + r.id] || '', syn = fr || plainText(r.description).replace(/\s+/g, ' '), ps = recPlats(r);
  $('recTop').innerHTML = `<article class="une"><picture class="une-i"><source media="(min-width:701px)" srcset="${esc(r.bannerImage)}"><img src="${esc(r.coverImage.extraLarge)}" alt="" fetchpriority="high"></picture>
    <div class="une-t"><h2>${esc(t)}</h2><p>${esc([r.startDate?.year, ...(r.genres || []).map(x => GENRES[x]).filter(Boolean).slice(0, 3)].filter(Boolean).join(', '))}</p>
    ${syn ? `<p class="syn" lang="${fr ? 'fr' : 'en'}" data-id="${r.id}" title="Toucher pour lire la suite">${esc(syn)}</p>` : ''}
    <div class="tags">${ps.slice(0, 3).map(n => `<span class="tag">${esc(n)}</span>`).join('')}</div>${langBox([r.id], subsOf(ps))}
    <div class="une-b"><button class="btn main" type="button" data-rec="${r.id}" aria-label="Ajouter ${esc(t)} à « À regarder »">+ À regarder</button>${trailerBtn(r.trailer && { id: String(r.trailer.id), site: r.trailer.site }, t)}</div></div></article>`;
}
const shelfHtml = s => `<section class="shelf"><div class="sh"><h3>${esc(s.t)}</h3>${s.sub ? `<p>${esc(s.sub)}</p>` : ''}</div>${rail(`<div class="row" role="list" aria-label="${esc(s.t)}">${s.items.map(recCard).join('')}</div>`)}</section>`;
$('recBtn').addEventListener('click', async () => {
  const gs = buildGroups(), mine = new Set(gs.flatMap(g => g.seasons.map(s => s.m.id))), me = taste();
  // The anime you watched last, and those you loved most (15 out of 20 or more), wherever they are in your list.
  const recent = gs.filter(g => g.cat !== 'todo').sort((a, b) => b.updated - a.updated).slice(0, 6);
  const base = [...recent, ...gs.filter(g => !recent.includes(g) && noteOf(g) >= 15).sort((a, b) => noteOf(b) - noteOf(a) || b.updated - a.updated).slice(0, 4)];
  $('recBtn').disabled = true; $('recOut').innerHTML = `<div style="margin-top:18px">${wait('Je cherche…')}</div>`;
  if (!$('recTop').innerHTML) $('recTop').innerHTML = `<div class="une off">${wait('Je te choisis un animé…')}</div>`;   // its place is kept: nothing jumps when it comes
  try {
    if (recGenre.size) {
      // Genres: the most popular anime that have them all, those closest to your taste first.
      const en = Object.keys(GENRES).filter(k => recGenre.has(GENRES[k]));
      const d = await gql(`query($g:[String]){Page(perPage:50){media(type:ANIME,genre_in:$g,isAdult:false,sort:POPULARITY_DESC,format_in:[TV,ONA,MOVIE]){${REC_D}}}}`, { g: en });
      await beFirst([d.Page.media], mine);
      await dubFirst([d.Page.media], mine);
      const rs = d.Page.media.filter(r => keepRec(r, mine)), top = Math.max(1, ...rs.map(r => r.popularity || 0));
      const list = rs.map(r => ({ r, s: 0.55 * fitTaste(r, me).s / 0.6 + 0.45 * Math.sqrt((r.popularity || 0) / top) })).sort((a, b) => b.s - a.s).slice(0, 18);
      const une = pickUne(list.map(x => x.r)); drawUne(une); setTimeout(fillLangs);
      $('recOut').innerHTML = list.length ? `<div class="rgrid">${list.filter(x => x.r !== une).map(x => recCard(x.r)).join('')}</div>` : `<p class="muted" style="margin-top:16px">Rien trouvé ${inLand()} ${recGenre.size > 1 ? 'avec tous ces genres' : 'dans ce genre'}${recDub.size ? ' et ce doublage' : ''} pour l'instant : ${recGenre.size + recDub.size > 1 ? 'décoche un filtre' : 'essaie un autre genre'}.</p>`;
      return;
    }
    // Shelves, like Crunchyroll: ideas from what fans of your anime liked, then themes of the moment.
    const now = new Date(), cur = seasonOf(now), nx = seasonOf(new Date(now.getFullYear(), now.getMonth() + 3, 1)), mo = moment(now.getMonth());
    const favs = Object.keys(me.g).sort((a, b) => me.g[b] - me.g[a]).slice(0, 2).map(k => Object.keys(GENRES).find(e => GENRES[e] === k)).filter(Boolean);
    const page = (n, f) => `${n}:Page(perPage:30){media(type:ANIME,isAdult:false,${f}){${REC_D}}}`;
    const shelvesQ = [
      page('soon', `season:${nx.s},seasonYear:${nx.y},sort:POPULARITY_DESC`),
      page('now', `season:${cur.s},seasonYear:${cur.y},status:RELEASING,sort:POPULARITY_DESC`),
      page('mo', `${mo.f},sort:SCORE_DESC,popularity_greater:15000`),
      ...favs.map((g, i) => page('g' + i, `genre:"${g}",sort:SCORE_DESC,popularity_greater:20000`)),
      `top:Page(perPage:50){media(type:ANIME,isAdult:false,sort:SCORE_DESC,popularity_greater:150000,format_in:[TV,ONA]){${REC_D}}}`,
      page('films', 'sort:SCORE_DESC,popularity_greater:30000,format:MOVIE'),
    ];
    const ids = base.map(g => (g.rel.at(-1) || g.seasons[0]).m.id);
    const [d, r] = await Promise.all([
      gql(`query{${shelvesQ.join(' ')}}`),
      ids.length ? gql(`query($ids:[Int]){Page(perPage:10){media(id_in:$ids){id recommendations(sort:RATING_DESC,perPage:15){nodes{rating mediaRecommendation{${REC_D}}}}}}}`, { ids }) : null,
    ]);
    await beFirst([...Object.values(d).map(p => p?.media || []), ...(r?.Page.media || []).map(m => (m.recommendations?.nodes || []).map(n => n.mediaRecommendation))], mine);
    await dubFirst([...Object.values(d).map(p => p?.media || []), ...(r?.Page.media || []).map(m => (m.recommendations?.nodes || []).map(n => n.mediaRecommendation))], mine);
    // Each anime is shown once, on the first shelf that takes it; a shelf with fewer than 4 left is left out.
    const used = new Set(mine), take = (list, n = 15) => { const out = list.filter(x => x && !used.has(x.id) && keepRec(x, mine)).slice(0, n); if (out.length < 4) return []; out.forEach(x => used.add(x.id)); return out; };
    const byFit = list => list.map((x, i) => ({ x, s: fitTaste(x, me).s / 0.6 + 0.6 * (1 - i / list.length) })).sort((a, b) => b.s - a.s).map(o => o.x);
    // What fans of the anime you watched last or loved liked most: first « Inspiré par vous » (all of them together,
    // each counting by your note, but every one of them in it), then one shelf for each of the anime you liked
    // most, with what is left: « Parce que tu as adoré … » from 16 out of 20, else « Pour les fans de … ».
    const score = new Map(), per = [];
    for (const g of base) {
      const id = (g.rel.at(-1) || g.seasons[0]).m.id;
      const m = r?.Page.media.find(x => x.id === id) || r?.Page.media.find(x => g.seasons.some(s => s.m.id === x.id));
      const nodes = (m?.recommendations?.nodes || []).filter(n => n.mediaRecommendation);
      const w = noteW(noteOf(g));
      for (const n of nodes) { const x = n.mediaRecommendation, o = score.get(x.id) || { x, v: 0 }; o.v += Math.max(1, n.rating || 0) * w; score.set(x.id, o); }
      per.push({ g, list: nodes.map(n => n.mediaRecommendation) });
    }
    const top = Math.max(1, ...[...score.values()].map(o => o.v));
    const inspired = take([...score.values()].map(o => ({ x: o.x, s: 0.5 * Math.sqrt(o.v / top) + 0.5 * fitTaste(o.x, me).s / 0.6 })).sort((a, b) => b.s - a.s).map(o => o.x), 10);
    const fans = [];
    // Unnoted anime come between those noted 12 and 13; none for an anime under 10 out of 20.
    for (const { g, list } of per.filter(x => !noteOf(x.g) || noteOf(x.g) >= 10).sort((a, b) => (noteOf(b.g) || 12.5) - (noteOf(a.g) || 12.5))) {
      if (fans.length >= 3) break;
      const name = g.title.split(': ')[0].replace(/\.$/, ''), items = take(list);
      if (items.length) fans.push({ t: noteOf(g) >= 16 ? `Parce que tu as adoré ${name}` : `Pour les fans de ${name}`, sub: noteOf(g) ? `Tu lui as mis ${noteOf(g)}/20` : '', items });
    }
    const soonCR = (d.soon?.media || []).filter(x => (x.externalLinks || []).some(l => /crunchyroll/i.test(l.site)));
    const soon = take(soonCR.length >= 4 ? soonCR : d.soon?.media || [], 15);
    const soonT = soonCR.length >= 4 ? 'Bientôt sur Crunchyroll' : 'Bientôt à l\'écran', soonSub = `À partir de ${MONTHS[[0, 3, 6, 9][['WINTER', 'SPRING', 'SUMMER', 'FALL'].indexOf(nx.s)]]} ${nx.y}`;
    const moItems = take(byFit(d.mo?.media || []));
    const gShelves = favs.map((g, i) => ({ t: `Le meilleur ${/^[AEIOUH]/i.test(GENRES[g]) ? 'de l\'' : /^(Drame|Mecha|Mystère|Sport|Surnaturel|Thriller|Psychologique)$/.test(GENRES[g]) ? 'du ' : 'de la '}${GENRES[g] === 'Psychologique' ? 'thriller psychologique' : GENRES[g].toLowerCase()}`, sub: 'Parce que c\'est ce que tu regardes le plus', items: take(byFit(d['g' + i]?.media || [])) }));
    const nowItems = take(byFit(d.now?.media || []));
    const topItems = take(byFit(d.top?.media || [])), films = take(byFit(d.films?.media || []));
    const shelves = [
      { t: 'Inspiré par vous', sub: 'Ce que les fans de tes animés ont aimé', items: inspired },
      { t: soonT, sub: soonSub, items: soon },
      fans[0], { t: mo.t, sub: mo.sub, items: moItems }, fans[1], gShelves[0],
      { t: 'Les simulcasts du moment', sub: 'En diffusion cette saison', items: nowItems },
      fans[2], gShelves[1],
      { t: 'Les incontournables', sub: 'Les mieux notés de tous les temps', items: topItems },
      { t: 'Des films à voir', sub: 'Les films les mieux notés', items: films },
    ].filter(s => s?.items?.length);
    const une = pickUne(inspired.length ? inspired : topItems.length ? topItems : nowItems); drawUne(une); for (const s of shelves) s.items = s.items.filter(x => x !== une);
    setTimeout(fillLangs);
    $('recOut').innerHTML = shelves.length ? shelves.map(shelfHtml).join('') : `<p class="muted" style="margin-top:16px">${recDub.size ? 'Rien trouvé avec ce doublage pour l\'instant : décoche-le pour tout voir.' : 'Rien trouvé pour l\'instant : coche quelques saisons que tu as vues, ou choisis un genre.'}</p>`;
  } catch (err) { $('recTop').innerHTML = ''; $('recOut').innerHTML = `<p class="warn" style="margin-top:16px">${esc(errText(err))}</p>`; }
  finally { $('recBtn').disabled = false; if (recMore) { recMore = false; $('recBtn').click(); } }
});
for (const box of [$('recOut'), $('recTop')]) box.addEventListener('click', async e => {
  const syn = e.target.closest('.syn');
  if (syn) {
    for (const o of box.querySelectorAll('.syn.open')) if (o !== syn) o.classList.remove('open');
    syn.classList.toggle('open');
    if (syn.lang === 'en' && syn.classList.contains('open') && !syn.dataset.busy) {
      syn.dataset.busy = '1'; const en = syn.textContent; syn.textContent = 'Traduction…';
      try { syn.textContent = await toFrench('m' + syn.dataset.id, en); syn.lang = 'fr'; } catch { syn.textContent = en; }
      delete syn.dataset.busy;
    }
    return;
  }
  const t = e.target.closest('[data-rec]'); if (!t) return;
  t.disabled = true; t.innerHTML = '<span class="spin"></span>';
  try { await expand([+t.dataset.rec], 0); const ids = chainOf(+t.dataset.rec).map(m => m.id); await addFranchise(ids, []); t.textContent = 'Ajouté'; render(); }
  catch { t.disabled = false; t.textContent = '+ À regarder'; }
});

/* ---------- favourites and trailers ---------- */
// A favourite is a heart on one season of the series; AniList keeps it with the account's own favourites.
let favs = new Set(LS.get('ma.favs', [])), favBusy = false;
const isFav = g => g.seasons.some(s => favs.has(s.m.id));
const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3C5.6 15.7 3 12.4 3 8.9A4.7 4.7 0 0 1 7.7 4.2c1.8 0 3.3.9 4.3 2.4 1-1.5 2.5-2.4 4.3-2.4A4.7 4.7 0 0 1 21 8.9c0 3.5-2.6 6.8-9 11.4Z"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6a1 1 0 0 0 1.5.86l11-6.8a1 1 0 0 0 0-1.72l-11-6.8A1 1 0 0 0 8 5.2Z"/></svg>';
const saveFavs = () => LS.set('ma.favs', [...favs]);
// AniList only knows how to flip a favourite: look first, and flip those that differ.
async function pushFavs(ids, on) {
  if (!token || !ids.length) return;
  const d = await gql('query($ids:[Int]){Page(perPage:50){media(id_in:$ids){id isFavourite}}}', { ids });
  for (const m of d.Page.media) if (m.isFavourite !== on) await gql('mutation($id:Int){ToggleFavourite(animeId:$id){anime{pageInfo{total}}}}', { id: m.id });
}
async function toggleFav(root) {
  const g = buildGroups().find(x => x.root === root); if (!g || favBusy) return;
  const on = !isFav(g), before = new Set(favs), ids = on ? [(g.seasons.find(s => s.e) || g.seasons[0]).m.id] : g.seasons.map(s => s.m.id).filter(id => favs.has(id));
  for (const id of ids) on ? favs.add(id) : favs.delete(id);
  favBusy = true; saveFavs(); drawFav(on); render();
  try { await pushFavs(ids, on); } catch (e) { favs = before; saveFavs(); drawFav(!on); render(); toast(errText(e)); }
  finally { favBusy = false; }
}
function drawFav(on) { const b = $('dFav'); if (b) { b.setAttribute('aria-pressed', on); b.lastChild.textContent = on ? 'Favori' : 'Mettre en favori'; } }
// Trailers: in the app on a computer; on the phone the link opens YouTube, which plays it full screen.
const native = !!window.Capacitor?.isNativePlatform?.();
const TR = { youtube: [id => 'https://www.youtube.com/watch?v=' + id, id => `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`], dailymotion: [id => 'https://www.dailymotion.com/video/' + id, id => 'https://www.dailymotion.com/embed/video/' + id + '?autoplay=1'] };
const okTrailer = t => t && TR[t.site] && /^[\w-]+$/.test(t.id) ? t : null;
const trailerBtn = (t, title, small) => !okTrailer(t) ? '' : `<a class="btn sm ghost tr" href="${TR[t.site][0](t.id)}" target="_blank" rel="noopener" data-tr="${t.site}:${t.id}" data-title="${esc(title)}" aria-label="Bande-annonce de ${esc(title)}">${PLAY}${small ? '' : 'Bande-annonce'}</a>`;
document.addEventListener('click', e => {
  const a = e.target.closest('[data-tr]'); if (!a || native || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  const i = a.dataset.tr.indexOf(':'), site = a.dataset.tr.slice(0, i), id = a.dataset.tr.slice(i + 1);
  $('trTitle').textContent = a.dataset.title; $('trLink').href = a.href; $('trLink').textContent = site === 'youtube' ? 'Ouvrir sur YouTube' : 'Ouvrir sur Dailymotion';
  $('trFrame').innerHTML = `<iframe src="${TR[site][1](id)}" title="Bande-annonce" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  openSheet($('trailer'));
});
$('trailer').addEventListener('close', () => { $('trFrame').innerHTML = ''; });

/* ---------- « Calendrier » ---------- */
// The episodes of your anime over five weeks, from this Monday, asked from AniList and kept half an hour.
const CAL_WEEKS = 5, DAY = 864e5;
let cal = LS.get('ma.cal', { t: 0, k: '', items: [] }), calWeek = 0, calErr = '', calBusy = null;
const monday = off => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (d.getDay() + 6) % 7 + off * 7); return d; };
const dayKey = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const hour = ts => new Date(ts * 1000).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' }).replace(':', ' h ');
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
// Only the anime « En cours » and « À suivre », with all their seasons: the last episode of a season stays in the week it came out.
const calGroups = () => buildGroups().filter(g => g.cat === 'watching' || g.cat === 'waiting');
const calIds = () => calGroups().flatMap(g => g.seasons.map(s => s.m.id)).sort((a, b) => a - b);
async function calItems(ids, from, to) {
  const items = [], a = Math.floor(from / 1000) - 1, b = Math.floor(to / 1000);
  for (let p = 1; ids.length && p <= 8; p++) {
    const d = await gql('query($ids:[Int],$a:Int,$b:Int,$p:Int){Page(page:$p,perPage:50){pageInfo{hasNextPage} airingSchedules(mediaId_in:$ids,airingAt_greater:$a,airingAt_lesser:$b,sort:TIME){id episode airingAt mediaId}}}', { ids, a, b, p });
    items.push(...d.Page.airingSchedules.map(x => ({ i: x.id, m: x.mediaId, e: x.episode, at: x.airingAt })));
    if (!d.Page.pageInfo.hasNextPage) break;
  }
  return items;
}
function loadCal(force) {
  const ids = calIds(), k = ids.join() + '|' + dayKey(monday(0));
  if (!force && cal.k === k && now() - cal.t < 30 * 60e3) return Promise.resolve();
  return calBusy ||= (async () => {
    await null;   // so that calBusy is set before it is cleared, even with an empty list
    try {
      const items = await calItems(ids, monday(0), monday(CAL_WEEKS));
      cal = { t: now(), k, items }; calErr = ''; LS.set('ma.cal', cal);
    } catch (e) { calErr = errText(e); }
    finally { calBusy = null; }
  })();
}
// The month view: one month at a time, up to a year back and a year ahead, kept half an hour while the app is open.
const CAL_MONTHS = 12, months = new Map();
let calView = LS.get('ma.calv', 'w'), calMonth = 0, calDay = '';
const monthAt = off => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + off, 1); };
async function loadMonth(off) {
  const from = monthAt(off), key = dayKey(from), ids = calIds(), k = ids.join(), c = months.get(key);
  if (c && c.k === k && (c.busy || now() - c.t < 30 * 60e3)) return;
  const x = { t: 0, k, items: c?.items || [], busy: true, err: '' }; months.set(key, x);
  try { x.items = await calItems(ids, from, monthAt(off + 1)); x.t = now(); }
  catch (e) { x.err = errText(e); }
  finally { x.busy = false; }
}
async function openMonth() { const load = loadMonth(calMonth); drawCal(); await load; drawCal(); }
async function openCal() { if (calView === 'm') await openMonth(); else drawCal(); await loadCal(); drawCal(); scheduleNotifs(); }
const ARROW = { '-1': 'M15 5l-7 7 7 7', 1: 'M9 5l7 7-7 7' };
const calNav = (title, unit, back, on) => { const b = (n, l) => `<button class="ib" type="button" data-w="${n}" aria-label="${unit} ${l}" ${n < 0 ? (back ? '' : 'disabled') : on ? '' : 'disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ARROW[n]}"/></svg></button>`; return `<div class="cr-w">${b(-1, unit === 'Mois' ? 'précédent' : 'précédente')}<b aria-live="polite">${title}</b>${b(1, unit === 'Mois' ? 'suivant' : 'suivante')}</div>`; };
const fullDay = d => cap(d.toLocaleDateString('fr-BE', { weekday: 'long', day: 'numeric', month: 'long' }));
const dayTitle = d => dayKey(d) === dayKey(new Date()) ? "Aujourd'hui" : fullDay(d);
const nEps = n => `${n} épisode${n > 1 ? 's' : ''}`;
function calRow({ g, s }, x) {
  const out = x.at && x.at <= now() / 1000, seen = out && (s.seen || epsSeenOf(s) >= x.e);
  return `<li><button class="cr-row" type="button" data-hero="${g.root}">${x.at ? `<time>${hour(x.at)}</time>` : ''}<img src="${esc(s.m.cover || g.cover)}" alt="" loading="lazy"><span class="cr-t"><b>${esc(g.name)}</b><span>${x.e ? `${g.seasons.length > 1 ? esc(s.label) + ', é' : 'É'}pisode ${x.e}` : esc(s.label)}</span></span>${seen ? '<span class="cr-s ok">Vu</span>' : out ? '<span class="cr-s">Sorti</span>' : x.w ? `<span class="cr-s">${esc(x.w)}</span>` : ''}</button></li>`;
}
// The menu of the calendar lists the anime « En cours »: tick some to see only those; nothing ticked shows them all. Kept on this device.
const calSel = new Set(LS.get('ma.calf', []));
let calFHtml = '';
function drawCalF(gs) {
  const dated = new Set([...cal.items, ...[...months.values()].flatMap(c => c.items)].map(x => x.m));
  const xs = gs.filter(g => calSel.has(g.root) || g.seasons.some(s => s.st === 'ann' || dated.has(s.m.id))).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const html = xs.map(g => `<label class="ck"><input type="checkbox" value="${g.root}">${g.cover ? `<img src="${esc(g.cover)}" alt="" loading="lazy">` : ''}<span>${esc(g.name)}</span></label>`).join('');
  if (html !== calFHtml) $('calFP').innerHTML = calFHtml = html;   // drawn again only when it changes, so the menu stays where it is
  for (const b of $('calFP').querySelectorAll('input')) b.checked = calSel.has(+b.value);
  $('calFBox').hidden = !xs.length; $('calFX').hidden = !gs.some(g => calSel.has(g.root)); menuLabels();
}
$('calFP').addEventListener('change', e => { const r = +e.target.value; e.target.checked ? calSel.add(r) : calSel.delete(r); LS.set('ma.calf', [...calSel]); calDay = ''; drawCal(); });
$('calFX').addEventListener('click', () => { calSel.clear(); LS.set('ma.calf', []); calDay = ''; drawCal(); $('calF').querySelector('summary').focus(); });
function drawCal() {
  if (filter !== 'cal') return;
  const all = calGroups(), cur = all.filter(g => g.cat === 'watching'), some = cur.filter(g => calSel.has(g.root)), by = new Map(); for (const g of some.length ? some : all) for (const s of g.seasons) by.set(s.m.id, { g, s });
  drawCalF(cur);
  // Drawing again keeps the keyboard on the same button.
  const f = $('calOut').contains(document.activeElement) && Object.entries(document.activeElement.dataset)[0];
  $('calOut').innerHTML = `<div class="cr-v" role="group" aria-label="Affichage du calendrier">${[['w', 'Semaine'], ['m', 'Mois']].map(([k, l]) => `<button type="button" data-v="${k}" aria-pressed="${calView === k}">${l}</button>`).join('')}</div>` + (calView === 'm' ? monthHtml(by) : weekHtml(by));
  if (f) $('calOut').querySelector(`[data-${f[0]}="${f[1]}"]:not(:disabled)`)?.focus({ preventScroll: true });
  drawNotif();
}
function weekHtml(by) {
  const from = monday(calWeek), to = monday(calWeek + 1), today = dayKey(new Date()), t = now() / 1000;
  const items = cal.items.filter(x => by.has(x.m)), week = items.filter(x => x.at * 1000 >= +from && x.at * 1000 < +to);
  const range = (() => { const l = new Date(+to - DAY / 2), m = from.getMonth() === l.getMonth(); return `${from.getDate()}${m ? '' : ' ' + MONTHS[from.getMonth()]} au ${l.getDate()} ${MONTHS[l.getMonth()]}`; })();
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(from); d.setDate(d.getDate() + i); return { d, k: dayKey(d), xs: week.filter(x => dayKey(new Date(x.at * 1000)) === dayKey(d)) }; });
  const next = items.find(x => x.at > t && x.at * 1000 >= +to), nx = next && by.get(next.m);
  const list = days.filter(d => d.xs.length).map(d => `<section class="cr-day" id="cd-${d.k}"><h3>${dayTitle(d.d)}</h3><ul>${d.xs.map(x => calRow(by.get(x.m), x)).join('')}</ul></section>`).join('');
  const anns = [...by.values()].filter(o => o.s.st === 'ann').sort((a, b) => dateKey(a.s.m) - dateKey(b.s.m));
  return `${calNav(calWeek ? `Du ${range}` : 'Cette semaine', 'Semaine', calWeek > 0, calWeek < CAL_WEEKS - 1)}
    <div class="cr-days">${days.map(d => `<button type="button" data-day="${d.k}" class="${d.k === today ? 'now' : ''}" ${d.xs.length ? '' : 'disabled'} aria-label="${d.d.toLocaleDateString('fr-BE', { weekday: 'long', day: 'numeric' })}, ${nEps(d.xs.length)}"><small>${cap(d.d.toLocaleDateString('fr-BE', { weekday: 'short' }).replace('.', ''))}</small><b>${d.d.getDate()}</b><i class="${d.xs.length ? 'on' : ''}"></i></button>`).join('')}</div>
    ${list ? '<p class="cr-k"><i aria-hidden="true"></i>Un épisode de tes animés sort ce jour-là</p>' : ''}
    ${list || (calBusy && !cal.t ? wait('Je cherche les sorties…') : `<p class="cr-none">${calErr && !cal.t ? esc(calErr) : `Aucun épisode ${$('calFX').hidden ? 'de tes animés' : 'des animés choisis'} ${calWeek ? 'cette semaine-là' : 'cette semaine'}.`}${next ? ` Prochaine sortie : <b>${esc(nx.g.name)}</b>, épisode ${next.e}, ${new Date(next.at * 1000).toLocaleDateString('fr-BE', { weekday: 'long', day: 'numeric', month: 'long' })}. <button class="more" type="button" data-goto="${Math.floor((next.at * 1000 - +monday(0)) / (7 * DAY))}">Voir cette semaine-là</button>` : ''}</p>`)}
    ${anns.length ? `<h2 class="sub">Suites annoncées</h2><ul class="cr-ann">${anns.map(o => calRow(o, { w: fmtStart(o.s.m.start) ? cap(fmtStart(o.s.m.start)) : 'Pas de date' })).join('')}</ul>` : ''}`;
}
// A month: the poster of what comes out in each day's square; a touch shows that day below.
function monthHtml(by) {
  const from = monthAt(calMonth), y = from.getFullYear(), m = from.getMonth(), today = dayKey(new Date()), c = months.get(dayKey(from));
  const items = (c?.items || []).filter(x => by.has(x.m)), dated = new Set(items.map(x => x.m));
  // Announced seasons with a start date but no episode dated yet; those with a month only go under the grid.
  const anns = [...by.values()].filter(o => o.s.st === 'ann' && !dated.has(o.s.m.id) && o.s.m.start?.year === y && o.s.m.start.month === m + 1);
  const days = Array.from({ length: new Date(y, m + 1, 0).getDate() }, (_, i) => { const d = new Date(y, m, i + 1), k = dayKey(d);
    return { d, k, xs: [...items.filter(x => dayKey(new Date(x.at * 1000)) === k), ...anns.filter(o => o.s.m.start.day === i + 1).map(o => ({ m: o.s.m.id, w: 'Début prévu' }))] }; });
  const vague = anns.filter(o => !o.s.m.start.day), full = days.filter(d => d.xs.length);
  const sel = full.find(d => d.k === calDay) || (calMonth ? null : full.find(d => d.k === today)) || (calMonth ? null : full.find(d => d.d > new Date())) || full[0];
  const cell = d => { const o = d.xs[0] && by.get(d.xs[0].m), n = d.xs.length, last = d.xs.every(x => x.at && x.at * 1000 < now());
    return `<button type="button" data-md="${d.k}" class="${d.k === today ? 'now' : ''}${last && n ? ' past' : ''}" ${n ? `aria-pressed="${d === sel}"` : 'disabled'} aria-label="${fullDay(d.d)}, ${n ? 'sorties : ' + n : 'rien'}">${o ? `<img src="${esc(o.s.m.cover || o.g.cover)}" alt="" loading="lazy">` : ''}<b>${d.d.getDate()}</b>${n > 1 ? `<i>+${n - 1}</i>` : ''}</button>`; };
  return `${calNav(cap(MONTHS[m]) + ' ' + y, 'Mois', calMonth > -CAL_MONTHS, calMonth < CAL_MONTHS)}
    ${calMonth ? '<p class="cr-back"><button class="more" type="button" data-now>Revenir à ce mois-ci</button></p>' : ''}
    <div class="cr-h" aria-hidden="true">${['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map(x => `<span>${x}</span>`).join('')}</div>
    <div class="cr-m" style="--o:${(from.getDay() + 6) % 7 + 1}">${days.map(cell).join('')}</div>
    ${sel ? `<section class="cr-day"><h3>${dayTitle(sel.d)}</h3><ul>${sel.xs.map(x => calRow(by.get(x.m), x)).join('')}</ul></section>`
      : c?.busy ? wait('Je cherche les sorties…') : `<p class="cr-none">${c?.err ? esc(c.err) : calMonth < 0 ? `Aucun épisode ${$('calFX').hidden ? 'de tes animés' : 'des animés choisis'} ce mois-là.` : vague.length ? 'Aucun jour précis annoncé pour ce mois.' : `Rien d'annoncé pour ${$('calFX').hidden ? 'tes animés' : 'les animés choisis'} ce mois-là. Les dates des épisodes arrivent en général quelques semaines avant.`}</p>`}
    ${vague.length ? `<h2 class="sub">Prévu en ${MONTHS[m]}, jour à confirmer</h2><ul class="cr-ann">${vague.map(o => calRow(o, {})).join('')}</ul>` : ''}`;
}
$('calOut').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const D = b.dataset;
  if (D.v) { if (D.v === calView) return; calView = D.v; LS.set('ma.calv', calView); calWeek = calMonth = 0; calDay = ''; openCal(); }
  if (D.w && calView === 'm') { calMonth = Math.max(-CAL_MONTHS, Math.min(CAL_MONTHS, calMonth + +D.w)); calDay = ''; openMonth(); }
  else if (D.w) { calWeek = Math.max(0, Math.min(CAL_WEEKS - 1, calWeek + +D.w)); drawCal(); }
  if (D.now != null) { calMonth = 0; calDay = ''; openMonth(); }
  if (D.md) { calDay = D.md; drawCal(); }
  if (D.goto) { calWeek = Math.min(CAL_WEEKS - 1, +D.goto); drawCal(); }
  if (D.day) $('cd-' + D.day)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
});

/* ---------- notifications (Android app) ---------- */
// The phone is given the coming episodes in advance, so it can announce them while the app is closed.
// They are given again whenever the app opens or the calendar changes.
const LN = native && window.Capacitor.Plugins?.LocalNotifications || null;
let notifSig = '';
function drawNotif() {
  const on = !!LS.get('ma.notif', false);
  $('notif').innerHTML = LN ? `<label class="sw-row"><span><b>Me prévenir quand un épisode sort</b><small>Pour les animés que tu as commencés.</small></span><input type="checkbox" role="switch" id="notifOn" ${on ? 'checked' : ''}></label>`
    : `<p class="muted">${native ? "Pour être prévenu des sorties, installe la nouvelle version de l'appli Android (Yume.apk)." : "Pour être prévenu quand un épisode sort, active les notifications dans l'appli Android."}</p>`;
}
$('notif').addEventListener('change', async e => {
  if (e.target.id !== 'notifOn') return;
  let on = e.target.checked;
  if (on) {
    try { on = (await LN.requestPermissions()).display === 'granted'; } catch { on = false; }
    if (!on) toast('Autorise les notifications de Yume dans les réglages du téléphone');
  }
  LS.set('ma.notif', on); notifSig = ''; drawNotif(); await loadCal(); await scheduleNotifs();
  if (on) toast('Tu seras prévenu à chaque sortie');
});
async function scheduleNotifs() {
  if (!LN) return;
  try {
    const by = new Map(); for (const g of buildGroups()) if (g.cat !== 'todo') for (const s of g.seasons) by.set(s.m.id, { g, s });
    const xs = !LS.get('ma.notif', false) ? [] : cal.items.filter(x => x.at * 1000 > now() + 60e3 && by.has(x.m)).slice(0, 60);
    const sig = 'v1|' + xs.map(x => x.i + ':' + x.at).join(); if (sig === notifSig) return;
    const old = (await LN.getPending()).notifications || [];
    if (old.length) await LN.cancel({ notifications: old.map(n => ({ id: n.id })) });
    if (xs.length) {
      await LN.createChannel({ id: 'episodes', name: 'Nouveaux épisodes', importance: 4 });
      await LN.schedule({ notifications: xs.map(x => { const { g, s } = by.get(x.m); return { id: x.i, channelId: 'episodes', title: g.name, body: `${g.seasons.length > 1 ? s.label + ', é' : 'É'}pisode ${x.e} : il vient de sortir au Japon.`, schedule: { at: new Date(x.at * 1000).toISOString(), allowWhileIdle: true }, extra: { mid: x.m } }; }) });
    }
    notifSig = sig;
  } catch { /* given again next time */ }
}
LN?.addListener?.('localNotificationActionPerformed', a => { const mid = +a?.notification?.extra?.mid, g = buildGroups().find(x => x.seasons.some(s => s.m.id === mid)); if (g) openDetail(g.root); });

/* ---------- « On regarde quoi ? » ---------- */
const PICK_T = [{ k: '', l: 'Peu importe' }, { k: 'film', l: 'Un film' }, { k: 'short', l: '13 épisodes max' }, { k: 'long', l: 'Une longue série' }];
let pickT = '', pickG = '', pickLast = 0, pickRun = 0;
const epsAll = g => g.rel.reduce((t, s) => t + epsOut(s.m), 0);
const isFilm = g => g.rel.length > 0 && g.rel.every(s => s.m.format === 'MOVIE');
const minsOf = (m, n) => n * (m.dur || (m.format === 'MOVIE' ? 100 : 24));
const span2 = min => min < 60 ? `${min} min` : min < 2880 ? `${Math.floor(min / 60)} h${min < 600 && min % 60 ? ' ' + min % 60 : ''}` : `${Math.floor(min / 1440)} jours${Math.floor(min % 1440 / 60) ? ` et ${Math.floor(min % 1440 / 60)} h` : ''}`;
const pickPool = (t = pickT, k = pickG) => buildGroups().filter(g => g.cat === 'todo' && g.rel.length && (!k || g.allGenres.includes(k)) && (!t || (t === 'film' ? isFilm(g) : !isFilm(g) && (t === 'short' ? epsAll(g) <= 13 : epsAll(g) > 13))));
function drawPick() {
  const gs = {}; for (const g of pickPool(pickT, '')) for (const x of g.allGenres) gs[x] = (gs[x] || 0) + 1;
  if (pickG && !gs[pickG]) pickG = '';
  const n = pickPool().length, chip = (a, v, l, on, off) => `<button class="chip" type="button" data-${a}="${esc(v)}" aria-pressed="${on}" ${off ? 'disabled' : ''}>${esc(l)}</button>`;
  $('pickBody').innerHTML = `<div><h3>Combien de temps ?</h3><div class="chips wrapc">${PICK_T.map(t => chip('pt', t.k, t.l, pickT === t.k, !pickPool(t.k, '').length)).join('')}</div></div>
    <div><h3>Une envie ?</h3><div class="chips wrapc">${chip('pg', '', 'Tout me va', !pickG)}${Object.keys(gs).sort((a, b) => gs[b] - gs[a] || a.localeCompare(b, 'fr')).slice(0, 10).map(x => chip('pg', x, x, pickG === x)).join('')}</div></div>
    <div id="pickOut" aria-live="polite"></div>
    <button class="btn main" type="button" id="pickGo">${pickLast ? 'Un autre' : 'Tirer au sort'}${n > 1 ? ` parmi ${n}` : ''}</button>`;
}
function showPick(g, done) {
  const n = epsAll(g), min = g.rel.reduce((t, s) => t + minsOf(s.m, epsOut(s.m)), 0), t = g.seasons.map(s => s.m.trailer).find(okTrailer);
  $('pickOut').innerHTML = `<div class="pk ${done ? 'done' : ''}">${poster(g, true)}<div><b>${esc(g.name)}</b>${done ? `<p>${isFilm(g) ? 'Film' : `${n} épisode${n > 1 ? 's' : ''}`}, environ ${span2(min)}</p><p>${esc(g.genres.slice(0, 3).join(', '))}</p><div class="tags">${platTags(g)}</div><div class="row"><button class="btn sm ghost" type="button" data-pickopen="${g.root}">Voir la fiche</button>${trailerBtn(t, g.title, true)}</div>` : ''}</div></div>`;
}
async function drawLot() {
  const all = pickPool(), xs = all.length > 1 ? all.filter(g => g.root !== pickLast) : all; if (!xs.length) return;
  const g = xs[Math.floor(Math.random() * xs.length)], run = ++pickRun; pickLast = g.root;
  // A quick shuffle of the posters before the one drawn: a rare moment, half a second.
  if (all.length > 2 && !matchMedia('(prefers-reduced-motion: reduce)').matches) for (const ms of [70, 80, 100, 130, 170]) { showPick(all[Math.floor(Math.random() * all.length)]); await sleep(ms); if (run !== pickRun || !$('pick').open) return; }
  showPick(g, true); $('pickGo').textContent = 'Un autre' + (all.length > 1 ? ` parmi ${all.length}` : '');
  $('pickOut').scrollIntoView({ block: 'nearest' });
}
$('pick').addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.close != null) return shut($('pick'));
  if (t.dataset.pt != null || t.dataset.pg != null) { if (t.dataset.pt != null) pickT = t.dataset.pt; else pickG = t.dataset.pg; pickLast = 0; pickRun++; const a = t.dataset.pt != null ? 'pt' : 'pg', v = t.dataset[a]; drawPick(); $('pickBody').querySelector(`[data-${a}="${CSS.escape(v)}"]`)?.focus(); return; }
  if (t.id === 'pickGo') return void drawLot();
  if (t.dataset.pickopen) { openDetail(t.dataset.pickopen); shut($('pick')); }
});
document.addEventListener('click', e => { if (e.target.closest('[data-lot]')) { pickLast = 0; drawPick(); openSheet($('pick')); } });

/* ---------- « Moi »: what you have watched ---------- */
const nf = n => n.toLocaleString('fr-BE');
const mini = (g, sub) => `<button class="mini" type="button" data-hero="${g.root}">${poster(g, true)}<b>${esc(g.name)}</b><span>${esc(sub)}</span></button>`;
const miniShelf = (t, sub, xs) => xs.length ? `<section class="shelf"><div class="sh"><h3>${esc(t)}</h3>${sub ? `<p>${esc(sub)}</p>` : ''}</div>${rail(`<div class="row minis">${xs.join('')}</div>`)}</section>` : '';
function drawMe() {
  if (filter !== 'me') return;
  const gs = buildGroups(), started = gs.filter(g => g.cat !== 'todo');
  $('yrBox').hidden = !started.length; $('yrGo').textContent = `Voir mon bilan ${yearNow()}`;
  if (!started.length) { $('meOut').innerHTML = '<p class="muted">Coche tes premiers épisodes : tes statistiques arriveront ici.</p>'; return; }
  let eps = 0, min = 0; const gen = {}, per = [];
  for (const g of started) {
    let n = 0; for (const s of g.rel) { const k = epsSeenOf(s); n += k; min += minsOf(s.m, k); }
    eps += n; per.push({ g, n }); for (const x of g.allGenres) gen[x] = (gen[x] || 0) + 1;
  }
  const top = Object.entries(gen).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr')).slice(0, 6), long = per.sort((a, b) => b.n - a.n)[0];
  const noted = started.map(g => ({ g, n: noteOf(g) })).filter(o => o.n).sort((a, b) => b.n - a.n || b.g.updated - a.g.updated), avg = noted.reduce((t, o) => t + o.n, 0) / (noted.length || 1);
  const all = started.filter(g => g.cat === 'done' || g.cat === 'waiting').length;
  $('meOut').innerHTML = `<p class="me-h">Tu as vu <b>${nf(eps)} épisode${eps > 1 ? 's' : ''}</b>, soit environ <b>${span2(min)}</b> devant tes animés.</p>
    <dl class="me-f"><div><dt>Vus en entier</dt><dd>${all}</dd></div><div><dt>En cours</dt><dd>${started.length - all}</dd></div><div><dt>Note moyenne</dt><dd>${noted.length ? avg.toLocaleString('fr-BE', { maximumFractionDigits: 1 }) + '<small>/20</small>' : 'Aucune'}</dd></div><div><dt>Le plus long</dt><dd class="tx">${esc(long.g.name)}<small>${nf(long.n)} épisodes vus</small></dd></div></dl>
    <h3 class="me-t">Tes genres</h3><ul class="me-g">${top.map(([k, n]) => `<li><span>${esc(k)}</span><i aria-hidden="true"><u style="width:${100 * n / top[0][1]}%"></u></i><b>${n}</b></li>`).join('')}</ul>
    ${miniShelf('Tes mieux notés', '', noted.slice(0, 12).map(o => mini(o.g, o.n + '/20')))}
    ${miniShelf('Tes favoris', '', gs.filter(isFav).map(g => mini(g, CAT[g.cat].l)))}`;
}

/* ---------- « Moi »: compare with a friend ---------- */
// The whole list of the other one comes in one request, and is grouped by series like yours. Three views:
// what only they have, what you share, what only you have; each cut into categories that fold away.
const CMP_F = 'id title{romaji english userPreferred} format status episodes startDate{year month day} nextAiringEpisode{episode airingAt} coverImage{large color} genres popularity isAdult relations{edges{relationType node{id type format status}}}';
let cmp = null;   // { who, his: entries, media, total, tab, genres, all: sections shown whole, added }
$('frName').value = LS.get('ma.friend', '');
$('frForm').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('frName').value.trim().replace(/^.*anilist\.co\/user\//i, '').replace(/^@|\/.*$/g, ''), out = $('frOut');
  if (!name) { out.innerHTML = '<p class="warn">Écris son pseudo AniList.</p>'; $('frName').focus(); return; }
  $('frGo').disabled = true; out.innerHTML = wait('Je regarde sa liste…');
  try {
    const d = await gql(`query($n:String){MediaListCollection(userName:$n,type:ANIME){user{name} lists{isCustomList entries{mediaId status score(format:POINT_100) media{${CMP_F}}}}}}`, { n: name });
    LS.set('ma.friend', name);
    const who = d.MediaListCollection.user?.name || name, his = new Map(), hm = new Map();
    for (const l of d.MediaListCollection.lists || []) if (!l.isCustomList) for (const x of l.entries) {
      if (!x.media || x.media.isAdult) continue;
      his.set(x.mediaId, { n: Math.round((x.score || 0) / 5), st: x.status }); hm.set(x.mediaId, { ...slim(x.media), pop: x.media.popularity || 0 });
    }
    if (!his.size) { cmp = null; out.innerHTML = `<p class="muted">La liste de ${esc(who)} est vide pour l'instant.</p>`; return; }
    cmp = { who, his, media: hm, tab: 'his', genres: new Set(), all: new Set(), added: new Set() };
    drawCmp();
  } catch (err) {
    cmp = null; out.innerHTML = `<p class="warn">${/not found/i.test(err?.message || '') ? 'Aucun compte AniList à ce nom : vérifie le pseudo.' : /private/i.test(err?.message || '') ? 'Sa liste est privée : il faut la rendre publique dans les réglages AniList.' : esc(errText(err))}</p>`;
  } finally { $('frGo').disabled = false; }
});
const avg20 = xs => { const ns = xs.map(x => x.n).filter(Boolean); return ns.length ? Math.round(ns.reduce((a, b) => a + b, 0) / ns.length) : 0; };
// The series only they have: their seasons put together, with the same cuts as in your list.
function theirGroups(mine) {
  const { his, media: hm } = cmp, near = new Map([...hm.keys()].map(id => [id, new Set()])), seen = new Set(), out = [];
  for (const m of hm.values()) for (const r of m.rel) {
    const o = hm.get(r.id); if (!o || !MAIN.has(m.format) || !MAIN.has(o.format) || stray(m, o) || (r.t === 'SEQUEL' ? apart(m, o) : apart(o, m))) continue;
    near.get(m.id).add(o.id); near.get(o.id).add(m.id);
  }
  for (const id of hm.keys()) {
    if (seen.has(id)) continue;
    const xs = [], stack = [id]; while (stack.length) { const x = stack.pop(); if (seen.has(x)) continue; seen.add(x); xs.push(hm.get(x)); stack.push(...near.get(x)); }
    if (xs.some(m => mine.has(m.id))) continue;
    xs.sort((a, b) => dateKey(a) - dateKey(b));
    const es = xs.map(m => his.get(m.id)), is = (...k) => es.some(x => k.includes(x.st)), first = xs[0], films = xs.filter(m => m.format === 'MOVIE').length, tv = xs.length - films;
    const st = !MAIN.has(first.format) ? 'extra' : is('CURRENT', 'REPEATING', 'PAUSED') || (is('COMPLETED') && is('PLANNING')) ? 'cur' : is('COMPLETED') ? 'seen' : is('DROPPED') ? 'drop' : 'plan';
    out.push({ id: first.id, st, name: short(first.title), title: first.title, cover: first.cover, color: first.color, n: avg20(es), pop: Math.max(...xs.map(m => m.pop)), allGenres: [...new Set(xs.flatMap(m => m.genres))],
      size: st === 'extra' ? ({ OVA: 'OAV', SPECIAL: 'Spécial', MUSIC: 'Clip' }[first.format] || 'Spécial') : [tv && `${tv} saison${tv > 1 ? 's' : ''}`, films && `${films} film${films > 1 ? 's' : ''}`].filter(Boolean).join(', ') });
  }
  return out.sort((a, b) => b.n - a.n || b.pop - a.pop);
}
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>', PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const theirCard = g => { const ok = cmp.added.has(g.id); return `<div class="hc"><button class="mini" type="button" data-peek="${g.id}">${poster(g, true)}<b>${esc(g.name)}</b><span>${esc([g.n && g.n + '/20', g.size].filter(Boolean).join(', '))}</span></button><span class="hp"><button type="button" data-cadd="${g.id}" ${ok ? 'disabled' : ''} aria-label="${ok ? 'Ajouté : ' : 'Ajouter à « À regarder » : '}${esc(g.name)}">${ok ? CHECK : PLUS}</button></span></div>`; };
function drawCmp() {
  if (!cmp) return;
  const { who, his, tab } = cmp, gs = buildGroups(), mine = new Set(gs.flatMap(g => g.seasons.map(s => s.m.id)));
  const both = [], onlyMe = [];
  for (const g of gs) {
    const h = g.seasons.map(s => his.get(s.m.id)).filter(Boolean);
    if (h.length) both.push({ g, me: g.cat !== 'todo', him: h.some(x => x.st !== 'PLANNING'), a: noteOf(g), b: avg20(h) }); else onlyMe.push(g);
  }
  const theirs = theirGroups(mine), sizeOf = g => g.rel.length ? `${g.rel.length} ${g.rel.every(isFilmS) ? 'film' : 'saison'}${g.rel.length > 1 ? 's' : ''}` : 'Pas encore sorti';
  const say = o => o.a || o.b ? `Toi ${o.a || '–'}, ${who} ${o.b || '–'}` : 'Pas noté', top = xs => xs.sort((x, y) => y.a + y.b - x.a - x.b);
  const pair = (f, sub) => top(both.filter(f)).map(o => ({ g: o.g, html: mini(o.g, sub(o)) }));
  const isLove = o => o.me && o.him && o.a >= 15 && o.b >= 15, isClash = o => o.me && o.him && !isLove(o) && o.a && o.b && Math.abs(o.a - o.b) >= 4;
  const they = k => theirs.filter(g => g.st === k).map(g => ({ g, html: theirCard(g) }));
  const secs = tab === 'his' ? [
    ['plan', 'À regarder', `Ce que ${who} prévoit de voir`, 'todo', they('plan')], ['cur', 'En cours', `Ce que ${who} regarde ou a mis en pause`, 'watching', they('cur')],
    ['seen', 'Déjà vu', 'Les mieux notés d\'abord', 'done', they('seen')], ['drop', 'Abandonné', `Ce que ${who} n'a pas fini`, 'todo', they('drop')], ['extra', 'OAV et spéciaux', 'Les épisodes à part', 'waiting', they('extra')],
  ] : tab === 'both' ? [
    ['wish', 'À regarder tous les deux', 'Pas encore commencés : à voir ensemble ?', 'todo', pair(o => !o.me && !o.him, o => sizeOf(o.g))],
    ['hesaw', `${who} l'a vu, toi pas encore`, 'Dans ta liste « À regarder »', 'watching', pair(o => !o.me && o.him, o => o.b ? `${who} : ${o.b}/20` : 'Pas noté')],
    ['isaw', `Tu l'as vu, ${who} pas encore`, 'Dans sa liste « À regarder »', 'waiting', pair(o => o.me && !o.him, o => o.a ? `Toi : ${o.a}/20` : CAT[o.g.cat].l)],
    ['love', 'Adorés tous les deux', '15/20 ou plus des deux côtés', 'done', pair(isLove, say)], ['clash', 'Pas d\'accord', 'Au moins 4 points d\'écart', 'watching', pair(isClash, say)],
    ['rest', 'Vus tous les deux', '', 'done', pair(o => o.me && o.him && !isLove(o) && !isClash(o), say)],
  ] : CATS.map(c => ['m-' + c.k, c.l, '', c.k, onlyMe.filter(g => g.cat === c.k).sort((a, b) => noteOf(b) - noteOf(a) || b.updated - a.updated).map(g => ({ g, html: mini(g, noteOf(g) ? noteOf(g) + '/20' : sizeOf(g)) }))]);
  // The genres of this view, as chips; several can be on at once.
  const n = {}; for (const s of secs) for (const x of s[4]) for (const k of x.g.allGenres) n[k] = (n[k] || 0) + 1;
  for (const k of cmp.genres) if (!n[k]) cmp.genres.delete(k);
  const chips = Object.entries(n).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr')).map(([k, v]) => `<button class="chip" type="button" data-cg="${esc(k)}" aria-pressed="${cmp.genres.has(k)}">${esc(k)} ${v}</button>`).join('');
  const fits = x => [...cmp.genres].every(k => x.g.allGenres.includes(k)), N = 12;
  const body = secs.map(([k, t, sub, c, xs]) => {
    const ys = xs.filter(fits); if (!ys.length) return '';
    const whole = cmp.all.has(k) || ys.length <= N + 3, id = 'cmp-' + k;
    return `<details class="cat cmp" data-cat="${id}" style="--c:var(--c-${c})" ${catShut.has(id) ? '' : 'open'}><summary class="cat-h"><h3>${esc(t)}</h3><span class="n">${ys.length}</span><span class="chev" aria-hidden="true"></span>${sub ? `<small>${esc(sub)}</small>` : ''}</summary><div class="cgrid">${(whole ? ys : ys.slice(0, N)).map(x => x.html).join('')}</div>${whole ? '' : `<button class="btn ghost sm" type="button" data-call="${k}">Voir les ${ys.length - N} autres</button>`}</details>`;
  }).join('');
  const tabs = [['his', `Chez ${who}`, theirs.length, `Dans la liste de ${who}, pas dans la tienne. Touche une affiche pour lire le résumé.`], ['both', 'En commun', both.length, 'Dans vos deux listes.'], ['mine', 'Chez toi', onlyMe.length, `Dans ta liste, pas dans celle de ${who}.`]];
  $('frOut').innerHTML = `<div class="tabs ctabs" role="group" aria-label="Comparaison avec ${esc(who)}">${tabs.map(([k, l, x]) => `<button class="tab" type="button" data-ct="${k}" aria-pressed="${tab === k}"><span>${esc(l)}</span><sup>${x}</sup></button>`).join('')}</div>
    <p class="muted cwhat">${esc(tabs.find(t => t[0] === tab)[3])}</p>
    ${chips ? `<div class="chips" role="group" aria-label="Genres">${chips}</div>` : ''}
    ${body || `<p class="muted">${cmp.genres.size ? 'Rien avec tous ces genres : décoches-en un.' : tab === 'his' ? `Tu as déjà tout ce qu'il y a dans la liste de ${esc(who)}.` : tab === 'both' ? `Rien en commun avec ${esc(who)} pour l'instant.` : `${esc(who)} a déjà tous tes animés dans sa liste.`}</p>`}`;
}
$('frOut').addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t || !cmp) return;
  const again = sel => { const c = $('frOut').querySelector('.chips'), x = c?.scrollLeft || 0; drawCmp(); const d = $('frOut').querySelector('.chips'); if (d) d.scrollLeft = x; $('frOut').querySelector(sel)?.focus({ preventScroll: true }); };
  if (t.dataset.ct) { cmp.tab = t.dataset.ct; again(`[data-ct="${cmp.tab}"]`); }
  else if (t.dataset.cg) { const k = t.dataset.cg; if (!cmp.genres.delete(k)) cmp.genres.add(k); again(`[data-cg="${CSS.escape(k)}"]`); }
  else if (t.dataset.call) { const k = t.dataset.call; cmp.all.add(k); again(`[data-cat="cmp-${k}"]>summary`); }
  else if (t.dataset.peek) peek(+t.dataset.peek);
  else if (t.dataset.cadd) addTheirs(+t.dataset.cadd);
});
// Put one of their anime in your « À regarder », with its whole series.
async function addTheirs(id) {
  const all = () => document.querySelectorAll(`[data-cadd="${id}"]`), big = b => b.classList.contains('btn');
  all().forEach(b => { b.disabled = true; b.innerHTML = '<span class="spin"></span>'; });
  try {
    await expand([id], 0); await addFranchise(chainOf(id).map(m => m.id), []); cmp?.added.add(id);
    all().forEach(b => { b.innerHTML = big(b) ? 'Ajouté' : CHECK; }); render(); toast(`« ${media[id]?.title || 'Animé'} » ajouté dans « À regarder »`);
  } catch (err) { all().forEach(b => { b.disabled = false; b.innerHTML = big(b) ? '+ À regarder' : PLUS; }); toast(errText(err)); }
}
// A look at one of their anime before adding it: the summary, where it is in Belgium, the languages, the trailer.
let peekN = 0;
async function peek(id) {
  const my = ++peekN, m = cmp.media.get(id), x = cmp.his.get(id), who = cmp.who;
  const st = { PLANNING: 'dans sa liste « À regarder »', CURRENT: 'en train de le regarder', REPEATING: 'en train de le revoir', PAUSED: 'en pause', COMPLETED: 'déjà vu', DROPPED: 'abandonné' }[x.st];
  $('peTitle').textContent = m.title; $('peMeta').textContent = [m.year, m.genres.slice(0, 3).join(', ')].filter(Boolean).join(' / ');
  const head = more => `<div class="pe">${poster(m, true)}<div><p><b>${esc(who)}</b> : ${st}${x.n ? `, noté ${x.n}/20` : ''}</p>${more}</div></div>`;
  $('peBody').innerHTML = head('') + wait('Je cherche les infos…'); openSheet($('peek'));
  try {
    const r = (await gql(`query($id:Int){Media(id:$id){${REC_D}}}`, { id })).Media;
    await Promise.all([beLook([recItem(r)]).catch(() => {}), loadDubs([id]).catch(() => {})]);
    if (my !== peekN) return;
    const ps = beOf(id) || aniBE(r).length ? recPlats(r) : [], ok = cmp?.added.has(id), en = plainText(r.description); let txt = beOf(id)?.fr || trDone['m' + id] || '';
    $('peBody').innerHTML = head(`<div class="tags">${ps.map(n => `<span class="tag${/crunchyroll/i.test(n) ? ' cr' : ''}">${esc(n)}</span>`).join('') || `<span class="muted">Pas en streaming ${inLand()}</span>`}</div>${langBox([id], ps.length ? subsOf(ps) : '')}`)
      + `<p id="peSum">${txt ? esc(txt) : en ? 'Traduction du résumé…' : 'Pas de résumé.'}</p><div class="row"><button class="btn main" type="button" data-cadd="${id}" ${ok ? 'disabled' : ''}>${ok ? 'Ajouté' : '+ À regarder'}</button>${trailerBtn(r.trailer && { id: String(r.trailer.id), site: r.trailer.site }, m.title)}</div>`;
    if (!txt && en) { try { txt = await toFrench('m' + id, en); } catch { txt = en; } if (my === peekN) $('peSum').textContent = txt; }
  } catch (err) { if (my === peekN) $('peBody').innerHTML = head('') + `<p class="warn">${esc(errText(err))}</p>`; }
}
$('peek').addEventListener('click', e => { const t = e.target.closest('button'); if (!t) return; if (t.dataset.close != null) shut($('peek')); else if (t.dataset.cadd) addTheirs(+t.dataset.cadd); });

/* ---------- the country, in « Moi » ---------- */
drawLand();
$('land').addEventListener('change', e => { setLand(e.target.value); toast(`Plateformes : ${LANDS[land][0]}`); });
$('landGo').addEventListener('click', () => { filter = 'me'; render(); $('land').scrollIntoView({ block: 'center' }); $('land').focus({ preventScroll: true }); });

/* ---------- the first launch: country, anime already seen, sync ---------- */
let he = null;   // { i: screen, seen: ids chosen, xs: anime proposed }
$('helloGo').addEventListener('click', openHello);
function openHello() { LS.set('ma.hello', true); he = { i: 0, seen: new Set(), xs: null }; drawHello(); openSheet($('hello')); }
const helloBack = () => { if (!he?.i || he.busy) return false; he.i--; drawHello(); return true; };
const heDots = () => `<p class="he-n">Étape ${he.i + 1} sur 3</p>`;
function drawHello() {
  const b = $('heBody'), top = (h, p) => `<div class="he-t">${he.i ? '' : document.querySelector('.brand .logo').outerHTML}<h2 id="heT" tabindex="-1">${h}</h2><p>${p}</p></div>`;
  const foot = (main, side) => `<div class="he-f">${heDots()}<div class="row">${side}${main}</div></div>`;
  if (he.i === 0) b.innerHTML = top('Bienvenue dans Yume', 'Garde le fil de tes animés : ce que tu as vu, ce qui arrive, et où le regarder.')
    + `<div class="he-b"><h3 id="heL">Tu regardes depuis quel pays ?</h3><div class="he-c" role="radiogroup" aria-labelledby="heL">${Object.entries(LANDS).map(([k, v]) => `<button type="button" class="chip" role="radio" aria-pressed="${k === land}" aria-checked="${k === land}" data-land="${k}">${v[0]}</button>`).join('')}</div></div>`
    + foot('<button class="btn main" type="button" data-he="next">Continuer</button>', `<button class="btn ghost" type="button" data-he="${token ? 'end' : 'login'}">${token ? 'Fermer' : "J'ai déjà un compte AniList"}</button>`);
  else if (he.i === 1) {
    b.innerHTML = top('Lesquels as-tu vus ?', 'Touche ceux que tu connais déjà. Toutes les saisons sorties seront cochées ; tu pourras corriger dans leur fiche.')
      + `<div class="he-b" id="heGrid">${he.xs ? helloGrid() : wait('Je cherche les plus connus…')}</div>` + foot('<button class="btn main" type="button" data-he="add"></button>', '');
    helloCount(); if (!he.xs) helloLoad();
  } else b.innerHTML = top(he.n ? `${he.n} animé${he.n > 1 ? 's' : ''} dans ta liste` : 'C\'est prêt', 'Avec le bouton « + », ajoute les autres un par un ou colle toute une liste.')
    + (token ? '' : `<div class="he-b"><h3>Tu as un téléphone et un PC ?</h3><p>Un compte AniList gratuit garde ta liste en lieu sûr et la même partout. Sans compte, elle reste sur cet appareil.</p></div>`)
    + foot(token ? '<button class="btn main" type="button" data-he="end">Ouvrir Yume</button>' : '<button class="btn main" type="button" data-he="login">Synchroniser</button>', token ? '' : '<button class="btn ghost" type="button" data-he="end">Plus tard</button>');
  $('hello').scrollTop = 0; if ($('hello').open) $('heT').focus({ preventScroll: true });
}
const helloGrid = () => he.xs.length ? `<div class="he-g">${he.xs.map(m => `<button type="button" data-hs="${m.id}" aria-pressed="${he.seen.has(m.id)}"><span class="poster" style="--pc:${esc(m.color || '#2b3a5e')}"><img src="${esc(m.cover)}" alt="" loading="lazy">${CHECK}</span><b>${esc(short(m.title))}</b></button>`).join('')}</div>` : '<p class="muted">Tous les plus connus sont déjà dans ta liste.</p>';
function helloCount() { const t = $('heBody').querySelector('[data-he=add]'), n = he.seen.size; if (t) t.textContent = n ? `Ajouter ${n > 1 ? `les ${n}` : 'cet animé'}` : 'Passer'; }
async function helloLoad() {
  const my = he;
  try {
    const d = await gql(`{a:Page(perPage:50){media(type:ANIME,isAdult:false,format_in:[TV,MOVIE],sort:POPULARITY_DESC){${CMP_F}}} b:Page(page:2,perPage:50){media(type:ANIME,isAdult:false,format_in:[TV,MOVIE],sort:POPULARITY_DESC){${CMP_F}}}}`), mine = inList();
    my.xs = [...d.a.media, ...d.b.media].filter(m => !isSequel(m) && !mine.has(m.id)).slice(0, 36).map(m => { const x = slim(m); return { id: x.id, title: x.title, cover: x.cover, color: x.color }; });
    if (he === my && he.i === 1) $('heGrid').innerHTML = helloGrid();
  } catch (err) { if (he === my && he.i === 1) $('heGrid').innerHTML = `<p class="warn">${esc(errText(err))}</p>`; }
}
$('hello').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t || he.busy) return;
  if (t.dataset.land) {
    setLand(t.dataset.land);
    for (const x of $('heBody').querySelectorAll('[data-land]')) { x.setAttribute('aria-pressed', x === t); x.setAttribute('aria-checked', x === t); }
  } else if (t.dataset.hs) { const id = +t.dataset.hs; if (!he.seen.delete(id)) he.seen.add(id); t.setAttribute('aria-pressed', he.seen.has(id)); helloCount(); }
  else if (t.dataset.he === 'next') { LS.set('ma.land', land); he.i = 1; drawHello(); }
  else if (t.dataset.he === 'end') shut($('hello'));
  else if (t.dataset.he === 'login') { LS.set('ma.land', land); if (direct()) { t.disabled = true; location.href = authUrl(); } else { shut($('hello')); setTimeout(() => { drawAccount(); openSheet($('account')); }, 260); } }
  else if (t.dataset.he === 'add') {
    const ids = [...he.seen], had = buildGroups().length;
    if (ids.length) {
      he.busy = t.disabled = true; t.innerHTML = '<span class="spin"></span> Je cherche les saisons…';
      try {
        await expand(ids);   // every season of all of them at once: a few requests, whatever the number
        for (const id of ids) { const ch = chainOf(id); await addFranchise(ch.map(m => m.id), ch.filter(m => m.status !== 'NOT_YET_RELEASED').map(m => m.id)); }
      } catch (err) { he.busy = false; t.disabled = false; helloCount(); toast(errText(err)); return; }
      he.busy = false; render();
    }
    he.n = buildGroups().length - had; he.xs = null; he.seen.clear(); he.i = 2; drawHello();
  }
});

/* ---------- « Mon bilan »: the year in anime ---------- */
// No date can be trusted for what was ticked when the list was first filled: the person says what they
// watched this year. What came out this year, and what was ticked as they went, is chosen beforehand.
const yearNow = () => { const d = new Date(); return d.getFullYear() - (d.getMonth() === 0 ? 1 : 0); };   // in January, still the year that ended
let yr = null;   // { y, i: screen (0: the choice), xs: [{ g, on, n, max, film }], s: figures }
$('yrGo').addEventListener('click', () => {
  const y = yearNow(), kept = LS.get('ma.year', {})[y], log = eplog[y] || {};
  const xs = buildGroups().map(g => {
    const max = g.rel.reduce((t, s) => t + epsSeenOf(s), 0), auto = Math.min(max, g.rel.reduce((t, s) => t + Math.max(log[s.m.id] || 0, s.m.year === y ? epsSeenOf(s) : 0), 0));
    const k = kept?.[g.root], n = Math.min(max, Math.max(k || 0, auto));
    return { g, max, on: kept && g.root in kept ? k > 0 : n > 0, n: n || max, film: isFilm(g) };
  }).filter(x => x.max).sort((a, b) => b.on - a.on || b.g.updated - a.g.updated);
  yr?.tl?.kill(); yr = { y, i: 0, xs }; loadGsap(); drawYear(); openSheet($('year'));
});
const yearBack = () => { if (!yr?.i) return false; yearGo(-1); return true; };
const YEAR_END = 5;
// GSAP plays the story screens. It loads while the person fills in the choice screen; without it (offline,
// or « réduire les animations » on the phone) every screen simply shows as it is.
const gs = () => window.gsap && !matchMedia('(prefers-reduced-motion: reduce)').matches ? window.gsap : null;
function loadGsap() { if (window.gsap || $('gsapJs')) return; const s = document.createElement('script'); s.id = 'gsapJs'; s.src = 'gsap-3.15.1.min.js'; s.onerror = () => s.remove(); document.head.append(s); }
// Next leaves to the left and back to the right, quicker than the new screen comes in. Tapping again meanwhile only moves the target.
function yearGo(d) {
  const my = yr, g = gs(); yr.i = Math.max(0, Math.min(YEAR_END, yr.i + d)); if (yr.out) return;
  yr.tl?.kill(); if (!g) { drawYear(d); return; }
  yr.out = g.to($('yrBody').querySelector('.yr-pg'), { x: -20 * d, autoAlpha: 0, duration: 0.12, ease: 'power1.out', onComplete() { my.out = null; if (yr === my) drawYear(d); } });
}
function yearPlay(dir) {
  const g = gs(), i = yr.i; if (!g || !i) return;
  const b = $('yrBody'), q = s => b.querySelectorAll(s), h = $('yrT'), OFF = 'transform,opacity,visibility';
  const tl = yr.tl = g.timeline({ defaults: { duration: 0.4, ease: 'power3.out', clearProps: OFF } });
  const up = (els, at, more) => tl.from(els, { y: 18, autoAlpha: 0, ...more }, at);
  // Every number of a text climbs from 0 to its value, the words around it stay put.
  const count = (el, at, duration) => {
    const t = el.textContent, o = { k: 0 }, put = () => { el.textContent = o.k < 1 ? t.replace(/\d+(?:[\u00a0\u202f.]\d{3})*/g, m => nf(Math.round(m.replace(/\D/g, '') * o.k))) : t; };
    if (el === h) { h.style.minHeight = h.offsetHeight + 'px'; h.setAttribute('aria-label', t); }
    put(); tl.to(o, { k: 1, duration, ease: 'power2.out', clearProps: '', onUpdate: put }, at);
  };
  const letters = at => {
    const t = h.textContent.normalize('NFC'); h.setAttribute('aria-label', t);
    h.innerHTML = `<span aria-hidden="true">${t.split(' ').map(w => `<span class="yr-w">${[...w].map(c => `<i>${esc(c)}</i>`).join('')}</span>`).join(' ')}</span>`;
    tl.from(h.querySelectorAll('i'), { y: 26, autoAlpha: 0, stagger: { amount: Math.min(0.4, t.length * 0.035) } }, at);
  };
  if (dir > 0) tl.from(q('.yr-d i')[i - 1].firstChild, { scaleX: 0, transformOrigin: 'left', duration: 0.3 }, 0);
  if (i < YEAR_END) tl.from(b.querySelector('.yr-pg'), { x: 24 * dir, duration: 0.3 }, 0);
  const ps = q('.yr-p');
  if (i === 1) {
    tl.from(q('.yr-m .poster'), { y: 40, scale: 0.9, rotation: k => k % 2 ? 4 : -4, autoAlpha: 0, duration: 0.5, ease: 'back.out(1.5)', stagger: 0.09 }, 0);
    up(ps[0], 0.45); up(h, 0.55); count(h, 0.6, 1.3); up(ps[1], 1.25);
  } else if (i === 2) {
    up(ps, 0); letters(0.12); up(q('.yr-g li'), 0.45, { stagger: 0.08 });
    tl.from(q('.yr-g u'), { scaleX: 0, transformOrigin: 'left', duration: 0.8, stagger: 0.08 }, 0.55);
    q('.yr-g b').forEach((el, k) => count(el, 0.55 + k * 0.08, 0.7));
  } else if (i === 3) {
    tl.from(q('.yr-b .poster'), { y: 60, scale: 0.9, rotation: -6, autoAlpha: 0, duration: 0.6, ease: 'back.out(1.4)' }, 0);
    up(ps[0], 0.35); letters(0.45); up(ps[1], 0.85); count(ps[1], 0.85, 0.8);
  } else if (i === 4) {   // from the last to the first, who gets a little nod
    const li = q('.yr-t li'), n = li.length; up(h, 0); up(li, 0.2, { y: 30, stagger: { each: 0.16, from: 'end' } });
    tl.to(li[0].querySelector('.poster'), { scale: 1.12, duration: 0.16, repeat: 1, yoyo: true, ease: 'power2.out' }, 0.45 + n * 0.16);
  }
  yr.seen ||= new Set(); if (yr.seen.has(i)) tl.timeScale(2); yr.seen.add(i);
}
function yearSum() {
  const xs = yr.xs.filter(x => x.on), gen = {}; let eps = 0, min = 0;
  for (const x of xs) {
    const all = x.g.rel.reduce((t, s) => t + minsOf(s.m, epsSeenOf(s)), 0), m = all / x.max * x.n; x.min = m;
    if (!x.film) eps += x.n; min += m; for (const k of x.g.allGenres) gen[k] = (gen[k] || 0) + 1;
  }
  const noted = xs.filter(x => noteOf(x.g)).length >= Math.min(3, xs.length);
  const top = xs.slice().sort((a, b) => (noted ? noteOf(b.g) - noteOf(a.g) : 0) || isFav(b.g) - isFav(a.g) || b.min - a.min).slice(0, 5);
  return { xs, eps, min: Math.round(min), films: xs.filter(x => x.film).length, noted, top, long: xs.slice().sort((a, b) => b.min - a.min)[0], gen: Object.entries(gen).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr')).slice(0, 5) };
}
const yImg = (x, big) => `<span class="poster" style="--pc:${esc(x.g.color || '#2b3a5e')}">${x.g.cover ? `<img src="${esc(x.g.cover)}" alt="" ${big ? '' : 'loading="lazy"'}>` : ''}</span>`;
const nAnime = n => `${n} animé${n > 1 ? 's' : ''}`;
const partsOf = s => [nAnime(s.xs.length), s.eps ? `${nf(s.eps)} épisode${s.eps > 1 ? 's' : ''}` : '', s.films ? `${s.films} film${s.films > 1 ? 's' : ''}` : ''].filter(Boolean);
function drawYear(dir = 1) {
  const b = $('yrBody'), { y, i } = yr; $('year').classList.toggle('story', i > 0);
  if (!i) {
    b.innerHTML = `<div class="dh plain"><h2 id="yrT">Mon bilan ${y}</h2><p>Coche ce que tu as regardé en ${y}, et combien d'épisodes.</p><button class="x" type="button" data-close aria-label="Fermer">×</button></div>
      <div class="db"><ul class="yr-l">${yr.xs.map((x, k) => `<li><label>${yImg(x)}<input type="checkbox" data-yk="${k}" ${x.on ? 'checked' : ''}><span><b>${esc(x.g.name)}</b><small>${x.film ? 'Film' : nEps(x.max) + ' vus'}</small></span></label>${x.film ? '' : `<span class="yr-n" ${x.on ? '' : 'hidden'}><input type="number" inputmode="numeric" min="1" max="${x.max}" value="${x.n}" data-yn="${k}" aria-label="Épisodes de ${esc(x.g.name)} vus en ${y}"><small>ép.</small></span>`}</li>`).join('')}</ul></div>
      <div class="yr-go"><button class="btn main" type="button" data-yr="go"></button></div>`;
    yearBtn(); return;
  }
  const s = yr.s, g0 = s.gen[0];
  const page = i === 1 ? `<div class="yr-m" aria-hidden="true">${s.xs.slice(0, 6).map(x => yImg(x, 1)).join('')}</div><p class="yr-p">En ${y}, tu as passé</p><h2 id="yrT">${span2(s.min)}</h2><p class="yr-p">devant tes animés : ${esc(partsOf(s).join(', '))}.</p>`
    : i === 2 ? `<p class="yr-p">Ton genre de l'année</p><h2 id="yrT">${esc(g0 ? g0[0] : 'Un peu de tout')}</h2><ul class="yr-g">${s.gen.map(([k, n]) => `<li><span>${esc(k)}</span><b>${n}</b><i aria-hidden="true"><u style="width:${100 * n / g0[1]}%"></u></i></li>`).join('')}</ul>`
    : i === 3 ? `<div class="yr-b">${yImg(s.long, 1)}</div><p class="yr-p">Ton marathon</p><h2 id="yrT" class="sm">${esc(s.long.g.name)}</h2><p class="yr-p">${s.long.film ? '' : nEps(s.long.n) + ', '}${span2(Math.round(s.long.min))}</p>`
    : i === 4 ? `<h2 id="yrT" class="sm">${s.noted ? 'Tes préférés' : 'Tes plus regardés'}</h2><ol class="yr-t">${s.top.map(x => `<li>${yImg(x, 1)}<b>${esc(x.g.name)}</b>${noteOf(x.g) ? `<span>${noteOf(x.g)}/20</span>` : ''}</li>`).join('')}</ol>`
    : `<h2 id="yrT" class="vh">Ton bilan en image</h2><canvas id="yrC" width="1080" height="1920" role="img" aria-label="${esc(`Mon année ${y} : ${span2(s.min)}, ${partsOf(s).join(', ')}. ${s.top.map(x => x.g.name).join(', ')}`)}"></canvas><p class="yr-s" id="yrS"></p>`;
  b.innerHTML = `<div class="yr-d" aria-hidden="true">${[1, 2, 3, 4, 5].map(k => `<i>${k <= i ? '<u></u>' : ''}</i>`).join('')}</div><button class="x" type="button" data-close aria-label="Fermer">×</button>
    <div class="yr-pg">${page}</div><div class="yr-f"><button class="btn ghost" type="button" data-yr="back">Retour</button>${i < YEAR_END ? '<button class="btn main" type="button" data-yr="next">Suivant</button>' : ''}</div>`;
  $('year').scrollTop = 0; (b.querySelector('[data-yr=next]') || b.querySelector('[data-yr=back]')).focus({ preventScroll: true });
  yearPlay(dir); if (i === YEAR_END) yearImage();
}
function yearBtn() { const n = yr.xs.filter(x => x.on).length, t = $('yrBody').querySelector('[data-yr=go]'); t.disabled = !n; t.textContent = n ? `Voir mon bilan (${nAnime(n)})` : 'Coche au moins un animé'; }
$('year').addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.yk) { const x = yr.xs[t.dataset.yk]; x.on = t.checked; const n = t.closest('li').querySelector('.yr-n'); if (n) n.hidden = !x.on; yearBtn(); }
  else if (t.dataset.yn) { const x = yr.xs[t.dataset.yn]; x.n = Math.min(x.max, Math.max(1, Math.round(+t.value) || 1)); }
});
$('year').addEventListener('change', e => { if (e.target.dataset.yn) e.target.value = yr.xs[e.target.dataset.yn].n; });
$('year').addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t) { if (yr?.i && yr.tl?.isActive()) yr.tl.progress(1); return; }   // a tap shows everything at once
  if (t.dataset.close != null) shut($('year'));
  else if (t.dataset.yr === 'go') {
    const all = LS.get('ma.year', {}); all[yr.y] = Object.fromEntries(yr.xs.map(x => [x.g.root, x.on ? x.n : 0])); LS.set('ma.year', all);
    yr.s = yearSum(); yr.i = 1; drawYear();
  } else if (t.dataset.yr === 'next') yearGo(1); else if (t.dataset.yr === 'back') yearBack();
  else if (t.id === 'yrShare') navigator.share({ files: [yr.file], title: `Mon année ${yr.y} en animés` }).catch(() => { });
});
// The picture to share, 1080 × 1920 like a story. Posters come from AniList's server, which allows it.
const loadImg = u => new Promise(ok => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => ok(im); im.onerror = () => ok(null); im.src = u + (u.includes('?') ? '&' : '?') + 'yume'; });
async function yearImage() {
  const my = yr, s = yr.s, cv = $('yrC'), c = cv.getContext('2d'), SE = '"Shippori Mincho B1",Georgia,serif', SA = '"Zen Kaku Gothic New",system-ui,sans-serif';
  const [ims] = await Promise.all([Promise.all(s.top.map(x => x.g.cover ? loadImg(x.g.cover) : null)), ...['800 90px ' + SE, '700 40px ' + SA, '400 40px ' + SA].map(f => document.fonts?.load(f).catch(() => { }))]);
  if (yr !== my || !$('yrC')) return;
  const text = (t, x, y, font, col, w) => { c.font = font; c.fillStyle = col; let u = t; if (w) while (c.measureText(u).width > w && u.length > 2) u = u.slice(0, -2).trimEnd() + '…'; c.fillText(u, x, y); };
  const fitF = (t, size, w) => { do c.font = `800 ${size}px ${SE}`; while (c.measureText(t).width > w && (size -= 4) > 40); return c.font; };
  const box = (im, x, y, w, h, r, col) => {
    c.save(); c.beginPath(); c.roundRect(x, y, w, h, r); c.clip(); c.fillStyle = col || '#2b3a5e'; c.fillRect(x, y, w, h);
    if (im) { const k = Math.max(w / im.width, h / im.height), a = im.width * k, b = im.height * k; c.drawImage(im, x + (w - a) / 2, y + (h - b) / 2, a, b); } c.restore();
  };
  const INK = '#F4EFE2', SOFT = '#A9BAD0', GOLD = '#E8B84A', L = 84, W = 912;
  c.fillStyle = '#0F2747'; c.fillRect(0, 0, 1080, 1920);
  text(`Mon année ${my.y} en animés`, L, 168, `800 60px ${SE}`, INK);
  const t = span2(s.min); text(t, L, 330, fitF(t, 128, W), GOLD);
  text(partsOf(s).join(', '), L, 402, `400 42px ${SA}`, SOFT, W);
  // The first one large, the four others beside it, two by two.
  const top = s.top, one = top.length < 2, bw = one ? W : 520, bh = 742, y0 = 470, sw = 184, sh = 363;
  box(ims[0], L, y0, bw, bh, 22, top[0].g.color);
  top.slice(1).forEach((x, k) => box(ims[k + 1], L + 536 + (k % 2) * (sw + 8), y0 + Math.floor(k / 2) * (sh + 16), sw, sh, 18, x.g.color));
  text(s.noted ? 'Mes préférés' : 'Mes plus regardés', L, 1300, `700 38px ${SA}`, GOLD);
  top.forEach((x, k) => { const n = noteOf(x.g), y = 1368 + k * 66; text(String(k + 1), L, y, `800 44px ${SE}`, SOFT); text(x.g.name, L + 56, y, `700 42px ${SA}`, INK, W - 56 - (n ? 150 : 0)); if (n) { c.textAlign = 'right'; text(`${n}/20`, L + W, y, `400 40px ${SA}`, SOFT); c.textAlign = 'left'; } });
  if (s.gen[0]) text(`Genre de l'année : ${s.gen[0][0]}`, L, 1764, `400 42px ${SA}`, INK, 640);
  c.font = `800 48px ${SE}`; const yx = L + W - c.measureText('Yume').width;
  c.save(); c.translate(yx - 84, 1696); c.scale(0.92, 0.92); c.fillStyle = GOLD; c.fill(new Path2D('M32 22 Q28 20 28 25 L28 71 Q28 76 32 74 L74 51 Q78 48 74 45 Z')); c.restore();
  text('Yume', yx, 1756, `800 48px ${SE}`, INK);
  cv.classList.add('in'); gs()?.from(cv, { y: 44, scale: 0.92, rotation: -2, autoAlpha: 0, duration: 0.6, ease: 'back.out(1.3)', clearProps: 'transform,opacity,visibility' });
  const blob = await new Promise(ok => { try { cv.toBlob(ok, 'image/png'); } catch { ok(null); } }); if (yr !== my || !$('yrS')) return;
  const name = `Yume ${my.y}.png`, app = window.Capacitor?.isNativePlatform?.(); if (blob) my.file = new File([blob], name, { type: 'image/png' });
  const can = blob && !app && navigator.canShare?.({ files: [my.file] });
  if (my.url) URL.revokeObjectURL(my.url); my.url = blob ? URL.createObjectURL(blob) : '';
  $('yrS').textContent = app || !blob ? "Fais une capture d'écran pour la partager." : '';
  if (blob && !app) $('yrBody').querySelector('.yr-f').insertAdjacentHTML('beforeend', `<a class="btn ${can ? 'ghost' : 'main'}" href="${my.url}" download="${name}">Enregistrer</a>${can ? '<button class="btn main" type="button" id="yrShare">Partager</button>' : ''}`);
}

/* ---------- theme: colour and light / dark ---------- */
// « Selon l'animé » takes the colour of the anime at the top (AniList gives one per poster), like Spotify.
const PALS = [
  { k: 'paille', l: 'Paille (comme le logo)', c: '#E8B84A' },
  { k: 'orange', l: 'Orange', c: '#FF7A3D' },
  { k: 'rouge', l: 'Rouge ruban', c: '#E0483D' },
  { k: 'rose', l: 'Violet et rose', c: '#B47CFF' },
  { k: 'cyan', l: 'Bleu lagon', c: '#3CC4E8' },
];
const MODES = [{ k: '', l: 'Comme le téléphone' }, { k: 'dark', l: 'Sombre' }, { k: 'light', l: 'Clair' }];
const PAL_HEX = { paille: '#E8B84A', orange: '#FF7A3D', rouge: '#E0483D', rose: '#B47CFF', cyan: '#3CC4E8' };
const isDark = () => (document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
function hexRgb(h) { const m = /^#?([\da-f]{6})$/i.exec(h || ''); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
const lum = ([r, g, b]) => { const f = v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const toHex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
// Make a colour readable: bright enough on black in dark mode, deep enough on white in light mode.
function fitColor(hex, dark) {
  let c = hexRgb(hex) || [139, 108, 255];
  for (let i = 0; i < 12 && (dark ? lum(c) < 0.18 : lum(c) > 0.45); i++) c = mix(c, dark ? [255, 255, 255] : [0, 0, 0], 0.12);
  return c;
}
function applyTheme() {
  const pal = PAL_HEX[LS.get('ma.pal', 'paille')] ? LS.get('ma.pal', 'paille') : 'paille', d = isDark(), root = document.documentElement.style;
  const c = fitColor(PAL_HEX[pal], d);
  root.setProperty('--shu', toHex(c));
  root.setProperty('--on-shu', lum(c) > 0.32 ? '#1d1404' : '#fff');
  
  root.setProperty('--glow', toHex(mix(c, d ? [11, 11, 15] : [246, 246, 248], d ? 0.75 : 0.85)));
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', d ? '#081A30' : '#12355E');
  $('themeBtn').innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18Z" fill="currentColor"/></svg>';
}
function drawThemeSheet() {
  const pal = PAL_HEX[LS.get('ma.pal', 'paille')] ? LS.get('ma.pal', 'paille') : 'paille', mode = LS.get('ma.theme', '');
  $('pals').innerHTML = PALS.map(p => `<button type="button" class="pal" role="radio" aria-checked="${p.k === pal}" data-pal="${p.k}"><span style="background:${p.c}"></span>${esc(p.l)}</button>`).join('');
  $('modes').innerHTML = MODES.map(m => `<button type="button" class="chip" role="radio" aria-pressed="${m.k === mode}" aria-checked="${m.k === mode}" data-mode="${m.k}">${m.l}</button>`).join('');
}
{ const t = LS.get('ma.theme', ''); if (t) document.documentElement.dataset.theme = t; }
$('themeBtn').addEventListener('click', () => { drawThemeSheet(); openSheet($('theme')); });
$('theme').addEventListener('click', e => {
  if (e.target.closest('[data-close]')) { shut($('theme')); return; }
  const p = e.target.closest('[data-pal]'), m = e.target.closest('[data-mode]');
  if (p) LS.set('ma.pal', p.dataset.pal);
  if (m) { LS.set('ma.theme', m.dataset.mode); if (m.dataset.mode) document.documentElement.dataset.theme = m.dataset.mode; else delete document.documentElement.dataset.theme; }
  if (p || m) { applyTheme(); drawThemeSheet(); }
});
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);
applyTheme();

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
  const localBefore = { ...entries }, favBefore = [...favs];
  token = v;
  try {
    const d = await gql('{Viewer{id name}}'); viewer = d.Viewer;
    LS.set('ma.token', token); LS.set('ma.viewer', viewer); syncErr = '';
  } catch (err) { token = null; throw err; }
  await pull(true);
  for (const [mid, x] of Object.entries(localBefore).filter(([mid]) => !entries[mid])) { try { await saveEntry(mid, { status: x.status, progress: x.progress || 0, notes: x.notes || '', ...(x.score ? { score: x.score, n20: x.n20 } : {}) }); } catch { break; } }
  { const add = favBefore.filter(id => !favs.has(id)).slice(0, 50); if (add.length) try { await pushFavs(add, true); add.forEach(id => favs.add(id)); saveFavs(); } catch { } }
  render(); toast(`Connexion réussie : ${viewer.name}`);
}
$('account').addEventListener('input', e => {
  if (e.target.id === 'accClient') { clientId = e.target.value.replace(/\D/g, ''); LS.set('ma.client', clientId); $('accLogin').href = authUrl(); }
});
$('account').addEventListener('click', async e => {
  const t = e.target.closest('button,a'); if (!t) return;
  if (t.dataset.close != null) { shut($('account')); return; }
  if (t.id === 'accLogin' && !clientId) { e.preventDefault(); $('accClient').focus(); return; }
  if (t.id === 'accDirect') { t.disabled = true; location.href = authUrl(); return; }
  if (t.id === 'accSync') { shut($('account')); pull(); }
  if (t.id === 'accOut') { logout(); drawAccount(); render(); toast('Cet appareil est déconnecté. Ta liste reste sur AniList.'); }
  if (t.id === 'accGo') {
    const v = $('accToken').value.trim().replace(/\s+/g, '');
    if (v.length < 40) { $('accInfo').textContent = "Ce code semble incomplet : copie tout le texte affiché par AniList."; return; }
    t.disabled = true; $('accInfo').innerHTML = '<span class="spin"></span> Vérification…';
    try { await connect(v); $('accToken').value = ''; shut($('account')); }
    catch (err) { t.disabled = false; $('accInfo').textContent = err.code === 'auth' ? "AniList refuse ce code : recommence l'étape 3." : errText(err); }
  }
});

/* ---------- sheets: open, close, swipe down, Android back ---------- */
// Each open sheet (and the « seasons » step of the add sheet) is one history entry, so the phone's
// back gesture — a swipe from the left or right edge — closes it instead of leaving the app.
let depth = 0, ignorePop = false, pickedStep = false;
if (history.state?.sheet) history.replaceState(null, '');   // a reload leaves no sheet open
const SHEETS = () => [$('trailer'), $('detail'), $('peek'), $('pick'), $('add'), $('account'), $('theme'), $('year'), $('hello')];
function openSheet(d) {
  if (d.open) return;
  d.classList.remove('closing'); d.style.transform = '';
  d.showModal();
  history.pushState({ sheet: d.id }, ''); depth++;
}
function step() { if (pickedStep) return; pickedStep = true; history.pushState({ sheet: 'add', step: 1 }, ''); depth++; }
function unstep() { if (!pickedStep) return; pickedStep = false; depth--; ignorePop = true; history.back(); }
// Close with the exit motion, then really close.
function shut(d) {
  if (!d.open || d.classList.contains('closing')) return;
  if (d.id === 'detail') flyOut(d);
  d.classList.add('closing');
  setTimeout(() => { d.close(); d.classList.remove('closing'); d.style.transform = ''; }, 240);
}
for (const d of SHEETS()) d.addEventListener('close', () => {
  if (d.id === 'add') pickedStep = false;
  if (depth > 0 && !SHEETS().some(x => x.open)) { const n = depth; depth = 0; ignorePop = true; history.go(-n); }
});
addEventListener('popstate', () => {
  if (ignorePop) { ignorePop = false; return; }
  depth = Math.max(0, depth - 1);
  const d = SHEETS().find(x => x.open); if (!d) return;
  if (d.id === 'add' && pickedStep) { pickedStep = false; picked = null; drawCands($('oneTitle').value.trim()); return; }
  const prev = d.id === 'hello' ? helloBack : d.id === 'year' ? yearBack : null;   // one screen back, the sheet stays
  if (prev?.()) { history.pushState({ sheet: d.id }, ''); depth++; return; }
  shut(d);
});
// The poster you touch grows into the top of its sheet; when the sheet closes, it goes back to its card, faster.
// A copy does the trip above everything (a popover, so it passes over the sheet too); only transform, clip-path and opacity move.
const EASE = 'cubic-bezier(0.23, 1, 0.32, 1)', DRAWER = 'cubic-bezier(0.32, 0.72, 0, 1)';
let flight = null, flyFrom = null;   // flight: stops the trip under way
const canFly = () => !!HTMLElement.prototype.showPopover && !matchMedia('(prefers-reduced-motion: reduce)').matches;
const onScreen = el => { const r = el.getBoundingClientRect(); return r.width > 20 && r.top > -r.height / 2 && r.bottom < innerHeight + r.height / 2 && r.left > -r.width / 2 && r.right < innerWidth + r.width / 2; };
function flyCopy(el, box) {
  const r = el.getBoundingClientRect(), w = r.width, h = r.height, c = el.cloneNode(true), d = $('detail');
  c.classList.add('fly'); c.popover = 'manual'; c.setAttribute('aria-hidden', 'true'); c.style.width = w + 'px'; c.style.height = h + 'px';
  for (const im of c.matches('img') ? [c] : c.querySelectorAll('img')) { im.loading = 'eager'; im.decoding = 'sync'; }
  document.body.append(c); c.showPopover(); el.style.visibility = 'hidden';
  // The same crop as the picture at the top of the sheet (cover, center 25%).
  const k = Math.max(box.w / w, box.h / h), x = (w - box.w / k) / 2, y = h - box.h / k, cr = parseFloat(getComputedStyle(d).borderTopLeftRadius) / k || 0, r0 = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
  const t = [], me = flight = () => { t.forEach(clearTimeout); c.remove(); el.style.visibility = ''; d.classList.remove('fly-in'); if (flight === me) flight = null; };
  return { c, me, later: (f, ms) => t.push(setTimeout(f, ms)),
    card: { transform: `translate(${r.left}px,${r.top}px) scale(1)`, clipPath: `inset(0px 0px 0px 0px round ${r0}px ${r0}px ${r0}px ${r0}px)` },
    top: { transform: `translate(${box.x - x * k}px,${box.y - y * k / 4}px) scale(${k})`, clipPath: `inset(${y / 4}px ${x}px ${y * 3 / 4}px ${x}px round ${cr}px ${cr}px 0px 0px)` },
    words(a, b, o) {   // the title and the shade of the card, which the sheet does not have
      for (const s of c.children) if (s.tagName !== 'IMG') s.animate({ opacity: [a, b] }, { fill: 'both', ...o });
      if (!c.matches('img')) c.animate({ opacity: [a, b] }, { fill: 'both', pseudoElement: '::after', ...o });
    } };
}
function flyIn(el) {
  flight?.(); flyFrom = null; const d = $('detail'), h = d.querySelector('.dh.photo');
  if (!h || !canFly() || !onScreen(el) || !(el.matches('img') || el.querySelector('img'))) return;
  flyFrom = el; const ms = phone.matches ? 400 : 300;
  const f = flyCopy(el, { x: d.offsetLeft, y: d.offsetTop, w: h.offsetWidth, h: h.offsetHeight });   // offsets: where the sheet will be, not where its own motion has it now
  d.classList.add('fly-in');
  f.c.animate([f.card, f.top], { duration: ms, easing: phone.matches ? DRAWER : EASE, fill: 'both' });
  f.words(1, 0, { duration: 140, easing: 'ease-out' });
  f.later(() => { d.classList.remove('fly-in'); f.c.animate({ opacity: [1, 0] }, { duration: 160, easing: 'ease-out', fill: 'both' }); }, ms * 0.75);
  f.later(f.me, ms * 0.75 + 160);
}
function flyOut(d) {
  flight?.(); const h = d.querySelector('.dh.photo'); if (!h || !canFly() || d.scrollTop > 80) return;
  const el = [flyFrom, ...document.querySelectorAll(`[data-root="${openRoot}"] .poster,[data-hero="${openRoot}"] .poster,[data-hero="${openRoot}"]>img`)].find(x => x?.isConnected && x.closest(`[data-root="${openRoot}"],[data-hero="${openRoot}"]`) && onScreen(x) && (x.matches('img') || x.querySelector('img')));
  if (!el) return;
  const b = h.getBoundingClientRect(), f = flyCopy(el, { x: b.left, y: b.top, w: b.width, h: b.height });
  f.c.animate([f.top, f.card], { duration: 240, easing: EASE, fill: 'both' });
  f.c.animate({ opacity: [0, 1] }, { duration: 80, easing: 'ease-out', fill: 'both' });
  f.words(0, 1, { delay: 80, duration: 140, easing: 'ease-out' });
  f.later(f.me, 245);
}
// On a phone, pull a sheet down from its top to close it.
const phone = matchMedia('(max-width: 600px)');
function swipeable(d) {
  let y0 = 0, t0 = 0, dy = 0, armed = false, drag = false;
  d.addEventListener('touchstart', e => {
    armed = phone.matches && e.touches.length === 1 && d.scrollTop <= 0 && !d.classList.contains('closing') && !e.target.closest('textarea, input, select, .epgrid');
    y0 = e.touches[0].clientY; dy = 0; drag = false;
  }, { passive: true });
  d.addEventListener('touchmove', e => {
    if (!armed) return;
    if (e.touches.length > 1) { armed = false; return; }
    const y = e.touches[0].clientY - y0;
    if (y < 0 || d.scrollTop > 0) { if (!drag) armed = false; return; }
    if (e.cancelable) e.preventDefault();
    if (!drag && y > 6) { drag = true; t0 = Date.now(); d.classList.add('dragging'); }
    if (drag) { dy = y; d.style.transform = `translateY(${dy}px)`; }
  }, { passive: false });
  const end = () => {
    if (!drag) { armed = false; return; }
    const v = dy / Math.max(1, Date.now() - t0);
    drag = armed = false; d.classList.remove('dragging'); d.style.transform = '';
    if (dy > 120 || (v > 0.45 && dy > 30)) shut(d);   // far enough, or a quick flick
  };
  d.addEventListener('touchend', end); d.addEventListener('touchcancel', end);
}
SHEETS().forEach(swipeable);
// In the Android app, Android's back gesture comes here: it closes the open sheet (or step),
// and from the main screen it leaves the app, as usual on Android.
const CapApp = window.Capacitor?.Plugins?.App;
CapApp?.addListener?.('backButton', () => {
  const d = SHEETS().find(x => x.open);
  if (depth > 0) history.back();
  else if (d) shut(d);
  else if (!PAGES.has(filter) && (document.body.classList.contains('show-q') || document.body.classList.contains('show-f'))) showBar('', false);
  else if (PAGES.has(filter)) { filter = listFilter; render(); scrollTo({ top: 0 }); }   // back from another page: the list
  else (CapApp.minimizeApp || CapApp.exitApp).call(CapApp);
});

/* ---------- toast & events ---------- */
let toastT;
function toast(msg) { $('toast').textContent = msg; $('toast').classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('show'), 3800); }
document.addEventListener('click', e => {
  const c = e.target.closest('.card,[data-hero]'); if (c) { openDetail(c.dataset.root || c.dataset.hero, c.querySelector('.poster,img')); return; }
  const f = e.target.closest('[data-f]');
  if (f) {
    const was = filter; filter = f.dataset.f === 'list' ? listFilter : f.dataset.f; if (!PAGES.has(filter)) listFilter = filter; render();
    if (filter !== was && (PAGES.has(filter) || PAGES.has(was))) scrollTo({ top: 0 });
    if (filter === 'discover' && !$('recOut').innerHTML.trim()) $('recBtn').click();
    if (filter === 'cal') { if (was !== 'cal') { calWeek = calMonth = 0; calDay = ''; } openCal(); }
    return;
  }
  const ad = e.target.closest('[data-add]'); if (ad) { openAdd(ad.dataset.add); return; }
  if (e.target.closest('[data-account]')) { drawAccount(); openSheet($('account')); }
});
$('trailer').addEventListener('click', e => { if (e.target.closest('[data-close]')) shut($('trailer')); });
for (const d of [$('add'), $('detail'), $('account'), $('pick'), $('peek'), $('trailer'), $('year')]) d.addEventListener('click', e => { if (e.target === d) shut(d); });
$('add').addEventListener('click', e => { if (e.target.closest('[data-close]')) shut($('add')); });
function openAdd(which) { setTab(which === 'many'); openSheet($('add')); (which === 'many' ? $('manyText') : $('oneTitle')).focus(); }
function setTab(many) { $('tabOne').setAttribute('aria-selected', !many); $('tabMany').setAttribute('aria-selected', many); $('paneOne').hidden = many; $('paneMany').hidden = !many; }
$('addBtn').addEventListener('click', () => openAdd('one'));
$('tabOne').addEventListener('click', () => setTab(false)); $('tabMany').addEventListener('click', () => setTab(true));
for (const b of [$('syncBtn'), $('syncLine')]) b.addEventListener('click', () => { drawAccount(); openSheet($('account')); });
$('q').addEventListener('input', render); $('sort').addEventListener('change', render); 
document.querySelector('.bar2').addEventListener('change', e => { const k = e.target.dataset.flt; if (!k) return; e.target.checked ? F[k].add(e.target.value) : F[k].delete(e.target.value); render(); });
$('fClear').addEventListener('click', () => { for (const k in F) F[k].clear(); render(); $('genre').querySelector('summary').focus(); });
// A menu of boxes closes with a touch elsewhere, with Escape, or when another one opens.
document.addEventListener('click', e => { if (e.target === $('recBtn')) return;   // the app's own new search, not a touch
  for (const d of document.querySelectorAll('.ms[open]')) if (!d.contains(e.target)) d.open = false; });
document.addEventListener('keydown', e => { const d = e.key === 'Escape' && document.querySelector('.ms[open]'); if (d) { d.open = false; d.querySelector('summary').focus(); } });
// Stay in step with the other devices: on return to the app, and every 90 s while it is open.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && now() - lastPull > 20e3) pull(true); });
setInterval(() => { if (document.visibilityState === 'visible' && token && !$('detail').open) pull(true); }, 90e3);
// Back from AniList's login page: the code is in the address, after #.
const back = new URLSearchParams(location.hash.slice(1)).get('access_token');
if (back) {
  history.replaceState(null, '', location.pathname + location.search);
  render(); connect(back).catch(err => { syncErr = err.code === 'auth' ? 'AniList a refusé la connexion : touche ici pour réessayer.' : errText(err); setSync(); toast(syncErr); });
} else {
  render(); pull(true);
  if (!token && !Object.keys(entries).length && !LS.get('ma.hello', false)) openHello();   // the very first time
}
/* ---------- updates ---------- */
{ const v = VERSION.match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)/);
  if (v) $('ver').textContent = 'Version du ' + new Date(Date.UTC(+v[1], v[2] - 1, +v[3], +v[4], +v[5])).toLocaleString('fr-BE', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).replace(':', ' h ') + '.'; }
// Android keeps the app alive in the background, so reopening it shows the same page without loading anything.
// Each time the app comes back to the front (and every 30 minutes), it asks for version.json, never from the
// cache; when a newer version is online, it reloads at a calm moment: no sheet open, nothing being typed.
let newer = false;
async function checkVersion() {
  if (!location.href.startsWith(HOME)) return;
  try {
    const r = await fetch(HOME + 'version.json?t=' + Date.now(), { cache: 'no-store' });
    const v = r.ok && String((await r.json()).v);
    // Once per version and per 2 minutes at most: if GitHub still serves the old page, don't loop.
    const last = JSON.parse(sessionStorage.getItem('ma.reload') || '{}');
    if (v && v !== VERSION && !(last.v === v && Date.now() - last.t < 120e3)) newer = v;
  } catch { return; }
  reloadIfCalm();
}
function reloadIfCalm() {
  if (!newer || SHEETS().some(d => d.open) || document.activeElement?.matches?.('input, textarea')) return;
  sessionStorage.setItem('ma.reload', JSON.stringify({ v: newer, t: Date.now() }));
  newer = false; location.reload();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });
SHEETS().forEach(d => d.addEventListener('close', () => setTimeout(reloadIfCalm, 400)));
setInterval(checkVersion, 30 * 60e3);
checkVersion();
// After an update, a small card says once what is new (news.json, written by scripts/mettre-en-ligne.mjs):
// everything since the version last seen on this device, three lines at most.
async function showNews() {
  const last = LS.get('ma.ver', ''), mine = !!token || Object.keys(entries).length > 0;
  if (last === VERSION) return;
  if (!last && !mine) { LS.set('ma.ver', VERSION); return; }   // the very first time: nothing is new
  try {
    const r = await fetch('news.json?v=' + VERSION); if (!r.ok) return;
    const all = (await r.json()).filter(n => n.v <= VERSION), xs = (last ? all.filter(n => n.v > last) : all.slice(0, 1)).flatMap(n => n.t);
    LS.set('ma.ver', VERSION); if (!xs.length) return;
    $('newsList').innerHTML = xs.slice(0, 3).map(t => `<li>${esc(t)}</li>`).join('') + (xs.length > 3 ? `<li>Et ${xs.length - 3} autre${xs.length > 4 ? 's' : ''} nouveauté${xs.length > 4 ? 's' : ''}</li>` : '');
    $('news').hidden = false;
  } catch { }   // said the next time
}
$('newsOk').addEventListener('click', () => { $('news').hidden = true; });
showNews();
})();
