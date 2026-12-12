// 静态站点渲染：把 data/history/*.json 渲染成 site/
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, ensureDir, readJSON, weekdayCN } from './lib/util.js';

const esc = (s = '') =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const fmtNum = (n) => {
  if (n >= 10000) return (n / 1000).toFixed(0) + 'k';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
};

const LANG_COLOR = {
  TypeScript: '#3178c6', JavaScript: '#f1e05a', Python: '#3572A5', Java: '#b07219',
  Go: '#00ADD8', Rust: '#dea584', 'C++': '#f34b7d', C: '#555555', 'C#': '#178600',
  Vue: '#41b883', Svelte: '#ff3e00', HTML: '#e34c26', CSS: '#563d7c', Shell: '#89e051',
  Ruby: '#701516', PHP: '#4F5D95', Swift: '#F05138', Kotlin: '#A97BFF', Dart: '#00B4AB',
  'Jupyter Notebook': '#DA5B0B', MDX: '#fcb32c', SCSS: '#c6538c', Lua: '#000080',
};

function svgIcon(name, size = 14) {
  const icons = {
    star: '<path d="M12 3l2.9 6.1 6.6.9-4.8 4.6 1.2 6.6L12 18.1 6.1 21.2l1.2-6.6L2.5 10l6.6-.9z"/>',
    fork: '<circle cx="6" cy="5" r="2.2"/><circle cx="18" cy="5" r="2.2"/><circle cx="12" cy="19" r="2.2"/><path d="M6 7.2v3a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4v-3M12 14.2v2.6"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2"/><path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M19 13.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5.5"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
    bookmark: '<path d="M6 4h12v16l-6-4-6 4z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/>',
    arrow: '<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>',
    home: '<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>',
    flame: '<path d="M12 3s5 4.5 5 9a5 5 0 0 1-10 0c0-1.5.5-3 1.5-4.2C9 9.5 10 11 11 11c1.5 0 1-3 1-8z"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    comment: '<path d="M21 11.5a8 8 0 0 1-8.5 8L4 21l1.5-5.5A8 8 0 1 1 21 11.5z"/>',
    eye: '<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>',
    trend: '<path d="M3 17l6-6 4 4 7-7"/><path d="M14 8h6v6"/>',
  };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ''}</svg>`;
}

function renderCard(item, mod, modulesConfig) {
  const m = modulesConfig.modules[mod] || { name: mod, color: '#888' };
  const isRepo = item.kind === 'repo';
  const owner = isRepo ? item.repo.split('/')[0] : item.source;
  const name = isRepo ? item.repo.split('/')[1] : '';
  const searchHay = [item.title, item.titleZh, item.description, item.summary, item.summaryZh, item.source, item.language, (item.topics || []).join(' '), (item.tags || []).join(' ')]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const displayTitle = isRepo ? null : item.titleZh || item.title;
  const titleHtml = isRepo
    ? `<span style="color:var(--muted)">${esc(owner)}/</span>${esc(name)}`
    : esc(displayTitle);
  const subtitleHtml =
    !isRepo && item.titleZh && item.titleZh !== item.title
      ? `<div class="card-subtitle" title="${esc(item.title)}">${esc(item.title)}</div>`
      : '';

  const badges = [];
  // 三个徽章各司其职、不重复：NEW=今天首次出现；爆发中/增长快=星速；新项目=创建不足 30 天
  if (item.isNewToday) badges.push('<span class="badge new">NEW</span>');
  if (isRepo && item.starVelocity >= 500) badges.push('<span class="badge hot">爆发中</span>');
  else if (isRepo && item.starVelocity >= 150) badges.push('<span class="badge up">↑ 增长快</span>');
  // 「新项目」只在没有星速徽章时补位，避免右侧堆满
  if (isRepo && item.repoAge != null && item.repoAge <= 30 && !item.starVelocity) {
    badges.push('<span class="badge">新项目</span>');
  }
  // 多源共振：同一件事被多家媒体报道，说明值得关注
  if (item.topicCount >= 2) {
    badges.push(`<span class="badge multi" title="同一话题的报道数量">${item.topicCount} 家报道</span>`);
  }

  const avatar = isRepo && item.ownerAvatar
    ? `<img class="avatar" src="${esc(item.ownerAvatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">`
    : '';

  const topLeft = isRepo
    ? `${avatar}<span class="owner">${esc(owner)}</span>`
    : `<span class="source-tag">${svgIcon('flame', 12)}<b>${esc(item.source)}</b></span>`;

  const desc = item.summaryZh || item.description || item.summary || '';
  const rawDesc = isRepo ? item.description : item.summary;
  const showRaw = rawDesc && item.summaryZh && item.summaryZh !== rawDesc && /[a-zA-Z]{12}/.test(rawDesc) && !/[\u4e00-\u9fff]/.test(rawDesc);

  const tagChips = [];
  if (isRepo && item.language) {
    const c = LANG_COLOR[item.language] || '#8b949e';
    tagChips.push(`<span class="tag lang"><i style="background:${c}"></i>${esc(item.language)}</span>`);
  }
  for (const t of (item.tags || []).slice(0, 4)) tagChips.push(`<span class="tag">${esc(t)}</span>`);

  const links = [];
  links.push(
    `<a class="link-btn primary" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${svgIcon(isRepo ? 'external' : 'link', 13)}${isRepo ? 'GitHub' : '阅读原文'}</a>`
  );
  if (isRepo && item.homepage) {
    links.push(
      `<a class="link-btn" href="${esc(item.homepage)}" target="_blank" rel="noopener noreferrer">${svgIcon('external', 13)}官网</a>`
    );
  }
  if (item.hnUrl) {
    links.push(
      `<a class="link-btn" href="${esc(item.hnUrl)}" target="_blank" rel="noopener noreferrer">${svgIcon('flame', 13)}讨论 ${item.comments || 0}</a>`
    );
  }

  // ---- 卡片底部信息条：有真实数据就展示，没有就如实标注，不伪造 ----
  const metaParts = [];
  if (isRepo) {
    metaParts.push(`<span class="source-tag" title="GitHub Star 数">${svgIcon('star', 12)} <b>${fmtNum(item.stars)}</b></span>`);
    if (item.starVelocity) {
      metaParts.push(`<span class="source-tag vel" title="平均每天新增 Star">↑${item.starVelocity}/天</span>`);
    }
    if (item.forks) metaParts.push(`<span class="source-tag" title="Fork 数">${svgIcon('fork', 12)} ${fmtNum(item.forks)}</span>`);
    if (item.repoAge != null) {
      metaParts.push(`<span class="source-tag" title="仓库创建至今">${item.repoAge < 1 ? '今日新建' : `${item.repoAge} 天`}</span>`);
    }
  } else {
    // 文章：优先真实热度，其次阅读量，最后退化为时效（不编造）
    if (item.points != null) {
      metaParts.push(`<span class="source-tag hot" title="Hacker News 热度">${svgIcon('flame', 12)} <b>${fmtNum(item.points)}</b> 分</span>`);
    }
    if (item.comments != null) {
      metaParts.push(`<span class="source-tag" title="评论数">${svgIcon('comment', 12)} ${fmtNum(item.comments)}</span>`);
    }
    if (item.views != null) {
      metaParts.push(`<span class="source-tag" title="阅读量">${svgIcon('eye', 12)} ${fmtNum(item.views)}</span>`);
    }
    if (item.publishedAge != null) {
      metaParts.push(`<span class="source-tag" title="发布时间">${svgIcon('clock', 12)} ${item.publishedAge < 1 ? '今天' : `${item.publishedAge} 天前`}</span>`);
    }
    // 没有任何互动数据时，明确标注「无公开数据」，避免读者误以为热度为 0
    if (item.points == null && item.views == null) {
      metaParts.push(`<span class="source-tag dim" title="该来源的 RSS 不提供阅读量">无公开热度</span>`);
    }
  }
  const statsHtml = metaParts.join('');

  const relatedHtml =
    item.related && item.related.length
      ? `<div class="related">${svgIcon('flame', 11)}<span>同一话题 ${item.topicCount || item.related.length + 1} 篇：</span>${item.related
          .map((r) => `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc((r.titleZh || r.title).slice(0, 28))}</a>`)
          .join('<i>·</i>')}</div>`
      : '';

  return `
      <article class="card${item.importance ? ` imp-${item.importance}` : ''}" data-id="${esc(item.id)}" data-module="${esc(mod)}" data-kind="${item.kind}"
        data-score="${(item.score || 0).toFixed(4)}" data-stars="${item.stars || 0}"
        data-velocity="${item.starVelocity || 0}"
        data-rank="${{ top: 2, high: 1, normal: 0 }[item.importance] || 0}"
        data-time="${esc(item.publishedAt || item.pushedAt || item.generatedAt || '')}"
        data-search="${esc(searchHay)}" style="--mod-color:${m.color}">
        <div class="card-top">
          ${topLeft}
          <span class="spacer"></span>
          ${badges.join('')}
        </div>
        <h3 class="card-title"><a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${titleHtml}</a></h3>
        ${subtitleHtml}
        <p class="card-desc zh">${esc(desc)}</p>
        ${showRaw ? `<p class="card-desc en" style="-webkit-line-clamp:2;margin-top:-4px">${esc(String(rawDesc).slice(0, 180))}</p>` : ''}
        ${tagChips.length ? `<div class="tags">${tagChips.join('')}</div>` : '<div style="height:6px"></div>'}
        ${relatedHtml}
        ${statsHtml ? `<div class="card-meta">${statsHtml}</div>` : ''}
        <div class="card-foot">
          ${links.join('')}
          <span class="spacer"></span>
          <button class="copy-btn" data-url="${esc(item.url)}" title="复制链接">${svgIcon('copy', 12)}<span>复制</span></button>
          <button class="fav-btn" data-id="${esc(item.id)}" title="收藏">${svgIcon('bookmark', 13)}</button>
        </div>
      </article>`;
}

function renderModule(mod, items, modulesConfig) {
  const m = modulesConfig.modules[mod] || { name: mod, en: '', icon: '•', color: '#888', desc: '' };
  return `
    <section class="module" id="mod-${esc(mod)}" data-module="${esc(mod)}" style="--mod-color:${m.color}">
      <div class="module-head">
        <div class="module-titles">
          <h2 class="module-name">${esc(m.name)} <span class="module-en">${esc(m.en)}</span></h2>
          <div class="module-desc">${esc(m.desc)}</div>
        </div>
        <div class="module-count">${items.length} 条</div>
      </div>
      <div class="grid">${items.map((it) => renderCard(it, mod, modulesConfig)).join('')}</div>
    </section>`;
}

function renderPage({ edition, modulesConfig, archiveList, isLatest, prevDate, nextDate }) {
  const date = edition.date;
  const stats = edition.stats || {};
  // 兜底：历史数据可能没有 generatedAt（旧版本写的），new Date(undefined) 会得到
  // Invalid Date，Intl.format 直接抛 RangeError 把整页渲染搞崩。
  const generated = edition.generatedAt ? new Date(edition.generatedAt) : new Date(date + 'T00:00:00Z');
  const validGenerated = Number.isFinite(generated.getTime()) ? generated : new Date();
  const genStr = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(validGenerated);

  // 今日精选：优先「重要度高 + 有真实热度」的条目，而不是单纯按内部分数
  const picks = [];
  const pickModules = new Set();
  const pickSources = new Set();
  const RANK = { top: 2, high: 1, normal: 0 };
  const scored = [...edition.items].sort((a, b) => {
    const d = (RANK[b.importance] || 0) - (RANK[a.importance] || 0);
    if (d) return d;
    return (b.points || 0) - (a.points || 0) || b.score - a.score;
  });
  // 第一轮：每个模块最多 2 条，来源尽量不重复
  for (const it of scored) {
    if (picks.length >= 8) break;
    const modCount = [...picks].filter((p) => p.module === it.module).length;
    if (modCount >= 2) continue;
    if (pickSources.has(it.source) && picks.length < 6) continue;
    picks.push(it);
    pickModules.add(it.module);
    pickSources.add(it.source);
  }
  // 不足 8 条时放宽
  for (const it of scored) {
    if (picks.length >= 8) break;
    if (!picks.includes(it)) picks.push(it);
  }

  // 空态兜底：order 为空（用户把领域全禁用了）时不能出现 byModule[undefined]，
  // 也不能让条目凭空消失——统一收进「未分类」桶。
  //
  // Round 1 P1-3 修正：原实现把「module 不在 order 里」的条目塞进 renderOrder[0]
  // （当前是 hot），等于让被删领域的历史内容冒充热点。现在统一进 UNCAT。
  const order = (modulesConfig && Array.isArray(modulesConfig.order) ? modulesConfig.order : []).filter(Boolean);
  const modMeta = (modulesConfig && modulesConfig.modules) || {};
  const UNCAT = 'uncategorized';
  // 未分类要有中文显示名 / 图标 / 说明，不能把英文 id 甩给用户
  const UNCAT_META = { name: '未分类', en: 'Uncategorized', icon: '◌', color: '#8b93a7', desc: '所属领域已被删除或禁用，这些内容暂时没有归属' };
  const renderOrder = order.length ? order : [UNCAT];
  const byModule = {};
  for (const mod of renderOrder) byModule[mod] = [];
  for (const it of edition.items) {
    // 归属领域不存在 → 进未分类（而不是冒充 order[0]）
    const mod = byModule[it.module] ? it.module : UNCAT;
    if (!byModule[mod]) byModule[mod] = [];
    byModule[mod].push(it);
  }
  // 未分类桶只在真有内容时才出现在渲染顺序里
  if (byModule[UNCAT] && byModule[UNCAT].length && renderOrder.indexOf(UNCAT) === -1) renderOrder.push(UNCAT);
  for (const mod of renderOrder) {
    if (!byModule[mod]) byModule[mod] = [];
    byModule[mod].sort((a, b) => b.score - a.score);
  }

  const metaOf = (mod) => modMeta[mod] || (mod === UNCAT ? UNCAT_META : { color: '#888888', name: mod, en: '', icon: '•', desc: '' });

  const modChips = renderOrder
    .filter((mod) => byModule[mod].length)
    .map((mod) => {
      const m = metaOf(mod);
      return `<button class="chip" data-module="${esc(mod)}"><span class="dot" style="color:${m.color}"></span>${esc(m.name)}<span class="num">${byModule[mod].length}</span></button>`;
    })
    .join('');

  const archiveOptions = archiveList
    .map((d) => `<option value="${d === archiveList[0] ? 'index.html' : `archive/${d}.html`}"${d === date ? ' selected' : ''}>${d}${d === archiveList[0] ? ' · 最新' : ''}</option>`)
    .join('');

  const sourceList = (stats.sources || []).join(' · ');

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>互联网雷达 · ${date} ${weekdayCN(date)}</title>
<meta name="description" content="${date} 互联网热点、AI 新技术、GitHub 优质开源项目、PPT 与办公提效工具精选，每日更新。">
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='30' fill='none' stroke='%23c9a227' stroke-width='6'/></svg>">
<style>${fs.readFileSync(path.join(ROOT, 'src/template/site.css'), 'utf8')}</style>
</head>
<body id="top">
<div class="topbar">
  <div class="wrap topbar-inner">
    <a class="brand" href="index.html">
      <span class="brand-mark">◉</span>
      <span class="brand-text">
        <span class="brand-title">互联网雷达</span>
        <span class="brand-sub">Daily Radar</span>
      </span>
    </a>
    <span class="topbar-spacer"></span>
    <div class="search-box">
      ${svgIcon('search', 15)}
      <input id="search" type="search" placeholder="搜索项目、工具、关键词…" autocomplete="off" spellcheck="false">
      <span class="kbd">/</span>
    </div>
    <select class="archive-select" id="archive" title="历史归档">
      ${archiveOptions}
    </select>
    <button class="icon-btn" id="favToggle" title="只看收藏">
      ${svgIcon('bookmark', 16)}<span class="fav-count" id="favCount">0</span>
    </button>
    <button class="icon-btn" id="themeBtn" title="切换主题"></button>
  </div>
</div>

<main class="wrap">
  <section class="hero">
    <div class="hero-top">
      <h1 class="hero-date"><small>${isLatest ? 'TODAY · 每日更新' : 'ARCHIVE · 历史归档'}</small>${date.replace(/-/g, ' / ')}</h1>
      <div class="hero-meta">
        <div class="hero-tagline">${weekdayCN(date)} · 互联网热点与开源好物</div>
        <div class="hero-stamp">更新于 ${genStr} · 耗时 ${((edition.durationMs || 0) / 1000).toFixed(0)}s</div>
      </div>
    </div>

    <div class="stat-row">
      <div class="stat"><div class="stat-num">${stats.total || 0}<span>条</span></div><div class="stat-label">今日收录</div></div>
      <div class="stat"><div class="stat-num">${stats.repos || 0}<span>个</span></div><div class="stat-label">开源项目</div></div>
      <div class="stat"><div class="stat-num">${stats.newToday || 0}<span>条</span></div><div class="stat-label">首次出现</div></div>
      <div class="stat"><div class="stat-num">${(stats.sources || []).length}<span>个</span></div><div class="stat-label">信息来源</div></div>
    </div>

    ${picks.length ? `<div class="picks">
      <div class="picks-head">今日精选 Top ${picks.length}</div>
      <div class="picks-list">
        ${picks.map((p, i) => {
          // 精选条目右侧标注真实指标：仓库给星数/星速，文章给热度或时效
          let metric = '';
          if (p.kind === 'repo') {
            metric = p.starVelocity ? `★${fmtNum(p.stars)} · ↑${p.starVelocity}/天` : `★${fmtNum(p.stars)}`;
          } else if (p.points != null) {
            metric = `${fmtNum(p.points)} 分`;
          } else if (p.publishedAge != null) {
            metric = p.publishedAge < 1 ? '今天' : `${p.publishedAge} 天前`;
          }
          return `<a class="pick" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">
          <span class="pick-idx">${String(i + 1).padStart(2, '0')}</span>
          <span class="pick-title">${esc(p.kind === 'repo' ? p.repo : p.title)}</span>
          ${metric ? `<span class="pick-metric">${esc(metric)}</span>` : ''}
          <span class="pick-mod" style="color:${metaOf(p.module).color}">${esc(metaOf(p.module).name)}</span>
        </a>`;
        }).join('')}
      </div>
    </div>` : ''}

    ${!isLatest ? `<div class="archive-banner">${svgIcon('clock', 14)} 你正在查看 ${date} 的归档内容，<a href="index.html">回到最新一期 →</a></div>` : ''}
  </section>

  <nav class="modnav">
    <div class="modnav-inner">
      <button class="chip active" data-module="all"><span class="dot"></span>全部<span class="num">${stats.total || 0}</span></button>
      ${modChips}
    </div>
  </nav>

  <div class="toolbar">
    <div class="seg">
      <button data-kind="all" class="active">全部</button>
      <button data-kind="repo">开源项目</button>
      <button data-kind="article">资讯文章</button>
    </div>
    <div class="seg">
      <button data-sort="heat" class="active">按热度</button>
      <button data-sort="velocity">按涨星速度</button>
      <button data-sort="stars">按 Star</button>
      <button data-sort="new">按时间</button>
    </div>
    <span class="legend">
      <span class="legend-item"><i class="bar top"></i>重要</span>
      <span class="legend-item"><i class="bar high"></i>较重要</span>
    </span>
    <span class="toolbar-spacer"></span>
    <span class="result-hint" id="resultHint"></span>
  </div>

  ${renderOrder.filter((mod) => byModule[mod].length).map((mod) => renderModule(mod, byModule[mod], { ...modulesConfig, modules: Object.fromEntries(renderOrder.map((k) => [k, metaOf(k)])) })).join('')}

  <div class="empty" id="empty">
    <div class="empty-mark">◌</div>
    <h3>没有匹配的内容</h3>
    <p>换个关键词，或点左上角「全部」重置筛选</p>
  </div>

  <footer class="footer">
    <div class="footer-row">
      <div>
        <div style="color:var(--text-soft);margin-bottom:6px">互联网雷达 · 每天自动采集一次</div>
        <div>数据来自公开 API 与 RSS，版权归原作者所有；本站仅做聚合与摘要。</div>
        <div style="margin-top:6px">${prevDate ? `<a href="${isLatest ? `archive/${prevDate}.html` : `archive/${prevDate}.html`}">← ${prevDate}</a>` : ''} ${nextDate ? `<a href="archive/${nextDate}.html" style="margin-left:14px">${nextDate} →</a>` : ''}</div>
      </div>
      <div class="sources">
        来源：${esc(sourceList)}
      </div>
    </div>
  </footer>
</main>

<button class="to-top" id="toTop" title="回到顶部">${svgIcon('arrow', 16)}</button>
<div class="toast" id="toast"></div>
<script>${fs.readFileSync(path.join(ROOT, 'src/template/site.js'), 'utf8')}</script>
</body>
</html>`;
}

