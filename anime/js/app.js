/* ==========================================================================
   番剧档案 ANI-LOG · 交互层
   --------------------------------------------------------------------------
   资源接口（可直接对接你自己的后端）：
     AnimeSectionAPI.setAdapter({ load(): Promise<{entries:[...]}> })
     AnimeSectionAPI.setMediaAdapter({ resolve(entry): {poster, sources:[], embed} })
     AnimeSectionAPI.on('change'|'ready'|'mediaerror'|'favorite'|'back', cb)
     AnimeSectionAPI.select(id) / list() / filter({text,tag}) / refresh()
   数据契约见 data/anime.json 的 schemaVersion = 1。
   降级链：本地 720p MP4 → AnimeThemes 直链 → 官方嵌入 → 海报静帧。
   ========================================================================== */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    data: null, entries: [], visible: [], current: null, tab: 'info',
    mv: null,                     /* 当前正在播的番内 MV（null = 走 OP 片源） */
    filter: { text: '', tag: '' }, favorites: new Set(), listeners: {}
  };
  /* 声音策略：进站默认开声。浏览器不允许非静音自动播放时，
     先静音起播并在第一次点击/按键后自动解除静音。 */
  const sound = { wanted: true, blocked: false, armed: false };
  let armedFn = null;
  try {
    JSON.parse(localStorage.getItem('anilog:favs') || '[]').forEach(x => state.favorites.add(x));
  } catch (e) { /* localStorage 不可用时静默降级 */ }

  /* ---------- 数据仓库：HTTP JSON 优先，file:// 用内嵌快照 ---------- */
  const Repo = {
    adapter: null,
    async load() {
      if (this.adapter && typeof this.adapter.load === 'function') return this.adapter.load();
      try {
        const r = await fetch('./data/anime.json', { cache: 'no-store' });
        if (r.ok) {
          const j = await r.json();
          if (j && Array.isArray(j.entries)) return j;
        }
      } catch (e) { /* file:// 预览会走这里 */ }
      if (window.ANIME_SNAPSHOT) return window.ANIME_SNAPSHOT;
      throw new Error('番剧数据加载失败：请提供 data/anime.json 或注入 ANIME_SNAPSHOT');
    }
  };

  /* ---------- 媒体适配层：可整层替换为自己的 CDN / 播放器 ---------- */
  const Media = {
    adapter: null,
    resolve(entry) {
      if (this.adapter && typeof this.adapter.resolve === 'function') return this.adapter.resolve(entry);
      const sources = [];
      if (entry.op && entry.op.src) sources.push({ src: entry.op.src, type: 'video/mp4', label: '本地 720P' });
      if (entry.op && entry.op.remote) sources.push({ src: entry.op.remote, type: 'video/webm', label: 'AnimeThemes 直链' });
      return { poster: entry.poster, still: entry.poster, sources, embed: (entry.op && entry.op.embed) || '' };
    }
  };

  function emit(name, payload) {
    (state.listeners[name] || []).forEach(fn => { try { fn(payload); } catch (e) { console.warn(e); } });
  }
  const setStatus = (msg, warn) => {
    const el = $('#mediaStatus');
    el.textContent = msg || '';
    el.classList.toggle('warn', !!warn);
  };

  /* ---------- 声音 ---------- */
  const ICON_SOUND_ON = '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>';
  const ICON_SOUND_OFF = '<svg viewBox="0 0 24 24"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/></svg>';

  function syncSoundUI() {
    const v = $('#opVideo');
    const on = !v.muted;
    $('#muteBtn').innerHTML = on ? ICON_SOUND_ON : ICON_SOUND_OFF;
    $('#muteBtn').setAttribute('aria-label', on ? '静音' : '开启声音');
    $('#muteBtn').setAttribute('aria-pressed', on ? 'true' : 'false');
    $('#soundHint').classList.toggle('show', !!sound.blocked && v.muted && !!state.current);
  }

  function armUnmuteOnGesture() {
    if (sound.armed) return;
    sound.armed = true;
    const fire = (ev) => {
      /* 点静音键时交给按钮自己处理，避免「先解锁再被切回静音」 */
      if (ev && ev.target && ev.target.closest && ev.target.closest('#muteBtn')) return;
      disarmUnmute();
      const v = $('#opVideo');
      if (!sound.wanted || !v.src) { syncSoundUI(); return; }
      v.muted = false;
      const p = v.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
      sound.blocked = false;
      syncSoundUI();
    };
    armedFn = fire;
    document.addEventListener('pointerdown', fire, true);
    document.addEventListener('keydown', fire, true);
  }

  function disarmUnmute() {
    if (!armedFn) return;
    document.removeEventListener('pointerdown', armedFn, true);
    document.removeEventListener('keydown', armedFn, true);
    armedFn = null;
    sound.armed = false;
  }

  /* 统一起播：优先带声音，被拦截再降级为静音，绝不因此丢掉自动播放 */
  function playWithSound(video) {
    video.muted = !sound.wanted;
    const p = video.play();
    if (!p || typeof p.catch !== 'function') { syncSoundUI(); return p; }
    p.then(() => {
      if (sound.wanted) sound.blocked = false;
      syncSoundUI();
    }).catch(() => {
      if (!sound.wanted) { syncSoundUI(); return; }
      video.muted = true;
      const p2 = video.play();
      if (p2 && typeof p2.catch === 'function') p2.catch(() => {});
      sound.blocked = true;
      syncSoundUI();
      armUnmuteOnGesture();
    });
    return p;
  }

  /* ---------- 卡片墙 ---------- */
  function buildWall() {
    const wall = $('#wall');
    const cols = [[], [], []];
    state.visible.forEach((e, i) => cols[i % 3].push(e));
    wall.innerHTML = '';
    let n = 0;
    cols.forEach(list => {
      const col = document.createElement('div');
      col.className = 'col';
      list.forEach(e => {
        const pending = e.status === 'pending';
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'card' + (pending ? ' is-pending' : '');
        b.dataset.id = e.id;
        b.style.setProperty('--i', n++);
        /* --o 是它在“当前筛选结果”里的真实序号：竖屏卡带靠它排成 01→53 的横向读序 */
        b.style.setProperty('--o', state.visible.indexOf(e));
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', 'false');
        b.setAttribute('aria-label', (pending ? '待确认：' : '') + (e.title || '') + (e.hint ? '，' + e.hint : ''));
        b.innerHTML =
          '<img src="' + esc(e.poster) + '" alt="" loading="lazy">' +
          '<div class="no">' + esc(String(e.order || 0).padStart(2, '0')) + '</div>' +
          '<div class="corner"></div>' +
          '<div class="lock">待确认</div>' +
          '<div class="meta"><span class="dot">' + (pending ? '?' : '★') + '</span>' +
          '<span class="txt">' + esc(pending ? 'LOCKED' : (e.score != null ? e.score + ' · ' + (e.year || '') : (e.year || '') + ' · ' + (e.format || ''))) + '</span></div>';
        b.addEventListener('click', () => selectEntry(e.id));
        b.addEventListener('mouseenter', () => { if (!reduced) $('#backdrop').style.transform = 'scale(1.09)'; });
        col.appendChild(b);
      });
      wall.appendChild(col);
    });
    $('#countLabel').textContent = state.visible.length + ' / ' + state.entries.length;
    $('#filterCount').textContent = state.visible.length + ' 条命中';
    syncCards();
  }

  function syncCards() {
    const wall = $('#wall');
    wall.classList.toggle('has-active', !!state.current);
    $$('.card', wall).forEach(c => {
      const on = !!state.current && c.dataset.id === state.current.id;
      c.classList.toggle('is-active', on);
      c.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  /* 小屏（竖屏/横屏）都是一条横向卡带：左右滑、左右步进；
     宽屏是三列错列墙：上下滑、二维步进。判断必须和 CSS 断点保持一致。 */
  const stripMQ = window.matchMedia('(max-width:980px)');
  const isStrip = () => stripMQ.matches;

  function ensureVisible(id) {
    if (!id) return;
    const card = $('.card[data-id="' + CSS.escape(id) + '"]');
    if (!card) return;
    const vp = $('#wallViewport');
    const vr = vp.getBoundingClientRect(), cr = card.getBoundingClientRect();
    if (isStrip()) {
      if (cr.left < vr.left + 30) vp.scrollLeft -= (vr.left + 30 - cr.left);
      else if (cr.right > vr.right - 30) vp.scrollLeft += (cr.right - (vr.right - 30));
    } else {
      if (cr.top < vr.top + 34) vp.scrollTop -= (vr.top + 34 - cr.top);
      else if (cr.bottom > vr.bottom - 34) vp.scrollTop += (cr.bottom - (vr.bottom - 34));
    }
  }

  /* ---------- 播放与降级 ---------- */
  /* OP 播完自动接下一首：按当前筛选后的顺序走，到末尾回到第一首 */
  function autoNext() {
    const list = state.visible.length ? state.visible : state.entries;
    if (list.length < 2) return;
    const cur = state.current;
    const i = cur ? list.findIndex(x => x.id === cur.id) : -1;
    const next = list[(i + 1) % list.length];
    if (!next || (cur && next.id === cur.id)) return;
    selectEntry(next.id, { auto: true });
    // applyMedia 会清空状态条，等换片动画落定后再补一句说明
    setTimeout(() => {
      if (state.current && state.current.id === next.id) {
        setStatus('上一首播完 · 自动连播 No.' + String(next.order).padStart(2, '0'), false);
      }
    }, 260);
  }

  /* 番内 MV：点一行就在左侧舞台换带，一首播完接下一首，最后一首之后回到第一首 */
  const mmss = (s) => {
    s = Math.max(0, Math.round(s || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  function playMV(mv, opts) {
    const e = state.current;
    if (!e || !mv) return;
    opts = opts || {};
    state.mv = mv.id;
    if (state.tab === 'mv') renderInfo();
    applyMedia(e, mv);
    setStatus((opts.auto ? 'MV 播完 · 自动接下一个 · ' : 'MV 点播 · ') +
      (mv.group ? mv.group + ' ' : '') + '「' + mv.title + '」', false);
    emit('mv', { entry: e, mv });
  }
  function nextMV(cur) {
    const e = state.current;
    const list = (e && e.mvs) || [];
    if (!list.length) return;
    const i = list.findIndex(m => m.id === cur.id);
    playMV(list[(i + 1) % list.length], { auto: true });
  }

  let embedEl = null;
  function hideEmbed() { if (embedEl) { embedEl.remove(); embedEl = null; } }
  function showEmbed(url) {
    hideEmbed();
    if (!url) return false;
    embedEl = document.createElement('iframe');
    embedEl.src = url;
    embedEl.title = '官方 OP 嵌入';
    embedEl.allow = 'autoplay; encrypted-media; picture-in-picture';
    embedEl.setAttribute('allowfullscreen', '');
    Object.assign(embedEl.style, {
      position: 'absolute', inset: '0', width: '100%', height: '100%',
      border: '0', zIndex: '2', pointerEvents: 'auto'
    });
    $('#media').appendChild(embedEl);
    return true;
  }

  let mediaToken = 0;
  /* mv 参数存在时走番内 MV 单曲片源，其余行为与 OP 一致（片源降级、声音、转场都复用） */
  function applyMedia(entry, mv) {
    const token = ++mediaToken;
    const video = $('#opVideo'), still = $('#still'), backdrop = $('#backdrop');
    hideEmbed();
    video.pause();
    video.onerror = null;
    video.oncanplay = null;
    video.onended = null;
    video.removeAttribute('src');
    try { video.load(); } catch (e) { /* noop */ }
    video.classList.remove('ready', 'enter');
    still.classList.remove('ready', 'enter');
    $('#playCover').classList.remove('show');
    setStatus('');

    const pack = mv
      ? { poster: entry.poster, still: entry.poster,
          sources: [{ src: mv.src, type: 'video/mp4', label: '本地 720P MV' }], embed: '' }
      : Media.resolve(entry);
    backdrop.src = pack.poster || entry.poster;
    still.src = pack.still || entry.poster;
    // 海报先出场，视频 ready 后再淡入；避免片源加载期间舞台空白
    still.classList.add('ready');
    $('#stageCaption').textContent = mv
      ? 'TAPE / MV · ' + (mv.group ? mv.group + ' ' : '') + '「' + mv.title + '」'
      : entry.status === 'pending'
        ? 'TAPE ?? / 待确认 · 无片源'
        : 'TAPE / ' + (entry.op ? entry.op.kind : '—') + ' · 720P';

    const showStill = (msg, warn) => {
      if (token !== mediaToken) return;
      video.classList.remove('ready', 'enter');
      still.classList.add('ready');
      if (!reduced) still.classList.add('enter');
      $('#playCover').classList.remove('show');
      if (msg) setStatus(msg, warn);
    };

    if (entry.status === 'pending' || !pack.sources.length) {
      showStill('待确认条目 · 补上标题后会自动拉取海报与 720P OP', true);
      return;
    }

    let idx = -1;
    const tryNext = () => {
      if (token !== mediaToken) return;
      idx++;
      if (idx >= pack.sources.length) {
        if (showEmbed(pack.embed)) setStatus('已切到官方嵌入播放器', true);
        else { showStill('片源全部不可用 · 已回退为海报静帧', true); emit('mediaerror', { entry, sources: pack.sources }); }
        return;
      }
      const s = pack.sources[idx];
      video.src = s.src;
      video.load();
      if (idx > 0) setStatus('本地 720P 未就绪 → 回退到 ' + s.label, true);
      playWithSound(video);
    };
    video.onerror = () => { if (token === mediaToken) tryNext(); };
    video.onended = () => {
      if (token !== mediaToken) return;
      if (mv) nextMV(mv); else autoNext();
    };
    video.oncanplay = () => {
      if (token !== mediaToken) return;
      still.classList.remove('ready');
      video.classList.add('ready');
      if (!reduced) video.classList.add('enter');
      $('#playCover').classList.remove('show');
      if (idx > 0) setStatus('正在播放：' + pack.sources[idx].label, true);
      syncSoundUI();
    };
    tryNext();
  }

  /* ---------- 选中与转场 ---------- */
  function updateNameplate(e) {
    $('#npTitle').textContent = e.title || '未命名';
    $('#npSub').textContent = [e.titleJa, e.year, e.format].filter(Boolean).join('  ·  ') || 'ANI-LOG';
    $('#npBadge').textContent = e.score != null ? '★ ' + e.score : 'No.' + String(e.order || 0).padStart(2, '0');
    document.documentElement.style.setProperty('--accent', e.accent || '#F5D02C');
    $('#starBtn').setAttribute('aria-pressed', state.favorites.has(e.id) ? 'true' : 'false');
  }

  function renderInfo() {
    const e = state.current;
    if (!e) return;
    const t = state.tab;
    let body = '';
    if (t === 'info') {
      body = '<h3>基础 / PROFILE</h3><dl>' +
        '<dt>标题</dt><dd>' + esc(e.title) + '</dd>' +
        '<dt>原名</dt><dd>' + esc(e.titleJa || '—') + '</dd>' +
        '<dt>年份</dt><dd>' + esc(e.year || '—') + ' · ' + esc(e.format || '') + '</dd>' +
        '<dt>收录</dt><dd>No.' + esc(String(e.order || 0).padStart(2, '0')) + ' / 53' + (e.score != null ? ' · ★ ' + esc(e.score) : '') + '</dd>' +
        '<dt>标签</dt><dd>' + esc((e.genres || []).concat(e.tags || []).join(' / ') || '—') + '</dd>' +
        '</dl><p>' + esc(e.note || e.hint || '') + '</p>';
    } else if (t === 'staff') {
      const op = e.op || {};
      body = '<h3>制作 / CREDIT</h3><dl>' +
        '<dt>动画制作</dt><dd>' + esc(e.studio || '—') + '</dd>' +
        '<dt>年份</dt><dd>' + esc(e.year || '—') + ' · ' + esc(e.format || '') + '</dd>' +
        '<dt>片源</dt><dd>本地 ' + esc(op.resolution || 720) + 'P · H.264' + (op.src ? ' / ' + esc(op.src.split('/').pop()) : '（缺失）') + '</dd>' +
        '<dt>类型</dt><dd>' + esc(op.kind || '—') + '</dd>' +
        '<dt>收录序</dt><dd>No.' + esc(String(e.order || 0).padStart(2, '0')) + ' / 53（原图排版顺序）</dd>' +
        '</dl><p>海报与 OP 片段均来自你整理的资料，统一压成 720P H.264，按清单顺序归档。</p>';
    } else if (t === 'op') {
      const op = e.op || {};
      body = '<h3>OP / TAPE</h3><dl>' +
        '<dt>类型</dt><dd>' + esc(op.kind || '—') + '</dd>' +
        (op.song ? '<dt>曲目</dt><dd>' + esc(op.song) + '</dd>' : '') +
        (op.artist ? '<dt>演唱</dt><dd>' + esc(op.artist) + '</dd>' : '') +
        '<dt>规格</dt><dd>' + esc(op.duration || 90) + 's · ' + esc(op.resolution || 720) + 'P · H.264</dd>' +
        '<dt>文件</dt><dd>' + esc((op.src || '未生成').split('/').pop()) + '</dd>' +
        '</dl><p>' + esc(op.note || '切换番剧时，左侧带子会重新上带：白线 → 噪点 → 新片源。') + '</p>';
    } else {
      const list = e.mvs || [];
      body = '<h3>MV / IN-STORY</h3>' + (list.length
        ? '<ul class="mv-list">' + list.map((m, i) =>
            '<li><button type="button" class="mv-row' + (state.mv === m.id ? ' is-playing' : '') +
            '" data-mv="' + esc(m.id) + '" aria-pressed="' + (state.mv === m.id) + '">' +
            '<span class="idx">' + String(i + 1).padStart(2, '0') + '</span>' +
            '<span><span class="t">' + esc(m.title || '未命名') + '</span>' +
            '<span class="sub">' + esc(m.group || '剧中歌') + ' · ' + esc(String(m.resolution || 720) + 'P') + '</span></span>' +
            '<span class="dur">' + esc(mmss(m.duration)) + '</span>' +
            '</button></li>').join('') + '</ul>' +
            '<p class="mv-note">点一行就在左侧舞台换带；一首放完自动接下一首，放完最后一首回到第一首。</p>'
        : '<p class="mv-empty">这部没有收录番内 MV。剧场版、音乐番这类带剧中歌段落的才会挂在这里。</p>');
    }
    $('#infoBody').innerHTML = body;
  }

  /* MV 页签只对带剧中 MV 的番开放（目前是辉夜姬与破碎的世界） */
  function syncTabs() {
    const hasMV = !!((state.current && state.current.mvs) || []).length;
    if (!hasMV && state.tab === 'mv') state.tab = 'info';
    $$('#tabs button').forEach(b => {
      b.hidden = b.dataset.tab === 'mv' && !hasMV;
      b.classList.toggle('active', b.dataset.tab === state.tab);
    });
  }

  function openInfo(tab) {
    if (tab) {
      state.tab = tab;
      if (tab === 'mv' && !((state.current && state.current.mvs) || []).length) state.tab = 'info';
      syncTabs();
    }
    renderInfo();
    $('#infoPanel').classList.add('open');
    openDossier(false);
  }
  function closeInfo() { $('#infoPanel').classList.remove('open'); }

  /* ---------- 档案抽屉（SELECT） ---------- */
  function renderDossier() {
    const e = state.current;
    if (!e) return;
    const op = e.op || {};
    const order = String(e.order || 0).padStart(2, '0');
    $('#dsNo').textContent = 'No.' + order;
    $('#dsFootNo').textContent = order;
    $('#dsTitle').textContent = e.title || '未命名';
    $('#dsSub').textContent = [e.titleJa, e.year, e.format, e.studio].filter(Boolean).join('  ·  ') || 'ANI-LOG';
    $('#dsTags').innerHTML = (e.genres || []).concat(e.tags || [])
      .map(g => '<span>' + esc(g) + '</span>').join('');
    $('#dsSyn').textContent = e.synopsis || e.note || '这部还没来得及写剧情简介。';

    const cast = e.characters || [];
    $('#dsCastN').textContent = cast.length ? cast.length + ' 人 / CAST' : 'CAST';
    $('#dsCast').innerHTML = cast.length
      ? cast.map(c => {
          const lead = /^(主角|核心)/.test(c.role || '');
          return '<li' + (lead ? ' class="lead"' : '') + '>' +
            '<span class="badge" aria-hidden="true">' + esc((c.name || '?').slice(0, 1)) + '</span>' +
            '<div><div><span class="name">' + esc(c.name || '') + '</span>' +
            '<span class="role">' + esc(c.role || '') + '</span></div>' +
            '<p class="desc">' + esc(c.desc || '') + '</p></div></li>';
        }).join('')
      : '<li><div class="desc">还没整理这部的人物。</div></li>';

    $('#dsMeta').innerHTML =
      '<dt>片源</dt><dd>' + esc(op.kind || '—') + ' · ' + esc(op.duration || 90) + 's · ' + esc(op.resolution || 720) + 'P</dd>' +
      '<dt>文件</dt><dd>' + esc((op.src || '未生成').split('/').pop()) + '</dd>' +
      (op.song ? '<dt>曲目</dt><dd>' + esc(op.song) + (op.artist ? ' · ' + esc(op.artist) : '') + '</dd>' : '');
  }

  function openDossier(force) {
    const app = $('#app');
    const open = force === undefined ? !app.classList.contains('ds-open') : !!force;
    if (open) {
      renderDossier();
      closeInfo();
      app.classList.add('ds-open');
      $('#dsBody').scrollTop = 0;
      setTimeout(() => { if (app.classList.contains('ds-open')) $('#dsClose').focus({ preventScroll: true }); }, 60);
    } else {
      app.classList.remove('ds-open');
    }
    $('#selectRail').setAttribute('aria-expanded', String(open));
    $('#dossier').setAttribute('aria-hidden', open ? 'false' : 'true');
    emit('dossier', { open, entry: state.current });
  }

  function selectEntry(id, opts) {
    opts = opts || {};
    const e = state.entries.find(x => x.id === id);
    if (!e) return;
    if (state.current && state.current.id === id && !opts.force) { openInfo(); return; }
    const swap = () => {
      state.current = e;
      state.mv = null;                 /* 换番默认回到 OP，不带上一部的 MV 状态 */
      updateNameplate(e);
      syncCards();
      syncTabs();
      renderInfo();
      if ($('#app').classList.contains('ds-open')) renderDossier();
      applyMedia(e);
      ensureVisible(id);
    };
    if (reduced || opts.instant) {
      swap();
    } else {
      const app = $('#app');
      app.classList.remove('is-glitching');
      void app.offsetWidth;
      app.classList.add('is-glitching');
      setTimeout(swap, 165);
      setTimeout(() => app.classList.remove('is-glitching'), 430);
    }
    emit('change', e);
  }

  /* ---------- 筛选 / 收藏 ---------- */
  function buildChips() {
    const tags = [];
    state.entries.forEach(e => (e.genres || []).forEach(g => { if (!tags.includes(g)) tags.push(g); }));
    if (state.entries.some(e => e.status === 'pending')) tags.push('待确认');
    $('#chips').innerHTML = tags.map(t =>
      '<button type="button" data-tag="' + esc(t) + '" aria-pressed="false">' + esc(t) + '</button>').join('');
    $$('#chips button').forEach(b => b.addEventListener('click', () => {
      const tag = b.dataset.tag;
      state.filter.tag = state.filter.tag === tag ? '' : tag;
      $$('#chips button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.tag === state.filter.tag)));
      applyFilter();
    }));
  }

  function applyFilter() {
    const q = state.filter.text.trim().toLowerCase();
    state.visible = state.entries.filter(e => {
      const tagOk = !state.filter.tag ||
        (state.filter.tag === '待确认' ? e.status === 'pending' : (e.genres || []).includes(state.filter.tag));
      const hay = [e.title, e.titleJa, e.titleEn, e.studio, e.hint].filter(Boolean).join(' ').toLowerCase();
      return tagOk && (!q || hay.indexOf(q) >= 0);
    });
    buildWall();
    ensureVisible(state.current && state.current.id);
  }

  function toggleFilter(force) {
    const p = $('#filterPanel');
    const open = force === undefined ? !p.classList.contains('open') : force;
    p.classList.toggle('open', open);
    $('#filterBtn').setAttribute('aria-expanded', String(open));
    if (open) $('#searchInput').focus();
  }

  function toggleFav() {
    const e = state.current;
    if (!e) return;
    state.favorites.has(e.id) ? state.favorites.delete(e.id) : state.favorites.add(e.id);
    try { localStorage.setItem('anilog:favs', JSON.stringify([...state.favorites])); } catch (err) { /* noop */ }
    $('#starBtn').setAttribute('aria-pressed', state.favorites.has(e.id) ? 'true' : 'false');
    emit('favorite', { id: e.id, on: state.favorites.has(e.id) });
  }

  /* ---------- 杂项交互 ---------- */
  /* 卡片墙是三列错列网格：↑↓ 沿当前列走、←→ 换列，匹配原版角色列表的操作手感。
     小屏变成横向卡片条（.col display:contents），此时四个方向统一退化为线性 ±1。
     一律以 DOM 视觉顺序为准，不能用数据顺序——否则选中框会在斜切墙面上跳跃。 */
  function step(dx, dy) {
    const wall = $('#wall');
    const all = $$('.card', wall);
    if (!all.length) return;
    const active = $('.card.is-active', wall);
    if (isStrip()) {
      /* 卡带被 display:contents 铺平，DOM 仍是列优先，按 --o 还原成横向读序 */
      const flat = all.slice().sort((a, b) =>
        (+a.style.getPropertyValue('--o')) - (+b.style.getPropertyValue('--o')));
      const j = active ? flat.indexOf(active) : -1;
      const next = flat[(j + (dx || dy) + flat.length) % flat.length];
      if (next) selectEntry(next.dataset.id);
      return;
    }
    const cols = $$('.col', wall).filter(c => c.querySelector('.card'));
    if (!cols.length) return;
    if (!active) { selectEntry(cols[0].querySelector('.card').dataset.id); return; }
    let ci = cols.indexOf(active.closest('.col'));
    let cards = $$('.card', cols[ci]);
    let ri = cards.indexOf(active);
    if (dy) {
      ri = Math.max(0, Math.min(cards.length - 1, ri + dy));
    } else {
      ci = Math.max(0, Math.min(cols.length - 1, ci + dx));
      cards = $$('.card', cols[ci]);
      ri = Math.min(Math.max(ri, 0), cards.length - 1);
    }
    if (cards[ri]) selectEntry(cards[ri].dataset.id);
  }
  function toggleMute() {
    const v = $('#opVideo');
    /* 以「当前是否静音」为准：被自动播放策略压成静音的场合，点一下就是开声 */
    const turnOn = v.muted;
    sound.wanted = turnOn;
    sound.blocked = false;
    disarmUnmute();
    v.muted = !turnOn;
    if (turnOn && v.paused) playWithSound(v);
    syncSoundUI();
  }
  const fmtTime = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    return '00:' + String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  };

  function bind() {
    $$('#tabs button').forEach(b => b.addEventListener('click', () => openInfo(b.dataset.tab)));
    /* MV 列表用事件委托：renderInfo 会重建列表，逐行绑定会失效 */
    $('#infoBody').addEventListener('click', ev => {
      const row = ev.target.closest && ev.target.closest('.mv-row');
      if (!row) return;
      const list = (state.current && state.current.mvs) || [];
      const mv = list.find(m => m.id === row.dataset.mv);
      if (mv) playMV(mv);
    });
    $('#infoClose').addEventListener('click', closeInfo);
    $('#filterBtn').addEventListener('click', () => toggleFilter());
    $('#resetFilter').addEventListener('click', () => {
      state.filter = { text: '', tag: '' };
      $('#searchInput').value = '';
      $$('#chips button').forEach(x => x.setAttribute('aria-pressed', 'false'));
      applyFilter();
    });
    $('#searchInput').addEventListener('input', e => { state.filter.text = e.target.value; applyFilter(); });
    $('#starBtn').addEventListener('click', toggleFav);
    $('#muteBtn').addEventListener('click', toggleMute);
    $('#replayBtn').addEventListener('click', () => { const v = $('#opVideo'); v.currentTime = 0; playWithSound(v); });
    $('#playCover').addEventListener('click', () => {
      $('#playCover').classList.remove('show');
      playWithSound($('#opVideo'));
      if ($('#opVideo').paused) setStatus('浏览器阻止了自动播放，请再点一次播放', true);
    });
    $('#selectRail').addEventListener('click', () => openDossier());
    $('#dsClose').addEventListener('click', () => { openDossier(false); $('#selectRail').focus({ preventScroll: true }); });
    $('#soundHint').addEventListener('click', e => {
      e.stopPropagation();
      const v = $('#opVideo');
      sound.wanted = true;
      sound.blocked = false;
      disarmUnmute();
      v.muted = false;
      if (v.paused) playWithSound(v);
      syncSoundUI();
    });
    $('#backBtn').addEventListener('click', () => {
      const ev = new CustomEvent('animesection:back', { bubbles: true });
      document.dispatchEvent(ev);
      emit('back', { current: state.current });
      /* 返回来源桌面：与站点其它板块保持一致的淡出转场
         ?from=desk 时回书桌，其余情况回圆桌 */
      const fromDesk = new URLSearchParams(location.search).get('from') === 'desk';
      document.body.style.transition = 'opacity .42s ease';
      document.body.style.opacity = '0';
      setTimeout(() => {
        location.href = fromDesk ? '../desk.html?resume=1' : '../index.html?from=anime';
      }, 420);
    });
    $('#wallViewport').addEventListener('scroll', () => {
      const t = $('#wallViewport').scrollTop;
      $('#backdrop').style.transform = 'scale(1.06) translateY(' + (-t * 0.025) + 'px)';
    }, { passive: true });
    /* 时间码跟随视频事件，暂停时不空转 DOM（取代原先 250ms 常驻定时器） */
    $('#opVideo').addEventListener('timeupdate', () => {
      $('#timecode').textContent = fmtTime($('#opVideo').currentTime);
    });

    document.addEventListener('keydown', e => {
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (e.key === 'Escape') { openDossier(false); closeInfo(); toggleFilter(false); document.activeElement.blur(); }
        return;
      }
      switch (e.key) {
        case 'ArrowDown': step(0, 1); e.preventDefault(); break;
        case 'ArrowUp': step(0, -1); e.preventDefault(); break;
        case 'ArrowRight': step(1, 0); e.preventDefault(); break;
        case 'ArrowLeft': step(-1, 0); e.preventDefault(); break;
        case 'Enter': openInfo(); break;
        case 'Escape': openDossier(false); closeInfo(); toggleFilter(false); break;
        case 'd': openDossier(); break;
        case 'f': toggleFilter(); break;
        case 'm': toggleMute(); break;
      }
    });
  }

  /* ---------- 对外接口 ---------- */
  window.AnimeSectionAPI = {
    version: 1,
    list: () => state.entries.slice(),
    current: () => state.current,
    dossier: (open) => openDossier(open),
    sound: (on) => { sound.wanted = !!on; sound.blocked = false; disarmUnmute(); $('#opVideo').muted = !on; syncSoundUI(); },
    mediaPolicy: () => state.data && state.data.mediaPolicy,
    select: (id) => selectEntry(id),
    mv: (id) => {
      const list = (state.current && state.current.mvs) || [];
      const mv = id ? list.find(m => m.id === id) : list[0];
      if (mv) playMV(mv);
      return mv || null;
    },
    playingMV: () => state.mv,
    filter: (o) => { state.filter = Object.assign({ text: '', tag: '' }, o || {}); applyFilter(); },
    setAdapter: (a) => { Repo.adapter = a || null; return init(true); },
    setMediaAdapter: (a) => { Media.adapter = a || null; if (state.current) applyMedia(state.current); },
    on: (evt, cb) => { (state.listeners[evt] = state.listeners[evt] || []).push(cb); return () => {
      state.listeners[evt] = (state.listeners[evt] || []).filter(f => f !== cb);
    }; },
    refresh: () => init(true)
  };

  async function init(force) {
    try {
      const data = await Repo.load();
      state.data = data;
      state.entries = data.entries || [];
      buildChips();
      applyFilter();
      const first = state.visible.find(e => e.status === 'confirmed') || state.visible[0];
      if (first) selectEntry(first.id, { instant: true, force: !!force });
      syncSoundUI();
      emit('ready', { count: state.entries.length, source: Repo.adapter ? 'adapter' : 'data/anime.json' });
    } catch (err) {
      setStatus('数据加载失败：' + err.message, true);
      $('#npTitle').textContent = '数据未就绪';
      console.error(err);
    }
  }

  bind();
  init(false);
})();
