// 安装引擎：把雷达收录的开源项目一键落到本地目录
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CONFIG_DIR, DATA_DIR, ensureDir, readJSON, writeJSON } from './util.js';
import { detectProxy, openViaProxy, clearProxyCache } from './proxy.js';

const execFileP = promisify(execFile);
const CONFIG_FILE = path.join(CONFIG_DIR, 'install.json');
const STATE_FILE = path.join(DATA_DIR, 'installed.json');
const API = 'https://api.github.com';

// 默认安装目录放在当前用户主目录下，任何机器都能写
const HOME_APPS = path.join(os.homedir(), 'RadarApps');

export const DEFAULT_CONFIG = {
  installRoot: HOME_APPS,
  // 安装目录本身即可写范围：所有工具都装在这一个文件夹下，便于管理
  allowedRoots: [HOME_APPS],
  // 媒体资源库目录（搜索到的影视/音乐下载到这里）
  mediaRoot: path.join(os.homedir(), 'RadarMedia'),
  autoInstallDeps: false,
  githubToken: '',
  downloadTimeoutMs: 300000
};

export function loadConfig() {
  const saved = readJSON(CONFIG_FILE, null) || {};
  return Object.assign({}, DEFAULT_CONFIG, saved);
}

export function saveConfig(patch) {
  const next = Object.assign(loadConfig(), patch || {});
  validateConfig(next);
  writeJSON(CONFIG_FILE, next);
  return next;
}

function norm(p) {
  return path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
}

export function isInside(target, roots) {
  const t = norm(target);
  return (roots || []).some(function (r) {
    const b = norm(r);
    return t === b || t.indexOf(b + path.sep) === 0 || t.indexOf(b + '/') === 0;
  });
}

export function validateConfig(cfg) {
  if (!cfg.installRoot) throw new Error('installRoot 不能为空');
  if (!Array.isArray(cfg.allowedRoots) || cfg.allowedRoots.length === 0) {
    throw new Error('allowedRoots 不能为空，至少配置一个允许写入的根目录');
  }
  // 允许 installRoot 与 allowedRoots 完全相等（推荐用法：只在一个目录里装东西）
  if (!isInside(cfg.installRoot, cfg.allowedRoots)) {
    throw new Error('installRoot 必须位于 allowedRoots 之内，当前值越界');
  }
  return true;
}

function safeName(s) {
  return String(s || '').replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+|-+$/g, '') || 'unnamed';
}

function ghHeaders(cfg) {
  const h = { accept: 'application/vnd.github+json', 'user-agent': 'internet-radar-installer' };
  const token = (cfg && cfg.githubToken) || process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) h.authorization = 'Bearer ' + token;
  return h;
}

async function ghGet(cfg, apiPath) {
  const res = await fetch(API + apiPath, { headers: ghHeaders(cfg) });
  if (res.status === 404) return null;
  if (res.status === 403) {
    const body = await res.text();
    if (/rate limit/i.test(body)) {
      throw new Error('GitHub API 触发限流，请在配置里填入 githubToken 后重试');
    }
    throw new Error('GitHub API 拒绝访问 (403)');
  }
  if (!res.ok) throw new Error('GitHub API 错误 HTTP ' + res.status);
  return await res.json();
}

const WIN_HINTS = ['windows', 'win64', 'win32', 'win-', '-win', 'win_', 'x64', 'amd64', 'x86_64', 'portable'];
const BAD_HINTS = ['macos', 'darwin', 'osx', 'linux', 'arm64', 'aarch64', 'android', 'ios', 'source', '-src', 'sha256', 'checksums', '.asc', '.sig'];
const OK_EXT = ['.exe', '.msi', '.zip', '.7z'];

export function scoreAsset(name) {
  const n = String(name || '').toLowerCase();
  let score = 0;
  const ext = path.extname(n);
  if (OK_EXT.indexOf(ext) === -1) return -999;
  // 其他平台直接淘汰，不给任何机会
  if (/(macos|darwin|osx|\.dmg|linux|\.deb|\.rpm|\.appimage|android|ios)/.test(n)) return -999;
  if (/(arm64|aarch64)/.test(n)) return -999;
  if (/(\.sig|\.sha256|\.asc|checksums)/.test(n)) return -999;
  for (const h of WIN_HINTS) if (n.indexOf(h) !== -1) score += 10;
  // 绿色版压缩包优先：解压即用，不需要跑安装程序
  if (n.indexOf('portable') !== -1) score += 30;
  if (ext === '.zip') score += 10;
  // setup.exe / .msi 是安装器，需要交互点击，且体积通常很大
  if (/setup|installer/i.test(n)) score -= 40;
  if (ext === '.msi') score -= 20;
  if (ext === '.exe') score += 5;
  return score;
}

