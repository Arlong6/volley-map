import { CONFIG } from './config.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 分區照國發會的區域劃分（宜蘭算北部）；澎湖、金門、連江另外歸在離島，找起來比較直覺
export const REGIONS = {
  北部: ['基隆市', '臺北市', '新北市', '桃園市', '新竹市', '新竹縣', '宜蘭縣'],
  中部: ['苗栗縣', '臺中市', '彰化縣', '南投縣', '雲林縣'],
  南部: ['嘉義市', '嘉義縣', '臺南市', '高雄市', '屏東縣'],
  東部: ['花蓮縣', '臺東縣'],
  離島: ['澎湖縣', '金門縣', '連江縣'],
};
const CITY_ORDER = Object.values(REGIONS).flat();
const RENT_LABEL = { paid: '付費租借', free: '免費租借', none: '不對外租借', unknown: '租借狀態未登記' };
const KIND_LABEL = { indoor: '室內', semi: '風雨球場', outdoor: '室外' };
const KIND_MOD = { semi: 'semi', outdoor: 'outdoor' };
// 官方資料裡有些場館只登記了「排球場館」「活動中心」這種名稱，看不出是哪個單位。
// 名稱照舊不改，但在清單與地圖上補行政區或地址，讓人分得出來。
const GENERIC_NAME = /^(?:室內|學生|簡易)?(?:排球|籃球|羽球|桌球|綜合)?(?:場館|球場|場|館)$|^(?:學生)?活動中心$|^(?:室內)?體育館$|^田徑場$|^(?:光電)?風雨(?:操|球)場$|^光電球場$|^半戶外(?:綜合)?球場$|^溜冰場$|[縣市]$/;
const TAIWAN = { center: { lat: 23.75, lng: 120.95 }, zoom: 8 };
const CLUSTER_ZOOM = 12; // 這個縮放以下，擠在一起的場館合併成一顆數字泡泡
const LABEL_ZOOM = 14; // 這個縮放以上直接顯示場館名稱
const CLUSTER_RADIUS = 56; // 像素

function worldPx(lat, lng, zoom) {
  const size = 256 * 2 ** zoom;
  const sin = Math.sin(lat * Math.PI / 180);
  return { x: (lng + 180) / 360 * size, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size };
}

// 依畫面上的距離把場館分群。回傳 [{ items, lat, lng }]，單獨一個的也是一群。
export function clusterVenues(venues, zoom, radius = CLUSTER_RADIUS) {
  const clusters = [];
  for (const v of venues) {
    const p = worldPx(v.lat, v.lng, zoom);
    const hit = clusters.find((c) => Math.abs(c.x - p.x) < radius && Math.abs(c.y - p.y) < radius);
    if (hit) hit.items.push(v);
    else clusters.push({ x: p.x, y: p.y, items: [v] });
  }
  return clusters.map((c) => ({
    items: c.items,
    lat: c.items.reduce((sum, v) => sum + v.lat, 0) / c.items.length,
    lng: c.items.reduce((sum, v) => sum + v.lng, 0) / c.items.length,
  }));
}

const mobile = window.matchMedia('(max-width: 859px)');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const state = {
  meta: null,
  venues: [],
  byId: new Map(),
  groups: [],
  filtered: [],
  listed: [],
  q: '',
  region: '',
  city: '',
  rent: 'open',
  kinds: { indoor: true, semi: true, outdoor: false },
  ac: false,
  inView: false,
  selectedId: null,
  me: null,
};

const el = {
  panel: $('#panel'), grip: $('#grip'), views: $('.views'),
  viewList: $('#view-list'), viewDetail: $('#view-detail'),
  filters: $('#filters'), q: $('#q'), city: $('#city'),
  list: $('#list'), empty: $('#empty'), summary: $('#summary'),
  footDate: $('#foot-date'), about: $('#about'),
  mapEl: $('#map'), mapWrap: $('.map-wrap'), fallback: $('#map-fallback'),
  locate: $('#locate'), reset: $('#reset-view'),
};

/* ---------------- 資料 ---------------- */

async function loadData() {
  const [vRes, gRes] = await Promise.all([
    fetch('data/venues.json'),
    fetch('data/groups.json').catch(() => null),
  ]);
  if (!vRes.ok) throw new Error(`venues.json ${vRes.status}`);
  const data = await vRes.json();
  state.meta = data.meta;
  state.venues = data.venues;
  state.venues.forEach((v) => {
    v.ac = v.courts.some((c) => c.ac);
    v.generic = GENERIC_NAME.test(v.name);
    v.label = v.generic ? `${v.name}（${v.dist || v.city}）` : v.name;
    v.street = v.addr.replace(/^\s*\d{3,6}/, '').replace(/^台灣/, '').replace(v.city, '').trim();
    v.search = `${v.name} ${v.addr} ${v.city}${v.dist}`.toLowerCase();
    state.byId.set(v.id, v);
  });
  if (gRes && gRes.ok) {
    try { state.groups = (await gRes.json()).groups || []; } catch { state.groups = []; }
  }
}

