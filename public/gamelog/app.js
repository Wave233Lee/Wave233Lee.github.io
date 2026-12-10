/* =========================================================
 * 游戏历程簿 GameLog — 应用逻辑
 * 纯静态前端：数据保存在浏览器 localStorage，可导出/导入 JSON。
 * ========================================================= */
(function () {
  'use strict';

  /* ---------------------------------------------------------
   * 常量
   * ------------------------------------------------------- */
  var STORAGE_KEY = 'gamelog.v1';
  var CDN = 'https://cdn.steamstatic.com/steam/apps/';
  /* 多个图片 CDN 依次回退：Steam 的边缘节点在部分地区会抽风，单一 host 不可靠 */
  var CDN_HOSTS = ['cdn.steamstatic.com', 'cdn.cloudflare.steamstatic.com', 'cdn.akamai.steamstatic.com'];
  var IMG_LOAD_TIMEOUT = 7000;

  var STATUS = {
    backlog: { label: '想玩', color: '#8b97ad' },
    playing: { label: '在玩', color: '#66c0f4' },
    paused:  { label: '搁置', color: '#f7b955' },
    done:    { label: '已通关', color: '#6ee7a8' },
    dropped: { label: '弃坑', color: '#f78166' }
  };
  var STATUS_ORDER = ['playing', 'backlog', 'paused', 'done', 'dropped'];
  var STATUS_KEYS = Object.keys(STATUS);

  /* ---------------------------------------------------------
   * 小工具
   * ------------------------------------------------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function uid(prefix) {
    return (prefix || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function hashCode(str) {
    var h = 0, i;
    str = String(str || '');
    for (i = 0; i < str.length; i++) { h = ((h << 5) - h) + str.charCodeAt(i); h |= 0; }
    return Math.abs(h);
  }
  function fmtHours(minutes) {
    var m = Number(minutes) || 0;
    if (m < 60) return { v: m, unit: '分钟' };
    var h = m / 60;
    if (h < 10) return { v: h.toFixed(1), unit: '小时' };
    return { v: Math.round(h).toLocaleString('zh-CN'), unit: '小时' };
  }
  function fmtPlaytime(minutes) {
    var m = Number(minutes) || 0;
    if (!m) return '未游玩';
    if (m < 60) return m + ' 分钟';
    var h = m / 60;
    return (h < 10 ? h.toFixed(1) : Math.round(h).toLocaleString('zh-CN')) + ' 小时';
  }
  function fmtDate(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function relTime(ts) {
    if (!ts) return '从未游玩';
    var diff = Date.now() - ts;
    var day = 86400000;
    if (diff < 0) return fmtDate(ts);
    if (diff < 3600000) return Math.max(1, Math.floor(diff / 60000)) + ' 分钟前';
    if (diff < day) return Math.floor(diff / 3600000) + ' 小时前';
    if (diff < 30 * day) return Math.floor(diff / day) + ' 天前';
    return fmtDate(ts);
  }
  function todayStr() {
    var d = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function starsHtml(rating) {
    var r = Math.max(0, Math.min(5, Math.round(rating || 0)));
    var out = '<span class="stars">';
    for (var i = 1; i <= 5; i++) out += i <= r ? '★' : '<span class="off">★</span>';
    return out + '</span>';
  }
  function placeholder(name) {
    var clean = String(name || '?').replace(/[&<>"']/g, '').trim();
    var hue = hashCode(clean) % 360;
    var initials = (clean.slice(0, 2) || '?').toUpperCase();
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="hsl(' + hue + ' 42% 30%)"/>' +
      '<stop offset="1" stop-color="hsl(' + ((hue + 55) % 360) + ' 48% 15%)"/>' +
      '</linearGradient></defs>' +
      '<rect width="300" height="400" fill="url(#g)"/>' +
      '<text x="50%" y="53%" text-anchor="middle" font-family="sans-serif" font-size="92" fill="rgba(255,255,255,.85)">' +
      esc(initials) + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  /* 候选封面地址：多 CDN × 竖版图/胶囊图，最后回落到占位图 */
  function coverCandidates(g) {
    var cands = [];
    if (g.appid) {
      CDN_HOSTS.forEach(function (h) {
        cands.push('https://' + h + '/steam/apps/' + g.appid + '/library_600x900.jpg');
      });
      cands.push('https://cdn.steamstatic.com/steam/apps/' + g.appid + '/capsule_sm_120.jpg');
      cands.push('https://cdn.cloudflare.steamstatic.com/steam/apps/' + g.appid + '/capsule_sm_120.jpg');
    } else if (g.cover) {
      cands.push(g.cover);
    }
    return cands;
  }
  function phStyle(name) {
    return 'background-image:url("' + placeholder(name) + '")';
  }
  function toast(msg, kind) {
    var wrap = $('#toastWrap');
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(function () {
      el.style.transition = 'opacity .25s, transform .25s';
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      setTimeout(function () { el.remove(); }, 260);
    }, kind === 'err' ? 5200 : 3200);
  }

  /* ---------------------------------------------------------
   * 状态与存储
   * ------------------------------------------------------- */
  var state = loadState();

  function defaultState() {
    return {
      version: 1,
      settings: { steamId: '', apiKey: '', theme: 'dark' },
      games: [],
      logs: [],
      meta: { lastImport: null }
    };
  }
  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      var data = JSON.parse(raw);
      var base = defaultState();
      base.settings = Object.assign(base.settings, data.settings || {});
      base.games = Array.isArray(data.games) ? data.games : [];
      base.logs = Array.isArray(data.logs) ? data.logs : [];
      base.meta = Object.assign(base.meta, data.meta || {});
      return base;
    } catch (e) {
      console.warn('[GameLog] 读取本地数据失败，已重置：', e);
      return defaultState();
    }
  }
  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      toast('本地存储写入失败，可能已满。请导出备份后清理数据。', 'err');
    }
  }
  function gameById(id) {
    for (var i = 0; i < state.games.length; i++) if (state.games[i].id === id) return state.games[i];
    return null;
  }
  function gameByAppid(appid) {
    for (var i = 0; i < state.games.length; i++) if (state.games[i].appid === appid) return state.games[i];
    return null;
  }

  /* ---------------------------------------------------------
   * 视图切换
   * ------------------------------------------------------- */
  var views = ['library', 'timeline', 'stats', 'steam'];
  function switchView(name) {
    if (views.indexOf(name) < 0) name = 'library';
    views.forEach(function (v) {
      var sec = $('#view-' + v);
      var tab = $('.tab[data-view="' + v + '"]');
      if (sec) sec.classList.toggle('is-active', v === name);
      if (tab) {
        tab.classList.toggle('is-active', v === name);
        tab.setAttribute('aria-selected', v === name ? 'true' : 'false');
      }
    });
    if (name === 'stats') renderStatsView();
    if (name === 'timeline') renderTimeline();
    if (name === 'steam') renderSteamPanel();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------------------------------------------------------
   * 顶部统计
   * ------------------------------------------------------- */
  function computeStats() {
    var s = { total: state.games.length, done: 0, playing: 0, backlog: 0, paused: 0, dropped: 0,
      minutes: 0, ratingSum: 0, rated: 0, byStatus: {} };
    STATUS_KEYS.forEach(function (k) { s.byStatus[k] = 0; });
    state.games.forEach(function (g) {
      var st = STATUS[g.status] ? g.status : 'backlog';
      s.byStatus[st]++;
      s[st]++;
      s.minutes += Number(g.playtime) || 0;
      if (g.rating) { s.ratingSum += g.rating; s.rated++; }
    });
    s.avgRating = s.rated ? (s.ratingSum / s.rated) : 0;
    return s;
  }
  function statHtml(items) {
    return items.map(function (it) {
      return '<div class="stat"><span class="k">' + esc(it.k) + '</span>' +
        '<div class="v">' + it.v + (it.unit ? '<small>' + esc(it.unit) + '</small>' : '') + '</div>' +
        (it.sub ? '<div class="sub">' + esc(it.sub) + '</div>' : '') + '</div>';
    }).join('');
  }

  function renderTopStats() {
    var s = computeStats();
    var hrs = s.minutes / 60;
    $('#statStrip').innerHTML = statHtml([
      { k: '登记游戏', v: s.total, unit: '款', sub: '含 Steam 导入与手动添加' },
      { k: '正在玩', v: s.playing, unit: '款', sub: '标记为「在玩」' },
      { k: '已通关', v: s.done, unit: '款', sub: s.total ? Math.round(s.done / s.total * 100) + '% 完成率' : '—' },
      { k: '累计游玩', v: hrs >= 100 ? Math.round(hrs).toLocaleString('zh-CN') : hrs.toFixed(1), unit: '小时', sub: '来自 Steam 时长' },
      { k: '平均评分', v: s.avgRating ? s.avgRating.toFixed(1) : '—', unit: s.avgRating ? '/5' : '', sub: s.rated + ' 款已评分' }
    ]);
  }

  function renderHero() {
    var s = computeStats();
    var title = $('#heroTitle'), sub = $('#heroSub');
    if (!state.games.length) {
      title.textContent = '开始记录你的游戏历程';
      sub.textContent = '接入 Steam 库，或手动添加你正在玩的单机游戏，登记进度、评分与备忘。';
      $('#heroFocus').hidden = true;
      return;
    }
    title.textContent = '已登记 ' + s.total + ' 款游戏，通关 ' + s.done + ' 款';
    sub.textContent = '共 ' + (s.minutes / 60).toFixed(1) + ' 小时游玩时长，' + s.playing + ' 款进行中，' + s.backlog + ' 款待解锁。';

    var focus = state.games.filter(function (g) { return g.status === 'playing'; })
      .sort(function (a, b) { return (b.lastPlayed || 0) - (a.lastPlayed || 0); })[0]
      || state.games.slice().sort(function (a, b) { return (b.lastPlayed || 0) - (a.lastPlayed || 0); })[0];
    var box = $('#heroFocus');
    if (!focus) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = '<div class="focus-card">' +
      '<div class="focus-cover"><span class="ph" style="' + phStyle(focus.name) + '"></span>' +
      '<img data-cands="' + esc(JSON.stringify(coverCandidates(focus))) + '" data-ph="' + esc(placeholder(focus.name)) + '" alt="" /></div>' +
      '<div class="focus-body">' +
      '<span class="focus-label">' + esc(STATUS[focus.status] ? STATUS[focus.status].label : '最近游玩') + '</span>' +
      '<h4>' + esc(focus.name) + '</h4>' +
      '<div class="bar-row"><div class="bar st-' + esc(focus.status || 'backlog') + '"><i style="width:' + (Number(focus.progress) || 0) + '%"></i></div><span>' + (Number(focus.progress) || 0) + '%</span></div>' +
      '<div class="card-meta" style="margin-top:6px"><span>' + esc(fmtPlaytime(focus.playtime)) + '</span><span>' + esc(relTime(focus.lastPlayed)) + '</span></div>' +
      '</div></div>';
    bindImageFallbacks(box);
  }

  /* ---------------------------------------------------------
   * 游戏库
   * ------------------------------------------------------- */
  var filters = { q: '', status: 'all', sort: 'recent', layout: 'grid' };
  var visibleLimit = 60;

  function filteredGames() {
    var q = filters.q.trim().toLowerCase();
    var list = state.games.filter(function (g) {
      if (filters.status !== 'all' && (g.status || 'backlog') !== filters.status) return false;
      if (!q) return true;
      var hay = [g.name, g.note, (g.tags || []).join(' '), (g.genres || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
    var by = {
      recent: function (a, b) { return (b.lastPlayed || 0) - (a.lastPlayed || 0) || (b.createdAt || 0) - (a.createdAt || 0); },
      playtime: function (a, b) { return (b.playtime || 0) - (a.playtime || 0); },
      added: function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); },
      name: function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'); },
      progress: function (a, b) { return (b.progress || 0) - (a.progress || 0); },
      rating: function (a, b) { return (b.rating || 0) - (a.rating || 0); }
    };
    return list.sort(by[filters.sort] || by.recent);
  }

  function renderChips() {
    var counts = computeStats().byStatus;
    var html = '<button class="chip' + (filters.status === 'all' ? ' is-active' : '') + '" data-status="all">全部 <span class="n">' + state.games.length + '</span></button>';
    STATUS_ORDER.forEach(function (k) {
      if (!counts[k] && filters.status !== k && k !== 'playing') return;
      html += '<button class="chip' + (filters.status === k ? ' is-active' : '') + '" data-status="' + k + '">' +
        '<span class="dot" style="color:' + STATUS[k].color + ';background:' + STATUS[k].color + '"></span>' +
        STATUS[k].label + ' <span class="n">' + counts[k] + '</span></button>';
    });
    $('#statusChips').innerHTML = html;
  }

  function cardHtml(g) {
    var status = STATUS[g.status] ? g.status : 'backlog';
    var cands = coverCandidates(g);
    var tags = (g.tags || []).slice(0, 3).map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('');
    return '<article class="card" data-game="' + esc(g.id) + '" tabindex="0" role="button" aria-label="' + esc(g.name) + '">' +
      '<div class="card-cover">' +
      '<span class="ph" style="' + phStyle(g.name) + '"></span>' +
      '<img loading="lazy" data-cands="' + esc(JSON.stringify(cands)) + '" data-ph="' + esc(placeholder(g.name)) + '" alt="' + esc(g.name) + '" />' +
      '<span class="badge st-' + status + '">' + STATUS[status].label + '</span>' +
      '<span class="cover-play">' + esc(fmtPlaytime(g.playtime)) + '</span>' +
      '<span class="cover-progress"><i style="width:' + (Number(g.progress) || 0) + '%"></i></span>' +
      '</div>' +
      '<div class="card-body">' +
      '<h3 class="card-title">' + esc(g.name) + '</h3>' +
      '<div class="card-meta"><span>🎮 ' + esc(fmtPlaytime(g.playtime)) + '</span><span>🕒 ' + esc(relTime(g.lastPlayed)) + '</span></div>' +
      (g.note ? '<p class="card-note">' + esc(g.note) + '</p>' : '') +
      '<div class="bar-row"><div class="bar st-' + status + '"><i style="width:' + (Number(g.progress) || 0) + '%"></i></div><span>' + (Number(g.progress) || 0) + '%</span></div>' +
      '<div class="card-foot" style="display:flex;align-items:center;gap:8px;justify-content:space-between">' +
      starsHtml(g.rating) + '<div class="tags">' + tags + '</div>' +
      '</div>' +
      '</div></article>';
  }

  function renderLibrary() {
    var grid = $('#gameGrid');
    var list = filteredGames();
    var slice = list.slice(0, visibleLimit);

    grid.className = 'game-grid' + (filters.layout === 'list' ? ' list-layout' : '');
    grid.innerHTML = slice.map(cardHtml).join('');
    bindImageFallbacks(grid);

    $('#emptyState').hidden = state.games.length !== 0 || !!filters.q || filters.status !== 'all';
    $('#moreWrap').hidden = list.length <= visibleLimit;
    if (list.length > visibleLimit) $('#btnMore').textContent = '加载更多（剩余 ' + (list.length - visibleLimit) + ' 款）';

    var bar = $('#resultBar');
    if (state.games.length) {
      bar.hidden = false;
      bar.textContent = '显示 ' + slice.length + ' / ' + list.length + ' 款（全部 ' + state.games.length + ' 款）';
    } else { bar.hidden = true; }
    renderChips();
  }

  function bindImageFallbacks(root) {
    $$('img[data-cands]', root || document).forEach(function (img) {
      if (img.dataset.bound) return;
      img.dataset.bound = '1';
      var cands = [];
      try { cands = JSON.parse(img.getAttribute('data-cands') || '[]'); } catch (e) { cands = []; }
      var ph = img.getAttribute('data-ph') || '';
      var idx = -1, timer = null;
      function next() {
        idx++;
        if (idx >= cands.length) {
          if (ph && img.src !== ph) img.src = ph;
          img.classList.add('loaded');
          return;
        }
        img.src = cands[idx];
        clearTimeout(timer);
        timer = setTimeout(next, IMG_LOAD_TIMEOUT);
      }
      img.addEventListener('error', function () { clearTimeout(timer); next(); });
      img.addEventListener('load', function () { clearTimeout(timer); img.classList.add('loaded'); });
      if (cands.length) next();
      else if (ph) { img.src = ph; img.classList.add('loaded'); }
    });
  }

  /* ---------------------------------------------------------
   * 详情抽屉
   * ------------------------------------------------------- */
  var drawerGameId = null;

  function openDrawer(id) {
    var g = gameById(id);
    if (!g) return;
    drawerGameId = id;
    renderDrawer(g);
    $('#drawer').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeDrawer() {
    $('#drawer').hidden = true;
    drawerGameId = null;
    document.body.style.overflow = '';
  }

  function renderDrawer(g) {
    if (!g) return;
    var status = STATUS[g.status] ? g.status : 'backlog';
    var cands = coverCandidates(g);

    var statusBtns = STATUS_ORDER.map(function (k) {
      return '<button class="status-btn' + (k === status ? ' is-on' : '') + '" data-act="status" data-value="' + k + '">' + STATUS[k].label + '</button>';
    }).join('');

    var ratingBtns = '';
    for (var i = 1; i <= 5; i++) {
      ratingBtns += '<button class="' + (i <= (Number(g.rating) || 0) ? 'on' : '') + '" data-act="rating" data-value="' + i + '" aria-label="' + i + ' 星">★</button>';
    }

    var logs = state.logs.filter(function (l) { return l.gameId === g.id; })
      .sort(function (a, b) { return b.ts - a.ts; });

    var meta = [];
    if (g.playtime) meta.push('游玩 ' + fmtPlaytime(g.playtime));
    if (g.lastPlayed) meta.push('最近 ' + fmtDate(g.lastPlayed));
    if (g.platforms) {
      var p = [];
      if (g.platforms.windows) p.push('Windows');
      if (g.platforms.mac) p.push('macOS');
      if (g.platforms.linux) p.push('Linux');
      if (g.platforms.deck) p.push('Steam Deck');
      if (p.length) meta.push(p.join(' / '));
    }
    if (g.releaseYear) meta.push(g.releaseYear + ' 年');
    if (g.ownedAt) meta.push('入库于 ' + fmtDate(g.ownedAt));

    $('#drawerPanel').innerHTML =
      '<button class="dr-close" data-close-drawer aria-label="关闭">✕</button>' +
      '<div class="dr-head">' +
      '<div class="dr-cover"><span class="ph" style="' + phStyle(g.name) + '"></span>' +
      '<img data-cands="' + esc(JSON.stringify(cands)) + '" data-ph="' + esc(placeholder(g.name)) + '" alt="' + esc(g.name) + '" /></div>' +
      '<div><h2>' + esc(g.name) + '</h2>' +
      '<div class="meta">' + meta.map(function (m) { return '<span>' + esc(m) + '</span>'; }).join('') + '</div>' +
      (g.appid ? '<a class="steam-link" target="_blank" rel="noopener" href="https://store.steampowered.com/app/' + g.appid + '/">在 Steam 商店查看 →</a>' : '') +
      '</div></div>' +

      '<div class="dr-section"><h4>状态</h4><div class="status-picker">' + statusBtns + '</div></div>' +

      '<div class="dr-section"><h4>进度</h4><div class="progress-edit">' +
      '<input type="range" min="0" max="100" step="1" value="' + (Number(g.progress) || 0) + '" data-act="progress" />' +
      '<span class="pv" id="pv">' + (Number(g.progress) || 0) + '%</span></div>' +
      '<div style="margin-top:10px">' +
      '<button class="btn btn-ghost" data-act="progress-set" data-value="100" style="font-size:12px;padding:4px 10px">标记通关</button> ' +
      '<button class="btn btn-ghost" data-act="progress-set" data-value="0" style="font-size:12px;padding:4px 10px">清零</button>' +
      '</div></div>' +

      '<div class="dr-section"><h4>评分</h4><div class="rating-picker" data-act="rating-group">' + ratingBtns +
      '<button class="" data-act="rating" data-value="0" aria-label="清除评分" style="font-size:13px;margin-left:8px">清除</button></div></div>' +

      '<div class="dr-section"><h4>标签</h4>' +
      '<div class="tags" style="margin-bottom:8px">' + (g.tags || []).map(function (t) {
        return '<span class="tag">' + esc(t) + ' <button class="linklike" data-act="tag-del" data-value="' + esc(t) + '" style="font-size:11px;color:inherit">✕</button></span>';
      }).join('') + '</div>' +
      '<input type="text" id="tagInput" placeholder="添加标签后回车，例如「动作」「年度神作」" style="width:100%;font:inherit;font-size:13px;color:var(--text);background:var(--bg-2);border:1px solid var(--border);border-radius:10px;padding:8px 11px" />' +
      '</div>' +

      '<div class="dr-section"><h4>游玩时长与备注</h4>' +
      '<div style="display:flex;gap:10px;align-items:center;margin-bottom:10px">' +
      '<label class="field" style="flex:1;margin:0"><span>游玩时长（分钟）</span><input type="number" min="0" id="playtimeInput" value="' + (Number(g.playtime) || 0) + '" /></label>' +
      '<label class="field" style="flex:1;margin:0"><span>最近游玩日期</span><input type="date" id="lastPlayedInput" value="' + (g.lastPlayed ? fmtDate(g.lastPlayed) : '') + '" /></label>' +
      '</div>' +
      '<textarea id="noteInput" rows="5" placeholder="记录你的备忘：攻略、感受、待办、二周目计划…">' + esc(g.note || '') + '</textarea>' +
      '<div style="display:flex;gap:9px;margin-top:10px">' +
      '<button class="btn btn-primary" data-act="save-note">保存备注</button>' +
      '<button class="btn btn-ghost" data-act="save-times">保存时长</button>' +
      '</div></div>' +

      (g.genres && g.genres.length ? '<div class="dr-section"><h4>类型</h4><div class="genres">' +
        g.genres.map(function (x) { return '<span class="genre">' + esc(x) + '</span>'; }).join('') + '</div></div>' : '') +

      '<div class="dr-section"><h4>该游戏的日志（' + logs.length + '）</h4>' +
      (logs.length ? '<ul class="dr-logs">' + logs.map(function (l) {
        return '<li><div class="d">' + esc(fmtDate(l.ts)) + '</div><div class="t">' + esc(l.text) + '</div></li>';
      }).join('') + '</ul>' : '<p class="muted" style="font-size:12.5px;margin:0">还没有记录，可在「时间线」里添加。</p>') +
      '</div>' +

      '<div class="dr-actions">' +
      '<button class="btn btn-danger" data-act="delete">删除该游戏</button>' +
      '</div>';

    bindImageFallbacks($('#drawerPanel'));
  }

  function updateGame(id, patch, silent) {
    var g = gameById(id);
    if (!g) return;
    Object.assign(g, patch);
    g.updatedAt = Date.now();
    saveState();
    if (!silent) {
      renderLibrary();
      renderTopStats();
      renderHero();
      renderDrawer(g);
    }
  }

  /* ---------------------------------------------------------
   * 时间线
   * ------------------------------------------------------- */
  function renderTimeline() {
    var sel = $('#logGame');
    var current = sel.value;
    sel.innerHTML = '<option value="">— 不关联 —</option>' + state.games
      .slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'); })
      .map(function (g) { return '<option value="' + esc(g.id) + '">' + esc(g.name) + '</option>'; }).join('');
    if (current) sel.value = current;

    var logs = state.logs.slice().sort(function (a, b) { return b.ts - a.ts; });
    $('#timelineEmpty').hidden = logs.length > 0;
    $('#timeline').innerHTML = logs.map(function (l) {
      var g = l.gameId ? gameById(l.gameId) : null;
      return '<li class="tl-item"><div class="tl-card">' +
        '<div class="tl-head"><span class="tl-date">' + esc(fmtDate(l.ts)) + '</span>' +
        (g ? '<span class="tl-game" data-game="' + esc(g.id) + '">' + esc(g.name) + '</span>' : '<span class="tl-game" style="color:var(--muted);cursor:default">随手记</span>') +
        '<button class="tl-del" data-del-log="' + esc(l.id) + '" title="删除">删除</button></div>' +
        '<p class="tl-text">' + esc(l.text) + '</p></div></li>';
    }).join('');
  }

  /* ---------------------------------------------------------
   * 统计视图
   * ------------------------------------------------------- */
  function renderStatsView() {
    var s = computeStats();
    $('#statStripStats').innerHTML = statHtml([
      { k: '登记游戏', v: s.total, unit: '款' },
      { k: '已通关', v: s.done, unit: '款', sub: s.total ? Math.round(s.done / s.total * 100) + '% 完成率' : '—' },
      { k: '在玩', v: s.playing, unit: '款' },
      { k: '想玩', v: s.backlog, unit: '款' },
      { k: '累计时长', v: (s.minutes / 60).toFixed(1), unit: '小时' },
      { k: '平均评分', v: s.avgRating ? s.avgRating.toFixed(1) : '—', unit: s.avgRating ? '/5' : '' }
    ]);

    var grid = $('#chartGrid');
    grid.innerHTML =
      donutCard('状态分布', '按登记状态统计', donutSvg(s.byStatus)) +
      topPlaytimeCard() +
      platformCard() +
      monthlyCard();
    bindImageFallbacks(grid);
  }

  function donutSvg(byStatus) {
    var total = STATUS_KEYS.reduce(function (a, k) { return a + (byStatus[k] || 0); }, 0);
    if (!total) return '<p class="muted" style="font-size:13px">暂无数据</p>';
    var R = 68, C = 2 * Math.PI * R, offset = 0;
    var rings = '';
    STATUS_ORDER.forEach(function (k) {
      var v = byStatus[k] || 0;
      if (!v) return;
      var len = (v / total) * C;
      rings += '<circle cx="100" cy="100" r="' + R + '" fill="none" stroke="' + STATUS[k].color + '" stroke-width="26" ' +
        'stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) + '" stroke-dashoffset="' + (-offset).toFixed(2) + '" ' +
        'transform="rotate(-90 100 100)" stroke-linecap="butt" />';
      offset += len;
    });
    var legend = STATUS_ORDER.map(function (k) {
      var v = byStatus[k] || 0;
      if (!v) return '';
      return '<div class="legend-item"><i style="background:' + STATUS[k].color + '"></i>' + STATUS[k].label +
        '<span class="v">' + v + ' 款 · ' + Math.round(v / total * 100) + '%</span></div>';
    }).join('');
    return '<svg viewBox="0 0 200 200" role="img" aria-label="状态分布">' +
      '<circle cx="100" cy="100" r="' + R + '" fill="none" stroke="var(--surface-3)" stroke-width="26" />' + rings +
      '<text x="100" y="96" text-anchor="middle" font-size="30" font-weight="700" fill="var(--text)">' + total + '</text>' +
      '<text x="100" y="118" text-anchor="middle" font-size="12" fill="var(--muted)">款游戏</text>' +
      '</svg><div class="legend">' + legend + '</div>';
  }

  function donutCard(title, cap, svg) {
    return '<div class="chart-card"><h3>' + esc(title) + '</h3><p class="cap">' + esc(cap) + '</p>' + svg + '</div>';
  }

  function topPlaytimeCard() {
    var list = state.games.slice().filter(function (g) { return (g.playtime || 0) > 0; })
      .sort(function (a, b) { return b.playtime - a.playtime; }).slice(0, 10);
    var max = list.length ? list[0].playtime : 1;
    var body = list.length ? '<div class="bar-list">' + list.map(function (g) {
      return '<div class="bar-item"><span class="lbl">' + esc(g.name) + '</span>' +
        '<span class="val">' + esc(fmtPlaytime(g.playtime)) + '</span>' +
        '<span class="track"><i style="width:' + Math.max(3, (g.playtime / max) * 100).toFixed(1) + '%"></i></span></div>';
    }).join('') + '</div>' : '<p class="muted" style="font-size:13px">还没有时长数据。接入 Steam 后自动填充。</p>';
    return '<div class="chart-card"><h3>游玩时长 Top 10</h3><p class="cap">按累计游玩时长排序</p>' + body + '</div>';
  }

  function platformCard() {
    var p = { windows: 0, mac: 0, linux: 0, deck: 0 };
    state.games.forEach(function (g) {
      if (!g.platforms) return;
      if (g.platforms.windows) p.windows++;
      if (g.platforms.mac) p.mac++;
      if (g.platforms.linux) p.linux++;
      if (g.platforms.deck) p.deck++;
    });
    var max = Math.max(p.windows, p.mac, p.linux, p.deck, 1);
    var rows = [['Windows', p.windows], ['macOS', p.mac], ['Linux', p.linux], ['Steam Deck', p.deck]].map(function (r) {
      return '<div class="bar-item"><span class="lbl">' + r[0] + '</span><span class="val">' + r[1] + ' 款</span>' +
        '<span class="track"><i style="width:' + Math.max(2, (r[1] / max) * 100).toFixed(1) + '%"></i></span></div>';
    }).join('');
    return '<div class="chart-card"><h3>平台分布</h3><p class="cap">来自 Steam 游玩时长字段</p><div class="bar-list">' + rows + '</div></div>';
  }

  function monthlyCard() {
    var months = [];
    var now = new Date();
    for (var i = 11; i >= 0; i--) {
      var d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({ key: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), label: (d.getMonth() + 1) + '月', added: 0, done: 0 });
    }
    var idx = {};
    months.forEach(function (m, i) { idx[m.key] = i; });
    state.games.forEach(function (g) {
      var t = g.createdAt || g.ownedAt;
      if (!t) return;
      var d = new Date(t);
      var key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      if (idx[key] != null) months[idx[key]].added++;
    });
    var max = Math.max.apply(null, months.map(function (m) { return m.added; }).concat([1]));
    var W = 620, H = 190, pad = 26;
    var bw = (W - pad * 2) / months.length;
    var bars = months.map(function (m, i) {
      var h = (m.added / max) * (H - 50);
      var x = pad + i * bw + bw * 0.18;
      return '<rect x="' + x.toFixed(1) + '" y="' + (H - 28 - h).toFixed(1) + '" width="' + (bw * 0.64).toFixed(1) + '" height="' + Math.max(2, h).toFixed(1) + '" rx="4" fill="url(#mg)" />' +
        '<text x="' + (x + bw * 0.32).toFixed(1) + '" y="' + (H - 10) + '" text-anchor="middle" font-size="10" fill="var(--muted)">' + m.label + '</text>';
    }).join('');
    return '<div class="chart-card"><h3>最近 12 个月登记</h3><p class="cap">每月新登记的游戏数量</p>' +
      '<svg viewBox="0 0 ' + W + ' ' + H + '"><defs><linearGradient id="mg" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#66c0f4"/><stop offset="1" stop-color="#a78bfa"/></linearGradient></defs>' +
      '<line x1="' + pad + '" y1="' + (H - 28) + '" x2="' + (W - pad) + '" y2="' + (H - 28) + '" stroke="var(--border)" />' +
      bars + '</svg></div>';
  }

  /* ---------------------------------------------------------
   * Steam 接入
   * ------------------------------------------------------- */
  function renderSteamPanel() {
    $('#inSteamId').value = state.settings.steamId || '';
    $('#inApiKey').value = state.settings.apiKey || '';
    $('#inRemember').checked = !!state.settings.apiKey;

    var li = state.meta.lastImport;
    if (!li) { $('#importLogPanel').hidden = true; return; }
    $('#importLogPanel').hidden = false;
    $('#importLog').innerHTML =
      '<div class="bar-list">' +
      '<div class="bar-item"><span class="lbl">来源</span><span class="val">' + esc(li.source || '—') + '</span><span></span></div>' +
      '<div class="bar-item"><span class="lbl">时间</span><span class="val">' + esc(fmtDate(li.at)) + ' ' + esc(new Date(li.at).toTimeString().slice(0, 5)) + '</span><span></span></div>' +
      '<div class="bar-item"><span class="lbl">新增 / 更新</span><span class="val">' + (li.added || 0) + ' / ' + (li.updated || 0) + '</span><span></span></div>' +
      '</div>';
  }

  function setStatus(msg, kind) {
    var el = $('#browserStatus');
    el.className = 'panel-status' + (kind ? ' ' + kind : '');
    el.textContent = msg || '';
  }

  async function probeCors() {
    setStatus('正在检测跨域可用性…');
    try {
      var res = await fetch('https://api.steampowered.com/ISteamNews/GetNewsForApp/v0002/?appid=440&count=1&maxlength=1&format=json');
      setStatus('跨域可用：Steam 接口允许本页面直接读取。', 'ok');
      return true;
    } catch (e) {
      setStatus('跨域被拦截：Steam 接口不向第三方域名开放 CORS，浏览器无法直连。请改用「方式 B：本地脚本拉取」。', 'warn');
      return false;
    }
  }

  async function connectSteam() {
    var steamId = $('#inSteamId').value.trim();
    var key = $('#inApiKey').value.trim();
    if (!steamId) { setStatus('请先填写 SteamID64。', 'err'); return; }
    if (!key) { setStatus('请先填写 Steam Web API Key。', 'err'); return; }
    if (!/^\d{17}$/.test(steamId)) { setStatus('SteamID64 应为 17 位数字。', 'err'); return; }

    var url = 'https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=' + encodeURIComponent(key) +
      '&steamid=' + encodeURIComponent(steamId) +
      '&include_appinfo=true&include_played_free_games=true&format=json';

    setStatus('正在连接 Steam…');
    $('#btnConnectSteam').disabled = true;
    try {
      var res = await fetch(url);
      if (res.status === 403) throw new Error('API Key 无效或未通过 Steam 审核。');
      if (!res.ok) throw new Error('Steam 返回 HTTP ' + res.status + '。');
      var data = await res.json();
      var games = data && data.response && data.response.games;
      if (!games || !games.length) {
        throw new Error('没有返回任何游戏：请确认 Steam 个人资料「游戏详情」设为公开，且该账号确实拥有游戏。');
      }
      var r = importSteamGames(games, 'Steam 直连');
      state.settings.steamId = steamId;
      if ($('#inRemember').checked) state.settings.apiKey = key;
      saveState();
      setStatus('导入完成：新增 ' + r.added + ' 款，更新 ' + r.updated + ' 款。', 'ok');
      toast('Steam 数据导入完成：新增 ' + r.added + ' 款，更新 ' + r.updated + ' 款', 'ok');
      renderLibrary(); renderTopStats(); renderHero(); renderStatsView(); renderSteamPanel();
    } catch (e) {
      var msg = e && e.message ? e.message : String(e);
      if (e instanceof TypeError || /failed to fetch|networkerror/i.test(msg)) {
        setStatus('浏览器被 CORS 拦截（Steam 不对第三方域名开放跨域）。请改用「方式 B：本地脚本拉取」。', 'warn');
        toast('Steam 跨域受限，请用本地脚本方式导入', 'warn');
      } else {
        setStatus(msg, 'err');
        toast('导入失败：' + msg, 'err');
      }
    } finally {
      $('#btnConnectSteam').disabled = false;
    }
  }

  /* Steam 游戏数组 → 本地档案 */
  function importSteamGames(games, source) {
    var added = 0, updated = 0, now = Date.now();
    games.forEach(function (g) {
      var appid = Number(g.appid);
      if (!appid) return;
      var playtime = Number(g.playtime_forever) || 0;
      var lastPlayed = g.rtime_last_played ? Number(g.rtime_last_played) * 1000 : null;
      var platforms = {
        windows: Number(g.playtime_windows_forever) > 0,
        mac: Number(g.playtime_mac_forever) > 0,
        linux: Number(g.playtime_linux_forever) > 0,
        deck: Number(g.playtime_deck_forever) > 0
      };
      var existing = gameByAppid(appid);
      if (existing) {
        existing.name = g.name || existing.name;
        existing.playtime = playtime;
        if (lastPlayed) existing.lastPlayed = lastPlayed;
        existing.platforms = platforms;
        existing.updatedAt = now;
        updated++;
      } else {
        state.games.push({
          id: 's' + appid,
          appid: appid,
          name: g.name || ('App ' + appid),
          cover: CDN + appid + '/library_600x900.jpg',
          status: (Number(g.playtime_2weeks) || 0) > 0 ? 'playing' : 'backlog',
          progress: 0,
          rating: 0,
          playtime: playtime,
          lastPlayed: lastPlayed,
          ownedAt: now,
          platforms: platforms,
          tags: [],
          genres: [],
          note: '',
          createdAt: now,
          updatedAt: now
        });
        added++;
      }
    });
    state.meta.lastImport = { at: now, source: source, added: added, updated: updated };
    saveState();
    return { added: added, updated: updated };
  }

  /* steam-library.json → 本地档案 */
  function importSteamLibrary(json) {
    var games = Array.isArray(json) ? json : (json && json.games);
    if (!Array.isArray(games)) throw new Error('文件格式不对：缺少 games 数组。');
    var now = Date.now(), added = 0, updated = 0;
    games.forEach(function (g) {
      var appid = Number(g.appid || g.steam_appid);
      var name = g.name || g.title || (appid ? 'App ' + appid : '未命名游戏');
      if (!appid && !name) return;
      var playtime = Number(g.playtimeForever != null ? g.playtimeForever : g.playtime_forever) || 0;
      var lp = g.lastPlayed ? new Date(g.lastPlayed).getTime() : (g.rtime_last_played ? Number(g.rtime_last_played) * 1000 : null);
      var platforms = g.platforms || {
        windows: !!g.playtime_windows_forever, mac: !!g.playtime_mac_forever,
        linux: !!g.playtime_linux_forever, deck: !!g.playtime_deck_forever
      };
      var existing = appid ? gameByAppid(appid) : null;
      if (existing) {
        existing.name = name;
        existing.playtime = playtime;
        if (lp) existing.lastPlayed = lp;
        existing.platforms = platforms;
        if (g.genres && g.genres.length) existing.genres = g.genres;
        if (g.releaseYear) existing.releaseYear = g.releaseYear;
        if (g.cover) existing.cover = g.cover;
        existing.updatedAt = now;
        updated++;
      } else {
        state.games.push({
          id: appid ? 's' + appid : uid('m'),
          appid: appid || null,
          name: name,
          cover: g.cover || (appid ? CDN + appid + '/library_600x900.jpg' : ''),
          status: (Number(g.playtime2Weeks != null ? g.playtime2Weeks : g.playtime_2weeks) || 0) > 0 ? 'playing' : 'backlog',
          progress: 0, rating: 0,
          playtime: playtime,
          lastPlayed: lp,
          ownedAt: g.ownedAt ? new Date(g.ownedAt).getTime() : now,
          platforms: platforms,
          tags: [],
          genres: g.genres || [],
          releaseYear: g.releaseYear || null,
          note: g.shortDescription || '',
          createdAt: now, updatedAt: now
        });
        added++;
      }
    });
    state.meta.lastImport = { at: now, source: 'steam-library.json', added: added, updated: updated };
    saveState();
    return { added: added, updated: updated };
  }

  /* ---------------------------------------------------------
   * 导入 / 导出
   * ------------------------------------------------------- */
  function exportData() {
    var payload = {
      app: 'gamelog', version: 1, exportedAt: new Date().toISOString(),
      settings: { steamId: state.settings.steamId },
      games: state.games,
      logs: state.logs
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'gamelog-backup-' + todayStr() + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    toast('已导出备份文件', 'ok');
  }

  function importBackup(json) {
    if (!json || !Array.isArray(json.games)) throw new Error('备份文件缺少 games 数组。');
    var added = 0, updated = 0;
    json.games.forEach(function (g) {
      if (!g || !g.name) return;
      var existing = g.id ? gameById(g.id) : (g.appid ? gameByAppid(g.appid) : null);
      if (existing) {
        if ((g.updatedAt || 0) >= (existing.updatedAt || 0)) {
          Object.assign(existing, g);
          updated++;
        } else { updated++; }
      } else {
        var copy = Object.assign({}, g);
        copy.id = g.id || uid('m');
        state.games.push(copy);
        added++;
      }
    });
    if (Array.isArray(json.logs)) {
      json.logs.forEach(function (l) {
        if (!l || !l.id) return;
        var dup = state.logs.some(function (x) { return x.id === l.id; });
        if (!dup) state.logs.push(l);
      });
    }
    saveState();
    return { added: added, updated: updated };
  }

  function handleFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var json;
      try { json = JSON.parse(String(reader.result)); }
      catch (e) { toast('JSON 解析失败：' + e.message, 'err'); return; }
      try {
        var r, kind;
        if (Array.isArray(json)) { r = importSteamLibrary(json); kind = 'steam-library.json'; }
        else if (json.games && (json.app === 'gamelog' || json.logs || json.exportedAt)) { r = importBackup(json); kind = '备份文件'; }
        else if (json.games) { r = importSteamLibrary(json); kind = 'steam-library.json'; }
        else { throw new Error('无法识别的文件格式。'); }
        toast('导入成功（' + kind + '）：新增 ' + r.added + '，更新 ' + r.updated, 'ok');
        renderLibrary(); renderTopStats(); renderHero(); renderStatsView(); renderSteamPanel(); renderTimeline();
      } catch (e) {
        toast('导入失败：' + (e.message || e), 'err');
      }
    };
    reader.readAsText(file);
  }

  /* ---------------------------------------------------------
   * 事件绑定
   * ------------------------------------------------------- */
  /* 站内集成：页面切换（swup）后脚本会重新执行，
     用 AbortController 撤掉上一轮挂在 document 上的监听，避免重复触发。 */
  var bindCtl = null;

  function bind() {
    if (bindCtl) { try { bindCtl.abort(); } catch (e) {} }
    bindCtl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var bindOpts = bindCtl ? { signal: bindCtl.signal } : false;

    // 导航
    document.addEventListener('click', function (e) {
      var nav = e.target.closest('[data-view]');
      if (nav && !nav.closest('.card')) { e.preventDefault(); switchView(nav.getAttribute('data-view')); return; }
    }, bindOpts);
    $$('.tab').forEach(function (t) {
      t.addEventListener('click', function () { switchView(t.getAttribute('data-view')); });
    });

    // 筛选 / 排序
    $('#searchInput').addEventListener('input', function (e) {
      filters.q = e.target.value; visibleLimit = 60; renderLibrary();
    });
    $('#statusChips').addEventListener('click', function (e) {
      var chip = e.target.closest('.chip');
      if (!chip) return;
      filters.status = chip.getAttribute('data-status');
      visibleLimit = 60;
      renderLibrary();
    });
    $('#sortSelect').addEventListener('change', function (e) { filters.sort = e.target.value; renderLibrary(); });
    $$('.seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        filters.layout = b.getAttribute('data-layout');
        $$('.seg-btn').forEach(function (x) { x.classList.toggle('is-active', x === b); });
        renderLibrary();
      });
    });
    $('#btnMore').addEventListener('click', function () { visibleLimit += 60; renderLibrary(); });

    // 打开详情
    document.addEventListener('click', function (e) {
      var card = e.target.closest('.card');
      if (card) { openDrawer(card.getAttribute('data-game')); return; }
      var tl = e.target.closest('.tl-game[data-game]');
      if (tl) { openDrawer(tl.getAttribute('data-game')); return; }
      if (e.target.closest('[data-close-drawer]')) closeDrawer();
    }, bindOpts);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#drawer').hidden) closeDrawer();
      if (e.key === 'Enter' || e.key === ' ') {
        var card = document.activeElement && document.activeElement.closest && document.activeElement.closest('.card');
        if (card) { e.preventDefault(); openDrawer(card.getAttribute('data-game')); }
      }
    }, bindOpts);

    // 抽屉内交互
    $('#drawerPanel').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn || !drawerGameId) return;
      var act = btn.getAttribute('data-act');
      var g = gameById(drawerGameId);
      if (!g) return;

      if (act === 'status') {
        var v = btn.getAttribute('data-value');
        updateGame(drawerGameId, { status: v });
        addLog(drawerGameId, '状态改为「' + STATUS[v].label + '」', 'status');
      } else if (act === 'rating') {
        var r = Number(btn.getAttribute('data-value')) || 0;
        updateGame(drawerGameId, { rating: r });
      } else if (act === 'progress-set') {
        var p = Number(btn.getAttribute('data-value')) || 0;
        updateGame(drawerGameId, { progress: p, status: p >= 100 ? 'done' : g.status });
      } else if (act === 'tag-del') {
        g.tags = (g.tags || []).filter(function (t) { return t !== btn.getAttribute('data-value'); });
        updateGame(drawerGameId, {});
      } else if (act === 'save-note') {
        var note = $('#noteInput').value;
        updateGame(drawerGameId, { note: note });
        toast('备注已保存', 'ok');
      } else if (act === 'save-times') {
        var pt = Number($('#playtimeInput').value) || 0;
        var dt = $('#lastPlayedInput').value;
        var patch = { playtime: pt };
        if (dt) patch.lastPlayed = new Date(dt + 'T12:00:00').getTime();
        updateGame(drawerGameId, patch);
        toast('时长已保存', 'ok');
      } else if (act === 'delete') {
        if (!confirm('确定删除「' + g.name + '」及其备注吗？此操作不可撤销。')) return;
        state.games = state.games.filter(function (x) { return x.id !== drawerGameId; });
        state.logs = state.logs.filter(function (l) { return l.gameId !== drawerGameId; });
        saveState();
        closeDrawer();
        renderLibrary(); renderTopStats(); renderHero(); renderStatsView(); renderTimeline();
        toast('已删除该游戏', 'ok');
      }
    });

    $('#drawerPanel').addEventListener('input', function (e) {
      var t = e.target;
      if (t.getAttribute && t.getAttribute('data-act') === 'progress') {
        var pv = $('#pv');
        if (pv) pv.textContent = t.value + '%';
      }
    });
    $('#drawerPanel').addEventListener('change', function (e) {
      var t = e.target;
      if (t.getAttribute && t.getAttribute('data-act') === 'progress') {
        updateGame(drawerGameId, { progress: Number(t.value) || 0 });
      }
    });
    $('#drawerPanel').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.id === 'tagInput') {
        e.preventDefault();
        var v = e.target.value.trim();
        if (!v) return;
        var g = gameById(drawerGameId);
        g.tags = (g.tags || []).slice();
        if (g.tags.indexOf(v) < 0) g.tags.push(v);
        updateGame(drawerGameId, {});
      }
    });

    // 日志
    $('#logForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var text = $('#logText').value.trim();
      if (!text) { toast('先写点内容吧', 'warn'); return; }
      var gameId = $('#logGame').value || null;
      var dateStr = $('#logDate').value;
      var ts = dateStr ? new Date(dateStr + 'T12:00:00').getTime() : Date.now();
      state.logs.push({ id: uid('l'), ts: ts, gameId: gameId, text: text });
      saveState();
      $('#logText').value = '';
      renderTimeline();
      toast('已添加记录', 'ok');
    });
    $('#timeline').addEventListener('click', function (e) {
      var del = e.target.closest('[data-del-log]');
      if (!del) return;
      state.logs = state.logs.filter(function (l) { return l.id !== del.getAttribute('data-del-log'); });
      saveState();
      renderTimeline();
    });

    // 导入 / 导出
    $('#btnExport').addEventListener('click', exportData);
    $('#btnExport2').addEventListener('click', exportData);
    $('#btnImport').addEventListener('click', function () { openImportDialog('auto'); });
    $('#btnImportBackup').addEventListener('click', function () { openImportDialog('backup'); });
    $('#btnImportJson').addEventListener('click', function () { openImportDialog('steam'); });

    var drop = $('#fileDrop'), fileInput = $('#fileInput');
    if (drop) {
      ['dragenter', 'dragover'].forEach(function (ev) {
        drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('drag'); });
      });
      ['dragleave', 'drop'].forEach(function (ev) {
        drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('drag'); });
      });
      drop.addEventListener('drop', function (e) {
        var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) { handleFile(f); $('#importDialog').close(); }
      });
      fileInput.addEventListener('change', function () {
        if (fileInput.files && fileInput.files[0]) { handleFile(fileInput.files[0]); $('#importDialog').close(); }
        fileInput.value = '';
      });
    }

    // Steam
    $('#btnConnectSteam').addEventListener('click', connectSteam);
    $('#btnProbeCors').addEventListener('click', probeCors);
    $('#inRemember').addEventListener('change', function (e) {
      if (e.target.checked) {
        state.settings.apiKey = $('#inApiKey').value.trim();
        saveState();
        toast('Key 已保存在本机浏览器', 'ok');
      } else {
        state.settings.apiKey = '';
        saveState();
      }
    });
    $('#inSteamId').addEventListener('change', function (e) {
      state.settings.steamId = e.target.value.trim();
      saveState();
    });

    // 手动添加
    ['#btnAddGame', '#btnAddGame2', '#btnAddGame3'].forEach(function (sel) {
      var b = $(sel);
      if (b) b.addEventListener('click', function () { openAddDialog(); });
    });
    $('#addForm').addEventListener('submit', function (e) {
      if (e.submitter && e.submitter.value === 'cancel') return;
      var name = $('#addName').value.trim();
      if (!name) return;
      var appidRaw = $('#addAppId').value.trim();
      var appid = appidRaw ? Number(appidRaw) : null;
      if (appid && gameByAppid(appid)) { toast('该 AppID 已在库中', 'warn'); return; }
      var now = Date.now();
      state.games.push({
        id: appid ? 's' + appid : uid('m'),
        appid: appid || null,
        name: name,
        cover: appid ? CDN + appid + '/library_600x900.jpg' : '',
        status: $('#addStatus').value,
        progress: Number($('#addProgress').value) || 0,
        rating: 0,
        playtime: 0,
        lastPlayed: null,
        ownedAt: now,
        platforms: {},
        tags: [], genres: [], note: $('#addNote').value.trim(),
        createdAt: now, updatedAt: now
      });
      saveState();
      $('#addDialog').close();
      $('#addForm').reset();
      renderLibrary(); renderTopStats(); renderHero(); renderStatsView();
      toast('已添加「' + name + '」', 'ok');
    });

    // 重置
    $('#btnReset').addEventListener('click', function () {
      if (!confirm('确定清空全部本地数据吗？此操作不可撤销，建议先导出备份。')) return;
      if (!confirm('再次确认：所有游戏、进度与备注都会被删除。')) return;
      localStorage.removeItem(STORAGE_KEY);
      state = defaultState();
      saveState();
      renderAll();
      toast('已清空本地数据', 'ok');
    });
  }

  function addLog(gameId, text, kind) {
    state.logs.push({ id: uid('l'), ts: Date.now(), gameId: gameId, text: text, kind: kind || 'note' });
    saveState();
    renderTimeline();
  }

  function openImportDialog(mode) {
    var dlg = $('#importDialog');
    $('#importTitle').textContent = mode === 'steam' ? '导入 steam-library.json' : (mode === 'backup' ? '导入本应用备份' : '导入数据');
    $('#importDesc').textContent = mode === 'steam'
      ? '选择由 scripts/fetch-steam.mjs 生成的 steam-library.json。'
      : '可选择 steam-library.json 或本应用的完整备份（两者会自动识别）。';
    dlg.dataset.mode = mode || 'auto';
    dlg.showModal();
  }

  function openAddDialog() {
    $('#addForm').reset();
    $('#addStatus').value = 'backlog';
    $('#addProgress').value = 0;
    $('#addDialog').showModal();
  }

  function renderAll() {
    renderTopStats();
    renderHero();
    renderLibrary();
    renderTimeline();
    renderStatsView();
    renderSteamPanel();
  }

  /* ---------------------------------------------------------
   * 启动
   * ------------------------------------------------------- */
  /* ---------------------------------------------------------
   * 站内集成：首次访问时用站点内置的游戏库快照填充本地数据
   * ------------------------------------------------------- */
  var SEED_URL = '/data/steam-library.json';
  var SEED_FLAG = 'gamelog.seeded';
  var seeding = false;
  function seedFromLibrary() {
    if (seeding || state.games.length > 0) return;
    try { if (localStorage.getItem(SEED_FLAG)) return; } catch (e) {}
    seeding = true;
    fetch(SEED_URL, { cache: 'no-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (json) {
        importSteamLibrary(json);
        if (state.meta.lastImport) state.meta.lastImport.source = '站点内置快照';
        try { localStorage.setItem(SEED_FLAG, '1'); } catch (e) {}
        renderAll();
        toast('已载入内置游戏库快照：' + state.games.length + ' 款游戏', 'ok');
      })
      .catch(function (e) {
        seeding = false;
        console.warn('[GameLog] 内置游戏库快照载入失败：', e);
      });
  }

  function init() {
    $('#logDate').value = todayStr();
    bind();
    renderAll();
    bindImageFallbacks(document);
    seedFromLibrary();
  }

  /* 站内集成：脚本随 Astro 页面打包，站内页面切换（swup）后会重新执行，
     这里做幂等初始化：同一个根节点只初始化一次。 */
  function boot() {
    var root = document.getElementById('gamelog-root');
    if (!root || root.getAttribute('data-booted') === '1') return;
    root.setAttribute('data-booted', '1');
    init();
  }
  window.__gamelogBoot = boot;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
