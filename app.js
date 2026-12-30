const $ = (s) => document.querySelector(s);
const CATS = [
  { id: 'all', name: '全部', color: '#64748b' },
  { id: 'dev', name: '开发工具', color: '#2563eb' },
  { id: 'productivity', name: '效率办公', color: '#f59e0b' },
  { id: 'ai', name: 'AI 本地', color: '#8b5cf6' },
  { id: 'graphics', name: '图形创作', color: '#ec4899' },
  { id: 'media', name: '影音播放', color: '#06b6d4' },
  { id: 'network', name: '网络通讯', color: '#10b981' },
  { id: 'system', name: '系统工具', color: '#64748b' },
  { id: 'game', name: '游戏', color: '#ef4444' },
  { id: 'android', name: 'Android', color: '#14b8a6' },
];
const PLATFORMS = ['自动识别', 'Linux', 'Windows', 'macOS', 'Android'];
const VIEW_TITLES = {
  discover: ['发现', '全量收录 GitHub 5 万星标以上项目 + 精选中文应用'],
  rank: ['排行榜', '按 GitHub 星标数排序'],
  favorites: ['我的收藏', '你标记过的应用'],
  custom: ['自定义仓库', '手动添加的 GitHub 项目'],
  search: ['搜索结果', '来自 GitHub 仓库搜索'],
};
const LINES = {
  direct: { name: 'GitHub 官方直连', prefix: '' },
  ghproxy: { name: '高速镜像 1', prefix: 'https://ghproxy.net/' },
  ghproxycom: { name: '全站镜像', prefix: 'https://gh-proxy.com/' },
  ghproxyorg: { name: '备用镜像 2', prefix: 'https://gh-proxy.org/' },
};

function detectPlatform() {
  const ua = navigator.userAgent.toLowerCase();
  if (/android/.test(ua)) return 'Android';
  if (/mac os x|macintosh/.test(ua)) return 'macOS';
  if (/windows|win64/.test(ua)) return 'Windows';
  if (/linux|x11/.test(ua)) return 'Linux';
  return 'Linux';
}

const state = {
  apps: [], view: 'discover', category: 'all', platform: '自动识别',
  sort: 'featured', selected: null, query: '', searchItems: [],
  favorites: new Set(JSON.parse(localStorage.getItem('oh_fav') || '[]')),
  custom: JSON.parse(localStorage.getItem('oh_custom') || '[]'),
  detailRepo: null,
  line: localStorage.getItem('oh_line') || 'auto',
  speedResults: [],
  translations: new Map(JSON.parse(localStorage.getItem('oh_trans') || '[]')),
  origDescs: new Map(),
  showOriginal: new Set(),
  releaseCache: new Map(),
  pendingRelease: new Set(),
  pendingTrans: new Set(),
  updatedAt: null,
};
const saveTranslations = () => {
  try { localStorage.setItem('oh_trans', JSON.stringify([...state.translations].slice(-2000))); } catch {}
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtSize = (n) => !n ? '' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1024).toFixed(0) + ' KB';
const fmtNum = (n) => n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n ?? 0);
const isRecent = (d) => d && Date.now() - new Date(d).getTime() < 14 * 86400e3;
const toast = (msg) => { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(t._t); t._t = setTimeout(() => t.hidden = true, 2600); };
const setNet = (ok, label) => { const n = $('#netStatus'); n.className = 'net-status ' + (ok ? 'ok' : 'err'); n.innerHTML = '<i></i>' + esc(label); };

// ===== GitHub Pages 纯静态数据层：浏览器直连 GitHub API + 免费翻译 + 镜像测速 =====
const GH_API_CHANNELS = [
  'https://api.github.com',
  'https://gh-proxy.com/https://api.github.com',
];
const GH_MIRRORS = {
  direct: '',
  ghproxy: 'https://ghproxy.net/',
  ghproxycom: 'https://gh-proxy.com/',
  ghproxyorg: 'https://gh-proxy.org/',
};
const SPEEDTEST_URL = 'https://github.com/komi-store/komi-store/releases/download/v1.9.4/Komi-Store-x86_64.AppImage.zsync';
const memCache = new Map();
const mGet = (k) => { const v = memCache.get(k); return v && Date.now() < v.e ? v.v : null; };
const mSet = (k, v, ttl) => memCache.set(k, { v, e: Date.now() + ttl });