function distanceKm(a, b) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmtKm = (km) => (km < 1 ? `${Math.round(km * 1000 / 10) * 10} 公尺` : km < 10 ? `${km.toFixed(1)} 公里` : `${Math.round(km)} 公里`);

/* ---------------- 篩選與清單 ---------------- */

function passes(v) {
  if (!state.kinds[v.kind]) return false;
  if (state.rent === 'open' && !(v.rent === 'paid' || v.rent === 'free')) return false;
  if (state.rent === 'free' && v.rent !== 'free') return false;
  if (state.ac && !v.ac) return false;
  if (state.region && !REGIONS[state.region].includes(v.city)) return false;
  if (state.city && v.city !== state.city) return false;
  if (state.q && !state.q.split(/\s+/).every((t) => v.search.includes(t))) return false;
  return true;
}

function filtersAreDefault() {
  return !state.q && !state.region && !state.city && state.rent === 'open' && state.kinds.indoor && state.kinds.semi && !state.kinds.outdoor && !state.ac && !state.inView;
}

function applyFilters({ keepMarkers = false } = {}) {
  state.filtered = state.venues.filter(passes);
  let listed = state.filtered;
  if (state.inView && mapApi.ready) {
    const inside = mapApi.contains;
    listed = listed.filter((v) => inside(v));
  }
  if (state.me) {
    listed = listed.map((v) => ({ v, d: distanceKm(state.me, v) })).sort((a, b) => a.d - b.d).map((x) => { x.v._d = x.d; return x.v; });
  }
  state.listed = listed;
  renderList();
  renderSummary();
  if (!keepMarkers) mapApi.render();
}

function renderSummary() {
  const total = state.venues.length;
  const n = state.listed.length;
  if (!total) return;
  el.summary.textContent = filtersAreDefault()
    ? `${n} 處可以租的室內與風雨球場`
    : `符合條件 ${n} 處，全部 ${total} 處`;
}

function itemHTML(v) {
  const side = state.me && v._d != null ? fmtKm(v._d) : (v.ac ? '有空調' : '');
  return `<li class="item" data-id="${v.id}"><button type="button">
    <i class="dot dot--${v.rent}${KIND_MOD[v.kind] ? ` dot--${KIND_MOD[v.kind]}` : ''}" aria-hidden="true"></i>
    <span class="name">${esc(v.name)}</span>
    <span class="side">${esc(side)}</span>
    <span class="meta">${esc([v.generic ? v.street : (state.me ? v.city + v.dist : v.dist), KIND_LABEL[v.kind], RENT_LABEL[v.rent]].filter(Boolean).join(' · '))}</span>
  </button></li>`;
}

function renderList() {
  const rows = state.listed;
  if (!rows.length) {
    el.list.innerHTML = '';
    el.empty.hidden = false;
    el.empty.innerHTML = `這個條件下沒有場館。${state.rent !== 'all' ? '很多學校體育館登記為不對外租借，切到「全部」可以看到。' : ''}
      ${filtersAreDefault() ? '' : '<br><button type="button" class="btn btn--ghost" id="clear-filters">清除篩選</button>'}`;
    return;
  }
  el.empty.hidden = true;
  let html = '';
  if (state.me) {
    html = rows.map(itemHTML).join('');
  } else {
    const groups = new Map();
    rows.forEach((v) => { if (!groups.has(v.city)) groups.set(v.city, []); groups.get(v.city).push(v); });
    const order = [...groups.keys()].sort((a, b) => CITY_ORDER.indexOf(a) - CITY_ORDER.indexOf(b));
    html = order.map((c) => `<li class="group-title" aria-hidden="true">${esc(c)} ${groups.get(c).length} 處</li>${groups.get(c).map(itemHTML).join('')}`).join('');
  }
  el.list.innerHTML = html;
  markSelectedInList();
}

function markSelectedInList() {
  el.list.querySelectorAll('.item.is-hot').forEach((n) => n.classList.remove('is-hot'));
  if (state.selectedId == null) return;
  el.list.querySelector(`.item[data-id="${state.selectedId}"]`)?.classList.add('is-hot');
}

function fillCitySelect() {
  const counts = new Map();
  // 只算目前有打開的類型，沒開「室外」時數字不會把室外球場算進去
  state.venues.forEach((v) => { if (state.kinds[v.kind]) counts.set(v.city, (counts.get(v.city) || 0) + 1); });
  const cities = state.region ? REGIONS[state.region] : CITY_ORDER;
  const opts = cities.filter((c) => counts.has(c)).map((c) => `<option value="${esc(c)}">${esc(c)}（${counts.get(c)}）</option>`);
  el.city.innerHTML = `<option value="">${state.region ? `${state.region}全部縣市` : '全部縣市'}</option>${opts.join('')}`;
  el.city.value = state.city;
  // 關掉某個類型後，原本選的縣市可能已經沒有場館，退回整區
  if (el.city.value !== state.city) { state.city = ''; el.city.value = ''; }
}