export function pickAsset(assets) {
  const list = (assets || []).map(function (a) {
    return { name: a.name, url: a.browser_download_url, size: a.size || 0, score: scoreAsset(a.name) };
  }).filter(function (a) { return a.score > -100 && a.url; });
  list.sort(function (a, b) { return b.score - a.score; });
  return list[0] || null;
}

export function parseRepo(item) {
  const full = item.fullName || item.repo || '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(full)) throw new Error('不是有效的 GitHub 仓库标识: ' + full);
  const parts = full.split('/');
  return { owner: parts[0], repo: parts[1], fullName: full };
}

export async function planInstall(item, cfg) {
  const c = cfg || loadConfig();
  const r = parseRepo(item);
  // 仓库元数据：安全审计要用到 license / stars / 最近更新
  const meta = await ghGet(c, '/repos/' + r.owner + '/' + r.repo).catch(function () { return null; });
  const rel = await ghGet(c, '/repos/' + r.owner + '/' + r.repo + '/releases/latest').catch(function () { return null; });
  const asset = rel ? pickAsset(rel.assets) : null;
  const metaOut = {
    license: (meta && meta.license && meta.license.spdx_id) || '',
    stars: (meta && meta.stargazers_count) || 0,
    pushedAt: (meta && meta.pushed_at) || ''
  };
  if (asset) {
    return Object.assign({
      strategy: 'release',
      fullName: r.fullName,
      repoName: r.repo,
      url: asset.url,
      assetName: asset.name,
      size: asset.size,
      tag: rel.tag_name || '',
      note: '从 Release 下载二进制包 ' + asset.name
    }, metaOut);
  }
  if (!meta) throw new Error('仓库不存在或无权访问: ' + r.fullName);
  return Object.assign({
    strategy: 'git',
    fullName: r.fullName,
    repoName: r.repo,
    url: 'https://github.com/' + r.fullName + '.git',
    branch: (meta && meta.default_branch) || 'main',
    language: (meta && meta.language) || '',
    note: '没有可用的 Release 二进制包，改为 git clone 源码'
  }, metaOut);
}