async function ghFetch(pathname, timeout = 20000) {
  let last;
  for (const base of GH_API_CHANNELS) {
    try {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), timeout);
      const r = await fetch(base + pathname, { signal: c.signal, headers: { Accept: 'application/vnd.github+json' } });
      clearTimeout(t);
      if (!r.ok) throw new Error('GitHub HTTP ' + r.status);
      return await r.json();
    } catch (e) { last = e; }
  }
  throw last || new Error('GitHub API 无法访问');
}
function platformOf(name) {
  const n = (name || '').toLowerCase();
  const out = [];
  if (/(appimage|\.deb|linux|linux64|x86_64-unknown-linux|flatpak)/.test(n)) out.push('Linux');
  if (/(win|windows|\.exe|\.msi|\.msix)/.test(n)) out.push('Windows');
  if (/(mac|darwin|\.dmg|\.pkg|aarch64-apple)/.test(n)) out.push('macOS');
  if (/\.apk$/.test(n)) out.push('Android');
  if (/(source|tar\.gz|zip)/.test(n) && !out.length) out.push('源码/压缩包');
  return out;
}
function simplifyRelease(rel) {
  if (!rel) return null;
  return {
    tag: rel.tag_name, name: rel.name || rel.tag_name, publishedAt: rel.published_at,
    htmlUrl: rel.html_url, prerelease: !!rel.prerelease,
    assets: (rel.assets || []).map((a) => ({ name: a.name, size: a.size, downloads: a.download_count, url: a.browser_download_url, platforms: platformOf(a.name) })),
  };
}
function inferCategory(item) {
  const t = ((item.description || '') + ' ' + (item.topics || []).join(' ')).toLowerCase();
  if (/ai|llm|gpt|diffusion|neural|machine-learning|deep-learning|model|agent/.test(t)) return 'ai';
  if (/game|emulator|minecraft|godot|unity|retro/.test(t)) return 'game';
  if (/android|mobile|ios/.test(t)) return 'android';
  if (/editor|ide|compiler|programming|framework|javascript|typescript|python|rust|golang|developer|devtools|code/.test(t)) return 'dev';
  if (/video|audio|music|player|media|ffmpeg|stream|podcast/.test(t)) return 'media';
  if (/network|dns|http|server|proxy|download|torrent|sync|chat|messaging/.test(t)) return 'network';
  if (/note|markdown|pdf|book|office|productivity|task|calendar/.test(t)) return 'productivity';
  if (/design|image|graphic|3d|draw|photo|animation/.test(t)) return 'graphics';
  return 'system';
}
function inferPlatforms(item) {
  const t = ((item.topics || []).join(' ') + ' ' + (item.description || '')).toLowerCase();
  const out = [];
  if (/linux/.test(t)) out.push('Linux');
  if (/windows|win32/.test(t)) out.push('Windows');
  if (/macos|mac-os|darwin/.test(t)) out.push('macOS');
  if (/android/.test(t)) out.push('Android');
  return out;
}

