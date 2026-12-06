// MCP 共用的检索与安装封装
import path from 'node:path';
import fs from 'node:fs';
import { DATA_DIR, readJSON, today } from './util.js';
import { install, planInstall, listInstalled, loadConfig } from './installer.js';

const HISTORY_DIR = path.join(DATA_DIR, 'history');
const MODULES_FILE = path.join(DATA_DIR, '..', 'config', 'modules.json');

// ===== 同义词表：把用户 / AI 的说法映射到数据里真实存在的词 =====
const SYNONYMS = {
  pdf: ['pdf', 'document', '电子书', 'reader'],
  word: ['word', 'docx', 'document'],
  excel: ['excel', 'xlsx', '表格', 'spreadsheet', '表单'],
  ppt: ['ppt', 'slide', 'presentation', '演示', '幻灯片', 'deck', 'keynote', 'marp'],
  slide: ['slide', 'ppt', '演示', '幻灯片', 'presentation'],
  office: ['office', '办公', '文档', 'word', 'excel', 'ppt', 'wps'],
  转换: ['转换', 'convert', '导出', 'export', 'format'],
  转成: ['转换', 'convert', '导出', 'export'],
  convert: ['convert', '转换', '导出', 'export'],
  截图: ['截图', 'screenshot', 'ocr', '剪贴板', 'clipboard'],
  screenshot: ['screenshot', '截图', 'ocr'],
  笔记: ['笔记', 'note', 'notion', 'obsidian', 'logseq'],
  note: ['note', '笔记', 'notion', 'obsidian'],
  下载: ['下载', 'download', 'aria2', 'idm', 'youtube-dl', 'yt-dlp'],
  download: ['download', '下载', 'aria2', 'yt-dlp'],
  ai: ['ai', 'llm', 'gpt', 'agent', '大模型', '智能体', '生成式', 'claude', 'deepseek'],
  llm: ['llm', 'ai', 'gpt', '大模型', '模型', 'model'],
  agent: ['agent', '智能体', 'ai', 'dsh', 'mcp', 'automation'],
  命令行: ['cli', 'terminal', '命令行', 'shell', 'tui', '终端'],
  cli: ['cli', 'terminal', '命令行', 'shell', 'tui'],
  编辑器: ['editor', 'ide', '编辑器', 'vim', 'neovim', 'vscode', 'code'],
  editor: ['editor', 'ide', '编辑器', 'vim', 'vscode', 'code'],
  数据库: ['database', '数据库', 'sql', 'postgres', 'mysql', 'sqlite', 'redis'],
  database: ['database', '数据库', 'sql', 'postgres', 'mysql'],
  前端: ['frontend', '前端', 'react', 'vue', 'svelte', 'css', 'tailwind'],
  react: ['react', 'vue', '前端', 'frontend', 'next', 'nuxt'],
  视频: ['video', '视频', 'ffmpeg', '剪辑', '播放器', 'player'],
  video: ['video', '视频', 'ffmpeg', 'player'],
  音频: ['audio', '音频', '音乐', 'music', 'ffmpeg', '录音'],
  图片: ['image', '图片', '照片', 'photo', '压缩', 'compress', '格式转换'],
  image: ['image', '图片', 'photo', 'compress'],
  压缩: ['压缩', 'zip', '7z', 'rar', 'compress', 'archive'],
  搜索: ['search', '搜索', '检索', 'find', 'grep', 'ripgrep'],
  search: ['search', '搜索', 'find', 'grep', 'ripgrep'],
  效率: ['productivity', '效率', '提效', 'automation', 'workflow', '自动化'],
  productivity: ['productivity', '效率', 'automation', 'workflow'],
  监控: ['monitor', '监控', '性能', 'performance', 'benchmark', 'top', 'htop'],
  monitor: ['monitor', '监控', 'performance', 'benchmark'],
  安全: ['security', '安全', '加密', 'encrypt', '密码', 'password', 'vault'],
  security: ['security', '安全', 'encrypt', 'vault'],
  网络: ['network', '网络', 'proxy', '代理', 'dns', '抓包', 'capture'],
  network: ['network', '网络', 'proxy', 'dns', 'capture'],
  云: ['cloud', '云', 'kubernetes', 'k8s', 'docker', '容器', 'container'],
  docker: ['docker', 'kubernetes', 'k8s', 'container', '容器', '云原生'],
  测试: ['test', '测试', 'testing', 'e2e', 'unit'],
  test: ['test', '测试', 'testing', 'e2e'],
  部署: ['deploy', '部署', 'ci', 'cd', 'devops', 'pipeline'],
  deploy: ['deploy', '部署', 'devops', 'ci'],
  mcp: ['mcp', 'model context protocol', 'agent', 'dsh'],
  dsh: ['deepseek', 'harness', 'dsh', 'deepseek harness', 'mcp'],
  java: ['java', 'spring', 'springboot', 'jvm', 'kotlin', 'javaweb'],
  spring: ['spring', 'springboot', 'java', 'javaweb', 'boot'],
  rust: ['rust', 'cargo', 'crates', 'rustlang'],
  go: ['go', 'golang'],
  python: ['python', 'pip', 'pypi'],
  git: ['git', 'github', '版本控制', 'version control', 'diff', 'commit'],
  markdown: ['markdown', 'md', 'mdx', '文档'],
  api: ['api', 'rest', 'graphql', '接口', 'sdk'],
  docker: ['docker', 'kubernetes', 'k8s', '容器', 'container', '云原生', 'cloud'],
};

