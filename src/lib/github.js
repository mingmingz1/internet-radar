// GitHub 采集：按模块的搜索查询 + 最近新建的潜力项目
// 注意：未认证的搜索接口限制约 10 次/分钟，这里串行 + 间隔 + 403 退避
import { fetchJSON, log, sleep, today } from './util.js';

const API = 'https://api.github.com';
const SEARCH_GAP_MS = 7000;

function authHeaders() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const headers = { accept: 'application/vnd.github+json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

function normalizeRepo(r, module, extra = {}) {
  return {
    kind: 'repo',
    module,
    repo: r.full_name,
    title: r.name,
    fullName: r.full_name,
    url: r.html_url,
    homepage: r.homepage && r.homepage.startsWith('http') ? r.homepage : '',
    description: r.description || '',
    stars: r.stargazers_count || 0,
    forks: r.forks_count || 0,
    issues: r.open_issues_count || 0,
    language: r.language || '',
    topics: r.topics || [],
    license: r.license?.spdx_id && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : '',
    pushedAt: r.pushed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ownerAvatar: r.owner?.avatar_url || '',
    source: 'GitHub',
    ...extra,
  };
}

async function searchRepos(q, { sort = 'stars', perPage = 25 } = {}) {
  const url = `${API}/search/repositories?q=${encodeURIComponent(q)}&sort=${sort}&order=desc&per_page=${perPage}`;
  const json = await fetchJSON(url, { timeout: 25000, retries: 2, headers: authHeaders() });
  return json.items || [];
}

/** 带 403 退避的搜索：限流时等一分钟再试一次 */
async function searchWithBackoff(q, opts) {
  try {
    return await searchRepos(q, opts);
  } catch (err) {
    if (/403/.test(err.message)) {
      log(`    ↳ 触发限流，等待 65s 后重试一次`);
      await sleep(65000);
      return await searchRepos(q, opts);
    }
    throw err;
  }
}

export async function collectGitHub(config, options) {
  const opt = options || {};
  const gh = config.github || {};
  const collected = [];
  const seen = new Set();
  const errors = [];
  const queries = [...(gh.queries || [])];

  // AI 动态生成的查询：优先插到最前面，保证一定被执行（限流时也能拿到关键结果）
  if (Array.isArray(opt.extraQueries) && opt.extraQueries.length) {
    const injected = opt.extraQueries.map(function (q) {
      if (typeof q === 'string') return { module: opt.defaultModule || 'tech', q: q, sort: 'stars', perPage: 25, fromAI: true };
      return { module: q.module || opt.defaultModule || 'tech', q: q.q, sort: q.sort || 'stars', perPage: q.perPage || 25, fromAI: true };
    }).filter(function (q) { return q.q; });
    queries.unshift.apply(queries, injected);
  }

  // 「新鲜」查询：按创建时间窗口 + 星速筛选，这才是「新项目 / 星数激增」的来源。
  // 支持多个时间窗（7 天 / 30 天 / 90 天），每窗单独打标。
  if (gh.fresh?.enabled) {
    const windows = gh.fresh.windows || [7, 30, 90];
    for (const days of windows) {
      const since = today(-days);
      queries.push({
        module: gh.fresh.module || 'tech',
        q: (gh.fresh.q || 'created:>={since} stars:>={minStars}')
          .replace('{since}', since)
          .replace('{minStars}', String(gh.fresh.minStars ?? 200)),
        sort: 'stars',
        perPage: gh.fresh.perPage || 40,
        fresh: true,
        freshWindow: days,
      });
    }
  }

  // 逐查询明细：供关键词效果统计使用（哪个词真的抓到了东西）。
  // 不传 opt.onQueryDone 时行为与原来完全一致，不影响任何现有调用方。
  const queryStats = [];
  const onQueryDone = typeof opt.onQueryDone === 'function' ? opt.onQueryDone : null;

  for (let i = 0; i < queries.length; i++) {
    const query = queries[i];
    if (i > 0) await sleep(SEARCH_GAP_MS);
    // 领域级时间窗（Round 2 C3 第二轮）：把 windowDays 编译进 created:>=，
    // 覆盖关键词里写死的日期。不打通的话「时间窗」输入框只是个装饰品——
    // 用户设了 3650 天，正式采集仍然按关键词里的 created:>=2025-xx-xx 搜。
    if (query.windowDays != null && Number(query.windowDays) > 0) {
      const days = Math.min(3650, Math.round(Number(query.windowDays)));
      const since = today(-days);
      // 先去掉已有的 created: 限定，再补上领域自己的（重复限定会被 GitHub 判为无效查询）
      query.q = String(query.q).replace(/\bcreated:[^\s]+/g, ' ').replace(/\s+/g, ' ').trim();
      query.q = query.q + ' created:>=' + since;
    }
    try {
      const items = await searchWithBackoff(query.q, {
        sort: query.sort,
        perPage: query.perPage || 20,
      });
      let added = 0;
      const names = [];
      const addedItems = [];
      // 领域级星数门槛优先于全局 minStars（Round 2 C3）：
      // 垂直领域的仓库本来就小众，用全局 120 星会把整个领域清空。
      const minStars = query.minStars != null ? Number(query.minStars) : (gh.minStars ?? 100);
      for (const r of items) {
        if (r.stargazers_count < minStars) continue;
        if (seen.has(r.full_name)) continue;
        seen.add(r.full_name);
        const norm = normalizeRepo(r, query.module, {
          ...(query.fresh ? { fresh: true, freshWindow: query.freshWindow } : {}),
        });
        collected.push(norm);
        names.push(r.full_name);
        addedItems.push(norm);
        added++;
      }
      log(`  GitHub «${query.q}» → ${added} 个`);
      // names/items 是「这个查询贡献的仓库」，供上层算「最终入选率」和试采用
      const stat = { module: query.module || '', q: query.q, raw: items.length, added: added, names: names, items: addedItems, ok: true };
      queryStats.push(stat);
      if (onQueryDone) onQueryDone(stat);
    } catch (err) {
      errors.push(`github:${query.q}: ${err.message}`);
      log(`  GitHub «${query.q}» 失败：${err.message}`);
      const stat = { module: query.module || '', q: query.q, raw: 0, added: 0, names: [], items: [], ok: false, error: err.message };
      queryStats.push(stat);
      if (onQueryDone) onQueryDone(stat);
    }
  }

  return { items: collected, errors, queryStats };
}

/** 仓库年龄（天），从 created_at 算起 */
export function repoAgeDays(item) {
  if (!item.createdAt) return 9999;
  return Math.max(0, (Date.now() - Date.parse(item.createdAt)) / 86400000);
}

/**
 * 星速：平均每天涨多少星。这是「星数激增」的核心指标，
 * 老牌项目用累计星数永远压制新项目，必须用速度而非存量。
 */
export function starVelocity(item) {
  const stars = item.stars || 0;
  const age = Math.max(repoAgeDays(item), 1);
  return stars / age;
}

/**
 * GitHub 条目「今日热度」。
 * 设计原则：新鲜度是门槛不是加分项——超过 90 天的项目再怎么高星也不该霸榜。
 */
export function repoHeat(item) {
  const age = repoAgeDays(item);
  const vel = starVelocity(item);
  const stars = item.stars || 0;

  // 星速分：log 压缩，1000 星/天 ≈ 满分
  const velScore = Math.min(1, Math.log10(vel + 1) / 3);
  // 存量分：仅作辅助，权重低
  const starScore = Math.min(1, Math.log10(stars + 10) / 5.5);
  // 推送活跃度
  const pushDays = item.pushedAt ? (Date.now() - Date.parse(item.pushedAt)) / 86400000 : 999;
  const activity = pushDays < 1 ? 1 : pushDays < 3 ? 0.9 : pushDays < 7 ? 0.75 : pushDays < 30 ? 0.5 : 0.15;
  // 新鲜度门：越老衰减越狠
  const freshness = age <= 7 ? 1 : age <= 30 ? 0.95 : age <= 60 ? 0.85 : age <= 90 ? 0.7 : age <= 180 ? 0.45 : age <= 365 ? 0.28 : 0.12;

  const base = velScore * 0.5 + starScore * 0.18 + activity * 0.32;
  return Math.min(1, Math.max(0, base * freshness));
}