async function api(url) {
  const u = new URL(url, location.href);
  const p = u.pathname;
  const q = u.searchParams;
  const hit = mGet('api:' + url);
  if (hit) return hit;

  if (p === '/api/live') {
    const force = q.get('force') === '1';
    const ck = 'oh_live_50k';
    if (!force) {
      try {
        const saved = JSON.parse(localStorage.getItem(ck) || 'null');
        if (saved && Date.now() - saved.ts < 3 * 60e3) return saved.data;
      } catch {}
    }
    const qs = encodeURIComponent('stars:>50000');
    const pageUrl = (n) => `/search/repositories?q=${qs}&sort=stars&order=desc&per_page=100&page=${n}`;
    const fetchPage = async (n) => {
      let last;
      for (let i = 0; i < 3; i++) {
        try { return await ghFetch(pageUrl(n), 25000); } catch (e) { last = e; }
      }
      throw last;
    };
    const [first, catalog] = await Promise.all([
      fetchPage(1),
      fetch('catalog.json').then((r) => r.json()).catch(() => ({ apps: [] })),
    ]);
    const totalCount = first.total_count || 0;
    const pages = Math.min(10, Math.ceil(totalCount / 100));
    const rest = [];
    for (let i = 2; i <= pages; i += 2) {
      const batch = await Promise.allSettled(Array.from({ length: Math.min(2, pages - i + 1) }, (_, j) => fetchPage(i + j)));
      for (const r of batch) if (r.status === 'fulfilled') rest.push(r.value);
    }
    const CATALOG = catalog.apps || [];
    const catMap = new Map(CATALOG.map((c) => [c.repo.toLowerCase(), c]));
    const seen = new Set();
    const apps = [];
    for (const item of [first, ...rest].flatMap((d) => d.items || [])) {
      const repo = item.full_name;
      const k = repo.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      const c = catMap.get(k);
      apps.push({
        repo, name: item.name, cnName: c?.cnName || item.name,
        desc: c?.desc || item.description || '', descIsChinese: !!c?.desc,
        category: c?.category || inferCategory(item),
        platforms: c?.platforms || inferPlatforms(item),
        tags: c?.tags || (item.topics || []).slice(0, 3),
        stars: item.stargazers_count, forks: item.forks_count, language: item.language,
        avatar: item.owner?.avatar_url, htmlUrl: item.html_url, updatedAt: item.pushed_at,
        topics: item.topics || [], featured: !!c,
      });
    }
    for (const c of CATALOG) {
      if (seen.has(c.repo.toLowerCase())) continue;
      apps.push({
        ...c, descIsChinese: true, featured: true, stars: c.stars || 0,
        avatar: `https://github.com/${c.repo.split('/')[0]}.png?size=96`,
        htmlUrl: `https://github.com/${c.repo}`, topics: c.tags || [],
      });
    }
    const data = {
      apps, total: apps.length, highStars: apps.filter((a) => a.stars >= 50000).length,
      stars100k: apps.filter((a) => a.stars >= 100000).length, githubTotal: totalCount,
      updatedAt: new Date().toISOString(),
    };
    try { localStorage.setItem(ck, JSON.stringify({ ts: Date.now(), data })); } catch {}
    return data;
  }

  if (p === '/api/release') {
    const repo = q.get('repo');
    const d = await ghFetch(`/repos/${repo}/releases/latest`, 15000);
    const out = simplifyRelease(d);
    mSet('api:' + url, out, 30 * 60e3);
    return out;
  }

  if (p === '/api/repo') {
    const repo = q.get('repo');
    const d = await ghFetch(`/repos/${repo}`, 15000);
    return {
      fullName: d.full_name, name: d.name, description: d.description,
      stars: d.stargazers_count, forks: d.forks_count, language: d.language,
      license: d.license?.spdx_id || '', homepage: d.homepage || '',
      avatar: d.owner?.avatar_url, htmlUrl: d.html_url, topics: d.topics || [],
      updatedAt: d.pushed_at,
    };
  }

  if (p === '/api/search') {
    const term = (q.get('q') || '').trim();
    if (!term) return { items: [] };
    const d = await ghFetch(`/search/repositories?q=${encodeURIComponent(term)}&sort=stars&order=desc&per_page=30`, 20000);
    return {
      items: (d.items || []).map((r) => ({
        repo: r.full_name, name: r.name, desc: r.description || '', stars: r.stargazers_count,
        language: r.language, avatar: r.owner?.avatar_url, htmlUrl: r.html_url,
        updatedAt: r.updated_at, topics: r.topics || [],
      })),
      total: d.total_count,
    };
  }

  if (p === '/api/translate') {
    const text = (q.get('q') || '').trim().slice(0, 500);
    if (!text) return { text: '' };
    const ck = 'oh_tr:' + text;
    try {
      const saved = localStorage.getItem(ck);
      if (saved) return { text: saved };
    } catch {}
    const r = await fetch('https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text) + '&langpair=en|zh-CN&de=openhub@example.com');
    const d = await r.json();
    const translated = d?.responseData?.translatedText || '';
    if (!translated || /MYMEMORY WARNING|INVALID/.test(translated)) throw new Error('翻译服务暂不可用');
    try { localStorage.setItem(ck, translated); } catch {}
    return { text: translated };
  }

  if (p === '/api/speedtest') {
    const results = await Promise.all(Object.entries(GH_MIRRORS).map(async ([id, prefix]) => {
      const t0 = Date.now();
      try {
        const c = new AbortController();
        const timer = setTimeout(() => c.abort(), 9000);
        await fetch(prefix + SPEEDTEST_URL, { signal: c.signal, mode: 'no-cors', headers: { Range: 'bytes=0-262143' } });
        clearTimeout(timer);
        const ms = Date.now() - t0;
        const speed = Math.round(262144 / Math.max(ms, 1));
        return { id, name: LINES[id].name, ok: true, ms, bytes: 262144, speed };
      } catch (e) {
        return { id, name: LINES[id].name, ok: false, ms: Date.now() - t0, error: String(e.message || e) };
      }
    }));
    const usable = results.filter((r) => r.ok).sort((a, b) => a.ms - b.ms);
    return { results, best: usable[0]?.id || null };
  }

  throw new Error('未知接口：' + p);
}


function activePlatform() {
  return state.platform === '自动识别' ? detectPlatform() : state.platform;
}

function dlUrl(url) {
  if (!url) return '#';
  const line = state.line === 'auto' ? 'direct' : state.line;
  return (LINES[line]?.prefix || '') + url;
}

function lineName() {
  return state.line === 'auto' ? '自动' : (LINES[state.line]?.name || '自动');
}

// 按平台自动挑选最适合的安装包
function pickBestAsset(app) {
  const assets = app?.release?.assets || [];
  if (!assets.length) return null;
  const plat = activePlatform();
  const bad = /(install\.(sh|ps1)|\.sig$|\.sha256|\.zsync|\.txt$|\.md$|sbom|checksum|debug|source|README)/i;
  const good = assets.filter((a) => !bad.test(a.name));
  const pool = good.length ? good : assets;
  const score = (name) => {
    const n = name.toLowerCase();
    let s = 0;
    if (plat === 'Linux') {
      if (n.endsWith('.appimage')) s = 100;
      else if (n.endsWith('.deb')) s = 90;
      else if (/\.rpm$/.test(n)) s = 80;
      else if (/(tar\.gz|tar\.zst|tgz|zip)/.test(n)) s = 60;
      if (/amd64|x86_64|x64/.test(n) && !/arm|aarch64/.test(n)) s += 10;
      if (/arm|aarch64/.test(n)) s -= 20;
    } else if (plat === 'Windows') {
      if (n.endsWith('.exe')) s = 100;
      else if (n.endsWith('.msi')) s = 90;
      else if (n.endsWith('.zip')) s = 70;
      if (/x64|amd64|64-bit/.test(n)) s += 10;
    } else if (plat === 'macOS') {
      if (n.endsWith('.dmg')) s = 100;
      else if (n.endsWith('.pkg')) s = 90;
      else if (n.endsWith('.zip')) s = 70;
      if (/aarch64|arm64|apple/.test(n)) s += 5;
    } else if (plat === 'Android') {
      if (n.endsWith('.apk')) s = 100;
      else if (n.endsWith('.aab')) s = 60;
    }
    return s;
  };
  const sorted = [...pool].sort((a, b) => score(b.name) - score(a.name));
  return score(sorted[0].name) > 0 ? sorted[0] : null;
}

function renderNav() {
  $('#categoryList').innerHTML = CATS.map((c) =>
    `<button class="cat-item ${state.category === c.id ? 'active' : ''}" data-cat="${c.id}"><span class="dot" style="background:${c.color}"></span>${c.name}</button>`
  ).join('');
  $('#platformList').innerHTML = PLATFORMS.map((p) =>
    `<button class="cat-item ${state.platform === p ? 'active' : ''}" data-plat="${p}">${p}</button>`
  ).join('');
  $('#favCount').textContent = state.favorites.size;
  $('#customCount').textContent = state.custom.length;
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
}

function platTags(list) {
  return (list || []).map((p) => `<span class="plat-tag ${p.toLowerCase()}">${esc(p)}</span>`).join('');
}

function downloadBtnHtml(app, repo) {
  const rel = state.releaseCache.has(repo) ? state.releaseCache.get(repo) : app.release;
  const best = pickBestAsset({ release: rel });
  if (best) {
    return `<a class="card-download" href="${esc(dlUrl(best.url))}" target="_blank" rel="noopener" title="下载 ${esc(best.name)}">⬇ 下载安装包 ${fmtSize(best.size) ? '<small>· ' + fmtSize(best.size) + '</small>' : ''}</a>`;
  }
  if (!state.releaseCache.has(repo) && !state.pendingRelease.has(repo)) {
    return `<button class="card-download disabled" data-get="${esc(repo)}">⏳ 正在获取安装包…</button>`;
  }
  return `<a class="card-download" href="${esc(app.htmlUrl || `https://github.com/${repo}`)}" target="_blank" rel="noopener">↗ 前往项目页下载</a>`;
}

// 简介：中文优先，保留英文原文供切换查看
function descInfo(app, repo) {
  const orig = state.origDescs.get(repo) || (app.descIsChinese ? '' : (app.description || app.desc || ''));
  const zh = state.translations.get(repo) || (app.descIsChinese ? (app.desc || '') : '');
  const showOrig = state.showOriginal.has(repo);
  const hasOrig = !!orig && !!zh && orig !== zh;
  const text = showOrig ? (orig || zh) : (zh || orig || '暂无中文介绍');
  return { orig, zh, showOrig, hasOrig, text };
}
function findApp(repo) {
  return [...state.apps, ...state.searchItems, ...state.custom].find((a) => (a.repo || a.fullName) === repo);
}
function descBlockHtml(app, repo, cls, detail = false) {
  const { text, hasOrig, showOrig } = descInfo(app, repo);
  const btn = hasOrig
    ? `<button class="orig-toggle" data-orig="${esc(repo)}" title="${showOrig ? '切换回中文简介' : '查看英文原文'}">${showOrig ? '看中文' : '查看原文'}</button>`
    : '';
  return `<div class="desc-box"${detail ? ' data-detail-desc' : ''}><p class="${cls}">${esc(text)}</p>${btn}</div>`;
}
function toggleOriginal(repo) {
  if (state.showOriginal.has(repo)) state.showOriginal.delete(repo);
  else state.showOriginal.add(repo);
  updateCard(repo);
  if (state.detailRepo === repo) refreshDetailDesc(repo);
}
function refreshDetailDesc(repo) {
  const app = findApp(repo);
  const box = $('#detailBody .desc-box[data-detail-desc]');
  if (app && box) box.outerHTML = descBlockHtml(app, repo, 'detail-desc', true);
  const readme = $('#readmeBox');
  if (readme) readme.textContent = descInfo(app || { desc: state.origDescs.get(repo) || '' }, repo).text;
}

function cardHtml(app) {
  const repo = app.repo || app.fullName;
  if (state.releaseCache.has(repo)) app.release = state.releaseCache.get(repo);
  const cn = app.cnName || app.name || repo.split('/')[1];
  const en = app.name || repo.split('/')[1];
  const avatar = app.avatar || `https://github.com/${repo.split('/')[0]}.png?size=96`;
  const tag = app.release?.tag || '';
  const recent = isRecent(app.release?.publishedAt);
  const plats = app.platforms || (app.release?.assets || []).flatMap((a) => a.platforms || []);
  const uniquePlats = [...new Set(plats)].slice(0, 4);
  const fav = state.favorites.has(repo);
  const dlBtn = downloadBtnHtml(app, repo);
  return `<div class="app-card ${state.selected === repo ? 'selected' : ''}" data-repo="${esc(repo)}">
    ${recent ? '<span class="badge-new">新版本</span>' : ''}
    <div class="card-top">
      <img class="app-icon" src="${esc(avatar)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
      <div class="card-meta">
        <div class="card-name">${esc(cn)}</div>
        <div class="card-repo">${esc(en)} · ${esc(repo)}</div>
      </div>
    </div>
    ${descBlockHtml(app, repo, 'card-desc')}
    <div class="plat-row">${uniquePlats.length ? platTags(uniquePlats) : '<span class="plat-tag">GitHub</span>'}</div>
    ${dlBtn}
    <div class="card-foot">
      <div class="card-stats">
        <span title="星标">★ ${fmtNum(app.stars)}</span>
        ${fav ? '<span title="已收藏" style="color:#ef4444">♥ 已收藏</span>' : ''}
      </div>
      <div style="display:flex;align-items:center;gap:8px">
        ${tag ? `<span class="card-ver">${esc(tag)}</span>` : ''}
        <button class="read-btn" data-read="${esc(repo)}">查看详情 ›</button>
      </div>
    </div>
  </div>`;
}

function currentList() {
  let list;
  if (state.view === 'search') {
    list = state.searchItems;
  } else {
    list = [...state.apps];
    if (state.view === 'custom') list = [...state.custom];
    if (state.view === 'favorites') list = list.filter((a) => state.favorites.has(a.repo));
    if (state.category !== 'all' && state.view !== 'custom') list = list.filter((a) => a.category === state.category);
  }
  if (state.platform !== '自动识别' && state.platform !== '全部平台') {
    list = list.filter((a) => (a.platforms || []).includes(state.platform) || (a.release?.assets || []).some((x) => (x.platforms || []).includes(state.platform)));
  }
  const s = state.sort;
  if (s === 'stars') list.sort((a, b) => (b.stars || 0) - (a.stars || 0));
  else if (s === 'recent') list.sort((a, b) => new Date(b.release?.publishedAt || 0) - new Date(a.release?.publishedAt || 0));
  else if (s === 'name') list.sort((a, b) => (a.cnName || a.name || '').localeCompare(b.cnName || b.name || ''));
  return list;
}

function renderGrid() {
  const [title, sub] = VIEW_TITLES[state.view] || VIEW_TITLES.discover;
  $('#viewTitle').textContent = state.view === 'search' ? `搜索：${state.query}` : title;
  $('#viewSub').textContent = state.view === 'search' ? `找到 ${state.searchItems.length} 个 GitHub 项目` : sub;
  const list = currentList();
  $('#appGrid').innerHTML = list.map(cardHtml).join('');
  $('#emptyState').hidden = list.length > 0;
  $('#emptyText').textContent = state.view === 'favorites' ? '还没有收藏，点「查看详情」里的「收藏」即可添加' : '没有找到匹配的应用，换个关键词试试';
  document.querySelectorAll('.app-card').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('button, a')) return;
      openDetail(el.dataset.repo);
    });
  });
  document.querySelectorAll('[data-read]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation(); openDetail(b.dataset.read);
  }));
  enrichList(list);
}

