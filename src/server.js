// Radar Hub：本地服务（零依赖，Node 原生 http）
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, CONFIG_DIR, DATA_DIR, ensureDir, readJSON, today, writeJSON } from './lib/util.js';
import {
  loadConfig, saveConfig, planInstall, install, listInstalled, removeInstall, validateConfig,
  isInside, readState, runInstalled, findExecutable, analyzeProject
} from './lib/installer.js';
import { createJob, emit, finish, fail, getJob, listJobs, subscribe, prune, cancel, setAbort, isRunning } from './lib/jobs.js';
import { publicAiConfig, saveAiConfig, testAi, loadAiConfig, isAiReady } from './lib/ai.js';
import { auditAsset, auditFile } from './lib/audit.js';
import { reviewMedia, describeMedia } from './lib/media-ai.js';
import { searchMovies, movieFiles, collectionStats, ARCHIVE_COLLECTIONS } from './lib/movies.js';
import {
  SOURCES as MEDIA_SOURCES, searchMedia, downloadMedia, listLibrary as listMediaLibrary,
  removeMedia, openMedia, mediaRoot
} from './lib/media.js';
import {
  listFavorites, addFavorite, removeFavorite,
  listSearches, recordSearch, clearSearches, topSearches,
  listWatches, addWatch, removeWatch, matchWatches,
  listWishes, addWish, removeWish,
  listReads, markRead, unmarkRead, clearReads, readStatsOf,
  listBriefs, addBriefs, updateBrief, removeBrief
} from './lib/user.js';
import { collectingNow, tryAcquirePending, finishPending } from './lib/lock.js';
import {
  loadDomains, saveDomains, getDomain, listEnabledDomains,
  addDomain, updateDomain, removeDomain,
  addKeyword, removeKeyword, updateKeyword,
  deriveModulesConfig, deriveGithubQueries, classifyByDomains,
  DOMAINS_FILE, DOMAINS_VERSION,
  BUILTIN_GLOBAL_EXCLUDE, BUILTIN_HOT_PATTERNS, BUILTIN_LIFESTYLE_PATTERNS,
} from './lib/domains.js';
import { loadSynonyms, saveSynonyms, SYNONYMS_FILE, BUILTIN_SYNONYMS } from './lib/synonyms.js';
import { loadDomainRoots, saveDomainRoots, suggestRootKeywords, expandChineseRoots, BUILTIN_ROOTS } from './lib/domain-roots.js';
import { keywordEffectiveness, recordKeywordRun, loadKeywordStats, statsFor } from './lib/keyword-stats.js';
import { trialCollect } from './lib/trial.js';
import { diagnoseDomain } from './lib/diagnose.js';
import {
  loadFeeds, getFeed, addFeed, updateFeed, removeFeed,
  discoverFeeds, testFeed, restoreBuiltinFeeds, feedBelongsTo,
  healthOverview, verifyAllFeeds,
} from './lib/sources.js';
import {
  suggestFeedsForDomain, applySuggestedFeeds, verifyDomainFeeds,
  domainFeedsSummary, loadDomainFeeds, relatedDomains,
} from './lib/domain-feeds.js';
import {
  generateDigestForDate, loadDigest, digestStatus,
  buildDigestMaterial, saveAiDraft,
} from './lib/digest.js';
import { buildSummaryMaterial, saveAiSummaries } from './lib/summaries.js';
import { deriveHNQueries, resolveHNQueryCount } from './lib/feeds.js';
import {
  readWorkbench, saveWorkbench, touchWorkbench, resetWorkbench,
  exportBackup, importBackup, BUILTIN_QUOTES
} from './lib/workbench.js';
import { filesRoot, listFiles, readTextFile, fileAction, openWithSystem, fileForDownload } from './lib/workfiles.js';
import { NODE as MCP_NODE, MCP as MCP_SCRIPT, inspectClients, probeMcp, setupReport } from './lib/mcp-setup.js';
import { mcpCatalog } from './lib/mcp-catalog.js';
import { getPrompts, DUAL_TRACK } from './lib/prompts.js';

const PORT = Number(process.env.RADAR_PORT || 8790);
const HOST = '127.0.0.1';
const START = Date.now();
const WEB_DIR = path.join(ROOT, 'web', 'dist');
const HISTORY_DIR = path.join(DATA_DIR, 'history');
const VERSION = '2.4.0';
let mcpProbeCache = { at: 0, data: null };
async function cachedMcpProbe() {
  if (mcpProbeCache.data && Date.now() - mcpProbeCache.at < 30000) return mcpProbeCache.data;
  const d = await probeMcp();
  mcpProbeCache = { at: Date.now(), data: d };
  return d;
}
function readRoutineStatus() {
  return readJSON(path.join(DATA_DIR, 'routine.json'), null);
}
function startRoutine(force) {
  const script = path.join(ROOT, 'scripts', 'daily-routine.mjs');
  const args = [script];
  if (force) args.push('--force');
  try {
    const child = spawn(process.execPath, args, {
      cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
      env: Object.assign({}, process.env, { RADAR_CHANNEL: 'mcp' })
    });
    child.unref();
    return true;
  } catch (e) { return false; }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json'
};

function sendJSON(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store'
  });
  res.end(body);
}

function sendErr(res, code, message, errCode) {
  sendJSON(res, code, { error: { code: errCode || 'ERROR', message: message } });
}

async function readBody(req, limit) {
  const max = limit || 1048576;
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > max) throw new Error('请求体过大');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  return JSON.parse(text);
}

function listEditions() {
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

function loadEdition(date) {
  if (!date) {
    const all = listEditions();
    if (!all.length) return null;
    date = all[0].date;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日期格式应为 YYYY-MM-DD');
  return readJSON(path.join(HISTORY_DIR, date + '.json'), null);
}

/** 用子进程跑采集，实时把 stdout 转成任务事件 */
function runCollectJob(extraQueries, opts) {
  const extra = Array.isArray(extraQueries) ? extraQueries : [];
  const mode = (opts && opts.mode === 'ai') ? 'ai' : 'local';
  const prompt = (opts && opts.prompt) ? String(opts.prompt).slice(0, 500) : '';
  const job = createJob('collect', { extraQueries: extra.length, mode: mode, prompt: prompt });
  (async function () {
    try {
      const { spawn } = await import('node:child_process');
      emit(job, { phase: 'start', message: '开始采集…' + (extra.length ? `（附带 ${extra.length} 组临时关键词）` : '') });
      const env = Object.assign({}, process.env, { FORCE_COLOR: '0' });
      // 临时关键词通过环境变量传给子进程，避免多进程同时写 keywords.json 打架
      if (extra.length) env.RADAR_EXTRA_QUERIES = JSON.stringify(extra);
      // 标记渠道与采集方式：server 渠道 + local/ai 两种按钮语义
      env.RADAR_CHANNEL = 'server';
      env.RADAR_COLLECT_MODE = mode;
      if (prompt) env.RADAR_USER_PROMPT = prompt;
      // spawn 之前先占位，堵住「点了按钮但子进程还没起来」的并发窗口
      const slot = tryAcquirePending();
      if (!slot.ok) {
        const h = slot.holder;
        fail(job, new Error(
          h && h.pid
            ? '已有采集任务在运行（pid ' + h.pid + '，已进行 ' + h.runningSeconds + ' 秒）'
            : '已有采集任务正在启动，请稍候'
        ));
        return;
      }
      const child = spawn(process.execPath, [path.join(ROOT, 'src', 'run.js')], {
        cwd: ROOT, env: env, windowsHide: true
      });
      // 把占位锁补成真实 pid；spawn 失败则撤掉占位，避免锁泄漏
      child.on('error', function () { finishPending(null); });
      finishPending(child.pid);
      const onLine = function (buf) {
        String(buf).split(/\r?\n/).forEach(function (line) {
          const t = line.trim();
          if (!t) return;
          const m = t.match(/^\[(\d{2}:\d{2})\]\s*(.*)$/);
          emit(job, { phase: 'log', message: m ? m[2] : t, time: m ? m[1] : '' });
        });
      };
      child.stdout.on('data', onLine);
      child.stderr.on('data', onLine);
      // 注册中止：杀掉整个子进程树
      setAbort(job, function () {
        try {
          if (process.platform === 'win32') {
            // ESM 里没有 require()，必须用顶部 import 进来的 spawnSync
            spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true });
          } else {
            child.kill('SIGTERM');
          }
        } catch (e) {
          try { child.kill(); } catch (e2) {}
        }
      });
      const code = await new Promise(function (resolve) {
        child.on('close', resolve);
        child.on('error', function () { resolve(-1); });
      });
      if (job.status === 'cancelled') return;
      if (code === 0) finish(job, { code: code });
      else if (code === 3) fail(job, new Error('已有另一个采集任务在运行，本次已跳过'));
      else fail(job, new Error('采集进程退出码 ' + code));
    } catch (e) {
      fail(job, e);
    }
  })();
  return job;
}

function runInstallJob(fullName) {
  const job = createJob('install', { fullName: fullName });
  (async function () {
    try {
      emit(job, { phase: 'start', message: '准备安装 ' + fullName });
      const rec = await install({ fullName: fullName }, {
        onEvent: function (e) { if (isRunning(job)) emit(job, e); },
        shouldAbort: function () { return job.status !== 'running'; }
      });
      finish(job, rec);
    } catch (e) {
      if (job.status === 'cancelled') return;
      fail(job, e);
    }
  })();
  return job;
}

function sse(res, job) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  });
  const push = function (e) {
    // 结束信号：null（旧）或 {ok:...}（新）都要正确收尾
    if (e === null || (e && typeof e === 'object' && typeof e.ok === 'boolean')) {
      const tail = e && typeof e === 'object' ? JSON.stringify({ phase: 'end', ok: e.ok, error: e.error || null }) : null;
      if (tail) res.write('data: ' + tail + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.write('data: ' + JSON.stringify(e) + '\n\n');
  };
  job.events.forEach(push);
  const off = subscribe(job, push);
  const ping = setInterval(function () { res.write(': ping\n\n'); }, 15000);
  res.on('close', function () { off(); clearInterval(ping); });
}

/** 直出媒体文件，支持 Range 请求（浏览器 <video> 拖动进度条必需） */
function serveMediaFile(req, res, file) {
  const stat = fs.statSync(file);
  const total = stat.size;
  const ext = path.extname(file).toLowerCase();
  const MIME = {
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg',
    '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
    '.webp': 'image/webp', '.gif': 'image/gif', '.zip': 'application/zip'
  };
  const type = MIME[ext] || 'application/octet-stream';
  const range = req.headers.range;

  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Number(m[2]) : total - 1;
      if (start >= total || end >= total || start > end) {
        res.writeHead(416, { 'content-range': 'bytes */' + total });
        return res.end();
      }
      res.writeHead(206, {
        'content-type': type,
        'content-length': end - start + 1,
        'content-range': 'bytes ' + start + '-' + end + '/' + total,
        'accept-ranges': 'bytes',
        'cache-control': 'public, max-age=3600'
      });
      return fs.createReadStream(file, { start: start, end: end }).pipe(res);
    }
  }

  res.writeHead(200, {
    'content-type': type,
    'content-length': total,
    'accept-ranges': 'bytes',
    'cache-control': 'public, max-age=3600'
  });
  return fs.createReadStream(file).pipe(res);
}

