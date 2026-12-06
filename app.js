// DARKATEAM Church Outreach — map + shared visit records (Firebase Auth + Firestore)
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getFirestore, doc, getDoc, getDocs, setDoc, deleteDoc, addDoc, collection, onSnapshot, query, orderBy, limit, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyAWQOKl5c_Yc0cwbibesoxqU-WK7K2OBj4',
  authDomain: 'darkateam-church-outreach.firebaseapp.com',
  projectId: 'darkateam-church-outreach',
  storageBucket: 'darkateam-church-outreach.firebasestorage.app',
  messagingSenderId: '311022446868',
  appId: '1:311022446868:web:1ad26f5629756cb432fa01'
};
const OWNER = 'chaoyang@darkateam.com';
const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);

const $ = id => document.getElementById(id);
const OLD_TRACK_KEY = 'darkateam_visit_tracking_v2';
const PREF_KEY = 'darkateam_prefs_v3';
const OPP = new Set(['Closed', 'Listed', 'Sold-still-church-use', 'Sold-converted']);
const VISIT = ['Not contacted', 'Visited', 'Follow-up', 'Not interested', 'Converted'];
let me = null, role = null;           // signed-in user + 'admin' | 'member'
let rows = [], track = {}, meta = null;
let filters = { county: new Set(), tier: new Set(), prop: new Set(), visit: new Set(), opp: false, needs: false, mine: false };
let q = '', sortK = 'name', sortDir = 1, center = null, radiusMi = 0, gps = null, watchId = null, pickMode = false, shown = 200, selId = null;
let unsubVisits = null;

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => { const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return isNaN(n) ? null : n; };
const link = u => u ? `<a href="${esc(/^https?:/i.test(u) ? u : 'https://' + u)}" target="_blank" rel="noopener">${esc(String(u).replace(/^https?:\/\/(www\.)?/, '').slice(0, 48))}</a>` : '';
function toast(msg, ms = 3000) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toast._t); toast._t = setTimeout(() => t.style.display = 'none', ms); }
function miles(a, b, c, d) { const R = 3958.8, r = x => x * Math.PI / 180; const dl = r(c - a), dn = r(d - b); const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
const fmtMi = d => d == null ? '' : (d < 10 ? d.toFixed(1) : Math.round(d));
const toTime = v => { if (!v) return null; if (v.toMillis) return v.toMillis(); const s = String(v).trim(); if (!s) return null; let m = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/); if (m) return Date.UTC(+m[1], +m[2] - 1, +(m[3] || 1)); m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/); if (m) { let y = +m[3]; if (y < 100) y += 2000; return Date.UTC(y, +m[1] - 1, +m[2]); } const t = Date.parse(s); return isNaN(t) ? null : t; };
const maxT = (...a) => { const t = a.map(toTime).filter(x => x != null); return t.length ? Math.max(...t) : null; };
const fmtD = t => t == null ? '' : new Date(t).toISOString().slice(0, 10);
const fmtDT = t => t == null ? '' : new Date(t).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const firstName = s => String(s || '').split(/[ @]/)[0];
function prefs() { try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch (e) { return {}; } }
function savePrefs(p) { try { localStorage.setItem(PREF_KEY, JSON.stringify({ ...prefs(), ...p })); } catch (e) { } }
function parseCSV(t) { const out = []; let row = [], f = '', i = 0, qt = false; while (i < t.length) { const c = t[i]; if (qt) { if (c == '"') { if (t[i + 1] == '"') { f += '"'; i++; } else qt = false; } else f += c; } else if (c == '"') qt = true; else if (c == ',') { row.push(f); f = ''; } else if (c == '\n' || c == '\r') { if (c == '\r' && t[i + 1] == '\n') i++; row.push(f); out.push(row); row = []; f = ''; } else f += c; i++; } if (f !== '' || row.length) { row.push(f); out.push(row); } return out; }