// 懒加载队列：逐批补全每个项目的安装包与中文介绍，避免一次性打爆 API
const taskQueue = [];
let workers = 0;
function pump() {
  while (workers < 8 && taskQueue.length) {
    const job = taskQueue.shift();
    workers++;
    Promise.resolve().then(job).catch(() => {}).finally(() => { workers--; pump(); });
  }
}
function enqueue(fn) { taskQueue.push(fn); pump(); }
function updateCard(repo) {
  const app = findApp(repo);
  const el = document.querySelector(`.app-card[data-repo="${CSS.escape(repo)}"]`);
  if (!app || !el) return;
  const btn = el.querySelector('.card-download');
  if (btn) btn.outerHTML = downloadBtnHtml(app, repo);
  const box = el.querySelector('.desc-box');
  if (box) box.outerHTML = descBlockHtml(app, repo, 'card-desc');
}
let transCooldown = 0; // 翻译限流退避截止时间戳
let transRetryTimer = null;
function scheduleTransRetry() {
  if (transRetryTimer) return;
  transRetryTimer = setTimeout(() => {
    transRetryTimer = null;
    for (const app of state.apps) {
      const repo = app.repo || app.fullName;
      const raw = app.description || app.desc || '';
      if (!app.descIsChinese && raw && /[a-zA-Z]{4}/.test(raw)) translateDesc(repo, raw);
    }
  }, 10 * 60e3);
}
function translateDesc(repo, text) {
  if (!text || state.translations.has(repo) || state.pendingTrans.has(repo)) return;
  state.origDescs.set(repo, text);
  if (Date.now() < transCooldown) { scheduleTransRetry(); return; }
  state.pendingTrans.add(repo);
  enqueue(async () => {
    try {
      const r = await api('/api/translate?q=' + encodeURIComponent(text.slice(0, 220)));
      if (/MYMEMORY WARNING|INVALID/.test(r?.text || '')) throw new Error('quota');
      if (r?.text) {
        state.translations.set(repo, r.text);
        saveTranslations();
      }
    } catch (e) {
      // 触发免费额度上限时退避 10 分钟再整批重试，避免刷屏失败、也不阻塞安装包拉取
      if (/quota|429|502|Too Many/.test(String(e?.message || e))) {
        transCooldown = Date.now() + 10 * 60e3;
        scheduleTransRetry();
      }
    }
    state.pendingTrans.delete(repo);
    updateCard(repo);
    if (state.detailRepo === repo) refreshDetailDesc(repo);
  });
}
function enrichRepo(repo) {
  if (!repo) return;
  const app = findApp(repo);
  if (!app) return;
  if (!state.releaseCache.has(repo) && !state.pendingRelease.has(repo)) {
    state.pendingRelease.add(repo);
    enqueue(async () => {
      const rel = await api('/api/release?repo=' + encodeURIComponent(repo)).catch(() => null);
      state.releaseCache.set(repo, rel);
      state.pendingRelease.delete(repo);
      updateCard(repo);
    });
  }
  const rawDesc = app.desc || app.description || '';
  if (!app.descIsChinese && rawDesc && /[a-zA-Z]{4}/.test(rawDesc)) {
    translateDesc(repo, rawDesc);
  }
}