function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  let file = path.join(WEB_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(WEB_DIR)) { sendErr(res, 403, '禁止访问'); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    // SPA 回退
    const idx = path.join(WEB_DIR, 'index.html');
    if (fs.existsSync(idx) && !path.extname(urlPath)) file = idx;
    else { sendErr(res, 404, '未找到：' + urlPath); return; }
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'cache-control': 'no-cache'
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async function (req, res) {
  const url = new URL(req.url || '/', 'http://' + HOST);
  const p = url.pathname;
  const method = req.method || 'GET';

  try {
    if (p.startsWith('/api/')) {
      if (method === 'GET' && p === '/api/mcp/catalog') {
        return sendJSON(res, 200, mcpCatalog());
      }
      if (method === 'GET' && p === '/api/health') {
        return sendJSON(res, 200, { ok: true, version: VERSION, node: process.version, uptime: Math.round((Date.now() - START) / 1000) });
      }
      if (method === 'GET' && p === '/api/config') {
        return sendJSON(res, 200, loadConfig());
      }
      // ---------- 选文件夹（Round 7 重做：直接弹 Windows 原生对话框） ----------
      //
      // 第一版我做了个「自己画的目录浏览器」（列子目录、点进去、上一级），
      // 用户反馈：太笨重，直接用系统原生选择器就行。确实——系统对话框有
      // 侧边栏、路径面包屑、新建文件夹，我这辈子也画不过它。
      //
      // 为什么必须走后端而不是浏览器原生 <input type="file" webkitdirectory>：
      // 浏览器出于安全限制**只给文件名，不给绝对路径**，而配置里要存绝对路径。
      // 所以由本机后端起一个 PowerShell 进程弹 Windows 的 FolderBrowserDialog，
      // 拿到真实路径再回给前端。
      //
      // 平台差异：
      //   · Windows → PowerShell + System.Windows.Forms.FolderBrowserDialog
      //   · 其它平台 → 返回 available:false，前端退回手输（不假装支持）
      if (method === 'POST' && p === '/api/fs/pick-dir') {
        if (process.platform !== 'win32') {
          return sendJSON(res, 200, {
            available: false,
            reason: '当前系统不支持原生文件夹对话框，请手动输入路径',
          });
        }
        const body = await readBody(req).catch(function () { return {}; });
        // 起始位置：优先用调用方给的当前值，没有就用用户主目录
        let initial = String((body && body.initial) || '').trim();
        if (initial === 'desktop' && process.env.USERPROFILE) initial = process.env.USERPROFILE + '\\Desktop';
        if (!initial) initial = process.env.USERPROFILE || 'C:\\';
        // 起始路径必须存在且是目录，否则对话框会弹在奇怪的地方
        try {
          if (!fs.existsSync(initial) || !fs.statSync(initial).isDirectory()) {
            initial = process.env.USERPROFILE || 'C:\\';
          }
        } catch { initial = process.env.USERPROFILE || 'C:\\'; }

        // 把路径里的单引号转义掉再拼进 PowerShell 单引号字符串，避免注入。
        // 路径来自用户配置，必须当不可信输入处理。
        const safeInitial = initial.replace(/'/g, "''");
        const script = [
          'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
          '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
          "$d.Description = '选择文件夹'",
          '$d.ShowNewFolderButton = $true',
          // UseDescriptionForTitle 让标题显示我们的说明，而不是「浏览文件夹」
          "$d.UseDescriptionForTitle = $true",
          "$d.SelectedPath = '" + safeInitial + "'",
          // 顶层窗口置顶，否则对话框可能被浏览器挡住
          '$f = New-Object System.Windows.Forms.Form',
          '$f.TopMost = $true',
          '$f.WindowState = "Minimized"',
          '$f.ShowInTaskbar = $false',
          'if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) {',
          '  Write-Output ("PICKED=" + $d.SelectedPath)',
          '} else {',
          '  Write-Output "CANCELLED"',
          '}',
          '$f.Dispose()',
        ].join('; ');

        const { spawn } = await import('node:child_process');
        const result = await new Promise(function (resolve) {
          const ps = spawn('powershell', ['-NoProfile', '-STA', '-Command', script], {
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          });
          let out = '';
          let errOut = '';
          // 用户在对话框上可能停留很久，给 5 分钟上限，避免进程永远挂着
          const timer = setTimeout(function () {
            try { ps.kill(); } catch { /* 已退出 */ }
            resolve({ ok: false, cancelled: false, reason: '选择超时（5 分钟）' });
          }, 300000);
          ps.stdout.on('data', function (c) { out += c.toString(); });
          ps.stderr.on('data', function (c) { errOut += c.toString(); });
          ps.on('close', function () {
            clearTimeout(timer);
            const picked = out.match(/PICKED=(.+)/);
          if (picked) {
            const p = picked[1].trim();
            return resolve({ ok: true, path: p, dir: p });
          }
            if (/CANCELLED/.test(out)) return resolve({ ok: false, cancelled: true });
            resolve({ ok: false, reason: (errOut || out || '对话框没有返回结果').slice(0, 300) });
          });
          ps.on('error', function (e) {
            clearTimeout(timer);
            resolve({ ok: false, reason: '起不了对话框进程：' + e.message });
          });
        });
        return sendJSON(res, 200, result);
      }
      // ---------- 目录浏览（保留：非 Windows 平台和手输校验用） ----------
      //
      // 安全边界（重要）：
      //   · 只列**目录**，不返回文件内容，也不返回文件列表（避免变成任意文件读取）
      //   · 路径必须存在且是目录，否则 400
      //   · 不做路径白名单——这是本机单用户工具，用户本来就能访问自己的盘。
      //     但绝不拼接进任何 shell 命令，也不读文件内容。
      if (method === 'GET' && p === '/api/fs/list-dir') {
        const target = url.searchParams.get('path') || '';
        try {
          // 空路径 → 返回「常用位置」（各盘符根 + 用户主目录），作为选择器的起点
          if (!target.trim()) {
            const places = [];
            const home = process.env.USERPROFILE || process.env.HOME || '';
            if (home) places.push({ name: '用户主目录', path: home });
            for (const ch of 'CDEFGH') {
              const drive = ch + ':\\';
              try { if (fs.existsSync(drive) && fs.statSync(drive).isDirectory()) places.push({ name: ch + ' 盘', path: drive }); }
              catch { /* 该盘不可访问就跳过 */ }
            }
            return sendJSON(res, 200, { path: '', parent: null, dirs: places, places: true });
          }
          const abs = path.resolve(target);
          const st = fs.statSync(abs);
          if (!st.isDirectory()) return sendErr(res, 400, '这个路径不是文件夹', 'NOT_A_DIR');
          const entries = fs.readdirSync(abs, { withFileTypes: true })
            .filter(function (e) { return e.isDirectory() && !e.name.startsWith('.'); })
            .map(function (e) { return { name: e.name, path: path.join(abs, e.name) }; })
            .sort(function (a, b) { return a.name.localeCompare(b.name, 'zh'); });
          // 到盘符根时 parent 为 null，前端据此禁用「上一级」
          const parent = path.dirname(abs) === abs ? null : path.dirname(abs);
          return sendJSON(res, 200, { path: abs, parent: parent, dirs: entries.slice(0, 500) });
        } catch (e) {
          return sendErr(res, 400, '打不开这个文件夹：' + (e.code === 'ENOENT' ? '路径不存在' : e.message), 'LIST_FAILED');
        }
      }
      if (method === 'POST' && p === '/api/config') {
        const body = await readBody(req);
        try { return sendJSON(res, 200, saveConfig(body)); }
        catch (e) { return sendErr(res, 400, e.message, 'INVALID_CONFIG'); }
      }
      if (method === 'GET' && p === '/api/editions') {
        return sendJSON(res, 200, { editions: listEditions() });
      }
      if (method === 'GET' && p === '/api/edition') {
        const ed = loadEdition(url.searchParams.get('date') || '');
        if (!ed) return sendErr(res, 404, '没有该日期的数据', 'NOT_FOUND');
        // modules.json 由 domains.json 派生；deriveModulesConfig 内部有内置兜底，永不返回空 order
        const modules = deriveModulesConfig();
        return sendJSON(res, 200, { date: ed.date, stats: ed.stats, errors: ed.errors || [], modules: modules, items: ed.items || [] });
      }
      if (method === 'GET' && p === '/api/installed') {
        const list = listInstalled().map(function (r) {
          let runnable = false;
          let entry = '';
          let info = null;
          try {
            const t = findExecutable(r.dir);
            if (t) {
              runnable = true;
              entry = t.kind === 'exe' ? path.basename(t.file)
                : (t.kind === 'node' ? 'npm run ' + t.script : path.basename(t.file));
            }
          } catch (e) { /* 目录不可读时视为不可运行 */ }
          try { info = analyzeProject(r.dir); } catch (e) { info = null; }
          return Object.assign({}, r, { runnable: runnable, entry: entry, project: info });
        });
        return sendJSON(res, 200, { installs: list });
      }
      if (method === 'POST' && p === '/api/run') {
        const body = await readBody(req);
        if (!body.fullName) return sendErr(res, 400, '缺少 fullName', 'INVALID_ARGUMENT');
        try { return sendJSON(res, 200, await runInstalled(body.fullName)); }
        catch (e) { return sendErr(res, 400, e.message, 'RUN_FAILED'); }
      }
      if (method === 'GET' && p === '/api/jobs') {
        prune();
        return sendJSON(res, 200, { jobs: listJobs() });
      }
      const jm = p.match(/^\/api\/jobs\/([^/]+)(\/events)?$/);
      if (method === 'GET' && jm) {
        const job = getJob(decodeURIComponent(jm[1]));
        if (!job) return sendErr(res, 404, '任务不存在', 'NOT_FOUND');
        if (jm[2]) return sse(res, job);
        return sendJSON(res, 200, { id: job.id, type: job.type, status: job.status, startedAt: job.startedAt, finishedAt: job.finishedAt, error: job.error, result: job.result, meta: job.meta, events: job.events.slice(-200) });
      }
      const cm = p.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
      if (method === 'POST' && cm) {
        const job = getJob(decodeURIComponent(cm[1]));
        if (!job) return sendErr(res, 404, '任务不存在', 'NOT_FOUND');
        if (!isRunning(job)) return sendErr(res, 400, '任务已结束，无需取消', 'NOT_RUNNING');
        const ok = cancel(job, '用户手动取消');
        return sendJSON(res, 200, { cancelled: ok, id: job.id });
      }
      if (method === 'POST' && p === '/api/collect/cancel') {
        const lockFile = path.join(DATA_DIR, '.collect.lock');
        try {
          if (!fs.existsSync(lockFile)) return sendJSON(res, 200, { cancelled: false, reason: '没有正在运行的采集' });
          const info = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
          const pid = Number(info.pid);
          if (!pid) return sendErr(res, 400, '锁文件里没有 PID', 'INVALID_LOCK');
          const { spawnSync } = await import('node:child_process');
          if (process.platform === 'win32') {
            spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true });
          } else {
            try { process.kill(pid, 'SIGTERM'); } catch (e) {}
          }
          try { fs.unlinkSync(lockFile); } catch (e) {}
          // 顺带把正在跑的采集任务标记为已取消
          for (const j of listJobs()) {
            if (j.type === 'collect' && j.status === 'running') {
              const jj = getJob(j.id);
              if (jj) cancel(jj, '用户手动取消采集');
            }
          }
          return sendJSON(res, 200, { cancelled: true, pid: pid });
        } catch (e) {
          return sendErr(res, 500, '取消失败：' + e.message, 'CANCEL_FAILED');
        }
      }
      if (method === 'GET' && p === '/api/collect/status') {
        const lockFile = path.join(DATA_DIR, '.collect.lock');
        try {
          if (!fs.existsSync(lockFile)) return sendJSON(res, 200, { running: false });
          const info = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
          const age = Date.now() - Number(info.at || 0);
          let alive = false;
          try { process.kill(Number(info.pid), 0); alive = true; } catch (e) { alive = false; }
          return sendJSON(res, 200, { running: alive, pid: info.pid, runningSeconds: Math.round(age / 1000) });
        } catch (e) {
          return sendJSON(res, 200, { running: false });
        }
      }
      if (method === 'POST' && p === '/api/collect') {
        // 两个按钮共用这一个接口，靠 mode 区分：
        //   mode=local → 本地化采集（零 AI 成本）
        //   mode=ai    → AI 智能采集（用配置的 Key 策划关键词 + 写摘要）
        // prompt 只在 AI 智能采集时有效，用来指定搜索方向。
        const body = await readBody(req).catch(function () { return {}; });
        const extra = Array.isArray(body && body.queries) ? body.queries : [];
        const mode = body && body.mode === 'ai' ? 'ai' : 'local';
        const prompt = String((body && body.prompt) || '').trim().slice(0, 500);
        const job = runCollectJob(extra, { mode: mode, prompt: prompt });
        return sendJSON(res, 202, { jobId: job.id, mode: mode, extraQueries: extra.length, prompt: prompt });
      }
      if (method === 'POST' && p === '/api/media/audit') {
        const body = await readBody(req);
        if (!body || !body.file) return sendErr(res, 400, '缺少 file', 'INVALID_ARGUMENT');
        return sendJSON(res, 200, await auditFile(body.file));
      }
      if (method === 'POST' && p === '/api/install/plan') {
        const body = await readBody(req);
        if (!body.fullName) return sendErr(res, 400, '缺少 fullName', 'INVALID_ARGUMENT');
        try {
          const plan = await planInstall({ fullName: body.fullName }, loadConfig());
          // 附一份安全审计，让用户在点「确认安装」前看到风险提示
          let audit = null;
          try {
            audit = await auditAsset({
              assetName: plan.assetName, size: plan.size, license: plan.license,
              pushedAt: plan.pushedAt, stars: plan.stars
            });
          } catch (e) { audit = null; }
          return sendJSON(res, 200, {
            strategy: plan.strategy, assetName: plan.assetName || '', tag: plan.tag || '',
            note: plan.note, size: plan.size || 0, audit: audit
          });
        } catch (e) { return sendErr(res, 400, e.message, 'PLAN_FAILED'); }
      }
      if (method === 'POST' && p === '/api/install') {
        const body = await readBody(req);
        if (!body.fullName) return sendErr(res, 400, '缺少 fullName', 'INVALID_ARGUMENT');
        try { validateConfig(loadConfig()); }
        catch (e) { return sendErr(res, 400, e.message, 'INVALID_CONFIG'); }
        const job = runInstallJob(body.fullName);
        return sendJSON(res, 202, { jobId: job.id });
      }
      if (method === 'POST' && p === '/api/uninstall') {
        const body = await readBody(req);
        if (!body.fullName) return sendErr(res, 400, '缺少 fullName', 'INVALID_ARGUMENT');
        try { return sendJSON(res, 200, await removeInstall(body.fullName)); }
        catch (e) { return sendErr(res, 400, e.message, 'UNINSTALL_FAILED'); }
      }
      if (method === 'POST' && p === '/api/reveal') {
        const body = await readBody(req);
        const dir = body.dir;
        if (!dir) return sendErr(res, 400, '缺少 dir', 'INVALID_ARGUMENT');
        const cfg = loadConfig();
        if (!isInside(dir, cfg.allowedRoots)) return sendErr(res, 403, '目录越界，拒绝打开', 'FORBIDDEN');
        if (!fs.existsSync(dir)) return sendErr(res, 404, '目录不存在：' + dir, 'NOT_FOUND');
        spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
        return sendJSON(res, 200, { opened: dir });
      }
      // 给已安装工具创建 Windows .lnk 快捷方式（目标目录可选，通过原生文件夹对话框选择）
      if (method === 'POST' && p === '/api/shortcut') {
        if (process.platform !== 'win32') return sendErr(res, 400, '仅支持 Windows 创建 .lnk 快捷方式', 'UNSUPPORTED');
        const body = await readBody(req);
        const fullName = String((body && body.fullName) || '').trim();
        const targetDir = String((body && body.targetDir) || '').trim();
        if (!fullName) return sendErr(res, 400, '缺少 fullName', 'INVALID_ARGUMENT');
        if (!targetDir) return sendErr(res, 400, '请选择快捷方式的保存目录', 'INVALID_ARGUMENT');
        // 快捷方式目录由用户通过 Windows 原生文件夹对话框亲自指定，不套用安装目录的 allowedRoots 限制
        const install = listInstalled().find(function (x) { return x.fullName === fullName; });
        if (!install) return sendErr(res, 404, '未找到已安装记录：' + fullName, 'NOT_FOUND');
        if (!fs.existsSync(install.dir)) return sendErr(res, 404, '安装目录不存在：' + install.dir, 'NOT_FOUND');
        const exe = findExecutable(install.dir, install.name);
        if (!exe || exe.kind !== 'exe') return sendErr(res, 400, '没有找到可直接启动的 .exe，无法创建快捷方式', 'NO_EXECUTABLE');
        if (!fs.existsSync(exe.file)) return sendErr(res, 404, '程序文件不存在：' + exe.file, 'NOT_FOUND');
        try {
          if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
            return sendErr(res, 404, '目标目录不存在：' + targetDir, 'NOT_FOUND');
          }
        } catch (e) { return sendErr(res, 404, '目标目录不可读：' + targetDir, 'NOT_FOUND'); }
        const lnkPath = path.join(targetDir, install.name + '.lnk');
        const psEscape = function (s) { return String(s).replace(/'/g, "''"); };
        const script = [
          '$ws = New-Object -ComObject WScript.Shell',
          '$sc = $ws.CreateShortcut(' + "'" + psEscape(lnkPath) + "'" + ')',
          '$sc.TargetPath = ' + "'" + psEscape(exe.file) + "'",
          '$sc.WorkingDirectory = ' + "'" + psEscape(path.dirname(exe.file)) + "'",
          '$sc.Description = ' + "'" + psEscape(install.fullName) + "'",
          '$sc.IconLocation = ' + "'" + psEscape(exe.file) + ',0' + "'",
          '$sc.Save()',
        ].join('; ');
        const r = spawnSync('powershell', ['-NoProfile', '-STA', '-Command', script], {
          stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 15000
        });
        if (r.status !== 0 || !fs.existsSync(lnkPath)) {
          const detail = (r.stderr || r.stdout || '').toString('utf8').trim().slice(0, 300);
          return sendErr(res, 500, '创建快捷方式失败：' + detail, 'SHORTCUT_FAILED');
        }
        return sendJSON(res, 200, {
          created: true, path: lnkPath, target: exe.file, name: install.name + '.lnk',
          workDir: targetDir
        });
      }
      if (method === 'GET' && p === '/api/tags') {
        // 二级标签：从标题/摘要/话题里聚类，形成可筛选的标签云
        const date = url.searchParams.get('date') || '';
        const ed = loadEdition(date);
        if (!ed) return sendJSON(res, 200, { tags: [], clusters: [] });

        // 标签权重：topics 权重最高，其次标题，再次摘要
        const weight = new Map();
        const bump = function (k, w) {
          if (!k || k.length < 2 || k.length > 20) return;
          weight.set(k, (weight.get(k) || 0) + w);
        };
        for (const it of ed.items || []) {
          for (const t of it.topics || []) bump(String(t).toLowerCase(), 3);
          for (const t of it.tags || []) bump(String(t).toLowerCase(), 2);
          const title = String(it.titleZh || it.title || '');
          // 抽取标题里的技术名词（英文词）
          for (const m of title.matchAll(/[A-Za-z][A-Za-z0-9+#.-]{2,15}/g)) bump(m[0].toLowerCase(), 1);
        }

        // 过滤低价值标签（出现一次且权重低）
        const tags = [...weight.entries()]
          .filter(function (e) { return e[1] >= 2; })
          .sort(function (a, b) { return b[1] - a[1]; })
          .slice(0, 60)
          .map(function (e) { return { tag: e[0], weight: e[1] }; });

        // 二级聚类：按项目所属模块 + 主要标签分组
        const clusters = [];
        const mods = deriveModulesConfig();
        for (const modKey of (mods.order || [])) {
          const items = (ed.items || []).filter(function (it) { return it.module === modKey; });
          if (!items.length) continue;
          // 该模块内的高频标签
          const local = new Map();
          for (const it of items) {
            for (const t of [...(it.topics || []), ...(it.tags || [])]) {
              const k = String(t).toLowerCase();
              if (k.length >= 2) local.set(k, (local.get(k) || 0) + 1);
            }
          }
          clusters.push({
            module: modKey,
            name: (mods.modules[modKey] && mods.modules[modKey].name) || modKey,
            count: items.length,
            keywords: [...local.entries()].sort(function (a, b) { return b[1] - a[1]; }).slice(0, 6).map(function (x) { return x[0]; })
          });
        }

        return sendJSON(res, 200, { date: ed.date, tags: tags, clusters: clusters });
      }
      if (method === 'GET' && p === '/api/trends/analysis') {
        // 历史趋势分析：模块增减、工具生命周期、复用率
        const eds = listEditions().slice(0, 30).reverse();
        const days = [];
        const repoSeen = new Map();   // fullName -> [{date, stars}]
        const moduleSeries = new Map();

        for (const e of eds) {
          const d = readJSON(path.join(HISTORY_DIR, e.date + '.json'), null);
          if (!d) continue;
          const byModule = {};
          for (const it of d.items || []) {
            byModule[it.module] = (byModule[it.module] || 0) + 1;
            if (it.kind === 'repo' && it.fullName) {
              if (!repoSeen.has(it.fullName)) repoSeen.set(it.fullName, []);
              repoSeen.get(it.fullName).push({ date: d.date, stars: it.stars || 0, title: it.title || '' });
            }
          }
          for (const k of Object.keys(byModule)) {
            if (!moduleSeries.has(k)) moduleSeries.set(k, []);
            moduleSeries.get(k).push({ date: d.date, count: byModule[k] });
          }
          days.push({ date: d.date, total: (d.items || []).length, repos: (d.items || []).filter(function (x) { return x.kind === 'repo'; }).length, articles: (d.items || []).filter(function (x) { return x.kind === 'article'; }).length });
        }

        // 模块趋势：最近一次 vs 上一次 vs 首日
        const moduleTrend = [];
        for (const [mod, series] of moduleSeries) {
          const last = series[series.length - 1];
          const prev = series[series.length - 2];
          const first = series[0];
          moduleTrend.push({
            module: mod,
            current: last ? last.count : 0,
            prev: prev ? prev.count : 0,
            first: first ? first.count : 0,
            deltaPrev: last && prev ? last.count - prev.count : 0,
            deltaFirst: last && first ? last.count - first.count : 0,
            series: series
          });
        }
        moduleTrend.sort(function (a, b) { return b.deltaFirst - a.deltaFirst; });

        // 工具生命周期：出现次数、首次/最后、星数增长
        const lifecycle = [];
        for (const [fullName, arr] of repoSeen) {
          if (arr.length < 1) continue;
          const first = arr[0];
          const last = arr[arr.length - 1];
          const starGain = last.stars - first.stars;
          lifecycle.push({
            fullName: fullName,
            title: last.title,
            appearances: arr.length,
            firstDate: first.date,
            lastDate: last.date,
            starGain: starGain,
            starGainPerDay: arr.length > 1 ? Math.round(starGain / Math.max(1, (new Date(last.date) - new Date(first.date)) / 86400000)) : 0,
            stillActive: last.date === (days[days.length - 1] || {}).date
          });
        }
        lifecycle.sort(function (a, b) { return b.starGain - a.starGain; });

        const repeatRate = repoSeen.size ? Math.round(lifecycle.filter(function (x) { return x.appearances > 1; }).length / repoSeen.size * 100) : 0;

        return sendJSON(res, 200, {
          days: days,
          moduleTrend: moduleTrend,
          topMovers: lifecycle.slice(0, 15),
          fading: lifecycle.filter(function (x) { return !x.stillActive && x.appearances > 1; }).slice(0, 10),
          stats: {
            editions: days.length,
            uniqueRepos: repoSeen.size,
            repeatRate: repeatRate,
            avgPerDay: days.length ? Math.round(days.reduce(function (s, d) { return s + d.total; }, 0) / days.length) : 0
          }
        });
      }
      if (method === 'GET' && p === '/api/trends') {
        const eds = listEditions().slice().reverse();
        const rows = eds.slice(-14).map(function (e) {
          const d = readJSON(path.join(HISTORY_DIR, e.date + '.json'), null);
          const byModule = {};
          ((d && d.items) || []).forEach(function (it) {
            byModule[it.module] = (byModule[it.module] || 0) + 1;
          });
          return { date: e.date, total: e.total, repos: e.repos, articles: e.articles, byModule: byModule };
        });
        const mods = deriveModulesConfig();
        return sendJSON(res, 200, { days: rows, modules: mods });
      }
      if (method === 'GET' && p === '/api/export') {
        const fmt = url.searchParams.get('format') || 'json';
        const ed = loadEdition(url.searchParams.get('date') || '');
        if (!ed) return sendErr(res, 404, '没有该日期的数据', 'NOT_FOUND');
        const items = ed.items || [];
        if (fmt === 'json') {
          const body = JSON.stringify({ date: ed.date, stats: ed.stats, items: items }, null, 2);
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'content-disposition': 'attachment; filename="radar-' + ed.date + '.json"'
          });
          return res.end(body);
        }
        if (fmt === 'md') {
          const mods = deriveModulesConfig();
          let out = '# 互联网雷达 · ' + ed.date + '\n\n';
          out += '> 共 ' + (ed.stats ? ed.stats.total : items.length) + ' 条，' +
            (ed.stats ? ed.stats.repos : 0) + ' 个开源项目 / ' +
            (ed.stats ? ed.stats.articles : 0) + ' 篇文章\n\n';
          (mods.order || []).forEach(function (k) {
            const list = items.filter(function (it) { return it.module === k; });
            if (!list.length) return;
            out += '## ' + ((mods.modules[k] && mods.modules[k].name) || k) + '\n\n';
            list.forEach(function (it) {
              const title = it.titleZh || it.title;
              const desc = (it.summaryZh || it.summary || it.description || '').replace(/\s+/g, ' ').slice(0, 160);
              out += '- [' + title + '](' + it.url + ')';
              if (it.kind === 'repo' && it.stars) out += ' — ★ ' + it.stars;
              if (desc) out += '\n  ' + desc;
              out += '\n';
            });
            out += '\n';
          });
          res.writeHead(200, {
            'content-type': 'text/markdown; charset=utf-8',
            'content-disposition': 'attachment; filename="radar-' + ed.date + '.md"'
          });
          return res.end(out);
        }
        if (fmt === 'csv') {
          const esc = function (v) {
            const s = String(v == null ? '' : v).replace(/"/g, '""');
            return '"' + s + '"';
          };
          const rows = [['date', 'module', 'kind', 'title', 'url', 'stars', 'language', 'source', 'tags'].join(',')];
          items.forEach(function (it) {
            rows.push([
              esc(ed.date), esc(it.module), esc(it.kind),
              esc(it.titleZh || it.title), esc(it.url), esc(it.stars || 0),
              esc(it.language || ''), esc(it.source || ''), esc((it.tags || []).join(' '))
            ].join(','));
          });
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="radar-' + ed.date + '.csv"'
          });
          return res.end('\uFEFF' + rows.join('\n'));
        }
        return sendErr(res, 400, '不支持的格式：' + fmt, 'INVALID_ARGUMENT');
      }
      if (method === 'GET' && p === '/api/sources') {
        const eds = listEditions();
        const latest = eds[0];
        if (!latest) return sendJSON(res, 200, { date: null, sources: [], health: {} });
        const d = readJSON(path.join(HISTORY_DIR, latest.date + '.json'), null);
        const items = (d && d.items) || [];
        const map = {};
        items.forEach(function (it) {
          const s = it.source || '未知';
          map[s] = (map[s] || 0) + 1;
        });
        const errors = (d && d.errors) || [];

        // 近 7 天，统计每个源出现过多少天、平均贡献
        const recent = eds.slice(0, 7);
        const appear = {};
        recent.forEach(function (e) {
          const ed = readJSON(path.join(HISTORY_DIR, e.date + '.json'), null);
          const seen = new Set();
          ((ed && ed.items) || []).forEach(function (it) { seen.add(it.source || '未知'); });
          seen.forEach(function (s) { appear[s] = (appear[s] || 0) + 1; });
        });

        const sources = Object.keys(map).map(function (k) {
          const cnt = map[k];
          const days = appear[k] || 1;
          // 健康分：稳定出现 + 有产出，满分 100
          const stability = Math.min(1, days / Math.min(7, recent.length || 1));
          const volume = Math.min(1, cnt / 20);
          const score = Math.round(stability * 60 + volume * 40);
          return {
            name: k,
            count: cnt,
            days: days,
            score: score,
            level: score >= 70 ? 'good' : (score >= 40 ? 'ok' : 'weak')
          };
        }).sort(function (a, b) { return b.count - a.count; });

        return sendJSON(res, 200, {
          date: latest.date,
          sources: sources,
          errors: errors,
          health: {
            totalSources: sources.length,
            errorCount: errors.length,
            errorRate: sources.length ? Math.round(errors.length / (sources.length + errors.length) * 100) : 0,
            avgScore: sources.length ? Math.round(sources.reduce(function (a, s) { return a + s.score; }, 0) / sources.length) : 0
          }
        });
      }
      if (method === 'GET' && p === '/api/aihot') {
        try {
          const aihot = await import('./lib/aihot.js');
          const want = url.searchParams.get('what') || 'all';
          const out = {};

          if (want === 'story') {
            out.story = await aihot.fetchStory(url.searchParams.get('id') || '');
            out.source = 'AIHOT';
            out.fetchedAt = new Date().toISOString();
            return sendJSON(res, 200, out);
          }

          const tasks = [];
          if (want === 'all' || want === 'hot') {
            tasks.push(['topics', function () { return aihot.fetchHotTopics({ limit: 10 }).then(function (h) { return h.topics; }); }]);
          }
          if (want === 'all' || want === 'daily') {
            tasks.push(['daily', function () { return aihot.fetchDaily(url.searchParams.get('date') || ''); }]);
          }
          if (want === 'all' || want === 'items') {
            tasks.push(['items', function () { return aihot.fetchSelected({ limit: 10 }).then(function (s) { return s.items; }); }]);
          }
          if (want === 'all' || want === 'weekly') {
            tasks.push(['weekly', function () { return aihot.fetchWeeklyLatest(); }]);
          }
          if (want === 'all' || want === 'monthly') {
            tasks.push(['monthly', function () { return aihot.fetchMonthlyLatest(); }]);
          }
          if (want === 'dailies') {
            tasks.push(['dailies', function () { return aihot.fetchDailyList(); }]);
          }

          // 单个上游失败不拖垮整页：可用部分照常返回，失败原因放进 errors
          const errors = [];
          const results = await Promise.all(tasks.map(async function (t) {
            try {
              return [t[0], await t[1]()];
            } catch (e) {
              errors.push(t[0] + ': ' + ((e && e.message) || '未知错误'));
              return null;
            }
          }));
          for (const r of results) if (r) out[r[0]] = r[1];

          if (errors.length && !Object.keys(out).length) {
            return sendErr(res, 502, 'AIHOT 拉取失败：' + errors.join('；'), 'UPSTREAM');
          }
          out.source = 'AIHOT';
          out.fetchedAt = new Date().toISOString();
          if (errors.length) out.errors = errors;
          return sendJSON(res, 200, out);
        } catch (e) {
          return sendErr(res, 502, 'AIHOT 拉取失败：' + e.message, 'UPSTREAM');
        }
      }
      if (method === 'GET' && p === '/api/keywords') {
        const kw = readJSON(path.join(CONFIG_DIR, 'keywords.json'), { custom: [], enabled: true });
        return sendJSON(res, 200, kw);
      }
      if (method === 'POST' && p === '/api/keywords') {
        const body = await readBody(req);
        const custom = Array.isArray(body.custom) ? body.custom : [];
        const clean = custom
          .map(function (k) {
            if (typeof k === 'string') return { q: k.trim() };
            return { q: String(k.q || '').trim(), module: k.module || '', perPage: Number(k.perPage) || 25 };
          })
          .filter(function (k) { return k.q.length > 0 && k.q.length <= 200; })
          .slice(0, 20);
        const next = { enabled: body.enabled !== false, custom: clean };
        try {
          writeJSON(path.join(CONFIG_DIR, 'keywords.json'), next);
          return sendJSON(res, 200, next);
        } catch (e) {
          return sendErr(res, 500, '保存失败：' + e.message, 'WRITE_FAILED');
        }
      }
      /* ---------- 领域配置（domains.json）与同义词表（synonyms.json） ---------- */
      // 说明：路径参数用手写正则匹配，与 /api/jobs/:id 的写法保持一致
      if (method === 'GET' && p === '/api/domains') {
        const cfg = loadDomains();
        // 关键词统计内联进响应：前端一个请求就能拿到「配了什么词 + 这些词效果如何」。
        // 注意 stats 只在响应里内联，**不写进 domains.json**——配置文件保持干净，
        // 采集时的高频统计只落 data/keyword-stats.json。
        const kwStats = loadKeywordStats();
        // 归属到各领域的资讯源数量（Round 4）：卡片上要显示「N 个资讯源」。
        // 同样只内联、不落盘：feeds.json 才是唯一事实来源，避免两处数据打架。
        // 口径 = **该领域名下的全部源**（含已禁用的）。这与点进去看到的列表一致：
        // 卡片说「3 个资讯源」，点进去就该正好是 3 行。
        // 用 feedBelongsTo 而不是比较 f.domain：一个源可以同时归属多个领域
        // （ScienceDaily 地球科学被 earth/water/gis 共享），只比 domain 会让
        // 后订阅的领域永远显示 0 个源（C2）。
        const feedCounts = {};
        try {
          const allFeeds = loadFeeds().feeds;
          for (const d of cfg.domains) {
            let n = 0;
            for (const f of allFeeds) if (feedBelongsTo(f, d.id)) n++;
            if (n) feedCounts[d.id] = n;
          }
        } catch { /* 源配置读不到就不显示数量，不影响领域列表 */ }
        const domains = cfg.domains.map(function (d) {
          return {
            ...d,
            feedCount: feedCounts[d.id] || 0,
            keywords: (d.keywords || []).map(function (k) {
              return { ...k, stats: statsFor(d.id, k.q, kwStats) };
            }),
          };
        });
        // 附带上派生结果，前端可以一次性拿到「该渲染什么」和「该采什么」
        return sendJSON(res, 200, {
          ...cfg,
          domains: domains,
          derived: {
            modules: deriveModulesConfig(cfg),
            queries: deriveGithubQueries(cfg),
          },
        });
      }
      if (method === 'POST' && p === '/api/domains') {
        const body = await readBody(req).catch(function () { return null; });
        if (!body || typeof body !== 'object') return sendErr(res, 400, '请求体不是合法 JSON', 'INVALID_ARGUMENT');
        try {
          const dom = addDomain(body);
          return sendJSON(res, 201, { domain: dom, domains: loadDomains().domains });
        } catch (e) {
          return sendErr(res, 400, e.message, 'INVALID_DOMAIN');
        }
      }
      // 领域配置的全局过滤词（前端「高级设置」用；单独暴露便于诊断为什么某条被丢）
      if (method === 'GET' && p === '/api/domains/meta/patterns') {
        const cfg = loadDomains();
        return sendJSON(res, 200, {
          version: DOMAINS_VERSION,
          globalExclude: cfg.globalExclude || BUILTIN_GLOBAL_EXCLUDE,
          hotPatterns: cfg.hotPatterns || BUILTIN_HOT_PATTERNS,
          lifestylePatterns: cfg.lifestylePatterns || BUILTIN_LIFESTYLE_PATTERNS,
        });
      }
      // 分类诊断：给一个标题 / 描述，看看会落到哪个领域、为什么（无需采集即可验证配置）
      if (method === 'POST' && p === '/api/domains/classify') {
        const body = await readBody(req).catch(function () { return {}; });
        const item = {
          title: body.title || '',
          description: body.description || '',
          summary: body.summary || '',
          titleZh: body.titleZh || '',
          language: body.language || '',
          topics: Array.isArray(body.topics) ? body.topics : [],
          module: body.module || '',
          kind: body.kind === 'repo' ? 'repo' : 'article',
        };
        if (!item.title && !item.description) return sendErr(res, 400, '至少需要 title 或 description', 'INVALID_ARGUMENT');
        const r = classifyByDomains(item);
        const dom = getDomain(r.domain);
        return sendJSON(res, 200, {
          ...r,
          name: dom ? dom.name : r.domain,
          color: dom ? dom.color : '#888888',
        });
      }
      /* ---------- 领域试采（trial）：POST /api/domains/:id/trial ---------- */
      // 必须放在通用 /api/domains/:id 匹配器之前，否则会被它先吃掉请求体
      {
        const m = p.match(/^\/api\/domains\/([^/]+)\/trial$/);
        if (method === 'POST' && m) {
          const body = await readBody(req).catch(function () { return {}; });
          const limit = Number(body.limit || url.searchParams.get('limit') || 2);
          const pathId = decodeURIComponent(m[1]);
          // 两种调用方式：
          //   ① 传已保存的领域 id（路径参数）—— 领域卡片上的「重新试采」
          //   ② 传 body.draft（向导里还没保存的草稿）—— 新建领域时必须支持，
          //      否则用户只能先保存一个空领域再试采，试采就失去了「先验证再决定」的意义
          const draft = body && body.draft && typeof body.draft === 'object' ? body.draft : null;
          try {
            const r = draft
              ? await trialCollect({ domain: draft, limit: limit })
              : await trialCollect(pathId, { limit: limit });
            // 领域不存在时用 404，其它情况（含超时）一律 200 —— 超时不是错误
            if (r.errors.length === 1 && /领域不存在/.test(r.errors[0])) {
              return sendErr(res, 404, r.errors[0], 'DOMAIN_NOT_FOUND');
            }
            return sendJSON(res, 200, r);
          } catch (e) {
            // 试采绝不应该 500：兜底成一个结构完整的空结果
            return sendJSON(res, 200, {
              domain: pathId, name: (draft && draft.name) || '', keywords: [], items: [],
              keywordSources: [], fromRoots: false, droppedChinese: [], note: '',
              sources: ['github'], relevantCount: 0, excludedCount: 0,
              timedOut: false, elapsedMs: 0, errors: ['试采失败：' + e.message],
            });
          }
        }
      }
      /* ---------- 领域推荐源（config/domain-feeds.json，Round 4） ---------- */
      // 背景：feeds.json 只是把「写死」变成「可配」，14 个源仍然全是科技媒体——
      // 岩土工程从业者打开设置，依然找不到一个对口的源。这里给每个领域预置推荐源，
      // 用户建完领域就能一键订阅，不用自己去找 RSS 地址。
      //
      // 顺序要求：这两个路由必须排在 /api/domains/:id 的通用匹配之前。
      // 虽然它们的正则带额外路径段不会被吃掉，但 /api/domain-feeds/verify 里的
      // "domain-feeds" 与 "domains" 只差一个字符，放在一起便于确认不冲突。
      {
        const sm = p.match(/^\/api\/domains\/([^/]+)\/suggested-feeds$/);
        if (method === 'GET' && sm) {
          const id = decodeURIComponent(sm[1]);
          const saved = getDomain(id);
          // 两种调用方式：
          //   ① 已保存的领域 id → 用配置里的 name/desc/classify 去匹配
          //   ② 向导里还没保存的草稿 → 用 ?name=岩土工程&desc=... 现拼一个
          //      没有这条，用户就得先存一个空领域才能看到推荐源，
          //      而「先看看有什么源再决定建不建」正是这一步的用途。
          const draftName = String(url.searchParams.get('name') || '').trim();
          const draftDesc = String(url.searchParams.get('desc') || '').trim();
          let target = saved;
          if (!target) {
            if (!draftName) {
              return sendErr(res, 404, '领域不存在：' + id, 'NOT_FOUND');
            }
            target = {
              id: id, name: draftName.slice(0, 40), desc: draftDesc.slice(0, 200),
              classify: { strong: [], weak: [] }, keywords: [],
            };
          }
          try {
            return sendJSON(res, 200, suggestFeedsForDomain(target));
          } catch (e) {
            // 推荐失败绝不应该 500：兜底成「暂时没有推荐」，前端照样能建领域
            return sendJSON(res, 200, {
              domain: target.id, matched: '', matchedBy: '', feeds: [],
              message: '推荐源暂时读不出来（' + e.message + '），你可以手动添加。',
              verifiedAt: '',
            });
          }
        }
      }
      {
        const am = p.match(/^\/api\/domains\/([^/]+)\/feeds\/apply$/);
        if (method === 'POST' && am) {
          const id = decodeURIComponent(am[1]);
          const body = await readBody(req).catch(function () { return null; });
          if (!body || !Array.isArray(body.urls)) {
            return sendErr(res, 400, '请求体需要 { urls: ["https://..."] }', 'INVALID_ARGUMENT');
          }
          try {
            return sendJSON(res, 200, applySuggestedFeeds(id, body.urls));
          } catch (e) {
            if (e.code === 'DOMAIN_NOT_FOUND' || /领域不存在/.test(e.message)) {
              return sendErr(res, 404, e.message, 'NOT_FOUND');
            }
            return sendErr(res, 400, e.message, 'APPLY_FAILED');
          }
        }
      }
      /* ---------- 相近领域借源（Round 5 空态第 ② 步） ---------- */
      // 单独一个路由，而不是只塞在 suggested-feeds 的响应里：
      // 空态里第 ② 步是「独立的一块 UI」，用户点「换一批相近领域」时可以只刷它，
      // 不必连带重跑整个推荐（推荐里可能有刚贴网址发现的结果）。
      // 同样支持草稿领域（?name=...）——向导第 2 步就是草稿态。
      if (method === 'GET' && p === '/api/domains/related') {
        const savedId = String(url.searchParams.get('id') || '').trim();
        const draftName = String(url.searchParams.get('name') || '').trim();
        const draftDesc = String(url.searchParams.get('desc') || '').trim();
        let target = savedId ? getDomain(savedId) : null;
        if (!target) {
          if (!savedId && !draftName) {
            return sendErr(res, 400, '缺少 id 或 name：请给出领域名', 'INVALID_ARGUMENT');
          }
          target = {
            id: savedId, name: draftName.slice(0, 40), desc: draftDesc.slice(0, 200),
            classify: { strong: [], weak: [] }, keywords: [],
          };
        }
        try {
          return sendJSON(res, 200, relatedDomains(target));
        } catch (e) {
          // 借源是增强功能：读不出来就返回空列表 + 人话，绝不 500
          return sendJSON(res, 200, {
            matched: '', family: '', familyLabel: '', hint: '', items: [],
            message: '相近领域暂时读不出来（' + e.message + '），可以直接贴一个网址让我找订阅地址。',
          });
        }
      }
      /* ---------- 源健康度总览（Round 5）：14 个源 · 12 正常 · 1 失败 · 1 未知 ---------- */
      if (method === 'GET' && p === '/api/feeds/health') {
        const cfg = loadFeeds();
        return sendJSON(res, 200, healthOverview(cfg.feeds));
      }
      // 「重新验证全部」：真去拉一遍，把结果写回 feeds.json。
      // 与 POST /api/feeds/:id/test 的区别是批量和限并发，且单源失败不影响整批。
      if (method === 'POST' && p === '/api/feeds/verify-all') {
        const body = await readBody(req).catch(function () { return {}; });
        try {
          const r = await verifyAllFeeds({
            ids: Array.isArray(body && body.ids) ? body.ids : undefined,
            timeoutMs: Number(body && body.timeoutMs) || undefined,
          });
          return sendJSON(res, 200, { ...r, overview: healthOverview(loadFeeds().feeds) });
        } catch (e) {
          return sendErr(res, 500, '验证失败：' + e.message, 'VERIFY_FAILED');
        }
      }
      /* ---------- 推荐源维护：重新验证配置里的源还活不活 ---------- */
      // 这些 URL 是写死在配置里的承诺，站点改版/下线后配置会腐烂。
      // 默认 update=1 把结果写回（verified / itemCount），只有全部成功才更新 verifiedAt。
      if (method === 'GET' && p === '/api/domain-feeds') {
        try {
          return sendJSON(res, 200, { ...loadDomainFeeds(), summary: domainFeedsSummary() });
        } catch (e) {
          return sendErr(res, 500, '推荐源配置读取失败：' + e.message, 'READ_FAILED');
        }
      }
      if (method === 'POST' && p === '/api/domain-feeds/verify') {
        const body = await readBody(req).catch(function () { return {}; });
        const update = !(body && body.update === false) && url.searchParams.get('update') !== '0';
        try {
          const r = await verifyDomainFeeds({
            update: update,
            timeoutMs: Number(body && body.timeoutMs) || undefined,
            max: Number(body && body.max) || undefined,
          });
          return sendJSON(res, 200, r);
        } catch (e) {
          return sendErr(res, 500, '验证失败：' + e.message, 'VERIFY_FAILED');
        }
      }
      /* ---------- 关键词效果统计 / AI 扩展（契约原则 3 要求） ---------- */
      if (method === 'GET' && p === '/api/keywords/effectiveness') {
        // 即使从未采集过也返回 200 + 空结构，前端可以据此显示引导
        return sendJSON(res, 200, keywordEffectiveness({ limit: url.searchParams.get('limit') || 200 }));
      }
      if (method === 'POST' && p === '/api/keywords/ai-expand') {
        // 契约要求：有 AI 用 AI；无 AI 时用本地词根表给候选，绝不 400
        const body = await readBody(req).catch(function () { return {}; });
        const domainId = String(body.domain || url.searchParams.get('domain') || '').trim();
        const commit = url.searchParams.get('commit') === '1' || body.commit === true;
        const dom = domainId ? getDomain(domainId) : null;
        const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
        const minStars = Number(body.minStars || 100);

        let queries = [];
        let generatedBy = 'roots';
        let note = '';

        // 1) 有本机 AI 就先用 AI
        const aiCfg = loadAiConfig();
        if (isAiReady(aiCfg)) {
          try {
            const { suggestKeywords } = await import('./lib/ai.js');
            const target = dom || { id: domainId || 'tech', name: body.name || domainId || '技术', keywords: [] };
            const r = await suggestKeywords({
              modules: [{ key: target.id, name: target.name }],
              recentTitles: [],
              days: 30,
              minStars: minStars,
              max: 8,
              userPrompt: body.prompt || target.name,
            });
            if (r.queries && r.queries.length) {
              queries = r.queries.map(function (q) {
                return {
                  q: q.q,
                  keyword: q.keyword || q.q,
                  reason: q.reason || 'AI 扩展',
                  source: 'ai',
                  windowDays: q.windowDays != null ? q.windowDays : 30,
                  minStars: q.minStars != null ? q.minStars : minStars
                };
              });
              generatedBy = 'ai';
            } else if (r.skipped) {
              note = 'AI 未启用，已用词根表兜底：' + r.skipped;
            }
          } catch (e) {
            note = 'AI 调用失败，已用词根表兜底：' + e.message;
          }
        } else {
          note = '未配置 AI，已用本地词根表生成候选（可用 commit=1 直接入库）';
        }

        // 2) 本地兜底：中文领域名 → 英文词根 → 搜索式
        if (!queries.length) {
          const target = dom || { id: domainId || 'tech', name: body.name || body.q || '', desc: '', classify: { strong: body.strong || [], weak: body.weak || [] } };
          const r = suggestRootKeywords(target, { since: since, minStars: minStars, perRoot: 6 });
          // 兜底词同样只给干净关键词，时间窗/星数转成隐藏采集参数
          queries = (r.queries || []).map(function (q) {
            return {
              q: q.keyword || q.q,
              keyword: q.keyword || q.q,
              reason: q.reason || '',
              source: 'root',
              windowDays: 30,
              minStars: minStars
            };
          });
          if (!queries.length && !note) {
            note = '词根表里没有匹配到这个领域，请手动填写英文关键词，或补充 config/domain-roots.json';
          }
        }

        // 3) commit=1 直接入库
        let committed = [];
        if (commit && dom && queries.length) {
          for (const q of queries) {
            try {
              addKeyword(dom.id, {
                q: q.q,
                sort: 'stars',
                perPage: 25,
                source: q.source || 'ai',
                minStars: q.minStars,
                windowDays: q.windowDays
              });
              committed.push(q.q);
            } catch (e) { /* 重复的跳过即可 */ }
          }
        }

        return sendJSON(res, 200, {
          domain: dom ? dom.id : domainId || null,
          generatedBy: generatedBy,
          note: note,
          committed: committed,
          queries: queries.map(function (q) {
            return {
              q: q.q,
              keyword: q.keyword || q.q,
              reason: q.reason || '',
              source: q.source || generatedBy,
              minStars: q.minStars,
              windowDays: q.windowDays
            };
          }),
        });
      }
      /* ---------- 中文→英文词根表（domain-roots.json） ---------- */
      if (method === 'GET' && p === '/api/domain-roots') {
        const cfg = loadDomainRoots();
        return sendJSON(res, 200, { ...cfg, builtinCount: BUILTIN_ROOTS.length });
      }
      if ((method === 'PUT' || method === 'POST') && p === '/api/domain-roots') {
        const body = await readBody(req).catch(function () { return null; });
        if (!body) return sendErr(res, 400, '请求体不是合法 JSON', 'INVALID_ARGUMENT');
        try {
          return sendJSON(res, 200, saveDomainRoots(body));
        } catch (e) {
          return sendErr(res, 400, '保存失败：' + e.message, 'INVALID_ROOTS');
        }
      }
      // 中文 → 英文词根查询（诊断用：看看某个中文领域能展开出什么英文词）
      if (method === 'GET' && p === '/api/domain-roots/lookup') {
        const q = url.searchParams.get('q') || '';
        if (!q.trim()) return sendErr(res, 400, '缺少 q 参数', 'INVALID_ARGUMENT');
        return sendJSON(res, 200, { query: q, ...expandChineseRoots(q) });
      }
      if (method === 'GET' && p === '/api/ai') {
        // 网页看的是「本地渠道」的视角
        return sendJSON(res, 200, publicAiConfig(null, 'server'));
      }
      // /api/domains/:id —— 注意：必须放在 /api/domains/:id/keywords 之后判断，
      // 或者用严格正则把 keywords 后缀排除掉，否则会误匹配。
      const dkwm = p.match(/^\/api\/domains\/([^/]+)\/keywords$/);
      if (dkwm) {
        const id = decodeURIComponent(dkwm[1]);
        const body = method === 'GET' ? {} : await readBody(req).catch(function () { return {}; });
        try {
          if (method === 'POST') return sendJSON(res, 200, addKeyword(id, body));
          if (method === 'DELETE') {
            // 支持 ?q=xxx 与 body {q} 两种写法，前端传参更灵活
            const q = url.searchParams.get('q') || (body && body.q) || '';
            return sendJSON(res, 200, removeKeyword(id, q));
          }
          if (method === 'PATCH') {
            return sendJSON(res, 200, updateKeyword(id, body && body.from, body || {}));
          }
        } catch (e) {
          return sendErr(res, 400, e.message, 'INVALID_KEYWORD');
        }
      }
      /* ---------- 关键词批量添加：POST /api/domains/:id/keywords/batch ---------- */
      // 试采「确认启用」用：用户勾选一批满意的结果，一次请求全部存进该领域的 keywords，
      // 不用前端循环 N 次单条接口（也避免中途失败留下半套数据）。
      // 语义：已存在的算 skipped 不算错；部分失败不回滚，能存的存上。
      {
        const bm = p.match(/^\/api\/domains\/([^/]+)\/keywords\/batch$/);
        if (method === 'POST' && bm) {
          const id = decodeURIComponent(bm[1]);
          const body = await readBody(req).catch(function () { return null; });
          if (!body || !Array.isArray(body.items)) {
            return sendErr(res, 400, '请求体需要 { items: [{ q: "..." }] }', 'INVALID_ARGUMENT');
          }
          if (!getDomain(id)) return sendErr(res, 404, '领域不存在：' + id, 'NOT_FOUND');
          const added = [];
          const skipped = [];
          const failed = [];
          // 上限 20：与单个领域的 40 个关键词上限留出余量，也防止误传超大批量
          for (const raw of body.items.slice(0, 20)) {
            const q = String((raw && (raw.q || raw)) || '').trim();
            if (!q) { failed.push({ q: '', reason: '关键词为空' }); continue; }
            try {
              addKeyword(id, {
                q: q,
                sort: (raw && raw.sort) || 'stars',
                perPage: (raw && raw.perPage) || 20,
                source: (raw && raw.source) || 'trial',
                minStars: raw && raw.minStars != null ? raw.minStars : undefined,
                windowDays: raw && raw.windowDays != null ? raw.windowDays : undefined,
              });
              added.push(q);
            } catch (e) {
              // 「已存在」是可预期的正常情况，归到 skipped；其它才是 failed
              if (/已存在/.test(e.message)) skipped.push(q);
              else failed.push({ q: q, reason: e.message });
            }
          }
          const dom = getDomain(id);
          return sendJSON(res, 200, {
            domain: id,
            added: added.length,
            skipped: skipped.length,
            failed: failed.length,
            addedItems: added,
            skippedItems: skipped,
            failedItems: failed,
            keywords: (dom && dom.keywords) || [],
          });
        }
      }
      /* ---------- 领域采集诊断：GET /api/domains/:id/diagnose ---------- */
      // 回答「领域建好了，为什么采不到内容」。6 个断点，全部本地推断，不联网，秒回。
      {
        const gm = p.match(/^\/api\/domains\/([^/]+)\/diagnose$/);
        if (method === 'GET' && gm) {
          const id = decodeURIComponent(gm[1]);
          const dom = getDomain(id);
          if (!dom) return sendErr(res, 404, '领域不存在：' + id, 'NOT_FOUND');
          try {
            return sendJSON(res, 200, diagnoseDomain(dom));
          } catch (e) {
            // 诊断失败绝不应该 500：兜底成「暂时无法诊断」，前端照样能显示卡片
            return sendJSON(res, 200, {
              domain: id, name: dom.name, lastRun: '', collected: 0,
              status: 'idle', healthy: false,
              reasons: [{ code: 'diagnose-failed', title: '诊断失败', message: '诊断时出错：' + e.message }],
              suggestions: [], keywords: [], quotaTotal: 0, excludeCount: 0,
            });
          }
        }
      }
      const dm = p.match(/^\/api\/domains\/([^/]+)$/);
      if (dm) {
        const id = decodeURIComponent(dm[1]);
        if (method === 'GET') {
          const dom = getDomain(id);
          if (!dom) return sendErr(res, 404, '领域不存在：' + id, 'NOT_FOUND');
          return sendJSON(res, 200, { domain: dom });
        }
        const body = await readBody(req).catch(function () { return {}; });
        if (method === 'PATCH' || method === 'PUT') {
          try {
            const dom = updateDomain(id, body || {});
            return sendJSON(res, 200, { domain: dom, domains: loadDomains().domains });
          } catch (e) {
            const notFound = /不存在/.test(e.message);
            return sendErr(res, notFound ? 404 : 400, e.message, notFound ? 'NOT_FOUND' : 'INVALID_DOMAIN');
          }
        }
        if (method === 'DELETE') {
          try {
            const r = removeDomain(id);
            // 带上联动明细（C6）：前端据此提示「这个领域有 N 个资讯源，已一并停用」。
            // 不带的话，用户删完领域完全不知道那 3 个源已经不再抓了。
            return sendJSON(res, 200, {
              removed: r.removed,
              domains: r.domains,
              feedsDisabled: r.feedsDisabled || 0,
              feedsUnlinked: r.feedsUnlinked || 0,
            });
          } catch (e) {
            const notFound = /不存在/.test(e.message);
            return sendErr(res, notFound ? 404 : 400, e.message, notFound ? 'NOT_FOUND' : 'DELETE_FAILED');
          }
        }
      }
      /* ---------- 资讯源管理（config/feeds.json，契约「RSS 源 CRUD 优先」） ---------- */
      if (method === 'GET' && p === '/api/feeds') {
        const cfg = loadFeeds();
        const domains = loadDomains();
        return sendJSON(res, 200, {
          version: cfg.version,
          feeds: cfg.feeds,
          // 领域名查表：前端直接显示中文名，不用自己再拉一次 /api/domains
          domains: domains.domains.map(function (d) {
            return { id: d.id, name: d.name, enabled: d.enabled !== false, builtin: !!d.builtin };
          }),
          summary: {
            total: cfg.feeds.length,
            enabled: cfg.feeds.filter(function (f) { return f.enabled !== false; }).length,
            failing: cfg.feeds.filter(function (f) { return f.health && f.health.consecutiveFailures > 0; }).length,
            builtin: cfg.feeds.filter(function (f) { return f.builtin; }).length,
          },
          // 健康度总览（Round 5）：「14 个源 · 12 正常 · 1 失败 · 1 未知」。
          // 与 summary 并存而不是替换：summary 是历史字段（前端和旧测试都在用），
          // health 是新口径（含 unknown / disabled 与逐源状态），两者语义不同不能合并。
          health: healthOverview(cfg.feeds),
        });
      }
      if (method === 'POST' && p === '/api/feeds') {
        const body = await readBody(req).catch(function () { return null; });
        if (!body || typeof body !== 'object') return sendErr(res, 400, '请求体不是合法 JSON', 'INVALID_ARGUMENT');
        try {
          const feed = addFeed(body);
          return sendJSON(res, 201, { feed: feed, feeds: loadFeeds().feeds });
        } catch (e) {
          return sendErr(res, 400, e.message, 'INVALID_FEED');
        }
      }
      /* ---------- 恢复内置源默认值（内置源被改名 / 改领域后的回退路径） ---------- */
      // 同样必须排在 /api/feeds/:id 之前，否则 'restore' 会被当成 id。
      if (method === 'POST' && p === '/api/feeds/restore') {
        try {
          const r = restoreBuiltinFeeds();
          return sendJSON(res, 200, {
            restored: r.restored,
            added: r.added,
            feeds: r.feeds,
            message: r.restored || r.added
              ? '已恢复内置资讯源（' + r.restored + ' 个改动被还原，' + r.added + ' 个被补回）'
              : '内置资讯源本来就是默认状态',
          });
        } catch (e) {
          return sendErr(res, 500, '恢复失败：' + e.message, 'RESTORE_FAILED');
        }
      }
      /* ---------- 自动发现：给一个网址，找出它背后的 RSS/Atom ---------- */
      // 必须放在 /api/feeds/:id 的通用匹配之前，否则 'discover' 会被当成 id。
      if (method === 'POST' && p === '/api/feeds/discover') {
        const body = await readBody(req).catch(function () { return {}; });
        const target = String((body && (body.url || body.q)) || url.searchParams.get('url') || '').trim();
        if (!target) return sendErr(res, 400, '缺少 url：请粘贴网站地址', 'INVALID_ARGUMENT');
        try {
          const r = await discoverFeeds(target, { timeoutMs: Number(body.timeoutMs) || undefined });
          // 失败也返回 200 + 结构化原因：前端要能显示「为什么没找到」，
          // 而不是一句笼统的「失败」（契约明确要求）。
          return sendJSON(res, 200, r);
        } catch (e) {
          return sendJSON(res, 200, {
            ok: false, input: target, url: '', candidates: [], note: '',
            reason: '自动发现出错：' + e.message,
            advice: '可以直接把这个网站的订阅地址填进来。',
            elapsedMs: 0,
          });
        }
      }
      const feedTestM = p.match(/^\/api\/feeds\/([^/]+)\/test$/);
      if (method === 'POST' && feedTestM) {
        const id = decodeURIComponent(feedTestM[1]);
        try {
          return sendJSON(res, 200, await testFeed(id));
        } catch (e) {
          const notFound = /不存在/.test(e.message);
          return sendErr(res, notFound ? 404 : 500, e.message, notFound ? 'NOT_FOUND' : 'TEST_FAILED');
        }
      }
      const feedM = p.match(/^\/api\/feeds\/([^/]+)$/);
      if (feedM) {
        const id = decodeURIComponent(feedM[1]);
        if (method === 'GET') {
          const f = getFeed(id);
          if (!f) return sendErr(res, 404, '资讯源不存在：' + id, 'NOT_FOUND');
          return sendJSON(res, 200, { feed: f });
        }
        const body = method === 'GET' ? {} : await readBody(req).catch(function () { return {}; });
        if (method === 'PATCH' || method === 'PUT') {
          try {
            const feed = updateFeed(id, body || {});
            return sendJSON(res, 200, { feed: feed, feeds: loadFeeds().feeds });
          } catch (e) {
            const notFound = /不存在/.test(e.message);
            return sendErr(res, notFound ? 404 : 400, e.message, notFound ? 'NOT_FOUND' : 'INVALID_FEED');
          }
        }
        if (method === 'DELETE') {
          try {
            const r = removeFeed(id);
            return sendJSON(res, 200, { removed: r.removed, feeds: r.feeds });
          } catch (e) {
            const notFound = /不存在/.test(e.message);
            // 内置源不能删 → 400 + 明确文案（前端据此把按钮置灰并提示）
            return sendErr(res, notFound ? 404 : 400, e.message, notFound ? 'NOT_FOUND' : 'DELETE_FAILED');
          }
        }
      }
      /* ---------- 每日简报（契约第三节） ---------- */
      if (method === 'GET' && p === '/api/digest') {
        const wantDate = String(url.searchParams.get('date') || '').trim();
        // 不带 date：返回已有日报的索引 + 状态，供前端渲染「今日日报」页签的导航
        if (!wantDate) {
          const st = digestStatus();
          return sendJSON(res, 200, {
            dates: st.dates,
            latest: st.latest,
            today: st.date,
            aiReady: st.aiReady,
            aiReason: st.aiReason,
            digest: st.latest ? loadDigest(st.latest) : null,
          });
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(wantDate)) {
          return sendErr(res, 400, '日期格式应为 YYYY-MM-DD', 'INVALID_ARGUMENT');
        }
        let dg = loadDigest(wantDate);
        // 按需生成：有当天采集数据但还没生成日报时，顺手生成一份
        // （采集流程可能被中断，或者用户是升级前的老数据）
        if (!dg && url.searchParams.get('generate') !== '0') {
          try {
            dg = await generateDigestForDate(wantDate, {
              useAi: url.searchParams.get('ai') !== '0',
            });
          } catch (e) {
            if (e.code === 'NO_EDITION') {
              return sendErr(res, 404, '没有 ' + wantDate + ' 的采集数据，无法生成日报', 'NOT_FOUND');
            }
            // 生成失败也不 500：返回 404 + 原因，前端显示引导
            return sendErr(res, 404, '日报生成失败：' + e.message, 'DIGEST_FAILED');
          }
        }
        if (!dg) return sendErr(res, 404, '没有 ' + wantDate + ' 的日报', 'NOT_FOUND');
        return sendJSON(res, 200, { digest: dg });
      }
      /* 免本机 API Key 的 AI 日报供稿：取候选材料 / 保存模型写好的草稿 */
      if (method === 'GET' && p === '/api/digest/ai-material') {
        const wantDate = String(url.searchParams.get('date') || '').trim();
        try {
          const mat = await buildDigestMaterial(wantDate || undefined);
          return sendJSON(res, 200, mat);
        } catch (e) {
          return sendErr(res, e.code === 'NO_EDITION' ? 404 : 400, e.message, e.code || 'MATERIAL_FAILED');
        }
      }
      if (method === 'POST' && p === '/api/digest/save-ai') {
        const body = await readBody(req).catch(function () { return null; });
        if (!body || typeof body !== 'object') return sendErr(res, 400, '请求体必须是 JSON 对象', 'INVALID_ARGUMENT');
        try {
          const dg = await saveAiDraft(body.date || undefined, body, { model: body.model, topN: body.topN });
          return sendJSON(res, 200, { saved: true, digest: dg });
        } catch (e) {
          const status = e.code === 'NO_EDITION' ? 404 : 400;
          return sendErr(res, status, e.message, e.code || 'DIGEST_DRAFT_INVALID');
        }
      }
      /* 免本机 API Key 的雷达条目 AI 速览供稿：取带原文/README 片段的材料包 / 保存模型写好的速览 */
      if (method === 'GET' && p === '/api/summary/ai-material') {
        const wantDate = String(url.searchParams.get('date') || '').trim();
        try {
          const mat = await buildSummaryMaterial({
            date: wantDate || undefined,
            limit: Number(url.searchParams.get('limit') || 120),
            all: url.searchParams.get('all') === '1',
            fetchContext: url.searchParams.get('fetch') !== '0'
          });
          return sendJSON(res, 200, mat);
        } catch (e) {
          return sendErr(res, e.code === 'NO_EDITION' ? 404 : 400, e.message, e.code || 'SUMMARY_MATERIAL_FAILED');
        }
      }
      if (method === 'POST' && p === '/api/summary/save-ai') {
        const body = await readBody(req).catch(function () { return null; });
        if (!body || typeof body !== 'object') return sendErr(res, 400, '请求体必须是 JSON 对象', 'INVALID_ARGUMENT');
        try {
          const r = await saveAiSummaries(body.date || undefined, body, { model: body.model });
          return sendJSON(res, 200, Object.assign({ saved: true }, r));
        } catch (e) {
          const status = e.code === 'NO_EDITION' ? 404 : 400;
          return sendErr(res, status, e.message, e.code || 'SUMMARY_DRAFT_INVALID');
        }
      }
      if (method === 'POST' && p === '/api/digest/generate') {
        const body = await readBody(req).catch(function () { return {}; });
        const wantDate = String((body && body.date) || url.searchParams.get('date') || '').trim()
          || today();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(wantDate)) {
          return sendErr(res, 400, '日期格式应为 YYYY-MM-DD', 'INVALID_ARGUMENT');
        }
        try {
          const dg = await generateDigestForDate(wantDate, {
            useAi: body && body.ai === false ? false : (url.searchParams.get('ai') !== '0'),
            topN: body && body.topN,
          });
          return sendJSON(res, 200, { digest: dg, regenerated: true });
        } catch (e) {
          if (e.code === 'NO_EDITION') {
            return sendErr(res, 404, e.message, 'NOT_FOUND');
          }
          return sendErr(res, 500, '日报生成失败：' + e.message, 'DIGEST_FAILED');
        }
      }
      /* ---------- HN 搜索词派生（给设置页一个「从领域生成」按钮） ---------- */
      if (method === 'GET' && p === '/api/hn/queries') {
        const domains = loadDomains();
        const hnCfg = (readJSON(path.join(CONFIG_DIR, 'sources.json'), {}) || {}).hn || {};
        // 默认值与真实采集走同一个 resolveHNQueryCount，否则设置页预览的数字
        // 和实际跑的数字不一致——那是在骗用户（C2）。
        const resolved = resolveHNQueryCount(domains, hnCfg.searchQueryCount);
        const asked = Number(url.searchParams.get('limit'));
        const count = Number.isFinite(asked) && asked > 0 ? asked : resolved;
        const queries = deriveHNQueries(domains, count);
        // 只回白名单字段，不把整个 hn 配置对象（含用户私有设置）甩给前端
        return sendJSON(res, 200, {
          queries: queries,
          count: queries.length,
          configuredCount: Number(hnCfg.searchQueryCount) || 6,
          resolvedCount: resolved,
          mode: String(hnCfg.mode || 'top'),
          enabled: hnCfg.enabled !== false,
          searchMinPoints: Number(hnCfg.searchMinPoints ?? 3),
          searchWindowDays: Number(hnCfg.searchWindowDays ?? 30),
          enabledDomains: domains.domains.filter(function (d) { return d.enabled !== false; }).length,
        });
      }
      if (method === 'GET' && p === '/api/synonyms') {
        const cfg = loadSynonyms();
        return sendJSON(res, 200, { ...cfg, builtinCount: Object.keys(BUILTIN_SYNONYMS).length });
      }
      if ((method === 'PUT' || method === 'POST') && p === '/api/synonyms') {
        const body = await readBody(req).catch(function () { return null; });
        if (!body) return sendErr(res, 400, '请求体不是合法 JSON', 'INVALID_ARGUMENT');
        try {
          const cfg = saveSynonyms(body);
          return sendJSON(res, 200, cfg);
        } catch (e) {
          return sendErr(res, 400, '保存失败：' + e.message, 'INVALID_SYNONYMS');
        }
      }
      if (method === 'POST' && p === '/api/ai') {
        const body = await readBody(req);
        try {
          // 只接受白名单字段，避免任意字段写进配置文件
          const patch = {};
          ['enabled', 'provider', 'apiKey', 'baseUrl', 'model', 'temperature', 'timeoutMs', 'maxTokens', 'summarizeBudget', 'maxKeywordQueries'].forEach(function (k) {
            if (k in body) patch[k] = body[k];
          });
          if (body.features && typeof body.features === 'object') patch.features = body.features;
          return sendJSON(res, 200, saveAiConfig(patch));
        } catch (e) {
          return sendErr(res, 400, '保存失败：' + e.message, 'WRITE_FAILED');
        }
      }
      if (method === 'POST' && p === '/api/ai/keywords') {
        // 让本机 AI 现场策划一批关键词，只返回、不落盘；
        // 界面上可以预览后再决定要不要用它们采集。
        const cfg = loadAiConfig();
        if (!isAiReady(cfg)) return sendErr(res, 400, publicAiConfig(cfg).reason, 'AI_NOT_READY');
        try {
          const { suggestKeywords } = await import('./lib/ai.js');
          const modulesJson = deriveModulesConfig();
          const mods = (modulesJson.order || []).map(function (k) {
            return { key: k, name: (modulesJson.modules[k] && modulesJson.modules[k].name) || k };
          });
          const eds = listEditions().slice(0, 2);
          const recentTitles = [];
          for (const e of eds) {
            const d = readJSON(path.join(HISTORY_DIR, e.date + '.json'), null);
            ((d && d.items) || []).slice(0, 20).forEach(function (it) { recentTitles.push(it.titleZh || it.title); });
          }
          const r = await suggestKeywords({ modules: mods, recentTitles: recentTitles, days: 30, minStars: 200, max: cfg.maxKeywordQueries });
          return sendJSON(res, 200, { queries: r.queries || [], model: cfg.model });
        } catch (e) {
          return sendErr(res, 502, 'AI 策划失败：' + e.message, 'AI_UPSTREAM');
        }
      }
      if (method === 'POST' && p === '/api/ai/domain-plan') {
        // AI 一句话智能配置领域：只返回建议，不写配置；用户确认后才由向导落盘。
        // 没配 Key / 调用失败时返回结构化错误，前端自动退回本地词根表，流程不中断。
        const cfg = loadAiConfig();
        if (!isAiReady(cfg)) return sendErr(res, 400, publicAiConfig(cfg).reason, 'AI_NOT_READY');
        try {
          const body = await readBody(req).catch(function () { return {}; });
          const { planDomain } = await import('./lib/ai.js');
          const r = await planDomain({ name: body && body.name, desc: body && body.desc });
          // 无论成功还是上游失败都返回 200 + 结构化 ok，让前端走统一降级提示
          return sendJSON(res, 200, r);
        } catch (e) {
          return sendJSON(res, 200, { ok: false, reason: 'AI 配置失败：' + e.message });
        }
      }
      if (method === 'POST' && p === '/api/ai/test') {
        const cfg = loadAiConfig();
        if (!isAiReady(cfg)) return sendErr(res, 400, publicAiConfig(cfg).reason, 'AI_NOT_READY');
        try {
          return sendJSON(res, 200, await testAi());
        } catch (e) {
          return sendErr(res, 502, 'AI 调用失败：' + e.message, 'AI_UPSTREAM');
        }
      }
      /* ---------- 媒体资源模块 ---------- */
      if (method === 'GET' && p === '/api/media/sources') {
        return sendJSON(res, 200, { sources: MEDIA_SOURCES, mediaRoot: mediaRoot() });
      }
      if (method === 'GET' && p === '/api/media/search') {
        const q = url.searchParams.get('q') || '';
        if (!q.trim()) return sendErr(res, 400, '缺少 q 参数', 'INVALID_ARGUMENT');
        try {
          // sources 可选：?sources=nasa,europeana 只查指定源（否则全查）。
          // 不传时 undefined → searchMedia 用默认的全部源。
          const srcParam = url.searchParams.get('sources');
          const srcList = srcParam ? srcParam.split(',').map(function (s) { return s.trim(); }).filter(Boolean) : undefined;
          const r = await searchMedia(q, {
            limit: Number(url.searchParams.get('limit') || 6),
            max: Number(url.searchParams.get('max') || 40),
            sources: srcList
          });
          // 可选：让云端模型审一遍，标出真正值得看的（AI 不可用时安静跳过）
          const wantAI = url.searchParams.get('ai') !== '0';
          if (wantAI && r.items.length) {
            try {
              const rev = await reviewMedia(r.items, { query: q, wants: url.searchParams.get('wants') || '' });
              if (rev) {
                r.aiReview = rev;
                // 按模型评分重排：有评分的排前面，保持原顺序兜底
                const scoreOf = new Map();
                rev.ranked.forEach(function (x) { scoreOf.set(x.i, x); });
                r.items = r.items.map(function (it, i) { return { it: it, s: scoreOf.get(i) }; })
                  .sort(function (a, b) {
                    const sa = a.s ? a.s.score : -1;
                    const sb = b.s ? b.s.score : -1;
                    return sb - sa;
                  })
                  .map(function (x) {
                    if (x.s) { x.it.aiScore = x.s.score; x.it.aiWhy = x.s.why; }
                    return x.it;
                  });
              }
            } catch (e) {
              r.aiReviewError = e.message;
            }
          }
          return sendJSON(res, 200, r);
        } catch (e) {
          return sendErr(res, 502, '搜索失败：' + e.message, 'UPSTREAM');
        }
      }
      /* ---------- 影视资源（公共领域长片/电视剧） ---------- */
      if (method === 'GET' && p === '/api/media/movies') {
        const q = url.searchParams.get('q') || '';
        try {
          const r = await searchMovies(q, {
            limit: Number(url.searchParams.get('limit') || 12),
            sort: url.searchParams.get('sort') || 'popular',
            collections: url.searchParams.get('collections')
              ? url.searchParams.get('collections').split(',')
              : null
          });
          r.collections = ARCHIVE_COLLECTIONS;
          return sendJSON(res, 200, r);
        } catch (e) {
          return sendErr(res, 502, '影视检索失败：' + e.message, 'UPSTREAM');
        }
      }
      if (method === 'GET' && p === '/api/media/movie-files') {
        const id = url.searchParams.get('id') || '';
        if (!id) return sendErr(res, 400, '缺少 id', 'INVALID_ARGUMENT');
        try { return sendJSON(res, 200, await movieFiles(id)); }
        catch (e) { return sendErr(res, 502, '取文件清单失败：' + e.message, 'UPSTREAM'); }
      }
      if (method === 'GET' && p === '/api/media/collections') {
        try { return sendJSON(res, 200, { collections: await collectionStats() }); }
        catch (e) { return sendJSON(res, 200, { collections: ARCHIVE_COLLECTIONS }); }
      }
      if (method === 'GET' && p === '/api/media/library') {
        return sendJSON(res, 200, { items: listMediaLibrary(), mediaRoot: mediaRoot() });
      }
      if (method === 'POST' && p === '/api/media/describe') {
        const body = await readBody(req);
        if (!body || !body.item) return sendErr(res, 400, '缺少 item', 'INVALID_ARGUMENT');
        const d = await describeMedia(body.item);
        return sendJSON(res, 200, d || { text: '', unavailable: true });
      }
      if (method === 'POST' && p === '/api/media/download') {
        const body = await readBody(req);
        if (!body || !body.item) return sendErr(res, 400, '缺少 item', 'INVALID_ARGUMENT');
        const job = createJob('media-download', { title: body.item.title || '' });
        (async function () {
          try {
            emit(job, { phase: 'start', message: '准备下载 ' + (body.item.title || '') });
            const res2 = await downloadMedia(body.item, {
              shouldAbort: function () { return job.status === 'cancelled'; },
              onEvent: function (e) { emit(job, e); },
              config: loadConfig()
            });
            finish(job, { file: res2.file, size: res2.size, elapsed: res2.elapsed });
          } catch (e) {
            fail(job, e);
          }
        })();
        return sendJSON(res, 202, { jobId: job.id });
      }
      if (method === 'POST' && p === '/api/media/remove') {
        const body = await readBody(req);
        if (!body || !body.id) return sendErr(res, 400, '缺少 id', 'INVALID_ARGUMENT');
        try { return sendJSON(res, 200, removeMedia(body.id)); }
        catch (e) { return sendErr(res, 500, e.message, 'REMOVE_FAILED'); }
      }
      if (method === 'POST' && p === '/api/media/play') {
        const body = await readBody(req);
        if (!body || !body.id) return sendErr(res, 400, '缺少 id', 'INVALID_ARGUMENT');
        try { return sendJSON(res, 200, await openMedia(body.id, { player: body.player || '' })); }
        catch (e) { return sendErr(res, 400, e.message, 'PLAY_FAILED'); }
      }
      if (method === 'GET' && p === '/api/media/file') {
        // 直出媒体文件给浏览器播放（支持 Range）
        const id = url.searchParams.get('id') || '';
        const lib = listMediaLibrary();
        const hit = lib.find(function (x) { return x.id === id; });
        if (!hit) return sendErr(res, 404, '媒体库里没有这个条目', 'NOT_FOUND');
        if (!fs.existsSync(hit.file)) return sendErr(res, 410, '文件已不存在', 'GONE');
        return serveMediaFile(req, res, hit.file);
      }
      if (p === '/api/favorites') {
        if (method === 'GET') return sendJSON(res, 200, { favorites: listFavorites() });
        if (method === 'POST') {
          const body = await readBody(req).catch(function () { return {}; });
          try { return sendJSON(res, 200, addFavorite(body)); }
          catch (e) { return sendErr(res, 400, e.message, 'INVALID_ARGUMENT'); }
        }
        if (method === 'DELETE') {
          const key = url.searchParams.get('key') || '';
          try { return sendJSON(res, 200, removeFavorite(key)); }
          catch (e) { return sendErr(res, 500, e.message, 'REMOVE_FAILED'); }
        }
      }
      if (p === '/api/briefs') {
        if (method === 'GET') return sendJSON(res, 200, { briefs: listBriefs() });
        if (method === 'POST') {
          const body = await readBody(req).catch(function () { return {}; });
          try { return sendJSON(res, 200, addBriefs(body)); }
          catch (e) { return sendErr(res, 400, e.message, 'INVALID_ARGUMENT'); }
        }
        if (method === 'PUT') {
          const body = await readBody(req).catch(function () { return {}; });
          try { return sendJSON(res, 200, updateBrief(body.id, body)); }
          catch (e) { return sendErr(res, 400, e.message, 'UPDATE_FAILED'); }
        }
        if (method === 'DELETE') {
          return sendJSON(res, 200, removeBrief(url.searchParams.get('id') || ''));
        }
      }
      /* ---------- 功能心愿：POST /api/wishes ---------- */
      // 「我想要 RSS / 论文源」这类诉求，纯本地记录到 data/user.json。
      // 存在的意义：领域向导的数据源一栏目前只有 GitHub 真能用，
      // 与其放假勾选框，不如让用户能表达诉求（见 DomainManager 第 2 步）。
      if (p === '/api/wishes') {
        if (method === 'GET') return sendJSON(res, 200, { wishes: listWishes() });
        if (method === 'POST') {
          const body = await readBody(req).catch(function () { return {}; });
          try { return sendJSON(res, 200, addWish(body.kind, body.note)); }
          catch (e) { return sendErr(res, 400, e.message, 'INVALID_ARGUMENT'); }
        }
        if (method === 'DELETE') {
          const kind = url.searchParams.get('kind') || '';
          return sendJSON(res, 200, removeWish(kind));
        }
      }
      /* ---------- 已读记录 ---------- */
      // GET    /api/reads            → { reads: {key: 时间戳}, total }
      // POST   /api/reads            → { items:[{url|fullName|title}] } 标记已读
      // DELETE /api/reads            → ?key=x 取消单条；不带 key 则清空全部
      //
      // 为什么存在：这是每天早晚各开一次的工具，用户最想知道的是
      // 「上次之后来了什么新的」。没有已读态时，103 条每次都从头看一遍。
      if (p === '/api/reads') {
        if (method === 'GET') {
          const reads = listReads();
          return sendJSON(res, 200, { reads: reads, total: Object.keys(reads).length });
        }
        if (method === 'POST') {
          const body = await readBody(req).catch(function () { return {}; });
          // 支持 {items:[...]} 批量，也支持单条对象直接传
          const items = Array.isArray(body.items) ? body.items : [body];
          try { return sendJSON(res, 200, markRead(items)); }
          catch (e) { return sendErr(res, 400, e.message, 'INVALID_ARGUMENT'); }
        }
        if (method === 'DELETE') {
          const key = url.searchParams.get('key') || '';
          if (!key) return sendJSON(res, 200, clearReads());
          return sendJSON(res, 200, unmarkRead([{ url: key }]));
        }
      }
      if (p === '/api/searches') {        if (method === 'GET') {
          return sendJSON(res, 200, { searches: listSearches(), top: topSearches(10) });
        }
        if (method === 'POST') {
          const body = await readBody(req).catch(function () { return {}; });
          return sendJSON(res, 200, recordSearch(body.q));
        }
        if (method === 'DELETE') {
          return sendJSON(res, 200, clearSearches());
        }
      }
      if (p === '/api/watches') {
        if (method === 'GET') {
          return sendJSON(res, 200, { watches: listWatches() });
        }
        if (method === 'POST') {
          const body = await readBody(req).catch(function () { return {}; });
          try { return sendJSON(res, 200, addWatch(body.word)); }
          catch (e) { return sendErr(res, 400, e.message, 'INVALID_ARGUMENT'); }
        }
        if (method === 'DELETE') {
          const word = url.searchParams.get('word') || '';
          return sendJSON(res, 200, removeWatch(word));
        }
      }
      if (method === 'GET' && p === '/api/watches/hits') {
        const date = url.searchParams.get('date') || '';
        let ed;
        if (date) {
          ed = readJSON(path.join(DATA_DIR, 'history', date + '.json'), null);
        } else {
          // listEditions() 已按日期倒序，[0] 就是最新一期
          const eds = listEditions();
          const latest = eds.length ? eds[0] : null;
          ed = latest ? readJSON(path.join(DATA_DIR, 'history', latest.date + '.json'), null) : null;
        }
        if (!ed) return sendJSON(res, 200, { hits: [], date: date || null });
        const hits = matchWatches(ed.items || []).map(function (h) {
          return {
            word: h.word,
            title: h.item.titleZh || h.item.title,
            url: h.item.url,
            module: h.item.module,
            kind: h.item.kind
          };
        });
        return sendJSON(res, 200, { date: ed.date, hits: hits.slice(0, 50), total: hits.length });
      }
      if (method === 'GET' && p === '/api/stats') {
        const eds = listEditions();
        const latest = eds[0] || null;
        const state = readState();
        return sendJSON(res, 200, {
          editions: eds.length,
          latestDate: latest ? latest.date : null,
          latestTotal: latest ? latest.total : 0,
          installedCount: state.installs.length,
          installRoot: loadConfig().installRoot,
          collecting: collectingNow()
        });
      }
      /* ---------- 我的工作台（data/workbench.json） ---------- */
      if (p === '/api/workbench') {
        if (method === 'GET') {
          const wb = touchWorkbench();
          return sendJSON(res, 200, {
            workbench: wb,
            quotes: BUILTIN_QUOTES.concat(wb.quotes),
            today: today()
          });
        }
        if (method === 'PUT' || method === 'POST') {
          const body = await readBody(req).catch(function () { return {}; });
          return sendJSON(res, 200, { workbench: saveWorkbench(body) });
        }
      }
      if (method === 'POST' && p === '/api/workbench/reset') {
        return sendJSON(res, 200, { workbench: resetWorkbench() });
      }
      if (method === 'GET' && p === '/api/workbench/backup') {
        return sendJSON(res, 200, exportBackup());
      }
      if (method === 'POST' && p === '/api/workbench/restore') {
        const body = await readBody(req, 8 * 1024 * 1024).catch(function () { return {}; });
        try { return sendJSON(res, 200, importBackup(body)); }
        catch (e) { return sendErr(res, 400, e.message, 'INVALID_BACKUP'); }
      }
      if (method === 'GET' && p === '/api/workbench/mcp-status') {
        const clients = inspectClients();
        const probe = await cachedMcpProbe();
        const configured = clients.some(function (c) { return c.status === 'already' || c.status === 'written'; });
        const eds = listEditions();
        const latest = eds[0] || null;
        const briefPath = path.join(DATA_DIR, 'morning-brief.md');
        return sendJSON(res, 200, {
          configured: configured,
          command: MCP_NODE,
          args: [MCP_SCRIPT],
          clients: clients,
          probeOk: probe.ok,
          toolCount: probe.tools,
          toolNames: probe.names || [],
          prompts: getPrompts({ toolCount: probe.tools }),
          dualTrack: DUAL_TRACK,
          routine: readRoutineStatus(),
          briefExists: fs.existsSync(briefPath),
          latestDate: latest ? latest.date : null,
          staleDays: latest ? Math.max(0, Math.floor((Date.now() - new Date(latest.date + 'T00:00:00+08:00').getTime()) / 86400000)) : -1,
          collecting: collectingNow()
        });
      }
      if (method === 'POST' && p === '/api/workbench/setup-mcp') {
        const report = await setupReport({ apply: true });
        mcpProbeCache = { at: 0, data: null };
        return sendJSON(res, 200, report);
      }
      if (method === 'GET' && p === '/api/workbench/routine') {
        const briefPath = path.join(DATA_DIR, 'morning-brief.md');
        let brief = '';
        try { brief = fs.readFileSync(briefPath, 'utf8'); } catch (e) { /* 还没生成 */ }
        return sendJSON(res, 200, { status: readRoutineStatus(), brief: brief });
      }
      if (method === 'POST' && p === '/api/workbench/routine') {
        const body = await readBody(req).catch(function () { return {}; });
        const force = !!(body && body.force);
        const st = readRoutineStatus();
        if (!force && st && st.date === today() && st.status === 'ok') {
          return sendJSON(res, 200, { started: false, skipped: true, reason: '今天已成功巡检过', status: st });
        }
        const started = startRoutine(force);
        return sendJSON(res, started ? 200 : 500, { started: started, force: force });
      }
      if (method === 'POST' && p === '/api/workbench/one-shot') {
        const report = await setupReport({ apply: true });
        mcpProbeCache = { at: 0, data: null };
        const st = readRoutineStatus();
        const routineStarted = (st && st.date === today() && st.status === 'ok') ? false : startRoutine(false);
        return sendJSON(res, 200, Object.assign({}, report, { routineStarted: routineStarted }));
      }
      /* ---------- 我的文件（工作台资料管理） ---------- */
      if (p === '/api/workfiles') {
        if (method === 'GET') {
          try { return sendJSON(res, 200, listFiles(url.searchParams.get('dir') || '')); }
          catch (e) { return sendErr(res, 400, e.message, 'INVALID_PATH'); }
        }
        if (method === 'POST') {
          const body = await readBody(req, 8 * 1024 * 1024).catch(function () { return {}; });
          try { return sendJSON(res, 200, fileAction(body)); }
          catch (e) { return sendErr(res, 400, e.message, 'FILE_ACTION_FAILED'); }
        }
      }
      if (method === 'GET' && p === '/api/workfiles/content') {
        try { return sendJSON(res, 200, readTextFile(url.searchParams.get('path') || '')); }
        catch (e) { return sendErr(res, 400, e.message, 'READ_FAILED'); }
      }
      if (method === 'POST' && p === '/api/workfiles/open') {
        const body = await readBody(req).catch(function () { return {}; });
        try { return sendJSON(res, 200, openWithSystem(body.path || '')); }
        catch (e) { return sendErr(res, 400, e.message, 'OPEN_FAILED'); }
      }
      if (method === 'GET' && p === '/api/workfiles/download') {
        try {
          const f = fileForDownload(url.searchParams.get('path') || '');
          res.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-disposition': 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(f.name),
            'content-length': fs.statSync(f.file).size
          });
          return fs.createReadStream(f.file).pipe(res);
        } catch (e) { return sendErr(res, 400, e.message, 'DOWNLOAD_FAILED'); }
      }
      return sendErr(res, 404, '未知接口：' + p, 'NOT_FOUND');
    }

    if (method !== 'GET' && method !== 'HEAD') return sendErr(res, 405, '不支持的请求方法');
    return await serveStatic(req, res, p);
  } catch (e) {
    return sendErr(res, 500, e && e.message ? e.message : String(e), 'INTERNAL');
  }
});

server.listen(PORT, HOST, function () {
  ensureDir(path.join(ROOT, 'data'));
  console.log('');
  console.log('  ◉ 互联网雷达 · Radar Hub');
  console.log('  ─────────────────────────────');
  console.log('  界面   http://' + HOST + ':' + PORT);
  console.log('  接口   http://' + HOST + ':' + PORT + '/api/health');
  if (!fs.existsSync(path.join(WEB_DIR, 'index.html'))) {
    console.log('');
    console.log('  ! 前端尚未构建：请先运行 pnpm run web:build');
  }
  console.log('');
});
