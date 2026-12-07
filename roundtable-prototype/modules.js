/* =========================================================================
   站点模块注册表 —— 两个桌面（圆桌 index.html / 纸面桌 desk.html）共用
   唯一真源：新增板块只改这里，两边的入口、名称、去向同时生效。
   字段：
     key      模块键，与圆桌 SEATS 的 key 一一对应
     name     中文名
     en       英文小标（纸面桌卡片用）
     desc     一句话
     kind     'page' 独立页面 | 'inline' 圆桌页内覆层
     href     独立页面路径（相对项目根）
     open     页内覆层的打开函数名（挂在 window 上）
     tone     进入后的视觉基调，纸面桌用来提示"换个房间"
     live     卡片右上角的数据胶囊文案（静态兜底，真实数字见 desk-summary.js）
   ========================================================================= */
(function () {
  const LIST = [
    { key: 'novel', name: '小说', en: 'FICTION', desc: '十六程战火，从黑石滩到荒原焦土',
      kind: 'inline', open: 'openNovel', tone: 'ink', live: '16 程' },
    { key: 'food', name: '美食', en: 'RECEIPTS', desc: '味蕾的足迹，贵州与东北 · 食单与茶事',
      kind: 'page', href: '../food/index.html', tone: 'paper', live: '115 道' },
    { key: 'poem', name: '诗集', en: 'VERSE', desc: '一些不成集的诗句',
      kind: 'inline', open: 'openPoem', tone: 'paper', live: '31 首' },
    { key: 'paper', name: '论文', en: 'PAPERS', desc: '研究与写作',
      kind: 'page', href: 'papers.html', tone: 'paper', live: '4 篇' },
    { key: 'shelf', name: '书架', en: 'SHELF', desc: '读过与在读的书',
      kind: 'inline', open: 'openShelf', tone: 'wood', live: '68 本' },
    { key: 'photo', name: '摄影', en: 'PHOTO', desc: '取景器里的世界',
      kind: 'inline', open: 'openPH', tone: 'dark', live: '160 帧' },
    { key: 'track', name: '足迹', en: 'TRACK', desc: '去过的城，走过的路',
      kind: 'inline', open: 'openFP', tone: 'map', live: '14 城' },
    { key: 'game', name: '游戏', en: 'GAMES', desc: '战绩、截图与虚拟摄影',
      kind: 'inline', open: 'openGP', tone: 'dark', live: '136 款' },
    { key: 'anime', name: '动漫', en: 'ANIME', desc: '追过的番与收藏',
      kind: 'page', href: 'anime/index.html', tone: 'tape', live: '53 带' },
    { key: 'music', name: '音乐', en: 'MUSIC', desc: '私藏的循环歌单',
      kind: 'page', href: 'music.html', tone: 'modern', live: '411 首' },
    { key: 'sports', name: '运动', en: 'SPORTS', desc: '汗水与自律',
      kind: 'page', href: 'sports/index.html', tone: 'dark', live: '3 卷' },
    { key: 'tech', name: '电子产品', en: 'DEVICES', desc: '桌面上的装备',
      kind: 'page', href: 'electronics.html', tone: 'silver', live: '32 件' },
    { key: 'profession', name: '专业', en: 'PROFILE', desc: '主修与所长',
      kind: 'page', href: 'profession.html', tone: 'black', live: '758 检查' }
  ];

  const MAP = {};
  LIST.forEach(m => { MAP[m.key] = m; });

  /* 生成跳转地址：自动带上来源与主题，子页面据此决定"返回哪张桌子" */
  function href(key, from) {
    const m = MAP[key];
    if (!m || m.kind !== 'page') return '';
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    const theme = (document.documentElement.dataset.theme === 'light') ? 'day' : 'night';
    q.set('theme', theme);
    return m.href + (m.href.indexOf('?') >= 0 ? '&' : '?') + q.toString();
  }

  window.SITE = {
    list: LIST,
    map: MAP,
    href: href,
    get: k => MAP[k] || null
  };
})();