// 按滚动位置懒加载：进入视口附近才补全安装包与中文翻译，全部项目都能翻到且不卡
const cardObserver = ('IntersectionObserver' in window) ? new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    cardObserver.unobserve(e.target);
    enrichRepo(e.target.dataset.repo);
  }
}, { rootMargin: '600px 0px' }) : null;

function enrichList(list) {
  // 简介翻译覆盖全部项目（后台队列 + 本地缓存）；安装包仍按视口懒加载
  for (const app of list) {
    const repo = app.repo || app.fullName;
    const raw = app.description || app.desc || '';
    if (!app.descIsChinese && raw && /[a-zA-Z]{4}/.test(raw)) translateDesc(repo, raw);
  }
  if (!cardObserver) { for (const app of list) enrichRepo(app.repo || app.fullName); return; }
  document.querySelectorAll('.app-card[data-repo]').forEach((el) => cardObserver.observe(el));
}

function assetHtml(a) {
  const match = activePlatform() && (a.platforms || []).includes(activePlatform());
  return `<div class="asset ${match ? 'match' : ''}">
    <div class="asset-info">
      <div class="asset-name" title="${esc(a.name)}">${esc(a.name)}</div>
      <div class="asset-sub">${fmtSize(a.size)} · ${fmtNum(a.downloads)} 次下载 ${(a.platforms || []).length ? '· 适用 ' + a.platforms.join(' / ') : ''}</div>
    </div>
    <a class="asset-dl" href="${esc(dlUrl(a.url))}" target="_blank" rel="noopener">下载</a>
  </div>`;
}