// ---------- tiny IndexedDB cache for the church data (saves reads) ----------
const idb = (() => { let p; const open = () => p || (p = new Promise((res, rej) => { const r = indexedDB.open('darkateam', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  return { get: async k => { try { const d = await open(); return await new Promise(res => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); }); } catch (e) { return null; } },
           set: async (k, v) => { try { const d = await open(); await new Promise(res => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = res; }); } catch (e) { } } }; })();

// ---------- auth ----------
function show(id) { for (const s of ['login', 'loading', 'app']) $(s).hidden = s !== id; }
$('signIn').onclick = async () => {
  const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
  try { await signInWithPopup(auth, p); }
  catch (e) { if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) await signInWithRedirect(auth, p); else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') toast('Sign-in failed: ' + e.message, 6000); }
};
$('signOut2').onclick = () => signOut(auth);
$('mOut').onclick = () => { if (unsubVisits) unsubVisits(); signOut(auth); };
getRedirectResult(auth).catch(() => { });

onAuthStateChanged(auth, async u => {
  if (!u) { me = null; role = null; $('loginMsg').textContent = 'DARKATEAM team only. Sign in with your Google account.'; $('signIn').hidden = false; $('signOut2').hidden = true; show('login'); return; }
  show('loading');
  const email = (u.email || '').toLowerCase();
  me = { uid: u.uid, email, name: u.displayName || email, photo: u.photoURL };
  try {
    if (email === OWNER) { role = 'admin'; const md = await getDoc(doc(db, 'members', email)); if (!md.exists()) await setDoc(doc(db, 'members', email), { role: 'admin', name: me.name, addedBy: email, addedAt: serverTimestamp() }); }
    else { const md = await getDoc(doc(db, 'members', email)); role = md.exists() ? md.data().role : null; if (md.exists() && !md.data().name) setDoc(doc(db, 'members', email), { name: me.name }, { merge: true }).catch(() => { }); }
  } catch (e) { role = null; }
  if (!role) { $('loginMsg').innerHTML = `<b>${esc(email)}</b> doesn't have access yet.<br>Ask Charlie to add this email on the Team page.`; $('signIn').hidden = true; $('signOut2').hidden = false; show('login'); return; }
  startApp();
});

// ---------- app start ----------
let started = false;
async function startApp() {
  show('app');
  $('avatar').innerHTML = me.photo ? `<img src="${esc(me.photo)}" alt="" referrerpolicy="no-referrer">` : esc(me.name[0] || '?');
  $('whoName').textContent = me.name; $('whoEmail').textContent = me.email; $('whoRole').textContent = role === 'admin' ? 'Admin' : 'Team member';
  $('mTeam').hidden = $('mData').hidden = role !== 'admin';
  if (!started) { started = true; initMap(); restorePrefs(); }
  setTimeout(() => map.invalidateSize(), 50);
  await loadChurches();
  listenVisits();
  checkLocalNotes();
}

async function loadChurches() {
  $('status').textContent = 'Loading churches…';
  try {
    const ms = await getDoc(doc(db, 'churchData', 'meta'));
    if (!ms.exists()) { rows = []; $('status').innerHTML = role === 'admin' ? 'No church data yet. Open the account menu → <b>Update church data</b>.' : 'No church data yet. Ask Charlie to load it.'; buildChips(); render(); return; }
    meta = ms.data();
    let cached = await idb.get('churches');
    let arrs;
    if (cached && cached.version === meta.version) arrs = cached.rows;
    else {
      const parts = await Promise.all(Array.from({ length: meta.chunks }, (_, i) => getDoc(doc(db, 'churchData', 'c' + String(i).padStart(2, '0')))));
      arrs = parts.flatMap(p => JSON.parse(p.data().data));
      idb.set('churches', { version: meta.version, rows: arrs });
    }
    const H = meta.headers;
    rows = arrs.map(a => { const o = {}; H.forEach((h, k) => o[h] = a[k] ?? ''); return decorate(o); });
    const upd = meta.updatedAt && meta.updatedAt.toMillis ? fmtDT(meta.updatedAt.toMillis()) : '';
    $('asof').textContent = `${rows.length.toLocaleString()} churches · data ${upd}`;
  } catch (e) { $('status').textContent = 'Could not load church data (' + e.message + ').'; console.error(e); }
  buildChips(); if (center) setCenter(center.lat, center.lng, center.label, { zoom: false, keepSort: true }); else render(true);
}
function decorate(o) {
  o.id = o['Church ID']; o.name = o['Name']; o.city = o['City']; o.county = o['County']; o.tier = o['Verification Tier'] || 'Unverified';
  o.prop = o['Property Status'] || 'Active'; o.acres = num(o['Land Area (AC)']); o.lat = num(o['Latitude']); o.lng = num(o['Longitude']);
  o.opp = OPP.has(o.prop) || o['Priority'] === 'A'; o.needs = /needs visit/i.test(o['Review Flag'] || '');
  o.dist = center && o.lat != null ? miles(center.lat, center.lng, o.lat, o.lng) : null;
  return o;
}

function listenVisits() {
  if (unsubVisits) unsubVisits();
  unsubVisits = onSnapshot(collection(db, 'visits'), snap => {
    let changedOther = 0;
    snap.docChanges().forEach(ch => { if (ch.type === 'removed') delete track[ch.doc.id]; else { track[ch.doc.id] = ch.doc.data(); if (!snap.metadata.hasPendingWrites && ch.doc.data().updatedBy !== me.email) changedOther++; } });
    render._tv++; render();
    if (changedOther && listenVisits._ready) toast(`${changedOther} visit record${changedOther > 1 ? 's' : ''} updated by the team`);
    listenVisits._ready = true;
  }, e => toast('Live sync error: ' + e.message, 6000));
}

// ---------- filters / sort ----------
const visitOf = r => (track[r.id] && track[r.id].status) || 'Not contacted';
function buildChips() {
  const mk = (id, key, vals) => { const el = $(id); el.querySelectorAll('.chip').forEach(c => c.remove()); vals.forEach(v => { const c = document.createElement('span'); c.className = 'chip' + (filters[key].has(v) ? ' on' : ''); c.textContent = v; c.dataset.f = key; c.dataset.v = v; el.appendChild(c); }); };
  mk('fCounty', 'county', [...new Set(rows.map(r => r.county).filter(Boolean))].sort());
  mk('fTier', 'tier', ['Verified', 'Provisional', 'Unverified']);
  mk('fProp', 'prop', [...new Set(rows.map(r => r.prop))].sort());
  mk('fVisit', 'visit', VISIT);
}
document.addEventListener('click', e => {
  const c = e.target.closest('.chip'); if (!c) return;
  const k = c.dataset.f, v = c.dataset.v;
  if (['opp', 'needs', 'mine'].includes(k)) { filters[k] = !filters[k]; c.classList.toggle('on', filters[k]); }
  else { const s = filters[k]; s.has(v) ? s.delete(v) : s.add(v); c.classList.toggle('on', s.has(v)); }
  shown = 200; render(true);
});
$('fToggle').onclick = () => { $('filters').hidden = !$('filters').hidden; };
$('fClear').onclick = () => { filters = { county: new Set(), tier: new Set(), prop: new Set(), visit: new Set(), opp: false, needs: false, mine: false }; document.querySelectorAll('.chip.on').forEach(c => c.classList.remove('on')); shown = 200; render(true); };
$('q').addEventListener('input', e => { q = e.target.value.toLowerCase().trim(); shown = 200; clearTimeout(render._qt); render._qt = setTimeout(() => render(true), 150); });
document.querySelectorAll('.stat').forEach(s => s.onclick = () => {
  $('fClear').onclick(); const k = s.dataset.q;
  if (k === 'opp') { filters.opp = true; document.querySelector('.chip[data-f=opp]').classList.add('on'); }
  if (k === 'ver') filters.tier.add('Verified');
  if (k === 'visited') ['Visited', 'Follow-up', 'Not interested', 'Converted'].forEach(v => filters.visit.add(v));
  if (k === 'follow') filters.visit.add('Follow-up');
  buildChips(); render(true); if (innerWidth <= 860) setTab('list');
});

function visible() {
  return rows.filter(r => {
    if (filters.opp && !r.opp) return false;
    if (filters.needs && !r.needs) return false;
    if (filters.mine && !(track[r.id] && track[r.id].updatedBy === me.email)) return false;
    if (filters.county.size && !filters.county.has(r.county)) return false;
    if (filters.tier.size && !filters.tier.has(r.tier)) return false;
    if (filters.prop.size && !filters.prop.has(r.prop)) return false;
    if (filters.visit.size && !filters.visit.has(visitOf(r))) return false;
    if (center && radiusMi > 0 && (r.dist == null || r.dist > radiusMi)) return false;
    if (q) { const t = track[r.id] || {}; const hay = [r.id, r.name, r['Address'], r.city, r['Zip'], r['Property Owner'], r['Parcel ID'], r['Denomination'], r['Notes (research)'], t.notes, t.contact].join(' ').toLowerCase(); if (!hay.includes(q)) return false; }
    return true;
  });
}
const SORTS = {
  id: { label: 'ID', get: r => r.id, dir: 1 },
  name: { label: 'Name', get: r => (r.name || '').toLowerCase(), dir: 1 },
  city: { label: 'City', get: r => (r.city || '').toLowerCase(), dir: 1 },
  dist: { label: 'mi', get: r => r.dist, dir: 1 },
  updated: { label: 'Updated', get: r => maxT(r['Last Verified Date'], r['Activity Verified Date'], r['Property Verified Date'], r['Contact Verified Date']), dir: -1, show: fmtD },
  lastVisit: { label: 'Visited', get: r => maxT((track[r.id] || {}).visit, r['Visit Date']), dir: -1, show: fmtD },
  teamEdit: { label: 'Notes', get: r => toTime((track[r.id] || {}).updatedAt), dir: -1, show: fmtD },
  follow: { label: 'Follow-up', get: r => maxT((track[r.id] || {}).follow, r['Follow-up Date']), dir: 1, show: fmtD },
  discovered: { label: 'Added', get: r => toTime(r['Date First Discovered']), dir: -1, show: fmtD },
  sold: { label: 'Sold', get: r => toTime(r['Last Sold Date']), dir: -1, show: fmtD },
  price: { label: 'Price', get: r => num(r['Sold Price']), dir: -1, show: v => v == null ? '' : '$' + (v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : Math.round(v / 1e3) + 'K') },
  acres: { label: 'Acres', get: r => r.acres, dir: -1, show: v => v == null ? '' : v + ' ac' },
  tier: { label: 'Tier', get: r => ({ Verified: 0, Provisional: 1, Unverified: 2 })[r.tier] ?? 3, dir: 1 },
  visit: { label: 'Visit', get: r => VISIT.indexOf(visitOf(r)), dir: -1 },
};
function setSort(k, dir) { if (!SORTS[k]) k = 'name'; if (k === 'dist' && !center) { toast('Set a center first: My location or Pick point.'); $('sortBy').value = sortK; return; } sortDir = dir ?? SORTS[k].dir; sortK = k; savePrefs({ sortK: k === 'dist' ? 'name' : k, sortDir }); render(true); }
$('sortBy').onchange = e => setSort(e.target.value);
$('sortDir').onclick = () => setSort(sortK, -sortDir);

// ---------- map ----------
let map, cluster, nearLayer, meLayer, markers = {};
const colorOf = r => r.opp ? '#dc2626' : r.tier === 'Verified' ? '#16a34a' : r.tier === 'Provisional' ? '#d97706' : '#94a3b8';
const ringOf = r => { const s = visitOf(r); return s === 'Follow-up' ? '#7c3aed' : s === 'Not contacted' ? null : '#2563eb'; };
function initMap() {
  map = L.map('map', { preferCanvas: true, zoomControl: true, maxZoom: 19, minZoom: 6 }).setView([33.85, -84.2], 9);
  const classic = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' });
  const sat = L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, opacity: .7 })]);
  const bases = {};
  const gl = (() => { try { const c = document.createElement('canvas'); return !!(window.maplibregl && L.maplibreGL && (c.getContext('webgl2') || c.getContext('webgl'))); } catch (e) { return false; } })();
  const attr = '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> &copy; OpenStreetMap contributors';
  if (gl) { bases['Map'] = L.maplibreGL({ style: 'https://tiles.openfreemap.org/styles/liberty', attribution: attr }); bases['Light'] = L.maplibreGL({ style: 'https://tiles.openfreemap.org/styles/positron', attribution: attr }); }
  bases['Satellite'] = sat; bases['Classic'] = classic;
  const want = prefs().base2; (bases[want] || bases['Map'] || classic).addTo(map);
  L.control.layers(bases, null, { position: 'topright' }).addTo(map);
  map.on('baselayerchange', e => savePrefs({ base2: e.name }));
  cluster = L.markerClusterGroup({ maxClusterRadius: 42, disableClusteringAtZoom: 15, spiderfyOnMaxZoom: true, chunkedLoading: true, showCoverageOnHover: false,
    iconCreateFunction: c => { const ms = c.getAllChildMarkers(), n = ms.length, o = ms.some(m => m.options.opp), sz = n < 10 ? 30 : n < 100 ? 36 : 44;
      return L.divIcon({ html: `<div class="cl${o ? ' o' : ''}" style="width:${sz}px;height:${sz}px">${n}</div>`, className: '', iconSize: [sz, sz] }); } });
  map.addLayer(cluster);
  nearLayer = L.layerGroup().addTo(map); meLayer = L.layerGroup().addTo(map);
  const Loc = L.Control.extend({ options: { position: 'topleft' }, onAdd() { const b = L.DomUtil.create('button', 'locbtn leaflet-bar'); b.id = 'locCtl'; b.title = 'Show my location'; b.innerHTML = '&#8982;'; L.DomEvent.on(b, 'click', e => { L.DomEvent.stop(e); toggleGps(true); }); return b; } });
  map.addControl(new Loc());
  const Leg = L.Control.extend({ options: { position: 'bottomleft' }, onAdd() { const d = L.DomUtil.create('div', 'legend' + (innerWidth <= 860 ? ' mini' : '')); d.onclick = () => d.classList.toggle('mini'); d.innerHTML = '<b class="lg-t">Legend ▾</b><span class="lg-b"><i style="background:#dc2626"></i>Opportunity<br><i style="background:#16a34a"></i>Verified<br><i style="background:#d97706"></i>Provisional<br><i style="background:#94a3b8"></i>Unverified<br><i class="ring" style="border-color:#2563eb"></i>Visited<br><i class="ring" style="border-color:#7c3aed"></i>Follow-up</span>'; L.DomEvent.disableClickPropagation(d); return d; } });
  map.addControl(new Leg());
  const Near = L.Control.extend({ options: { position: 'topright' }, onAdd() { const d = L.DomUtil.create('div', 'nearctl leaflet-bar'); d.innerHTML = `<select id="radius2" title="Show churches within"><option value="0">Any distance</option><option value="1">Within 1 mi</option><option value="2">Within 2 mi</option><option value="3">Within 3 mi</option><option value="5">Within 5 mi</option><option value="10">Within 10 mi</option><option value="25">Within 25 mi</option></select>`; L.DomEvent.disableClickPropagation(d); return d; } });
  map.addControl(new Near());
  $('radius2').onchange = e => { $('radius').value = e.target.value; $('radius').onchange({ target: $('radius') }); if (+e.target.value && !center) toggleGps(true); };
  map.on('click', e => { if (!pickMode) return; setPick(false); stopGps(); setCenter(e.latlng.lat, e.latlng.lng, 'Picked point'); });
  map.on('contextmenu', e => { stopGps(); setCenter(e.latlng.lat, e.latlng.lng, 'Picked point'); toast('Search center set here.'); });
}
const gmaps = r => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([r.name, r['Address'], r.city, 'GA'].filter(Boolean).join(', '))}`;
const dirUrl = r => r.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${r.lat},${r.lng}` : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent((r['Address'] || '') + ', ' + (r.city || '') + ', GA')}`;
const svUrl = r => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${r.lat},${r.lng}`;
function popupHtml(r) {
  const t = track[r.id];
  return `<div class="pop"><b>${esc(r.name || '(unnamed)')}</b><br><span class="muted">${esc(r['Address'])}, ${esc(r.city)}</span><br>
  <span class="badge b-${esc(r.tier)}">${esc(r.tier)}</span> ${r.opp ? `<span class="badge b-opp">${esc(r.prop === 'Active' ? 'Opportunity' : r.prop)}</span>` : ''} ${t && t.status !== 'Not contacted' ? `<span class="badge ${t.status === 'Follow-up' ? 'b-follow' : 'b-visit'}">${esc(t.status)}</span>` : ''}
  ${r.dist != null ? `<div class="muted">${fmtMi(r.dist)} mi away</div>` : ''}
  <div class="acts"><a href="#" data-open="${esc(r.id)}">Details</a><a href="${dirUrl(r)}" target="_blank" rel="noopener">Directions</a>${r.lat != null ? `<a href="${svUrl(r)}" target="_blank" rel="noopener">Street View</a>` : ''}<a href="${gmaps(r)}" target="_blank" rel="noopener">Google</a></div></div>`;
}
document.addEventListener('click', e => { const a = e.target.closest('[data-open]'); if (a) { e.preventDefault(); openDetail(a.dataset.open); } });