// 停用词：查询里出现但无区分度，直接丢弃
const STOPWORDS = new Set([
  '的', '了', '把', '在', '是', '和', '与', '有', '个', '我', '你', '要', '能', '可以', '帮', '找',
  '一个', '一下', '吗', '呢', '啊', '吧', '这个', '那个', '什么', '怎么', '如何', '有没有', '没有',
  '哪些', '哪个', '推荐', '介绍', '想要', '需要', '请', '给我', '告诉', '想看', '看看',
  '工具', '软件', '程序', '东西', '项目', '应用', 'app', 'tool', 'tools',
  'a', 'an', 'the', 'to', 'for', 'of', 'and', 'or', 'is', 'it', 'that', 'this', 'with',
  'i', 'we', 'you', 'my', 'me', 'some', 'any', 'good', 'best', 'find', 'need', 'want'
]);

// 低区分度词：命中后只给很低分数，避免污染排序
const LOW_VALUE = new Set(['用', '做', '支持', '功能', '使用', '进行', '通过', '基于', '实现']);

// 泛化标签：几乎所有条目都有，不能用来区分
const GENERIC_TAGS = new Set(['开源', '有官网', '中文文档', '设计', 'AI', '后端', '前端', '提效', '工具']);

export function listEditions() {
  if (!fs.existsSync(HISTORY_DIR)) return [];
  return fs.readdirSync(HISTORY_DIR)
    .filter(function (f) { return /^\d{4}-\d{2}-\d{2}\.json$/.test(f); })
    .sort().reverse()
    .map(function (f) {
      const d = readJSON(path.join(HISTORY_DIR, f), null);
      return {
        date: f.replace('.json', ''),
        total: d && d.stats ? d.stats.total : 0,
        repos: d && d.stats ? d.stats.repos : 0,
        articles: d && d.stats ? d.stats.articles : 0
      };
    });
}

/**
 * 数据新鲜度：MCP 每个检索类工具都会带上它。
 * 目的是让调用方（AI）能自己判断「该不该去采集」，而不是拿到空结果就编答案。
 */
export function editionStatus() {
  const all = listEditions();
  const latest = all[0] || null;
  const todayStr = today();
  const isToday = !!(latest && latest.date === todayStr);
  let ageDays = null;
  if (latest) {
    const a = Date.parse(latest.date + 'T00:00:00Z');
    const b = Date.parse(todayStr + 'T00:00:00Z');
    if (Number.isFinite(a) && Number.isFinite(b)) ageDays = Math.round((b - a) / 86400000);
  }
  return {
    latestDate: latest ? latest.date : null,
    latestTotal: latest ? latest.total : 0,
    today: todayStr,
    hasTodayData: isToday,
    staleDays: ageDays,
    editions: all.length,
    noDataAtAll: all.length === 0
  };
}

export function loadEditionData(date) {
  const all = listEditions();
  const d = date || (all[0] && all[0].date);
  if (!d) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('日期格式应为 YYYY-MM-DD');
  return readJSON(path.join(HISTORY_DIR, d + '.json'), null);
}