export async function renderSite({ historyDir, siteDir, modulesConfig }) {
  ensureDir(siteDir);
  ensureDir(path.join(siteDir, 'archive'));

  const files = fs
    .readdirSync(historyDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .reverse();

  if (!files.length) throw new Error('没有历史数据可渲染');

  const editions = files.map((f) => readJSON(path.join(historyDir, f))).filter(Boolean);
  const archiveList = editions.map((e) => e.date); // 新 → 旧

  let latestWritten = false;
  for (let i = 0; i < editions.length; i++) {
    const edition = editions[i];
    const isLatest = i === 0;
    const prevDate = editions[i + 1]?.date || null;
    const nextDate = editions[i - 1]?.date || null;
    const html = renderPage({ edition, modulesConfig, archiveList, isLatest, prevDate, nextDate });

    if (isLatest) {
      fs.writeFileSync(path.join(siteDir, 'index.html'), html, 'utf8');
      latestWritten = true;
    } else {
      fs.writeFileSync(path.join(siteDir, 'archive', `${edition.date}.html`), html, 'utf8');
    }
  }

  // 归档索引页
  const indexRows = editions
    .map((e) => `<li><a href="${e.date === editions[0].date ? 'index.html' : `archive/${e.date}.html`}">
      <span class="d">${e.date}</span><span class="w">${weekdayCN(e.date)}</span>
      <span class="s">${e.stats?.total || 0} 条 · ${e.stats?.repos || 0} 个开源项目</span></a></li>`)
    .join('');

  const archiveHtml = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>归档 · 互联网雷达</title>
<style>${fs.readFileSync(path.join(ROOT, 'src/template/site.css'), 'utf8')}
.archive-list{list-style:none;padding:0;margin:26px 0}
.archive-list li{border-bottom:1px solid var(--line)}
.archive-list a{display:flex;align-items:baseline;gap:18px;padding:16px 6px;transition:.16s}
.archive-list a:hover{background:var(--panel);padding-left:14px}
.archive-list .d{font-family:var(--serif);font-size:22px;min-width:150px}
.archive-list .w{font-size:12px;color:var(--muted);letter-spacing:.16em;min-width:44px}
.archive-list .s{font-size:12.5px;color:var(--muted);font-family:var(--mono)}
</style></head>
<body><div class="topbar"><div class="wrap topbar-inner">
<a class="brand" href="index.html"><span class="brand-mark">◉</span><span class="brand-text"><span class="brand-title">互联网雷达</span><span class="brand-sub">Daily Radar</span></span></a>
<span class="topbar-spacer"></span><a class="link-btn" href="index.html">← 返回最新</a>
</div></div>
<main class="wrap"><section class="hero"><h1 class="hero-date"><small>ARCHIVE</small>全部历史</h1>
<div class="hero-tagline" style="margin-top:10px">共 ${editions.length} 期 · 每天自动更新</div></section>
<ul class="archive-list">${indexRows}</ul>
<footer class="footer">互联网雷达 · 自动聚合互联网热点与开源项目</footer></main></body></html>`;

  fs.writeFileSync(path.join(siteDir, 'archive', 'index.html'), archiveHtml, 'utf8');

  return { written: latestWritten, count: editions.length };
}