async function downloadTo(url, dest, cfg, onEvent, shouldAbort) {
  downloadTo._lastPct = -1;
  downloadTo._shouldAbort = shouldAbort || null;
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, cfg.downloadTimeoutMs || 300000);
  try {
    let res;
    const proxy = await detectProxy();
    if (proxy) {
      if (onEvent) onEvent({ phase: 'download', percent: 0, message: '通过代理 ' + proxy.url + ' 下载' });
      try {
        const tunnel = await openViaProxy(proxy.url, url, 30000);
        res = tunnel.response;
      } catch (pe) {
        if (onEvent) onEvent({ phase: 'download', percent: 0, message: '代理失败，改用直连' });
        clearProxyCache();
        res = null;
      }
    }
    if (!res) {
      try {
        res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': 'internet-radar-installer' } });
      } catch (e) {
        const reason = e && e.cause && e.cause.code ? e.cause.code : (e && e.message ? e.message : String(e));
        if (e && e.name === 'AbortError') {
          throw new Error('下载超时（' + Math.round((cfg.downloadTimeoutMs || 300000) / 1000) + ' 秒）。大文件请在设置里调大超时');
        }
        throw new Error('下载连接失败：' + reason + '。GitHub 下载通常需要代理，请确认代理已启动');
      }
    }
    if (res.statusCode && res.statusCode !== 200) throw new Error('下载失败 HTTP ' + res.statusCode + '（' + url.split('/').pop() + '）');
    if (res.ok === false) throw new Error('下载失败 HTTP ' + res.status + '（' + url.split('/').pop() + '）');
    const hdrs = res.headers;
    const total = Number((hdrs && hdrs['content-length']) || (hdrs && hdrs.get ? hdrs.get('content-length') : 0) || 0);
    const out = fs.createWriteStream(dest);
    let got = 0;
    const t0 = Date.now();
    let lastAt = t0;
    let lastBytes = 0;
    let smoothSpeed = 0;

    const fmtSize = function (b) {
      if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
      if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
      if (b >= 1024) return (b / 1024).toFixed(0) + ' KB';
      return b + ' B';
    };
    const fmtSpeed = function (bps) {
      if (bps >= 1048576) return (bps / 1048576).toFixed(1) + ' MB/s';
      if (bps >= 1024) return (bps / 1024).toFixed(0) + ' KB/s';
      return bps + ' B/s';
    };
    const fmtEta = function (sec) {
      if (!isFinite(sec) || sec <= 0) return '';
      if (sec >= 60) return Math.floor(sec / 60) + ' 分 ' + Math.round(sec % 60) + ' 秒';
      return Math.round(sec) + ' 秒';
    };

    for await (const chunk of res) {
      if (typeof downloadTo._shouldAbort === 'function' && downloadTo._shouldAbort()) {
        out.destroy();
        try { res.destroy(); } catch (e) {}
        throw new Error('下载已取消');
      }
      got += chunk.length;
      if (!out.write(chunk)) await new Promise(function (r) { out.once('drain', r); });

      if (onEvent) {
        const now = Date.now();
        // 每 400ms 上报一次，兼顾流畅与开销
        if (now - lastAt >= 400) {
          const instSpeed = (got - lastBytes) / ((now - lastAt) / 1000);
          smoothSpeed = smoothSpeed ? smoothSpeed * 0.7 + instSpeed * 0.3 : instSpeed;
          lastAt = now;
          lastBytes = got;
          const pct = total ? Math.round(got / total * 100) : null;
          const eta = total && smoothSpeed > 0 ? (total - got) / smoothSpeed : 0;
          const parts = [fmtSize(got)];
          if (total) parts.push('/ ' + fmtSize(total));
          parts.push('· ' + fmtSpeed(smoothSpeed));
          if (eta) parts.push('· 剩余 ' + fmtEta(eta));
          onEvent({
            phase: 'download',
            percent: pct,
            bytes: got,
            totalBytes: total,
            speed: Math.round(smoothSpeed),
            etaSec: Math.round(eta) || 0,
            message: '下载中 ' + parts.join(' ')
          });
        }
      }
    }
    // 收尾补一条 100%
    if (onEvent) {
      onEvent({
        phase: 'download',
        percent: 100,
        bytes: got,
        totalBytes: total || got,
        speed: Math.round(smoothSpeed),
        etaSec: 0,
        message: '下载完成 ' + fmtSize(got) + ' · 平均 ' + fmtSpeed(got / Math.max(1, (Date.now() - t0) / 1000))
      });
    }
    await new Promise(function (r) { out.end(r); });
    return got;
  } finally {
    clearTimeout(timer);
  }
}

async function extractArchive(file, dest) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.zip') {
    await execFileP('tar', ['-xf', file, '-C', dest], { timeout: 240000, windowsHide: true });
    return true;
  }
  if (ext === '.7z') throw new Error('暂不支持 7z 自动解压，请手动解压到目标目录');
  return false;
}

async function flattenSingleDir(dest) {
  const entries = await fsp.readdir(dest, { withFileTypes: true });
  const dirs = entries.filter(function (e) { return e.isDirectory(); });
  const files = entries.filter(function (e) { return e.isFile(); });
  if (dirs.length === 1 && files.length === 0) {
    const inner = path.join(dest, dirs[0].name);
    const kids = await fsp.readdir(inner);
    for (const k of kids) {
      await fsp.rename(path.join(inner, k), path.join(dest, k)).catch(function () {});
    }
    await fsp.rmdir(inner).catch(function () {});
    return dirs[0].name;
  }
  return null;
}

async function runDeps(dir, cfg, onEvent) {
  if (!cfg.autoInstallDeps) return '跳过依赖安装';
  const pkg = path.join(dir, 'package.json');
  if (fs.existsSync(pkg)) {
    onEvent({ phase: 'deps', message: '安装 Node 依赖…' });
    await execFileP('pnpm', ['install'], { cwd: dir, timeout: 600000, windowsHide: true, shell: true });
    return '已安装 Node 依赖';
  }
  const req = path.join(dir, 'requirements.txt');
  if (fs.existsSync(req)) {
    onEvent({ phase: 'deps', message: '安装 Python 依赖…' });
    await execFileP('python', ['-m', 'pip', 'install', '-r', 'requirements.txt'], { cwd: dir, timeout: 900000, windowsHide: true });
    return '已安装 Python 依赖';
  }
  return '无依赖清单';
}