export function listModules() {
  const m = readJSON(MODULES_FILE, null);
  if (!m || !m.order) return [];
  return m.order.map(function (k) {
    return { key: k, name: (m.modules[k] && m.modules[k].name) || k, desc: (m.modules[k] && m.modules[k].desc) || '' };
  });
}

function slim(it) {
  return {
    kind: it.kind,
    module: it.module,
    title: it.titleZh || it.title,
    titleEn: it.title !== (it.titleZh || it.title) ? it.title : '',
    summary: (it.summaryZh || it.summary || it.description || '').slice(0, 320),
    url: it.url,
    fullName: it.fullName || '',
    stars: it.stars || 0,
    language: it.language || '',
    tags: it.tags || [],
    source: it.source || '',
    publishedAt: it.publishedAt || ''
  };
}

/** 把一句话拆成「同义词组」：每组内任一词命中即算 */
export function expandQuery(query) {
  const q = String(query || '').toLowerCase().trim();
  if (!q) return [];

  // 1) 先按标点和空白切
  const chunks = q.split(/[\s,、，。；;／/|]+/).filter(Boolean);

  // 2) 每个 chunk 再按「拉丁字母 vs 中文」边界切开，这样 "把pdf转成word" → [把, pdf, 转成, word]
  const tokens = [];
  for (const c of chunks) {
    const segs = c.match(/[a-z0-9][a-z0-9._-]*|[\u4e00-\u9fa5]+/g) || [];
    for (const s of segs) {
      if (/^[\u4e00-\u9fa5]+$/.test(s) && s.length > 3) {
        // 长中文串：先找里面是否含已知同义词 key
        const found = [];
        for (const key of Object.keys(SYNONYMS)) {
          if (/^[\u4e00-\u9fa5]+$/.test(key) && s.indexOf(key) !== -1) found.push(key);
        }
        if (found.length) {
          tokens.push.apply(tokens, found);
          // 剩余片段只保留「含已知词」的，丢掉"找个能""的工具"这类碎片
          let rest = s;
          found.forEach(function (k) { rest = rest.split(k).join('|'); });
          for (const seg of rest.split(/[|]+/).filter(Boolean)) {
            if (seg.length >= 2 && seg.length <= 4 &&
                Object.keys(SYNONYMS).some(function (k) { return seg.indexOf(k) !== -1; })) {
              tokens.push(seg);
            }
          }
        } else {
          // 没有已知词：整串 + 二字滑窗
          tokens.push(s);
          for (let i = 0; i + 2 <= s.length; i++) tokens.push(s.slice(i, i + 2));
        }
      } else {
        tokens.push(s);
      }
    }
  }

  const groups = [];
  const seen = new Set();
  for (const t of tokens) {
    if (!t || STOPWORDS.has(t)) continue;
    if (LOW_VALUE.has(t)) continue;
    if (t.length < 2 && !/[a-z0-9]/.test(t)) continue;

    const syn = SYNONYMS[t] || [];
    const group = [t].concat(syn.filter(function (s) { return s !== t && s.length >= 2; }));
    const key = t;
    if (seen.has(key)) continue;
    seen.add(key);
    groups.push(group);
  }
  return groups;
}

/** 给单条数据打分：标题命中权重最高 */
export function matchScore(item, groups) {
  const title = [item.title, item.titleZh].filter(Boolean).join(' ').toLowerCase();
  const tags = (item.tags || [])
    .filter(function (t) { return !GENERIC_TAGS.has(t); })
    .join(' ').toLowerCase();
  const repo = [item.fullName, item.repo].filter(Boolean).join(' ').toLowerCase();
  const desc = [item.description, item.summary, item.summaryZh].filter(Boolean).join(' ').toLowerCase().slice(0, 600);

  let score = 0;
  let hitCount = 0;
  const hits = [];

  for (const group of groups) {
    let best = 0;
    let matchedWord = '';
    for (const w of group) {
      const wl = w.toLowerCase();
      if (title.indexOf(wl) !== -1) { if (best < 10) { best = 10; matchedWord = w; } }
      else if (tags.indexOf(wl) !== -1) { if (best < 5) { best = 5; matchedWord = w; } }
      else if (repo.indexOf(wl) !== -1) { if (best < 3) { best = 3; matchedWord = w; } }
      else if (desc.indexOf(wl) !== -1) { if (best < 2) { best = 2; matchedWord = w; } }
    }
    if (best > 0) {
      score += best;
      hitCount++;
      if (matchedWord && hits.length < 6 && hits.indexOf(matchedWord) === -1) hits.push(matchedWord);
    }
  }

  // 覆盖率加成：命中的组越多，越相关
  if (groups.length > 1 && hitCount > 1) {
    score = score * (1 + (hitCount / groups.length) * 0.5);
  }
  // 仓库加分：用户通常想找能装的东西
  if (item.kind === 'repo') score *= 1.15;
  // 星数微调
  if (item.stars > 5000) score *= 1.05;

  return { score: Math.round(score * 10) / 10, hits: hits };
}

