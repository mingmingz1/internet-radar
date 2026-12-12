// AI 驱动的发现：模型给关键词，我们查 GitHub 并返回候选
import path from 'node:path';
import { CONFIG_DIR, fetchJSON, log, readJSON, sleep } from './util.js';

const API = 'https://api.github.com';
const GAP_MS = 2200;

function authHeaders() {
  // 也支持从 install.json 读 token（界面里填过的）
  let token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!token) {
    try {
      // ESM 环境没有 require()，直接读配置文件
      const cfg = readJSON(path.join(CONFIG_DIR, 'install.json'), null) || {};
      token = cfg.githubToken || '';
    } catch (e) { /* 忽略 */ }
  }
  const h = { accept: 'application/vnd.github+json', 'user-agent': 'internet-radar-discover' };
  if (token) h.authorization = 'Bearer ' + token;
  return h;
}

/** 把 AI 给的关键词转成 GitHub 搜索式 */
export function buildQuery(keyword, opts) {
  const o = opts || {};
  const parts = [];
  const kw = String(keyword || '').trim();

  // 关键词本身：多词加引号精确匹配，单词直接放
  if (kw) {
    if (/\s/.test(kw) && !/[":]/.test(kw)) parts.push('"' + kw + '"');
    else parts.push(kw);
  }
  if (o.topic) parts.push('topic:' + o.topic);
  if (o.language) parts.push('language:' + o.language);

  // 时间窗与星数门槛统一走 compileQueryLimits（与正式采集同一份实现）
  return compileQueryLimits(parts.join(' '), o);
}

/**
 * 把「时间窗」和「星数门槛」编译进一条 GitHub 查询式。
 *
 * 试采（discover.js）和正式采集（github.js）都必须调这一个函数 ——
 * 原来是各写一段，于是同一领域、同一关键词、windowDays=3650 时：
 *   试采 → created:>=2026-09-13（90 天，因为关键词里已有 created: 就整个跳过）
 *   正式 → created:>=2016-12-14（3650 天，无条件剥掉再覆盖）
 * 两条路径给出不同的结果，用户没法信任任何一个。
 *
 * 优先级（PM 裁决）：
 *   **关键词自带 created: 时，windowDays 不生效。**
 *   用户写的 `created:>=2025-01-01` 是明确意图，windowDays 只是兜底。
 *   默认覆盖等于静默丢弃用户写的东西，UI 上还看不出来。
 *
 * @param {string} kw     原始关键词（可能已含 created: / stars:）
 * @param {object} opts   { days, minStars }
 * @returns {string}      编译后的查询式
 */
export function compileQueryLimits(kw, opts) {
  const o = opts || {};
  const base = String(kw == null ? '' : kw).trim();
  const parts = base ? [base] : [];

  // 时间窗：关键词里已经写了 created: 就尊重用户，不再覆盖
  if (!/\bcreated:/.test(base)) {
    const days = Number(o.days || 90);
    const d = new Date(Date.now() - days * 86400000);
    parts.push('created:>=' + d.toISOString().slice(0, 10));
  }
  // 星数门槛：同样尊重关键词里已有的 stars:
  // 用 ?? 而不是 ||：minStars: 0 是合法配置（「不设星数门槛」），
  // 用 || 会把它吞成 50，导致「领域级门槛 0」实际变成「★≥50」。
  if (!/\bstars:/.test(base)) parts.push('stars:>=' + (o.minStars ?? 50));

  return parts.join(' ');
}

/** 用 AI 提供的关键词搜 GitHub，返回精简候选（不跑完整流水线） */
export async function discoverByKeywords(keywords, opts) {
  const o = opts || {};
  const list = (Array.isArray(keywords) ? keywords : [keywords]).filter(Boolean).slice(0, o.maxQueries || 6);
  const perPage = Math.min(Number(o.perPage || 12), 30);
  const out = [];
  const seen = new Set();
  const errors = [];

  for (let i = 0; i < list.length; i++) {
    const kw = list[i];
    const q = buildQuery(kw, o);
    if (i > 0) await sleep(GAP_MS);
    try {
      const url = API + '/search/repositories?q=' + encodeURIComponent(q)
        + '&sort=' + (o.sort || 'stars') + '&order=desc&per_page=' + perPage;
      const json = await fetchJSON(url, { timeout: 20000, retries: 1, headers: authHeaders() });
      const items = json.items || [];
      for (const r of items) {
        if (seen.has(r.full_name)) continue;
        if (r.stargazers_count < (o.minStars ?? 50)) continue;
        seen.add(r.full_name);
        out.push({
          fullName: r.full_name,
          name: r.name,
          url: r.html_url,
          description: (r.description || '').slice(0, 240),
          stars: r.stargazers_count,
          forks: r.forks_count,
          language: r.language || '',
          topics: (r.topics || []).slice(0, 6),
          pushedAt: r.pushed_at,
          createdAt: r.created_at,
          license: r.license && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : '',
          homepage: r.homepage || '',
          matchedKeyword: kw,
          query: q
        });
      }
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      errors.push(kw + ': ' + msg);
      log('  ! 关键词「' + kw + '」查询失败：' + msg);
      // 限流：等一分钟重试一次
      if (/403|rate limit/i.test(msg)) {
        await sleep(62000);
        try {
          const url2 = API + '/search/repositories?q=' + encodeURIComponent(q)
            + '&sort=' + (o.sort || 'stars') + '&per_page=' + perPage;
          const j2 = await fetchJSON(url2, { timeout: 20000, retries: 0, headers: authHeaders() });
          for (const r of (j2.items || [])) {
            if (seen.has(r.full_name) || r.stargazers_count < (o.minStars ?? 50)) continue;
            seen.add(r.full_name);
            out.push({
              fullName: r.full_name, name: r.name, url: r.html_url,
              description: (r.description || '').slice(0, 240),
              stars: r.stargazers_count, forks: r.forks_count,
              language: r.language || '', topics: (r.topics || []).slice(0, 6),
              pushedAt: r.pushed_at, createdAt: r.created_at,
              license: r.license && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : '',
              homepage: r.homepage || '', matchedKeyword: kw, query: q
            });
          }
          errors.pop();
        } catch (e2) { /* 重试也失败，保留错误 */ }
      }
    }
  }

  // 按星数排序，同分看最近推送
  out.sort(function (a, b) {
    if (b.stars !== a.stars) return b.stars - a.stars;
    return String(b.pushedAt || '').localeCompare(String(a.pushedAt || ''));
  });

  return {
    keywords: list,
    total: out.length,
    errors: errors,
    items: out
  };
}

/** 给 AI 的上下文：当前模块结构 + 最近收录，帮助它想出好关键词 */
export function keywordContext(modules, recentTitles) {
  return {
    modules: modules,
    recentTitles: (recentTitles || []).slice(0, 20),
    hints: [
      '关键词用英文效果最好，GitHub 的 repo name / description 以英文为主',
      '单个核心名词比长句好，如 "pdf converter" 优于 "a tool that converts pdf"',
      '可以带技术栈：language:rust、topic:cli',
      '可多个关键词并行，每个词会单独查询'
    ]
  };
}