async function openDetail(repo) {
  state.selected = repo;
  state.detailRepo = repo;
  renderGrid();
  $('#detailEmpty').hidden = true;
  $('#detailBody').hidden = false;
  $('#detailBody').innerHTML = '<div style="padding:26px;color:var(--muted)">正在加载中文详情与安装包…</div>';
  const local = [...state.apps, ...state.custom, ...state.searchItems].find((a) => (a.repo || a.fullName) === repo);
  try {
    const [info, rel] = await Promise.all([
      api('/api/repo?repo=' + encodeURIComponent(repo)),
      api('/api/release?repo=' + encodeURIComponent(repo)).catch(() => null),
    ]);
    const avatar = info.avatar || local?.avatar || `https://github.com/${repo.split('/')[0]}.png?size=128`;
    const fav = state.favorites.has(repo);
    const cnName = local?.cnName || info.name;
    if (info.description) state.origDescs.set(repo, info.description);
    const detailApp = { desc: local?.desc || info.description || '', descIsChinese: !!local?.descIsChinese, description: info.description || '' };
    state.releaseCache.set(repo, rel);
    const assets = rel?.assets || [];
    const best = pickBestAsset({ release: rel });
    const sorted = [...assets].sort((a, b) =>
      Number(activePlatform() && (b.platforms || []).includes(activePlatform())) - Number(activePlatform() && (a.platforms || []).includes(activePlatform())));
    $('#detailBody').innerHTML = `
      <div class="detail-hero">
        <div class="detail-hero-top">
          <img class="app-icon" src="${esc(avatar)}" alt="" onerror="this.style.visibility='hidden'" />
          <div>
            <div class="detail-name">${esc(cnName)}</div>
            <div class="detail-repo">${esc(info.name)} · ${esc(info.fullName)}</div>
          </div>
        </div>
        ${descBlockHtml(detailApp, repo, 'detail-desc', true)}
        <div class="detail-stats">
          <span class="stat-chip">★ <b>${fmtNum(info.stars)}</b> 星标</span>
          <span class="stat-chip">⑂ <b>${fmtNum(info.forks)}</b> 复刻</span>
          ${info.language ? `<span class="stat-chip">${esc(info.language)}</span>` : ''}
          ${info.license ? `<span class="stat-chip">${esc(info.license)}</span>` : ''}
        </div>
        ${(info.topics || []).length ? `<div class="topic-row" style="margin-top:10px">${info.topics.slice(0, 6).map((t) => `<span class="topic">${esc(t)}</span>`).join('')}</div>` : ''}
        <div class="detail-actions">
          <button class="btn" id="favBtn">${fav ? '♥ 已收藏' : '♡ 收藏'}</button>
          <a class="btn" href="${esc(info.htmlUrl)}" target="_blank" rel="noopener">项目主页 ↗</a>
        </div>
      </div>
      <div class="detail-sec">
        <div class="sec-title">安装包下载 <small>当前线路：${esc(lineName())}</small></div>
        ${best ? `<div class="detail-download-hero">
          <a class="big-dl" href="${esc(dlUrl(best.url))}" target="_blank" rel="noopener">⬇ 下载 ${esc(activePlatform())} 安装包</a>
          <div class="dl-note">推荐文件：${esc(best.name)}${fmtSize(best.size) ? ' · ' + fmtSize(best.size) : ''}<br/>下载慢？点右上角「⚡ 网络加速」切换更快线路</div>
        </div>` : ''}
        ${rel ? `<div class="release-line">最新版本 <b>${esc(rel.tag)}</b> · 发布于 ${esc((rel.publishedAt || '').slice(0, 10))}</div>
          <div class="asset-list">${sorted.length ? sorted.map(assetHtml).join('') : '<div style="color:var(--muted);font-size:12px">该项目暂无可下载的安装包</div>'}</div>` : '<div style="color:var(--muted);font-size:12px">暂无正式发布版本，可前往项目主页查看源码</div>'}
      </div>
      <div class="detail-sec">
        <div class="sec-title">项目介绍 <small>中文优先，可点「查看原文」读英文</small></div>
        <div class="readme-box" id="readmeBox">${esc(descInfo(detailApp, repo).text)}</div>
      </div>`;
    $('#favBtn').onclick = () => {
      if (state.favorites.has(repo)) state.favorites.delete(repo);
      else state.favorites.add(repo);
      localStorage.setItem('oh_fav', JSON.stringify([...state.favorites]));
      toast(state.favorites.has(repo) ? '已加入收藏' : '已取消收藏');
      renderNav(); renderGrid(); openDetail(repo);
    };
    if (!local?.descIsChinese && info.description) {
      translateDesc(repo, info.description);
    }
  } catch (e) {
    $('#detailBody').innerHTML = `<div style="padding:24px;color:var(--red)">加载失败：${esc(e.message)}</div>`;
  }
}

