#!/usr/bin/env node
/**
 * 校验 docs/API.md 里写的每条路由在 src/server.js 里都真实存在。
 *
 * 为什么要这个脚本：上一版 API.md 里挂了 3 条**不存在**的接口
 * （/api/jobs/:id/events、/api/ai/expand-keywords、/api/wishlist），
 * 还有 2 条路径写错（领域推荐源的真实路径是
 * /api/domains/:id/suggested-feeds，不是 /api/domain-feeds/suggest）。
 * 文档和代码对不上比没有文档更糟——照着写代码会直接 404。
 *
 * 用法：node scripts/verify-apidoc.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const doc = fs.readFileSync('docs/API.md', 'utf8');
const server = fs.readFileSync('src/server.js', 'utf8');

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; failures.push(name + (extra ? '  → ' + extra : '')); }
}

// 收集文档里的路由
const docRoutes = [];
for (const m of doc.matchAll(/^- (GET|POST|PUT|DELETE|PATCH) (\/api\/[^\s{?]+)/gm)) {
  docRoutes.push({ method: m[1], path: m[2], raw: m[0].trim() });
}

ok('文档里至少记录了 50 条路由', docRoutes.length >= 50, String(docRoutes.length));

/**
 * 判断一条文档路由在 server.js 里是否存在。
 *
 * 两种真实写法：
 *   if (method === 'POST' && p === '/api/collect')
 *   const m = p.match(/^\/api\/domains\/([^/]+)\/trial$/)
 *
 * 归一化思路：把两边都变成「段数组」，参数段统一记成 ':id' 再逐段比。
 * 一开始我用字符串拼正则字面量去 includes，转义层数一多就错，
 * 结果 9 条真实存在的 :id 路由全被判成不存在（假红）。改成逐段比就稳了。
 */
function routeSegs(p) {
  return String(p).split('/').filter(Boolean);
}

/** 从 server.js 里抽出所有 p.match(/^...$/) 的段数组 */
const MATCH_ROUTES = (function () {
  const out = [];
  for (const line of server.split('\n')) {
    const m = line.match(/p\.match\(\/\^(.+?)\$\/\)/);
    if (!m) continue;
    let src = m[1];
    // 转义斜杠还原
    src = src.replace(/\\\//g, '/');
    // ([^/]+) → :id
    src = src.replace(/\(\[\^\/\]\+\)/g, ':id');

    // 处理可选组：/api/jobs/:id(/events)?
    // 要生成**两条**路由（带和不带该段），不能简单删掉——
    // 第一版直接 replace 掉可选组，结果 /api/jobs/:id/events 被判成不存在（假红）。
    const opt = src.match(/^(.*)\(([^)]+)\)\?$/);
    if (opt) {
      out.push(routeSegs(opt[1]));
      out.push(routeSegs(opt[1] + opt[2]));
    } else {
      out.push(routeSegs(src));
    }
  }
  return out;
})();

function segsEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    // 任一侧是参数段就算匹配
    if (a[i] === ':id' || b[i] === ':id') continue;
    // 参数段也可能写成别的名字
    if (a[i].startsWith(':') || b[i].startsWith(':')) continue;
    return false;
  }
  return true;
}

function existsInServer(r) {
  // 1) 精确路径
  if (server.includes("'" + r.path + "'")) return true;

  // 2) 逐段比对所有 p.match 路由
  const want = routeSegs(r.path).map(function (s) {
    return s.startsWith(':') ? ':id' : s;
  });
  for (const got of MATCH_ROUTES) {
    if (segsEqual(want, got)) return true;
  }

  // 3) 前缀匹配（如 /api/media/search?query，文档写成无参数形式）
  if (server.includes("'" + r.path + "/")) return true;
  return false;
}

const missing = [];
for (const r of docRoutes) {
  if (!existsInServer(r)) missing.push(r.method + ' ' + r.path);
}

ok('★ 文档里所有路由在 server.js 里都真实存在', missing.length === 0,
  missing.length ? missing.length + ' 条不存在：' + missing.slice(0, 6).join(', ') : '');

// 反向检查：server.js 里有、文档里没提的（只提示，不算失败）
const docSet = new Set(docRoutes.map(function (r) { return r.path; }));
const undocumented = [];
for (const m of server.matchAll(/p\s*===\s*'(\/api\/[^']+)'/g)) {
  if (!docSet.has(m[1])) undocumented.push(m[1]);
}
for (const line of server.split('\n')) {
  const m = line.match(/p\.match\(\/\^(.+?)\$\/\)/);
  if (!m) continue;
  const norm = m[1].replace(/\(\[\^\/\]\+\)/g, ':id').replace(/\\\//g, '/');
  if (!docSet.has(norm)) undocumented.push(norm);
}
const uniqUndoc = [...new Set(undocumented)];

console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
console.log('文档路由 ' + docRoutes.length + ' 条，代码里有但文档没写 ' + uniqUndoc.length + ' 条');
if (uniqUndoc.length) {
  console.log('（未记录的路由不算失败，供补文档时参考）');
  for (const u of uniqUndoc.slice(0, 20)) console.log('  · ' + u);
}
if (fail) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  · ' + f);
  process.exitCode = 1;
}