export function searchItems(args) {
  const a = args || {};
  const ed = loadEditionData(a.date);
  if (!ed) return { date: null, total: 0, items: [], query: a.query || '' };

  const rawQuery = String(a.query || '').trim();
  const groups = expandQuery(rawQuery);
  const mods = Array.isArray(a.modules) ? a.modules : [];
  const limit = Math.min(Number(a.limit || 20), 100);
  const minScore = typeof a.minScore === 'number' ? a.minScore : 1;

  const scored = [];
  (ed.items || []).forEach(function (it) {
    if (a.kind && it.kind !== a.kind) return;
    if (mods.length && mods.indexOf(it.module) === -1) return;

    if (!groups.length) {
      scored.push({ it: it, score: 1, hits: [] });
      return;
    }
    const r = matchScore(it, groups);
    if (r.score >= minScore) scored.push({ it: it, score: r.score, hits: r.hits });
  });

  scored.sort(function (x, y) {
    if (y.score !== x.score) return y.score - x.score;
    return (y.it.stars || 0) - (x.it.stars || 0);
  });

  if (a.sort === 'stars') scored.sort(function (x, y) { return (y.it.stars || 0) - (x.it.stars || 0); });

  const items = scored.slice(0, limit).map(function (s) {
    const o = slim(s.it);
    o.relevance = s.score;
    if (s.hits && s.hits.length) o.matchedOn = s.hits;
    return o;
  });

  return {
    query: rawQuery,
    date: ed.date,
    total: scored.length,
    returned: items.length,
    freshness: editionStatus(),
    items: items
  };
}

export function getItem(fullName) {
  const all = listEditions();
  for (const e of all) {
    const ed = readJSON(path.join(HISTORY_DIR, e.date + '.json'), null);
    if (!ed) continue;
    const hit = (ed.items || []).find(function (it) { return (it.fullName || it.repo) === fullName; });
    if (hit) return Object.assign(slim(hit), { date: e.date });
  }
  return null;
}

/** 跨全部历史搜索（AI 找老项目时用） */
export function searchAll(args) {
  const a = args || {};
  const groups = expandQuery(a.query || '');
  const limit = Math.min(Number(a.limit || 20), 100);
  const seen = new Set();
  const scored = [];

  for (const e of listEditions()) {
    const ed = readJSON(path.join(HISTORY_DIR, e.date + '.json'), null);
    if (!ed) continue;
    for (const it of (ed.items || [])) {
      const key = it.fullName || it.url;
      if (seen.has(key)) continue;
      if (a.kind && it.kind !== a.kind) continue;
      seen.add(key);
      if (!groups.length) {
        scored.push({ it: it, score: 1, hits: [], date: e.date });
        continue;
      }
      const r = matchScore(it, groups);
      if (r.score >= 1) scored.push({ it: it, score: r.score, hits: r.hits, date: e.date });
    }
  }

  scored.sort(function (x, y) { return y.score - x.score; });
  return {
    query: a.query || '',
    total: scored.length,
    freshness: editionStatus(),
    items: scored.slice(0, limit).map(function (s) {
      const o = slim(s.it);
      o.relevance = s.score;
      o.firstSeenDate = s.date;
      if (s.hits.length) o.matchedOn = s.hits;
      return o;
    })
  };
}

export async function installTool(fullName) {
  return await install({ fullName: fullName }, {});
}

export async function planTool(fullName) {
  return await planInstall({ fullName: fullName }, loadConfig());
}

export function installedTools() {
  return listInstalled();
}