export function readState() {
  const s = readJSON(STATE_FILE, null) || { installs: [] };
  if (!Array.isArray(s.installs)) s.installs = [];
  return s;
}

export function listInstalled() {
  return readState().installs.slice().sort(function (a, b) { return (b.installedAt || 0) - (a.installedAt || 0); });
}

function recordInstall(rec) {
  const s = readState();
  s.installs = s.installs.filter(function (x) { return x.fullName !== rec.fullName; });
  s.installs.push(rec);
  writeJSON(STATE_FILE, s);
}

export async function install(item, opts) {
  const options = opts || {};
  const onEvent = options.onEvent || function () {};
  const cfg = options.config || loadConfig();
  validateConfig(cfg);
  const plan = options.plan || await planInstall(item, cfg);
  if (options.shouldAbort && options.shouldAbort()) throw new Error('任务已取消');
  onEvent({ phase: 'plan', message: plan.note });

  const dirName = safeName(plan.repoName);
  const targetDir = path.join(cfg.installRoot, dirName);
  if (!isInside(targetDir, cfg.allowedRoots)) throw new Error('目标目录越界: ' + targetDir);
  ensureDir(cfg.installRoot);

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'radar-install-'));
  let depsNote = '';
  try {
    if (plan.strategy === 'release') {
      const file = path.join(tmpDir, safeName(plan.assetName));
      onEvent({ phase: 'download', percent: 0, message: '开始下载 ' + plan.assetName });
      await downloadTo(plan.url, file, cfg, onEvent, options.shouldAbort);
      ensureDir(targetDir);
      const ext = path.extname(plan.assetName).toLowerCase();
      if (ext === '.exe' || ext === '.msi') {
        await fsp.copyFile(file, path.join(targetDir, plan.assetName));
        onEvent({ phase: 'extract', message: '已放置安装包 ' + plan.assetName });
      } else {
        onEvent({ phase: 'extract', message: '解压归档…' });
        await extractArchive(file, targetDir);
        const inner = await flattenSingleDir(targetDir);
        if (inner) onEvent({ phase: 'extract', message: '已展开子目录 ' + inner });
      }
    } else {
      ensureDir(targetDir);
      onEvent({ phase: 'clone', message: 'git clone ' + plan.fullName });
      await execFileP('git', ['clone', '--depth', '1', '--branch', plan.branch, plan.url, targetDir], { timeout: 600000, windowsHide: true });
    }
    depsNote = await runDeps(targetDir, cfg, onEvent);
    const rec = {
      fullName: plan.fullName,
      name: plan.repoName,
      dir: targetDir,
      strategy: plan.strategy,
      assetName: plan.assetName || '',
      tag: plan.tag || '',
      installedAt: Date.now(),
      depsNote: depsNote
    };
    recordInstall(rec);
    onEvent({ phase: 'done', percent: 100, message: '安装完成 → ' + targetDir });
    return rec;
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(function () {});
  }
}

/** 给候选可执行文件打分：主程序分高，CLI/辅助工具分低 */
export function scoreExe(name, appName) {
  const n = String(name || '').toLowerCase();
  const base = n.replace(/\.exe$/, '');
  const app = String(appName || '').toLowerCase();
  let score = 0;

  // 排除项：卸载程序、安装器、更新器、崩溃上报
  if (/unins|uninstall|setup|install|update|crash|report|elevate|helper|service|daemon/i.test(base)) return -999;

  // 主程序：与安装目录同名，最高优先
  if (app && base === app) score += 100;

  // CLI 后缀：明显是命令行附属工具，压低
  if (/(^|[-_])cli$/.test(base)) score -= 60;
  if (/^cli([-_]|$)/.test(base)) score -= 60;
  if (/console|terminal|tui/i.test(base)) score -= 40;

  // 没有后缀的纯名字（如 pdfcraft.exe）比带 -cli 的更可能是主程序
  if (base === app) score += 20;

  // 常见 GUI 程序名加分
  if (/app|desktop|gui|studio|editor/i.test(base)) score += 15;

  // 名字越短越可能是主程序
  score += Math.max(0, 12 - base.length) * 0.5;

  return score;
}

/** 在目录里收集所有 exe（含一级子目录） */
function collectExes(dir, depth) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.isFile() && /\.exe$/i.test(e.name)) {
      out.push({ name: e.name, file: path.join(dir, e.name) });
    } else if (e.isDirectory() && (depth || 0) < 1 && !/^(node_modules|\.git)$/i.test(e.name)) {
      out.push(...collectExes(path.join(dir, e.name), (depth || 0) + 1));
    }
  }
  return out;
}