// near / GPS
function setCenter(lat, lng, label, opts = {}) {
  center = { lat, lng, label }; rows.forEach(r => { r.dist = r.lat != null ? miles(lat, lng, r.lat, r.lng) : null; });
  $('clearCenter').hidden = false; if (!opts.keepSort) { sortK = 'dist'; sortDir = 1; }
  savePrefs({ radiusMi, center: label !== 'My location' ? center : null }); drawNear(); render(true); if (opts.zoom !== false) zoomToNear();
}
function clearCenter() { center = null; rows.forEach(r => r.dist = null); $('clearCenter').hidden = true; if (sortK === 'dist') { sortK = prefs().sortK || 'name'; sortDir = SORTS[sortK].dir; } nearLayer.clearLayers(); savePrefs({ radiusMi, center: null }); render(true); }
function drawNear() { nearLayer.clearLayers(); if (!center) return; if (center.label !== 'My location') L.marker([center.lat, center.lng], { title: 'Search center' }).addTo(nearLayer); if (radiusMi > 0) L.circle([center.lat, center.lng], { radius: radiusMi * 1609.344, color: '#0ea5e9', weight: 2, fillColor: '#0ea5e9', fillOpacity: .06, interactive: false }).addTo(nearLayer); }
function zoomToNear() { if (!center) return; if (radiusMi > 0) map.fitBounds(L.latLng(center.lat, center.lng).toBounds(radiusMi * 1609.344 * 2), { padding: [10, 10] }); else map.setView([center.lat, center.lng], Math.max(map.getZoom(), 13)); }
function toggleGps(forceOn) {
  if (watchId !== null && !forceOn) { stopGps(); return; }
  if (!('geolocation' in navigator)) { toast('This browser does not support location.'); return; }
  if (watchId !== null) { if (gps) setCenter(gps.lat, gps.lng, 'My location'); return; }
  toast('Finding your location…', 4000); let first = true;
  watchId = navigator.geolocation.watchPosition(p => {
    gps = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
    meLayer.clearLayers();
    L.circle([gps.lat, gps.lng], { radius: gps.acc, color: '#0ea5e9', weight: 1, fillOpacity: .1, interactive: false }).addTo(meLayer);
    L.marker([gps.lat, gps.lng], { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), title: 'You are here' }).addTo(meLayer);
    if (first || (center && center.label === 'My location')) { setCenter(gps.lat, gps.lng, 'My location', { zoom: first, keepSort: !first }); first = false; }
  }, err => { stopGps(); toast(err.code === 1 ? 'Location permission denied. Allow location for this site in your phone settings.' : 'Could not get your location (' + err.message + ').', 5000); }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
  setGpsBtns(true);
}
function stopGps() { if (watchId !== null) navigator.geolocation.clearWatch(watchId); watchId = null; gps = null; meLayer.clearLayers(); setGpsBtns(false); if (center && center.label === 'My location') clearCenter(); }
function setGpsBtns(on) { $('useMe').classList.toggle('on', on); const c = $('locCtl'); if (c) c.classList.toggle('on', on); }
function setPick(on) { pickMode = on; document.body.classList.toggle('pick-mode', on); $('pick').classList.toggle('on', on); }
$('useMe').onclick = () => { toggleGps(false); if (innerWidth <= 860) setTab('map'); };
$('clearCenter').onclick = () => { stopGps(); clearCenter(); };
$('radius').onchange = e => { radiusMi = +e.target.value; if ($('radius2')) $('radius2').value = String(radiusMi); savePrefs({ radiusMi }); drawNear(); render(true); if (center) zoomToNear(); else if (radiusMi > 0) toast('Now choose a center: My location or Pick point.', 4000); };
$('pick').onclick = () => { setPick(!pickMode); if (pickMode) { toast('Tap the map to set the search center.', 4000); if (innerWidth <= 860) setTab('map'); } };
function restorePrefs() {
  const p = prefs();
  if (p.sortK && SORTS[p.sortK]) { sortK = p.sortK; sortDir = p.sortDir === -1 ? -1 : 1; }
  if (p.radiusMi) { radiusMi = +p.radiusMi; $('radius').value = String(radiusMi); if ($('radius2')) $('radius2').value = String(radiusMi); }
  if (p.center) { center = p.center; $('clearCenter').hidden = false; drawNear(); }
}