function renderSkeleton() {
  $('#appGrid').innerHTML = Array.from({ length: 8 }, () => '<div class="skeleton"></div>').join('');
}

async function loadLive(force = false) {
  setNet(false, '同步中');
  try {
    const d = await api('/api/live' + (force ? '?force=1' : ''));
    state.apps = d.apps;
    state.updatedAt = d.updatedAt;
    setNet(true, '实时同步');
    const t = new Date(d.updatedAt);
    $('#guideText').innerHTML = `💡 已实时收录 <b>${d.highStars}</b> 个 5 万星标以上项目（其中 10 万+ 有 ${d.stars100k || 0} 个），共 <b>${d.total}</b> 个应用 · 简介全部中文，点「查看原文」可读英文 · 更新于 ${t.toLocaleTimeString('zh-CN', { hour12: false })} · 下载慢点右上角「⚡ 网络加速」`;
    renderGrid();
    if (force) toast('已同步 GitHub 最新数据');
  } catch (e) {
    setNet(false, '离线');
    toast('数据同步失败：' + e.message);
    renderGrid();
  }
}

async function doSearch(q) {
  state.query = q; state.view = 'search'; state.searchItems = []; state.selected = null;
  renderNav(); renderGrid();
  if (!q) { state.view = 'discover'; renderNav(); renderGrid(); return; }
  renderSkeleton();
  try {
    const d = await api('/api/search?q=' + encodeURIComponent(q));
    state.searchItems = d.items || [];
    renderGrid();
  } catch (e) {
    $('#appGrid').innerHTML = '';
    $('#emptyState').hidden = false;
    $('#emptyText').textContent = '搜索失败：' + e.message;
  }
}

function switchView(view) {
  state.view = view; state.query = ''; $('#searchInput').value = ''; $('#searchClear').classList.remove('show');
  renderNav(); renderGrid();
}

function renderSpeed() {
  const box = $('#speedLines');
  if (!state.speedResults.length) { box.textContent = '点击下方「开始测速」检测各线路速度…'; return; }
  const bestId = state.speedResults.filter((r) => r.ok).sort((a, b) => a.ms - b.ms)[0]?.id;
  box.innerHTML = state.speedResults.map((r) => {
    const active = state.line === r.id || (state.line === 'auto' && r.id === bestId);
    return `<div class="speed-line ${active ? 'active' : ''}" data-line="${r.id}" title="点击使用此线路">
      <b>${esc(r.name)}</b>
      ${r.ok ? `<span>${r.ms} ms · ${Math.round(r.speed / 1024)} KB/s</span>${r.id === bestId ? '<span class="tag">最快</span>' : ''}` : '<span class="bad">不可用</span>'}
      ${active ? '<span class="tag">使用中</span>' : ''}
    </div>`;
  }).join('');
  box.querySelectorAll('[data-line]').forEach((el) => el.onclick = () => {
    state.line = el.dataset.line;
    localStorage.setItem('oh_line', state.line);
    $('#speedBtn').textContent = '⚡ ' + (LINES[state.line]?.name || '自动');
    toast('已切换到：' + LINES[state.line]?.name);
    renderSpeed(); renderGrid(); if (state.detailRepo) openDetail(state.detailRepo);
  });
}