/** 在安装目录里找出可执行入口（主程序优先） */
export function findExecutable(dir, appName) {
  if (!fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = entries.filter(function (e) { return e.isFile(); }).map(function (e) { return e.name; });
  const app = appName || path.basename(dir);

  // 1) 收集 exe 并按"主程序可能性"排序
  const candidates = collectExes(dir, 0)
    .map(function (c) { return Object.assign({}, c, { score: scoreExe(c.name, app) }); })
    .filter(function (c) { return c.score > -100; })
    .sort(function (a, b) { return b.score - a.score; });

  if (candidates.length) {
    const best = candidates[0];
    const base = best.name.replace(/\.exe$/i, '').toLowerCase();
    const isCli = /(^|[-_])cli$/.test(base) || /^cli([-_]|$)/.test(base);
    return { kind: isCli ? 'cli' : 'exe', file: best.file, all: candidates };
  }

  // 3) Node 项目：package.json 有 start 脚本
  const pkgPath = path.join(dir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts || {};
      if (scripts.start) return { kind: 'node', dir: dir, script: 'start' };
      if (scripts.dev) return { kind: 'node', dir: dir, script: 'dev' };
    } catch (e) { /* 忽略解析失败 */ }
  }

  // 4) Python 项目
  if (files.some(function (f) { return f === 'main.py'; })) {
    return { kind: 'python', dir: dir, file: path.join(dir, 'main.py') };
  }

  return null;
}

/** 判断装下来的项目属于哪一类，并给出下一步指引 */
export function analyzeProject(dir) {
  if (!fs.existsSync(dir)) return { type: 'missing', label: '目录不存在', hint: '' };

  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return { type: 'unknown', label: '无法读取', hint: '' }; }
  const files = entries.filter(function (e) { return e.isFile(); }).map(function (e) { return e.name; });
  const has = function (n) { return files.indexOf(n) !== -1; };
  const lower = files.map(function (f) { return f.toLowerCase(); });
  const hasExt = function (ext) { return lower.some(function (f) { return f.endsWith(ext); }); };

  // 1) 直接可运行的二进制
  const exe = findExecutable(dir, path.basename(dir));
  if (exe) {
    if (exe.kind === 'exe') {
      return { type: 'binary', label: '可执行程序', hint: '点击「运行」直接启动', entry: path.basename(exe.file) };
    }
    if (exe.kind === 'cli') {
      return { type: 'cli', label: '命令行工具', hint: '点击「运行」会打开终端；也可在命令行里直接调用', entry: path.basename(exe.file) };
    }
  }

  // 2) MCP / Agent 插件类（优先于普通 Node 项目判断）
  const pkgPath = path.join(dir, 'package.json');
  let pkg = null;
  if (fs.existsSync(pkgPath)) {
    try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch (e) { pkg = null; }
  }
  const pkgText = pkg ? JSON.stringify(pkg).toLowerCase() : '';
  const looksMcp = pkgText.indexOf('mcp') !== -1 || pkgText.indexOf('model-context-protocol') !== -1 ||
    hasExt('.mcp.json') || lower.indexOf('mcp.json') !== -1;
  const looksPlugin = pkgText.indexOf('"dsh"') !== -1 || pkgText.indexOf('dsh-plugin') !== -1;

  if (looksMcp || looksPlugin) {
    const mainFile = (pkg && (pkg.main || (pkg.bin && (typeof pkg.bin === 'string' ? pkg.bin : Object.values(pkg.bin)[0])))) || 'src/index.js';
    return {
      type: 'mcp',
      label: 'MCP / 插件',
      hint: '这不是独立程序，需要配置到 AI 客户端里使用',
      detail: '在客户端的 MCP 设置里指向：' + path.join(dir, mainFile),
      entry: mainFile
    };
  }

  // 3) Node 项目
  if (pkg) {
    const scripts = pkg.scripts || {};
    if (scripts.dev) {
      return { type: 'node-dev', label: 'Node 项目', hint: '启动开发服务器', command: 'npm run dev', dir: dir, deps: !!has('node_modules') };
    }
    if (scripts.start) {
      return { type: 'node-start', label: 'Node 项目', hint: '启动程序', command: 'npm start', dir: dir, deps: !!has('node_modules') };
    }
    if (scripts.build) {
      return { type: 'node-lib', label: 'Node 库/工具', hint: '需要先构建，或作为依赖引用', command: 'npm run build', dir: dir };
    }
    return { type: 'node-lib', label: 'Node 库', hint: '这是库，不是独立程序；需在你的项目里 import 使用', dir: dir };
  }

  // 4) Python
  if (has('requirements.txt') || has('pyproject.toml') || has('setup.py')) {
    const mainPy = lower.indexOf('main.py') !== -1 ? 'main.py'
      : (lower.indexOf('app.py') !== -1 ? 'app.py'
      : (lower.indexOf('__main__.py') !== -1 ? '__main__.py' : ''));
    return {
      type: 'python',
      label: 'Python 项目',
      hint: mainPy ? ('python ' + mainPy) : '需要找入口脚本（查看 README）',
      command: mainPy ? ('python ' + mainPy) : '',
      dir: dir
    };
  }

  // 5) Rust
  if (has('Cargo.toml')) {
    return { type: 'rust', label: 'Rust 源码', hint: '需要 Rust 工具链编译后才能运行', command: 'cargo build --release', dir: dir };
  }

  // 6) Go
  if (has('go.mod')) {
    return { type: 'go', label: 'Go 源码', hint: '需要 Go 工具链编译', command: 'go build', dir: dir };
  }

  // 7) Java
  if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) {
    return { type: 'java', label: 'Java 项目', hint: '需要 Maven/Gradle 构建', command: has('pom.xml') ? 'mvn package' : 'gradle build', dir: dir };
  }

  // 8) 纯文档/脚本仓库
  if (hasExt('.md') && files.length <= 8) {
    return { type: 'docs', label: '文档/配置仓库', hint: '这是资料仓库，没有可执行程序', dir: dir };
  }

  return { type: 'unknown', label: '未识别类型', hint: '请查看目录里的 README 了解用法', dir: dir };
}