// ---------- render ----------
function render(refreshMap) {
  if (!map) return;
  const v = visible(); const S = SORTS[sortK] || SORTS.name;
  const blank = x => x == null || x === '' || (typeof x === 'number' && isNaN(x));
  const kv = new Map(v.map(r => [r, S.get(r)]));
  v.sort((a, b) => { const x = kv.get(a), y = kv.get(b), bx = blank(x), by = blank(y); if (bx || by) return bx === by ? 0 : bx ? 1 : -1; return (x > y ? 1 : x < y ? -1 : 0) * sortDir; });
  $('sortBy').value = sortK; $('sortDir').textContent = sortDir === 1 ? '↑' : '↓';
  // list
  const html = v.slice(0, shown).map(r => {
    const t = track[r.id], s = visitOf(r);
    const sv = S.show ? S.show(kv.get(r)) : '';
    return `<div class="card${r.id === selId ? ' sel' : ''}" data-id="${esc(r.id)}"><span class="dot" style="background:${colorOf(r)};${ringOf(r) ? `box-shadow:0 0 0 2.5px ${ringOf(r)}` : ''}"></span>
    <div style="min-width:0"><div class="t">${esc(r.name || '(unnamed)')}</div><div class="a">${esc(r['Address'])}, ${esc(r.city)} · ${esc(r.county)}</div>
    <div class="m"><span class="badge b-${esc(r.tier)}">${esc(r.tier)}</span>${r.opp ? `<span class="badge b-opp">${esc(r.prop === 'Active' ? 'Opportunity' : r.prop)}</span>` : ''}${s !== 'Not contacted' ? `<span class="badge ${s === 'Follow-up' ? 'b-follow' : 'b-visit'}">${esc(s)}${t && t.updatedByName ? ' · ' + esc(firstName(t.updatedByName)) : ''}</span>` : ''}${r.needs && s === 'Not contacted' ? '<span class="badge b-prop">Needs visit</span>' : ''}</div></div>
    <div class="r">${r.dist != null ? `<b>${fmtMi(r.dist)} mi</b>` : ''}${sv ? `${S.label}<br>${esc(sv)}` : ''}</div></div>`;
  }).join('');
  $('list').innerHTML = html + (v.length > shown ? `<div class="more"><button class="btn" id="moreBtn">Show more (${(v.length - shown).toLocaleString()} left)</button></div>` : '') + (!v.length && rows.length ? '<div class="more muted">No churches match. Try clearing filters.</div>' : '');
  const mb = $('moreBtn'); if (mb) mb.onclick = () => { shown += 300; render(); };
  // stats
  $('sTotal').textContent = rows.length.toLocaleString();
  $('sOpp').textContent = rows.filter(r => r.opp).length;
  $('sVer').textContent = rows.filter(r => r.tier === 'Verified').length;
  const vis = Object.values(track).filter(t => t.status && t.status !== 'Not contacted');
  $('sVisited').textContent = vis.length; $('sFollow').textContent = vis.filter(t => t.status === 'Follow-up').length;
  const nf = filters.county.size + filters.tier.size + filters.prop.size + filters.visit.size + filters.opp + filters.needs + filters.mine;
  $('fCount').hidden = !nf; $('fCount').textContent = nf;
  let s = `${v.length.toLocaleString()} of ${rows.length.toLocaleString()} churches`;
  if (center) s += radiusMi > 0 ? ` within ${radiusMi} mi of ${center.label.toLowerCase()}` : ` · from ${center.label.toLowerCase()}`;
  if (S.show) { const n = v.filter(r => !blank(kv.get(r))).length; if (n < v.length) s += ` · ${v.length - n} without ${S.label.toLowerCase()} at the end`; }
  if (rows.length) $('status').textContent = s;
  $('tabCount').textContent = v.length.toLocaleString();
  // map (only when the set or colors change)
  const sig = v.length + '|' + nf + '|' + q + '|' + radiusMi + '|' + (center ? center.lat + ',' + center.lng : '') + '|' + Object.keys(track).length + '|' + render._tv;
  if (refreshMap || sig !== render._sig) {
    render._sig = sig; cluster.clearLayers(); markers = {};
    const ms = [];
    for (const r of v) { if (r.lat == null || r.lng == null) continue;
      const ring = ringOf(r);
      const m = L.circleMarker([r.lat, r.lng], { opp: r.opp, radius: r.opp ? 8 : 6.5, color: ring || '#ffffff', weight: ring ? 3 : 1.2, fillColor: colorOf(r), fillOpacity: .95 });
      m.bindPopup(() => popupHtml(r)); m.on('click', () => selectCard(r.id)); markers[r.id] = m; ms.push(m); }
    cluster.addLayers(ms);
  }
}
render._tv = 0;
function selectCard(id) { selId = id; document.querySelectorAll('.card.sel').forEach(c => c.classList.remove('sel')); const c = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`); if (c) { c.classList.add('sel'); c.scrollIntoView({ block: 'nearest' }); } }
$('list').addEventListener('click', e => { const c = e.target.closest('.card'); if (!c) return; const id = c.dataset.id, r = rows.find(x => x.id === id); selectCard(id);
  if (innerWidth <= 860) { openDetail(id); return; }
  if (r && r.lat != null) { map.setView([r.lat, r.lng], Math.max(map.getZoom(), 16)); map.once('moveend', () => setTimeout(() => { const m = markers[id]; if (m && map.hasLayer(m)) m.openPopup(); }, 60)); } });
$('list').addEventListener('dblclick', e => { const c = e.target.closest('.card'); if (c) openDetail(c.dataset.id); });
function setTab(t) { document.body.dataset.tab = t; document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === t)); if (t === 'map') setTimeout(() => map.invalidateSize(), 30); }
document.querySelectorAll('.tabbar button').forEach(b => b.onclick = () => setTab(b.dataset.tab));

// ---------- detail ----------
async function openDetail(id) {
  const r = rows.find(x => x.id === id); if (!r) return;
  const t = track[id] || {};
  const f = (label, val) => `<div><span>${label}</span>${val || '<span class="muted">—</span>'}</div>`;
  const contacts = [1, 2, 3].map(n => [r[`Contact ${n} Name`], r[`Contact ${n} Title`], r[`Contact ${n} Phone`], r[`Contact ${n} Email`]].filter(Boolean).map(esc).join(' · ')).filter(Boolean).join('<br>');
  const phone = [1, 2, 3].map(n => r[`Contact ${n} Phone`]).find(Boolean);
  const sold = [r['Last Sold Date'], r['Sold Price'] ? '$' + Number(num(r['Sold Price'])).toLocaleString() : ''].filter(Boolean).join(' · ');
  const upd = t.updatedAt ? `Last updated by <b>${esc(t.updatedByName || t.updatedBy)}</b> · ${fmtDT(toTime(t.updatedAt))}` : 'No team record yet';
  $('sheet').innerHTML = `<div class="sh-head"><button class="btn x" id="dClose">✕</button>
   <h3>${esc(r.name || '(unnamed)')}</h3>
   <div class="muted">${esc(r['Address'])}, ${esc(r.city)}, GA ${esc(r['Zip'])} · ${esc(r.county)} County${r.dist != null ? ` · ${fmtMi(r.dist)} mi away` : ''}</div>
   <div style="margin-top:6px"><span class="badge b-${esc(r.tier)}">${esc(r.tier)}</span> ${r.opp ? `<span class="badge b-opp">${esc(r.prop === 'Active' ? 'Opportunity' : r.prop)}</span>` : `<span class="badge b-prop">${esc(r.prop)}</span>`} ${r.needs ? '<span class="badge b-prop">Needs visit</span>' : ''} <span class="muted" style="font-size:12px">${esc(r.id)} · verified ${esc(r['Last Verified Date'])}</span></div>
   <div class="acts"><a class="btn primary" href="${dirUrl(r)}" target="_blank" rel="noopener">Directions</a>${r.lat != null ? `<a class="btn" href="${svUrl(r)}" target="_blank" rel="noopener">Street View</a>` : ''}<a class="btn" href="${gmaps(r)}" target="_blank" rel="noopener">Google Maps</a>${r['Website'] ? `<a class="btn" href="${esc(/^https?:/i.test(r['Website']) ? r['Website'] : 'https://' + r['Website'])}" target="_blank" rel="noopener">Website</a>` : ''}${phone ? `<a class="btn" href="tel:${esc(String(phone).replace(/[^0-9+]/g, ''))}">Call</a>` : ''}${r.lat != null ? `<button class="btn" id="dNear">Churches near here</button>` : ''}</div></div>
  <div class="sh-body">
   <div class="box"><h4>Team visit record <span class="muted" style="font-weight:400">· shared with the team</span></h4>
    <div class="form">
     <div><label>Status</label><select class="sel" id="tStatus">${VISIT.map(s => `<option ${s === (t.status || 'Not contacted') ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
     <div><label>Visit date</label><input class="inp" type="date" id="tVisit" value="${esc(t.visit || '')}"></div>
     <div><label>Follow-up date</label><input class="inp" type="date" id="tFollow" value="${esc(t.follow || '')}"></div>
     <div><label>Contact person</label><input class="inp" id="tContact" value="${esc(t.contact || '')}"></div>
     <textarea class="inp" id="tNotes" placeholder="Visit notes for the team">${esc(t.notes || '')}</textarea>
    </div>
    <div class="row" style="margin-top:8px"><button class="btn primary" id="tSave">Save</button><span class="muted" style="font-size:12px">${upd}</span></div>
    <div id="hist" style="margin-top:8px"></div>
   </div>
   <div class="facts">
    ${f('Property owner', esc(r['Property Owner']))}${f('Parcel ID', esc(r['Parcel ID']))}${f('Location type', esc(r['Location Type']))}
    ${f('Land area', r['Land Area (AC)'] ? esc(r['Land Area (AC)']) + ' ac' : '')}${f('Building', r['Space Size (sqft)'] ? Number(num(r['Space Size (sqft)'])).toLocaleString() + ' sf' : '')}${f('Last sold', esc(sold))}
    ${f('Denomination / language', esc([r['Denomination'], r['Language']].filter(Boolean).join(' · ')))}${f('Service time', esc(r['Service Time']))}${f('Priority', esc(r['Priority']))}
    ${f('Website', link(r['Website']))}${f('Source', link(r['Source URL']))}${f('Date added', esc(r['Date First Discovered']))}
   </div>
   ${contacts ? `<div class="box"><h4>Contacts</h4>${contacts}</div>` : ''}
   ${r['Notes (research)'] ? `<div class="box"><h4>Research notes</h4><div style="font-size:13px">${esc(r['Notes (research)'])}</div></div>` : ''}
  </div>`;
  $('modal').classList.add('show');
  $('dClose').onclick = closeDetail;
  if ($('dNear')) $('dNear').onclick = () => { closeDetail(); stopGps(); setCenter(r.lat, r.lng, r.name || 'this church'); if (innerWidth <= 860) setTab('list'); };
  $('tSave').onclick = () => saveVisit(r);
  try {
    const hs = await getDocs(query(collection(db, 'visits', id, 'log'), orderBy('at', 'desc'), limit(8)));
    if (!hs.empty) $('hist').innerHTML = '<div class="muted" style="font-size:11px;text-transform:uppercase">History</div><ul class="hist">' + hs.docs.map(d => { const h = d.data(); return `<li><b>${esc(firstName(h.byName || h.by))}</b> · ${fmtDT(toTime(h.at))} · ${esc(h.status || '')}${h.visit ? ' · visited ' + esc(h.visit) : ''}${h.follow ? ' · follow-up ' + esc(h.follow) : ''}${h.notes ? ` — <span class="muted">${esc(h.notes.slice(0, 140))}${h.notes.length > 140 ? '…' : ''}</span>` : ''}</li>`; }).join('') + '</ul>';
  } catch (e) { }
}
function closeDetail() { $('modal').classList.remove('show'); }
$('modal').addEventListener('click', e => { if (e.target.id === 'modal') closeDetail(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeDetail(); $('menu').hidden = true; } });
async function saveVisit(r) {
  const data = { status: $('tStatus').value, visit: $('tVisit').value, follow: $('tFollow').value, contact: $('tContact').value.trim(), notes: $('tNotes').value, name: r.name || '', updatedAt: serverTimestamp(), updatedBy: me.email, updatedByName: me.name };
  $('tSave').disabled = true;
  try {
    await setDoc(doc(db, 'visits', r.id), data);
    addDoc(collection(db, 'visits', r.id, 'log'), { by: me.email, byName: me.name, at: serverTimestamp(), status: data.status, visit: data.visit, follow: data.follow, contact: data.contact, notes: data.notes.slice(0, 2000) }).catch(() => { });
    render._tv++; toast('Saved — the team can see it now'); closeDetail();
  } catch (e) { toast('Could not save: ' + e.message, 6000); $('tSave').disabled = false; }
}

// ---------- account menu ----------
$('avatar').onclick = e => { e.stopPropagation(); $('menu').hidden = !$('menu').hidden; };
document.addEventListener('click', e => { if (!e.target.closest('.user')) $('menu').hidden = true; });

// team (admin)
$('mTeam').onclick = async () => {
  $('menu').hidden = true;
  $('sheet').innerHTML = `<div class="sh-head"><button class="btn x" id="dClose">✕</button><h3>Team members</h3><div class="muted">Only these Google accounts can sign in. Admins can add people and update the church data.</div></div>
  <div class="sh-body"><div class="row"><input class="inp" id="nEmail" type="email" placeholder="name@gmail.com" style="flex:1"><select class="sel" id="nRole"><option value="member">Member</option><option value="admin">Admin</option></select><button class="btn primary" id="nAdd">Add</button></div>
  <table class="tbl" style="margin-top:10px"><tbody id="mList"><tr><td class="muted">Loading…</td></tr></tbody></table></div>`;
  $('modal').classList.add('show'); $('dClose').onclick = closeDetail;
  const load = async () => {
    const s = await getDocs(collection(db, 'members'));
    $('mList').innerHTML = s.docs.map(d => { const m = d.data(); return `<tr><td><b>${esc(m.name || '')}</b><br><span class="muted">${esc(d.id)}</span></td><td>${m.role === 'admin' ? 'Admin' : 'Member'}</td><td style="text-align:right">${d.id !== OWNER ? `<button class="btn sm danger" data-del="${esc(d.id)}">Remove</button>` : '<span class="muted">Owner</span>'}</td></tr>`; }).join('');
    $('mList').querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { if (!confirm('Remove ' + b.dataset.del + '? They will lose access right away.')) return; await deleteDoc(doc(db, 'members', b.dataset.del)); load(); });
  };
  $('nAdd').onclick = async () => { const em = $('nEmail').value.trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { toast('Enter a valid email'); return; }
    try { await setDoc(doc(db, 'members', em), { role: $('nRole').value, addedBy: me.email, addedAt: serverTimestamp() }, { merge: true }); $('nEmail').value = ''; toast(em + ' can now sign in'); load(); } catch (e) { toast('Could not add: ' + e.message, 6000); } };
  load();
};

// update church data (admin): upload the Master tab as CSV
$('mData').onclick = () => {
  $('menu').hidden = true;
  $('sheet').innerHTML = `<div class="sh-head"><button class="btn x" id="dClose">✕</button><h3>Update church data</h3><div class="muted">In the Google Sheet, open the <b>Master</b> tab → File → Download → Comma-separated values (.csv). Then choose that file here.</div></div>
  <div class="sh-body"><input type="file" id="csvFile" accept=".csv,text/csv"><div id="upMsg" class="muted" style="margin-top:10px">${meta ? `Current data: ${meta.count.toLocaleString()} churches, updated ${meta.updatedAt && meta.updatedAt.toMillis ? fmtDT(meta.updatedAt.toMillis()) : ''} by ${esc(meta.updatedBy || '')}.` : 'No data loaded yet.'}</div></div>`;
  $('modal').classList.add('show'); $('dClose').onclick = closeDetail;
  $('csvFile').onchange = async e => { const file = e.target.files[0]; if (!file) return; try { await importCsv(await file.text(), file.name); } catch (err) { $('upMsg').textContent = 'Failed: ' + (err.message || err); } };
};
async function importCsv(text, source) {
  const msg = t => { $('upMsg').textContent = t; };
  const data = parseCSV(text.replace(/^﻿/, ''));
  let hi = data.findIndex(r => r.map(x => x.trim()).includes('Church ID'));
  if (hi < 0) throw new Error('This file has no "Church ID" column. Download the Master tab.');
  const H = data[hi].map(h => h.trim());
  const idCol = H.indexOf('Church ID');
  const recs = data.slice(hi + 1).filter(r => /^ATL-\d+/.test((r[idCol] || '').trim())).map(r => H.map((_, k) => (r[k] || '').trim()));
  if (recs.length < 100) throw new Error(`Only ${recs.length} church rows found — stopping to be safe.`);
  if (meta && recs.length < meta.count * 0.9 && !confirm(`The file has ${recs.length} churches; the site has ${meta.count}. Replace anyway?`)) return;
  // drop trailing empty columns to save space
  let last = H.length - 1; while (last > 0 && !H[last]) last--;
  const headers = H.slice(0, last + 1), arrs = recs.map(r => r.slice(0, last + 1));
  const chunks = []; let cur = [], size = 2; const enc = new TextEncoder();
  for (const a of arrs) { const s = enc.encode(JSON.stringify(a)).length + 1; if (size + s > 900000 && cur.length) { chunks.push(cur); cur = []; size = 2; } cur.push(a); size += s; }
  if (cur.length) chunks.push(cur);
  const version = Date.now().toString(36);
  for (let i = 0; i < chunks.length; i++) { msg(`Uploading part ${i + 1} of ${chunks.length}…`); await setDoc(doc(db, 'churchData', 'c' + String(i).padStart(2, '0')), { data: JSON.stringify(chunks[i]), version, n: chunks[i].length }); }
  const oldChunks = meta ? meta.chunks : 0;
  await setDoc(doc(db, 'churchData', 'meta'), { headers, chunks: chunks.length, count: arrs.length, version, updatedAt: serverTimestamp(), updatedBy: me.email, source: source || '' });
  for (let i = chunks.length; i < oldChunks; i++) await deleteDoc(doc(db, 'churchData', 'c' + String(i).padStart(2, '0'))).catch(() => { });
  msg(`Done: ${arrs.length.toLocaleString()} churches in ${chunks.length} parts. Reloading…`);
  await loadChurches(); toast('Church data updated for everyone');
}
window._importCsv = importCsv; // used by the autopilot

// ---------- old notes saved in this browser → team ----------
function oldNotes() { try { return JSON.parse(localStorage.getItem(OLD_TRACK_KEY) || '{}'); } catch (e) { return {}; } }
function checkLocalNotes() {
  if (prefs().localDone) return;
  const o = oldNotes(), n = Object.values(o).filter(t => t && (t.notes || t.visit || t.follow || (t.status && t.status !== 'Not contacted'))).length;
  if (!n) return;
  $('localMsg').textContent = `${n} visit record${n > 1 ? 's are' : ' is'} saved only on this device (from the old site). Upload ${n > 1 ? 'them' : 'it'} so the team can see ${n > 1 ? 'them' : 'it'}?`;
  $('localBanner').hidden = false;
}
$('dismissLocal').onclick = () => { $('localBanner').hidden = true; };
$('uploadLocal').onclick = async () => {
  const o = oldNotes(); let up = 0, skip = 0;
  for (const [id, t] of Object.entries(o)) {
    if (!t || !(t.notes || t.visit || t.follow || (t.status && t.status !== 'Not contacted'))) continue;
    const cur = track[id];
    if (cur && toTime(cur.updatedAt) >= toTime(t.updated)) { skip++; continue; }
    const r = rows.find(x => x.id === id) || {};
    const status = VISIT.includes(t.status) ? t.status : 'Not contacted';
    try { await setDoc(doc(db, 'visits', id), { status, visit: t.visit || '', follow: t.follow || '', contact: t.contact || '', notes: t.notes || '', name: r.name || '', updatedAt: serverTimestamp(), updatedBy: me.email, updatedByName: me.name, importedFrom: 'browser ' + (t.updated || '') });
      addDoc(collection(db, 'visits', id, 'log'), { by: me.email, byName: me.name, at: serverTimestamp(), status, visit: t.visit || '', follow: t.follow || '', contact: t.contact || '', notes: (t.notes || '').slice(0, 2000), note: 'Imported from this browser' }).catch(() => { });
      up++; } catch (e) { }
  }
  savePrefs({ localDone: true }); $('localBanner').hidden = true;
  toast(`Uploaded ${up} record${up === 1 ? '' : 's'}${skip ? `, skipped ${skip} already newer in the team` : ''}. Your copy on this device is kept as a backup.`, 6000);
};

// ---------- exports ----------
function download(name, text) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv' })); a.download = name; a.click(); }
const csvCell = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
$('mExport').onclick = () => { $('menu').hidden = true; const v = visible(); const cols = ['Church ID', 'Name', 'Address', 'City', 'County', 'Zip', 'Verification Tier', 'Property Status', 'Priority', 'Property Owner', 'Parcel ID', 'Land Area (AC)', 'Website', 'Latitude', 'Longitude'];
  download('churches.csv', [cols.concat(center ? ['Miles'] : [], ['Visit status', 'Visit date', 'Follow-up', 'Team notes', 'Updated by']).map(csvCell).join(',')].concat(v.map(r => { const t = track[r.id] || {}; return cols.map(c => csvCell(r[c])).concat(center ? [csvCell(fmtMi(r.dist))] : []).concat([visitOf(r), t.visit, t.follow, t.notes, t.updatedByName].map(csvCell)).join(','); })).join('\n')); };
$('mExportVisits').onclick = () => { $('menu').hidden = true; download('visit-records.csv', ['Church ID,Name,Status,Visit date,Follow-up,Contact,Notes,Updated by,Updated'].concat(Object.entries(track).map(([id, t]) => [id, t.name || (rows.find(r => r.id === id) || {}).name, t.status, t.visit, t.follow, t.contact, t.notes, t.updatedByName || t.updatedBy, fmtDT(toTime(t.updatedAt))].map(csvCell).join(','))).join('\n')); };