async function runSpeedTest(silent) {
  if (!silent) $('#speedLines').textContent = '正在测速，请稍候…';
  try {
    const d = await api('/api/speedtest');
    state.speedResults = d.results;
    if (state.line === 'auto' && d.best) {
      state.line = d.best;
      $('#speedBtn').textContent = '⚡ ' + LINES[d.best].name;
      $('#speedBtn').classList.add('best');
    }
    renderSpeed();
    renderGrid();
    if (state.detailRepo) openDetail(state.detailRepo);
    if (!silent) toast('测速完成，已为你选用最快线路');
  } catch (e) {
    if (!silent) $('#speedLines').textContent = '测速失败：' + e.message;
  }
}

function openModal() { $('#modal').hidden = false; $('#repoInput').value = ''; $('#modalError').textContent = ''; $('#repoInput').focus(); }
function closeModal() { $('#modal').hidden = true; }

async function preloadTranslations() {
  try {
    const r = await fetch('translations.json');
    if (!r.ok) return;
    const d = await r.json();
    for (const [k, v] of Object.entries(d)) if (!state.translations.has(k)) state.translations.set(k, v);
    saveTranslations();
  } catch {}
}
function init() {
  // 全局委托：卡片与详情里的「查看原文 / 看中文」按钮
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-orig]');
    if (b) { e.stopPropagation(); toggleOriginal(b.dataset.orig); }
  });
  renderNav();
  renderSkeleton();
  if (state.line !== 'auto' && LINES[state.line]) {
    $('#speedBtn').textContent = '⚡ ' + LINES[state.line].name;
    $('#speedBtn').classList.add('best');
  }
  preloadTranslations().then(() => loadLive());
  setTimeout(() => runSpeedTest(true), 1500);
  setInterval(() => loadLive(true), 3 * 60e3); // 每 3 分钟自动同步最新星标与项目

  $('#categoryList').onclick = (e) => { const b = e.target.closest('[data-cat]'); if (b) { state.category = b.dataset.cat; renderNav(); renderGrid(); } };
  $('#platformList').onclick = (e) => { const b = e.target.closest('[data-plat]'); if (b) { state.platform = b.dataset.plat; renderNav(); renderGrid(); if (state.detailRepo) openDetail(state.detailRepo); } };
  document.querySelectorAll('.nav-item').forEach((b) => b.onclick = () => switchView(b.dataset.view));
  $('#brandHome').onclick = () => switchView('discover');
  $('#sortSelect').onchange = (e) => { state.sort = e.target.value; renderGrid(); };
  $('#refreshBtn').onclick = () => { toast('正在同步最新数据…'); loadLive(true); };
  $('#liveSyncBtn').onclick = () => loadLive(true);

  $('#speedBtn').onclick = () => { $('#speedPanel').hidden = !$('#speedPanel').hidden; };
  $('#speedClose').onclick = () => { $('#speedPanel').hidden = true; };
  $('#speedTestBtn').onclick = () => runSpeedTest(false);

  let timer;
  $('#searchInput').addEventListener('input', (e) => {
    const v = e.target.value;
    $('#searchClear').classList.toggle('show', !!v);
    clearTimeout(timer);
    timer = setTimeout(() => { if (v.trim()) doSearch(v.trim()); else switchView('discover'); }, 450);
  });
  $('#searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(e.target.value.trim()); });
  $('#searchClear').onclick = () => { $('#searchInput').value = ''; $('#searchClear').classList.remove('show'); switchView('discover'); };

  $('#addRepoBtn').onclick = openModal;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });
  $('#modalClose').onclick = closeModal;
  $('#modalCancel').onclick = closeModal;
  $('#modal').onclick = (e) => { if (e.target === $('#modal')) closeModal(); };
  $('#modalAdd').onclick = async () => {
    const repo = $('#repoInput').value.trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) { $('#modalError').textContent = '请输入 owner/repo 格式，例如 ollama/ollama'; return; }
    if (state.custom.some((c) => c.repo === repo)) { $('#modalError').textContent = '该仓库已在列表中'; return; }
    try {
      const info = await api('/api/repo?repo=' + encodeURIComponent(repo));
      const rel = await api('/api/release?repo=' + encodeURIComponent(repo)).catch(() => null);
      const desc = info.description || '';
      state.custom.push({ repo, name: info.name, cnName: info.name, desc, stars: info.stars, avatar: info.avatar, release: rel });
      if (desc) translateDesc(repo, desc);
      localStorage.setItem('oh_custom', JSON.stringify(state.custom));
      closeModal(); switchView('custom'); toast('已添加 ' + repo);
    } catch (e) { $('#modalError').textContent = '仓库不存在或无法访问：' + e.message; }
  };
}
init();