/** 启动已安装的工具 */
export async function runInstalled(fullName) {
  const cfg = loadConfig();
  const s = readState();
  const rec = s.installs.find(function (x) { return x.fullName === fullName; });
  if (!rec) throw new Error('没有找到安装记录: ' + fullName);
  if (!isInside(rec.dir, cfg.allowedRoots)) throw new Error('目录越界，拒绝执行');
  if (!fs.existsSync(rec.dir)) throw new Error('安装目录不存在: ' + rec.dir);

  const target = findExecutable(rec.dir, rec.name);
  if (!target) throw new Error('该工具没有可执行入口（可能是源码项目，需要手动构建）');

  const { spawn } = await import('node:child_process');
  if (target.kind === 'exe' || target.kind === 'cli') {
    if (target.kind === 'cli') {
      // 命令行工具开一个保持打开的终端，否则窗口一闪就消失
      spawn('cmd.exe', ['/c', 'start', 'cmd', '/k', target.file], {
        cwd: path.dirname(target.file), detached: true, stdio: 'ignore', windowsHide: false
      }).unref();
      return { launched: target.file, kind: 'cli', note: '命令行工具，已在新终端窗口中打开' };
    }
    spawn(target.file, [], { cwd: path.dirname(target.file), detached: true, stdio: 'ignore', windowsHide: false }).unref();
    return { launched: target.file, kind: 'exe' };
  }
  if (target.kind === 'node') {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    spawn(npmCmd, ['run', target.script], { cwd: target.dir, detached: true, stdio: 'ignore', shell: true, windowsHide: false }).unref();
    return { launched: 'npm run ' + target.script, kind: 'node', dir: target.dir };
  }
  if (target.kind === 'python') {
    spawn('python', [target.file], { cwd: target.dir, detached: true, stdio: 'ignore', windowsHide: false }).unref();
    return { launched: target.file, kind: 'python' };
  }
  throw new Error('无法识别的项目类型');
}

export async function removeInstall(fullName) {
  const cfg = loadConfig();
  const s = readState();
  const rec = s.installs.find(function (x) { return x.fullName === fullName; });
  if (!rec) throw new Error('没有找到安装记录: ' + fullName);
  if (!isInside(rec.dir, cfg.allowedRoots)) throw new Error('目录越界，拒绝删除');
  await fsp.rm(rec.dir, { recursive: true, force: true });
  s.installs = s.installs.filter(function (x) { return x.fullName !== fullName; });
  writeJSON(STATE_FILE, s);
  return { removed: rec.dir };
}