function setRegion(region) {
  state.region = region;
  // 換區後原本選的縣市不一定還在這一區，一律回到「整區」
  state.city = '';
  el.filters.querySelectorAll('[data-region]').forEach((n) => n.setAttribute('aria-pressed', String(n.dataset.region === region)));
  fillCitySelect();
}

/* ---------------- 場館詳情 ---------------- */

function telHref(tel) {
  const first = tel.split(/[、,，;；\/]|\s{2,}/)[0];
  const [num, ext] = first.split(/[#轉]|分機/);
  const digits = (num || '').replace(/[^\d+]/g, '');
  if (digits.length < 7) return '';
  const extDigits = (ext || '').replace(/\D/g, '');
  return `tel:${digits}${extDigits ? ',' + extDigits : ''}`;
}

function formUrl(tpl, v) {
  if (!tpl) return '';
  return tpl.replace('{id}', encodeURIComponent(v.id)).replace('{name}', encodeURIComponent(v.name));
}

function longText(text) {
  const long = text.length > 150 || text.split('\n').length > 5;
  return long
    ? `<div class="clamp">${esc(text)}</div><button type="button" class="link more" data-more>顯示全部</button>`
    : esc(text);
}

function courtHTML(c, single) {
  const facts = [];
  facts.push(['租借', esc(c.rentText || '未登記')]);
  if (c.fee) facts.push(['收費', longText(c.fee)]);
  else if (c.rent === 'paid') facts.push(['收費', '<span class="muted">官方資料沒有寫金額，請電話詢問</span>']);
  if (c.contact) facts.push(['租借窗口', esc(c.contact.replace(/^電話\s*/, ''))]);
  if (c.open) facts.push(['開放', longText(c.open)]);
  if (c.audience) facts.push(['對象', esc(c.audience)]);
  const amen = c.amenities.filter((a) => !/廁所|淋浴/.test(a));
  const wash = c.amenities.filter((a) => /淋浴/.test(a)).length ? '淋浴間' : '';
  const amenText = [...amen, wash].filter(Boolean).join('、');
  if (amenText) facts.push(['設備', esc(amenText)]);
  const title = [c.name, c.floor].filter(Boolean).join(' · ');
  return `<div class="court">${single && !c.floor ? '' : `<h4>${esc(title)}</h4>`}
    <dl class="facts">${facts.map(([k, val]) => `<dt>${k}</dt><dd>${val}</dd>`).join('')}</dl></div>`;
}

function groupsHTML(v) {
  const mine = state.groups.filter((g) => Number(g.venueId) === v.id);
  const link = formUrl(CONFIG.groupFormUrl, v);
  const stale = (g) => g.confirmedAt && (Date.now() - new Date(g.confirmedAt).getTime()) / 864e5 > 90;
  const body = mine.length
    ? mine.map((g) => `<div class="court"><h4>${esc(g.name)}</h4><dl class="facts">
        <dt>時間</dt><dd>${esc([g.weekday, g.time].filter(Boolean).join(' '))}</dd>
        ${g.level ? `<dt>程度</dt><dd>${esc(g.level)}</dd>` : ''}
        ${g.fee ? `<dt>費用</dt><dd>${esc(g.fee)}</dd>` : ''}
        ${/^https?:\/\//.test(g.link || '') ? `<dt>報名</dt><dd><a href="${esc(g.link)}" target="_blank" rel="noopener">前往報名頁</a></dd>` : ''}
        <dt>確認</dt><dd class="${stale(g) ? 'muted' : ''}">${esc(g.confirmedAt || '未註明')}${stale(g) ? '（超過 90 天沒確認）' : ''}</dd>
      </dl></div>`).join('')
    : '<p class="muted">還沒有人登記這裡的固定團。</p>';
  return `<section class="block"><h3>固定團</h3>${body}
    ${link ? `<p class="more"><a href="${esc(link)}" target="_blank" rel="noopener">我在這裡開團，想登記</a></p>` : ''}</section>`;
}

function detailHTML(v) {
  const tags = [
    `<span class="tag">${KIND_LABEL[v.kind]}</span>`,
    `<span class="tag tag--${v.rent}">${RENT_LABEL[v.rent]}</span>`,
    v.ac ? '<span class="tag">有空調</span>' : '',
    v.owner ? `<span class="tag">${esc(v.owner)}</span>` : '',
  ].join('');
  const tel = v.tel ? telHref(v.tel) : '';
  const nav = `https://www.google.com/maps/dir/?api=1&destination=${v.lat},${v.lng}`;
  const place = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${v.name} ${v.addr}`)}`;
  const official = `${state.meta.sourceUrl}/gyminfo/index/${v.id}`;
  const report = formUrl(CONFIG.reportFormUrl, v);
  const travel = [];
  if (v.transit) travel.push(['大眾運輸', longText(v.transit)]);
  if (v.park) travel.push(['停車', esc(v.park)]);
  if (/^https?:\/\//.test(v.web)) travel.push(['官網', `<a href="${esc(v.web)}" target="_blank" rel="noopener">${esc(v.web.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a>`]);

  return `<div class="detail">
    <button type="button" class="back" data-back>
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M14.5 5 8 12l6.5 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>回清單
    </button>
    <header>
      <h2>${esc(v.name)}</h2>
      <p class="addr">${esc(v.addr)}</p>
      <div class="tags">${tags}</div>
    </header>
    ${v.inferred ? '<p class="note">官方資料沒有把這裡的排球場登記成室內，但從樓層、空調或場館簡介看是室內場地，所以先列進來。去之前請先確認。</p>' : ''}
    ${v.shared ? '<p class="note">官方把這裡列為排球場館，但場地明細沒有單獨寫排球場，多半是跟其他球類共用。能不能架網請先電話確認。</p>' : ''}
    ${v.notice ? `<p class="note">場館公告：${esc(v.notice)}</p>` : ''}
    <div class="actions">
      <a class="btn" href="${nav}" target="_blank" rel="noopener">Google 地圖導航</a>
      <a class="btn btn--ghost" href="${place}" target="_blank" rel="noopener">看評價與照片</a>
      ${tel ? `<a class="btn btn--ghost btn--wide" href="${tel}">撥 ${esc(v.tel)}</a>` : (v.tel ? `<p class="muted btn--wide">電話 ${esc(v.tel)}</p>` : '')}
    </div>
    <section class="block"><h3>${v.shared ? '場地' : '排球場'}</h3>
      ${v.courts.length ? v.courts.map((c) => courtHTML(c, v.courts.length === 1 && !v.shared)).join('') : '<p class="muted">官方頁面沒有這個場館的排球場明細。</p>'}
    </section>
    ${travel.length ? `<section class="block"><h3>怎麼去</h3><dl class="facts">${travel.map(([k, val]) => `<dt>${k}</dt><dd>${val}</dd>`).join('')}</dl></section>` : ''}
    ${v.intro ? `<section class="block"><h3>場館簡介</h3><p>${longText(v.intro)}</p>${v.year ? `<p class="muted more">${v.year} 年啟用</p>` : ''}</section>` : ''}
    ${groupsHTML(v)}
    <footer class="source">
      <p>收費、開放時間與租借狀態是場館自行填報的，出發前請先打電話確認。</p>
      <p>資料來源：${esc(state.meta.source)}（<a href="${official}" target="_blank" rel="noopener">官方場館頁</a>），抓取於 ${esc(state.meta.fetched)}。</p>
      <p>${report ? `<a href="${esc(report)}" target="_blank" rel="noopener">回報錯誤或補充</a>　` : ''}<button type="button" class="link" data-share>分享這個場館</button><span class="share-done" role="status"></span></p>
    </footer>
  </div>`;
}

function swapView(showDetail) {
  const incoming = showDetail ? el.viewDetail : el.viewList;
  const outgoing = showDetail ? el.viewList : el.viewDetail;
  outgoing.hidden = true;
  incoming.hidden = false;
  incoming.classList.remove('is-entering');
  if (!reduceMotion.matches) {
    void incoming.offsetWidth;
    incoming.classList.add('is-entering');
  }
}

function select(id, { pan = true, push = true, focus = true } = {}) {
  const v = state.byId.get(Number(id));
  if (!v) return;
  state.selectedId = v.id;
  el.viewDetail.innerHTML = detailHTML(v);
  el.viewDetail.scrollTop = 0;
  swapView(true);
  if (focus) el.viewDetail.focus({ preventScroll: true });
  markSelectedInList();
  mapApi.setSelected(v.id);
  if (mobile.matches && sheet.snap === 'peek') sheet.to('half');
  if (pan) mapApi.focusVenue(v);
  document.title = `${v.name}｜全台室內排球場地圖`;
  if (push) {
    const url = new URL(location.href);
    url.searchParams.set('v', v.id);
    history.pushState({ v: v.id }, '', url);
  }
}

function closeDetail({ push = true } = {}) {
  if (state.selectedId == null) return;
  const prev = state.selectedId;
  state.selectedId = null;
  swapView(false);
  mapApi.setSelected(null);
  markSelectedInList();
  document.title = '全台室內排球場地圖';
  el.list.querySelector(`.item[data-id="${prev}"] button`)?.focus({ preventScroll: true });
  el.list.querySelector(`.item[data-id="${prev}"]`)?.scrollIntoView({ block: 'nearest' });
  if (push) {
    const url = new URL(location.href);
    url.searchParams.delete('v');
    history.pushState({}, '', url);
  }
}

/* ---------------- 地圖（Google Maps） ---------------- */

const MAP_STYLE = [
  { stylers: [{ saturation: -30 }] },
  { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.school', elementType: 'labels.text', stylers: [{ visibility: 'on' }] },
  { featureType: 'poi.sports_complex', elementType: 'labels.text', stylers: [{ visibility: 'on' }] },
  { featureType: 'poi.park', elementType: 'labels.text', stylers: [{ visibility: 'on' }] },
  { featureType: 'road', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#cfe0f2' }] },
];

const mapApi = {
  ready: false,
  maps: null,
  map: null,
  layer: null,
  contains: () => true,
  render() {},
  setSelected() {},
  setHot() {},
  focusVenue() {},
  fit() {},
  reset() {},
  showMe() {},
};

function loadGoogle() {
  return new Promise((resolve, reject) => {
    if (window.google?.maps?.Map) return resolve(window.google.maps);
    const timer = setTimeout(() => reject(new Error('地圖載入逾時')), 15000);
    window.__gmReady = () => { clearTimeout(timer); resolve(window.google.maps); };
    window.gm_authFailure = () => showMapFallback();
    const p = new URLSearchParams({ v: 'weekly', language: 'zh-TW', region: 'TW', loading: 'async', callback: '__gmReady' });
    if (CONFIG.googleMapsKey) p.set('key', CONFIG.googleMapsKey);
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?${p}`;
    s.async = true;
    s.onerror = () => { clearTimeout(timer); reject(new Error('地圖程式載入失敗')); };
    document.head.append(s);
  });
}

function showMapFallback() {
  el.fallback.hidden = false;
  mapApi.ready = false;
}

async function initMap() {
  let maps;
  try {
    maps = await loadGoogle();
  } catch (err) {
    console.warn(err);
    showMapFallback();
    return;
  }
  el.fallback.hidden = true;
  const map = new maps.Map(el.mapEl, {
    center: TAIWAN.center,
    zoom: mobile.matches ? TAIWAN.zoom - 1 : TAIWAN.zoom,
    minZoom: 6,
    disableDefaultUI: true,
    zoomControl: !mobile.matches,
    gestureHandling: 'greedy',
    clickableIcons: false,
    styles: MAP_STYLE,
    backgroundColor: '#dfe6ee',
  });

  class Layer extends maps.OverlayView {
    constructor() {
      super();
      this.root = document.createElement('div');
      this.root.className = 'mk-layer';
      this.nodes = []; // { el, pos }
      this.byId = new Map();
      this.me = null;
    }
    onAdd() {
      this.getPanes().overlayMouseTarget.append(this.root);
    }
    onRemove() { this.root.remove(); }
    draw() {
      const proj = this.getProjection();
      if (!proj) return;
      for (const n of this.nodes) {
        const p = proj.fromLatLngToDivPixel(n.pos);
        n.el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
      }
    }
    rebuild(venues, zoom) {
      const frag = document.createDocumentFragment();
      this.nodes = [];
      this.byId.clear();
      this.clusters = [];
      const addDot = (v) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `mk mk--${v.rent}${KIND_MOD[v.kind] ? ` mk--${KIND_MOD[v.kind]}` : ''}${v.id === state.selectedId ? ' is-selected' : ''}`;
        b.dataset.id = v.id;
        b.setAttribute('aria-label', `${v.name}，${KIND_LABEL[v.kind]}，${RENT_LABEL[v.rent]}`);
        b.innerHTML = `<i></i><b>${esc(v.label)}</b>`;
        frag.append(b);
        this.nodes.push({ el: b, pos: new maps.LatLng(v.lat, v.lng) });
        this.byId.set(v.id, b);
      };
      if (zoom >= CLUSTER_ZOOM) {
        venues.forEach(addDot);
      } else {
        // 選取中的場館永遠單獨顯示，不會被併進泡泡
        const selected = venues.find((v) => v.id === state.selectedId);
        clusterVenues(venues.filter((v) => v !== selected), zoom).forEach((c) => {
          if (c.items.length === 1) return addDot(c.items[0]);
          const n = c.items.length;
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `bubble bubble--${n < 10 ? 's' : n < 30 ? 'm' : 'l'}`;
          b.dataset.cluster = this.clusters.length;
          b.setAttribute('aria-label', `這一帶有 ${n} 處場館，放大看`);
          b.innerHTML = `<span>${n}</span>`;
          frag.append(b);
          this.clusters.push(c.items);
          this.nodes.push({ el: b, pos: new maps.LatLng(c.lat, c.lng) });
        });
        if (selected) addDot(selected);
      }
      if (this.me) {
        const d = document.createElement('div');
        d.className = 'me-dot';
        frag.append(d);
        this.nodes.push({ el: d, pos: new maps.LatLng(this.me.lat, this.me.lng) });
      }
      this.root.classList.toggle('show-labels', zoom >= LABEL_ZOOM);
      this.root.replaceChildren(frag);
      this.draw();
    }
  }

  const layer = new Layer();
  layer.setMap(map);
  // 標記上的點擊與拖曳不要穿透到地圖
  ['click', 'dblclick', 'contextmenu'].forEach((t) => layer.root.addEventListener(t, (e) => e.stopPropagation()));

  layer.root.addEventListener('click', (e) => {
    const mk = e.target.closest('.mk');
    if (mk) return select(mk.dataset.id, { pan: mobile.matches });
    const bubble = e.target.closest('.bubble');
    if (bubble) {
      const items = layer.clusters[Number(bubble.dataset.cluster)] || [];
      mapApi.fit(items, { minZoom: Math.min(CLUSTER_ZOOM, (map.getZoom() ?? 0) + 1) });
    }
  });
  layer.root.addEventListener('pointerover', (e) => {
    const mk = e.target.closest('.mk');
    if (!mk || e.pointerType === 'touch') return;
    el.list.querySelector(`.item[data-id="${mk.dataset.id}"]`)?.classList.add('is-hot');
  });
  layer.root.addEventListener('pointerout', (e) => {
    const mk = e.target.closest('.mk');
    if (!mk || Number(mk.dataset.id) === state.selectedId) return;
    el.list.querySelector(`.item[data-id="${mk.dataset.id}"]`)?.classList.remove('is-hot');
  });

  Object.assign(mapApi, {
    ready: true, maps, map, layer,
    contains(v) {
      const b = map.getBounds();
      return b ? b.contains({ lat: v.lat, lng: v.lng }) : true;
    },
    render() {
      // 從分享連結打開的場館可能不符合目前篩選（例如不對外租借），仍然要在地圖上看得到
      const sel = state.byId.get(state.selectedId);
      const list = sel && !state.filtered.includes(sel) ? [...state.filtered, sel] : state.filtered;
      layer.rebuild(list, map.getZoom() ?? TAIWAN.zoom);
    },
    setSelected(id) {
      // 重畫一次：選取的場館若原本併在泡泡裡，要拆出來單獨顯示
      mapApi.render();
    },
    setHot(id, on) {
      layer.byId.get(Number(id))?.classList.toggle('is-hot', on);
    },
    focusVenue(v) {
      const zoom = Math.max(map.getZoom() ?? 0, 15);
      if (map.getZoom() !== zoom) map.setZoom(zoom);
      map.panTo({ lat: v.lat, lng: v.lng });
    },
    fit(list, { minZoom = 0 } = {}) {
      if (!list.length) return;
      if (list.length === 1) { map.setZoom(Math.max(15, minZoom)); map.panTo({ lat: list[0].lat, lng: list[0].lng }); return; }
      const b = new maps.LatLngBounds();
      list.forEach((v) => b.extend({ lat: v.lat, lng: v.lng }));
      map.fitBounds(b, { top: 72, right: 48, left: 48, bottom: 48 });
      if (minZoom) {
        maps.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() < minZoom) map.setZoom(minZoom); });
      }
    },
    reset() {
      map.setZoom(mobile.matches ? TAIWAN.zoom - 1 : TAIWAN.zoom);
      map.panTo(TAIWAN.center);
    },
    showMe(me) {
      layer.me = me;
      map.setZoom(13);
      map.panTo(me);
      mapApi.render();
    },
  });

  map.addListener('zoom_changed', () => mapApi.render());
  map.addListener('idle', () => {
    if (state.inView) applyFilters({ keepMarkers: true });
  });

  mapApi.render();
  if (state.selectedId != null) {
    const v = state.byId.get(state.selectedId);
    maps.event.addListenerOnce(map, 'idle', () => mapApi.focusVenue(v));
  }
}

/* ---------------- 手機底部面板 ---------------- */

const sheet = {
  snap: 'half',
  points() {
    const h = el.panel.offsetHeight;
    const peek = el.grip.offsetHeight + 4;
    return { full: 0, half: Math.max(0, h - Math.round(window.innerHeight * 0.48)), peek: Math.max(0, h - peek) };
  },
  currentY() {
    const m = new DOMMatrixReadOnly(getComputedStyle(el.panel).transform);
    return m.m42;
  },
  sizeBody(y) {
    // 面板有一部分在螢幕外，內容區只留看得到的高度，清單才捲得到底
    const visible = el.panel.offsetHeight - y - el.grip.offsetHeight;
    el.views.style.maxBlockSize = `${Math.max(0, visible)}px`;
  },
  to(name, { animate = true } = {}) {
    if (!mobile.matches) return;
    const y = this.points()[name];
    this.snap = name;
    el.panel.classList.toggle('is-dragging', !animate);
    el.panel.style.transform = `translateY(${y}px)`;
    if (!animate) { void el.panel.offsetHeight; el.panel.classList.remove('is-dragging'); }
    this.sizeBody(y);
    el.panel.dataset.snap = name;
    this.sizeMap(name, animate);
  },
  sizeMap(name, animate) {
    // 地圖只佔面板上方看得到的範圍，Google 的標誌與版權字樣才不會被面板蓋住。
    // 面板全開時地圖維持半開時的大小，避免縮成一條。
    const pts = this.points();
    const visible = el.panel.offsetHeight - pts[name === 'full' ? 'half' : name];
    const bottom = Math.max(0, visible);
    const prev = parseFloat(el.mapWrap.style.bottom) || 0;
    clearTimeout(this.mapTimer);
    // 面板往上長的時候，等它到位再縮地圖，中途才不會露出底色
    if (animate && bottom > prev) this.mapTimer = setTimeout(() => { el.mapWrap.style.bottom = `${bottom}px`; }, 520);
    else el.mapWrap.style.bottom = `${bottom}px`;
  },
  init() {
    let startY = 0, startOffset = 0, samples = [], dragging = false, moved = false;
    const rubber = (y, min, max) => (y < min ? min + (y - min) * 0.2 : y > max ? max + (y - max) * 0.2 : y);

    el.grip.addEventListener('pointerdown', (e) => {
      if (!mobile.matches || (e.pointerType === 'mouse' && e.button !== 0)) return;
      dragging = true; moved = false;
      startY = e.clientY;
      startOffset = this.currentY(); // 動畫中途也能接住
      samples = [{ t: e.timeStamp, y: e.clientY }];
      el.panel.classList.add('is-dragging');
      el.panel.style.transform = `translateY(${startOffset}px)`;
      // 拖曳時先把內容區放到最大，往上拉才不會露出空白
      el.views.style.maxBlockSize = `${el.panel.offsetHeight - el.grip.offsetHeight}px`;
      el.grip.setPointerCapture(e.pointerId);
    });
    el.grip.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dy = e.clientY - startY;
      if (Math.abs(dy) > 4) moved = true;
      const pts = this.points();
      el.panel.style.transform = `translateY(${rubber(startOffset + dy, pts.full, pts.peek)}px)`;
      samples.push({ t: e.timeStamp, y: e.clientY });
      if (samples.length > 5) samples.shift();
    });
    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      el.panel.classList.remove('is-dragging');
      const pts = this.points();
      const order = ['full', 'half', 'peek'];
      if (!moved) { // 輕點把手：在收起與半開之間切換
        return this.to(this.snap === 'peek' ? 'half' : this.snap === 'half' ? 'full' : 'half');
      }
      const first = samples[0], last = samples[samples.length - 1];
      const v = last.t > first.t ? (last.y - first.y) / (last.t - first.t) : 0; // px/ms，往下為正
      const y = startOffset + (e.clientY - startY);
      let target;
      if (Math.abs(v) > 0.45) {
        // 快速一撥：往撥的方向前進一格，距離短也算數
        const here = order.reduce((best, k) => (Math.abs(pts[k] - y) < Math.abs(pts[best] - y) ? k : best), 'half');
        const idx = order.indexOf(this.snap);
        const next = order[Math.min(order.length - 1, Math.max(0, idx + (v > 0 ? 1 : -1)))];
        target = (v > 0 ? pts[here] > pts[next] : pts[here] < pts[next]) ? here : next;
      } else {
        target = order.reduce((best, k) => (Math.abs(pts[k] - y) < Math.abs(pts[best] - y) ? k : best), 'half');
      }
      this.to(target);
    };
    el.grip.addEventListener('pointerup', end);
    el.grip.addEventListener('pointercancel', end);

    const sync = () => {
      if (mobile.matches) this.to(this.snap, { animate: false });
      else { el.panel.style.transform = ''; el.views.style.maxBlockSize = ''; el.mapWrap.style.bottom = ''; delete el.panel.dataset.snap; }
    };
    mobile.addEventListener('change', sync);
    window.addEventListener('resize', sync);
    sync();
  },
};

/* ---------------- 事件 ---------------- */

function bindEvents() {
  let qTimer;
  el.q.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      state.q = el.q.value.trim().toLowerCase();
      applyFilters();
      if (state.q && state.filtered.length && state.filtered.length <= 60) mapApi.fit(state.filtered);
    }, 160);
  });
  el.q.addEventListener('focus', () => { if (mobile.matches && sheet.snap !== 'full') sheet.to('full'); });

  el.city.addEventListener('change', () => {
    state.city = el.city.value;
    applyFilters();
    if (state.city) mapApi.fit(state.filtered);
    else mapApi.reset();
  });

  el.filters.addEventListener('click', (e) => {
    const r = e.target.closest('[data-region]');
    if (r) {
      setRegion(r.dataset.region);
      applyFilters();
      // 地圖移到整個分區（不受其他篩選影響），畫面比較穩定
      if (state.region) mapApi.fit(state.venues.filter((v) => REGIONS[state.region].includes(v.city)));
      else mapApi.reset();
      return;
    }
    const b = e.target.closest('[data-rent]');
    if (!b) return;
    state.rent = b.dataset.rent;
    el.filters.querySelectorAll('[data-rent]').forEach((n) => n.setAttribute('aria-pressed', String(n === b)));
    applyFilters();
  });
  $('#k-indoor').addEventListener('change', (e) => { state.kinds.indoor = e.target.checked; fillCitySelect(); applyFilters(); });
  $('#k-semi').addEventListener('change', (e) => { state.kinds.semi = e.target.checked; fillCitySelect(); applyFilters(); });
  $('#k-outdoor').addEventListener('change', (e) => {
    state.kinds.outdoor = e.target.checked;
    document.body.classList.toggle('has-outdoor', e.target.checked);
    fillCitySelect();
    applyFilters();
  });
  $('#k-ac').addEventListener('change', (e) => { state.ac = e.target.checked; applyFilters(); });
  $('#in-view').addEventListener('change', (e) => { state.inView = e.target.checked; applyFilters({ keepMarkers: true }); });

  el.list.addEventListener('click', (e) => {
    const item = e.target.closest('.item');
    if (item) select(item.dataset.id);
  });
  el.list.addEventListener('pointerover', (e) => {
    const item = e.target.closest('.item');
    if (item && e.pointerType !== 'touch') mapApi.setHot(item.dataset.id, true);
  });
  el.list.addEventListener('pointerout', (e) => {
    const item = e.target.closest('.item');
    if (item) mapApi.setHot(item.dataset.id, false);
  });
  el.empty.addEventListener('click', (e) => {
    if (!e.target.closest('#clear-filters')) return;
    Object.assign(state, { q: '', city: '', rent: 'open', ac: false, inView: false });
    state.kinds = { indoor: true, semi: true, outdoor: false };
    $('#k-outdoor').checked = false; document.body.classList.remove('has-outdoor');
    setRegion('');
    el.q.value = ''; el.city.value = '';
    $('#k-indoor').checked = true; $('#k-semi').checked = true; $('#k-ac').checked = false; $('#in-view').checked = false;
    el.filters.querySelectorAll('[data-rent]').forEach((n) => n.setAttribute('aria-pressed', String(n.dataset.rent === 'open')));
    applyFilters();
  });

  el.viewDetail.addEventListener('click', async (e) => {
    if (e.target.closest('[data-back]')) return closeDetail();
    const more = e.target.closest('[data-more]');
    if (more) {
      const box = more.previousElementSibling;
      const open = box.classList.toggle('is-open');
      more.textContent = open ? '收合' : '顯示全部';
      return;
    }
    if (e.target.closest('[data-share]')) {
      const v = state.byId.get(state.selectedId);
      const done = $('.share-done', el.viewDetail);
      const data = { title: v.name, text: `${v.name}（${KIND_LABEL[v.kind]}排球場）`, url: location.href };
      try {
        if (navigator.share) await navigator.share(data);
        else { await navigator.clipboard.writeText(location.href); done.textContent = '連結已複製'; }
      } catch (err) {
        if (err?.name !== 'AbortError') done.textContent = '複製失敗，請直接複製網址列';
      }
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.selectedId != null && !el.about.open) closeDetail();
  });
  window.addEventListener('popstate', () => {
    const id = Number(new URL(location.href).searchParams.get('v'));
    if (id && state.byId.has(id)) select(id, { push: false });
    else closeDetail({ push: false });
  });

  el.reset.addEventListener('click', () => mapApi.reset());
  $('#map-retry').addEventListener('click', () => location.reload());
  el.locate.addEventListener('click', () => {
    if (!navigator.geolocation) { el.summary.textContent = '這個瀏覽器不支援定位。'; return; }
    el.locate.classList.add('is-busy');
    navigator.geolocation.getCurrentPosition((pos) => {
      el.locate.classList.remove('is-busy');
      el.locate.classList.add('is-on');
      state.me = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      applyFilters();
      mapApi.showMe(state.me);
      el.viewList.scrollTop = 0;
    }, () => {
      el.locate.classList.remove('is-busy');
      el.summary.textContent = '拿不到你的位置，請確認瀏覽器有開定位權限。';
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  });

  $('#open-about').addEventListener('click', () => el.about.showModal());
  el.about.addEventListener('click', (e) => { if (e.target === el.about) el.about.close(); });

  new ResizeObserver(() => {
    el.viewList.style.setProperty('--filters-h', `${el.filters.offsetHeight}px`);
  }).observe(el.filters);
}

/* ---------------- 啟動 ---------------- */

async function main() {
  bindEvents();
  sheet.init();
  try {
    await loadData();
  } catch (err) {
    console.error(err);
    el.summary.textContent = '場館資料載入失敗，請重新整理再試一次。';
    return;
  }
  fillCitySelect();
  el.footDate.textContent = `資料抓取於 ${state.meta.fetched}`;
  $('#about-date').textContent = `目前這份是 ${state.meta.fetched} 從官方網站抓的，共 ${state.meta.count} 處。`;
  if (CONFIG.reportFormUrl) {
    $('#about-report').textContent = '每個場館頁最下面有「回報錯誤或補充」，也有官方頁面連結可以對照。';
  }
  applyFilters();
  if (mobile.matches) sheet.to('half', { animate: false });

  const initial = Number(new URL(location.href).searchParams.get('v'));
  if (initial && state.byId.has(initial)) select(initial, { pan: false, push: false, focus: false });

  await initMap();
}

main();
