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

/**
 * 启动用户桌面程序前清洗环境变量，尽量还原资源管理器双击 exe 时的纯净环境：
 * - ELECTRON_RUN_AS_NODE / NODE_OPTIONS：会让 Electron/Node 子程序退化成纯 Node 或注入宿主沙箱补丁
 * - 沙箱代理 HTTP_PROXY / HTTPS_PROXY（如 127.0.0.1:58128）：会让桌面应用联网报 tunnel error
 * - POSIX 风格 HOME（/c/Users/...）：会让 Rust/Tauri 等程序解析出 C://Users//... 怪异路径
 * - PATH 开头的 WorkBuddy safe-bin 垫片与内置运行时目录：避免 IDE 把沙箱垫片当成系统 git/node 调用
 * 同时剥掉 CODEBUDDY_* / SANDBOX_* 等宿主内部标记变量。
 */
export function cleanLaunchEnv(base) {
  const e = Object.assign({}, base || process.env);
  const isContainerHost = !!(e.SANDBOX_VFS_WORKER_NODE || e.CODEBUDDY_MCP_CONFIG || e.CODEBUDDY_NODE_BIN || e.WORKBUDDY_EXTRA_PATHS || e.CODEBUDDY_SERVICE_PROXY_URL);
  const isSandboxHost = !!(e.SANDBOX_VFS_WORKER_NODE || e.CODEBUDDY_MCP_CONFIG || e.NODE_OPTIONS || e.CODEBUDDY_NODE_BIN);
  delete e.ELECTRON_RUN_AS_NODE;
  delete e.NODE_OPTIONS;
  delete e.NODE_EXTRA_CA_CERTS;
  delete e.ELECTRON_NO_ASAR;
  if (isSandboxHost) {
    delete e.HTTP_PROXY; delete e.HTTPS_PROXY; delete e.ALL_PROXY;
    delete e.http_proxy; delete e.https_proxy; delete e.all_proxy;
  }
  if (e.HOME && /^[a-zA-Z]?:?\/|^\//.test(e.HOME)) {
    e.HOME = e.USERPROFILE || process.env.USERPROFILE || e.HOME;
  }
  for (const k of Object.keys(e)) {
    if (/^(CODEBUDDY_|CLAUDE_|SANDBOX_|WORKBUDDY_|WBNET_)/.test(k) || k === 'EDITOR_SDK_PORT') {
      delete e[k];
    }
  }
  const rawPath = e.Path || e.PATH || '';
  const cleanPath = rawPath.split(';').filter(function (seg) {
    if (!seg) return false;
    return !/sandbox-center-runtime-kit[\\/]shim|\.workbuddy[\\/]binaries[\\/]|\.workbuddy[\\/]plugins[\\/]cache|\.workbuddy[\\/]external-packages/i.test(seg);
  }).join(';');
  for (const k of Object.keys(e)) { if (k.toLowerCase() === 'path') delete e[k]; }
  e.Path = cleanPath;
  // WebView2 / Tauri 桌面程序从宿主容器（WorkBuddy 任务作业对象）派生时，其渲染器沙箱无法嵌套创建 Job，
  // 表现为窗口标题已出但内页全白、前端永远不发首条 IPC。通过 WebView2 专用环境变量关闭渲染器沙箱即可正常渲染；
  // 非 WebView2 程序不读取此变量，无副作用；仅在宿主容器内注入，用户正常双击运行时保持原生沙箱。
  if (process.platform === 'win32' && isContainerHost) {
    const cur = String(e.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS || '').trim();
    const add = '--no-sandbox';
    e.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = cur ? (cur + ' ' + add) : add;
  }
  return e;
}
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
  // 其他平台直接淘汰，不给任何机会（含 mac.zip 简写）
  if (/(macos|darwin|osx|\.dmg|linux|\.deb|\.rpm|\.appimage|android|ios)/.test(n)) return -999;
  if (/(^|[-_.])mac([._-]|$)|universal/.test(n)) return -999;
  if (/(arm64|aarch64|win-arm|armv7)/.test(n)) return -999;
  // 32 位包淘汰（不误伤 x86_64）
  if (/(i386|i686|mingw32|msvc32|win32|x86-windows|win-32|32bit|32-bit)/.test(n)) return -999;
  if (/(\.sig|\.sha256|\.asc|checksums|\.minisig|\.json|blockmap)/.test(n)) return -999;
  // NSIS 二次压缩包 / 扩展包 / FFI 库 / 纯文档包降权，避免挑错
  if (/\.nsis\.zip$|chromium\.zip$|firefox\.zip$|chrome-web-store|extension-/.test(n)) score -= 60;
  if (/(ffi|headers|bindings|doc\.zip$|docs\.zip$)/.test(n)) score -= 50;
  for (const h of WIN_HINTS) if (n.indexOf(h) !== -1) score += 10;
  if (/x86_64-pc-windows-msvc/.test(n)) score += 12;
  if (/x86_64-pc-windows-gnu/.test(n)) score -= 4;
  if (/64-bit|x64/.test(n)) score += 6;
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
    const sysCurl = 'C:\\Windows\\System32\\curl.exe';
    // 在 Windows 上，内置 fetch 直连 GitHub 常超时、openViaProxy 大文件隧道偶发 0 字节挂起，
    // 优先用系统 curl.exe 走已探测到的本地代理下载（稳定且自动处理 TLS 重定向）。
    if (proxy && fs.existsSync(sysCurl)) {
      try {
        if (onEvent) onEvent({ phase: 'download', percent: 0, message: '通过系统 curl 经代理 ' + proxy.url + ' 下载…' });
        await execFileP(sysCurl, ['-fL', '-C', '-', '-x', proxy.url, '--connect-timeout', '20', '--max-time', String(Math.ceil((cfg.downloadTimeoutMs || 300000) / 1000)), '-sS', '-o', dest, url], {
          timeout: (cfg.downloadTimeoutMs || 300000) + 15000, windowsHide: true, env: cleanLaunchEnv(), maxBuffer: 1024 * 1024
        });
        const st = fs.statSync(dest);
        if (st.size > 0) {
          if (onEvent) onEvent({ phase: 'download', percent: 100, bytes: st.size, totalBytes: st.size, message: '下载完成 ' + Math.round(st.size / 1048576) + ' MB' });
          return st.size;
        }
      } catch (curlFirstErr) { /* 落到直连与 openViaProxy */ }
    }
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
      let fetchErr = null;
      try {
        res = await fetch(url, { signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(25000)]), redirect: 'follow', headers: { 'user-agent': 'internet-radar-installer' } });
      } catch (e) {
        fetchErr = e;
        res = null;
      }
      if (!res && process.platform === 'win32') {
        // GitHub Release 重定向协商慢或 IPv6 回退慢时，Node 内置 fetch 容易报 UND_ERR_CONNECT_TIMEOUT；
        // 回退到系统 curl.exe（干净环境变量 + --noproxy 直连 + 自动重试）大幅提升下载成功率。
        const sysCurl = 'C:\\Windows\\System32\\curl.exe';
        if (fs.existsSync(sysCurl) && !(typeof downloadTo._shouldAbort === 'function' && downloadTo._shouldAbort())) {
          if (onEvent) onEvent({ phase: 'download', percent: 0, message: '内置下载超时，切换系统 curl 直连重试…' });
          try {
            await execFileP(sysCurl, ['-fL', '--noproxy', '*', '--connect-timeout', '20', '--retry', '2', '--retry-delay', '2', '-sS', '-o', dest, url], {
              timeout: cfg.downloadTimeoutMs || 300000, windowsHide: true, env: cleanLaunchEnv(), maxBuffer: 1024 * 1024
            });
            const st = fs.statSync(dest);
            if (st.size > 0 && onEvent) onEvent({ phase: 'download', percent: 100, bytes: st.size, totalBytes: st.size, message: '下载完成 ' + Math.round(st.size / 1048576) + ' MB（系统 curl）' });
            return st.size;
          } catch (curlErr) {
            fetchErr = curlErr;
          }
        }
      }
      if (!res) {
        const reason = fetchErr && fetchErr.cause && fetchErr.cause.code ? fetchErr.cause.code : (fetchErr && fetchErr.message ? fetchErr.message : String(fetchErr));
        throw new Error('下载连接失败：' + String(reason).split('\n')[0] + '。GitHub 下载通常需要代理，请确认代理已启动');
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
  const lower = file.toLowerCase();
  const ext = path.extname(file).toLowerCase();
  const isZip = ext === '.zip';
  const isTar = /\.(tar|tar\.gz|tgz|tar\.bz2|tar\.xz)$/.test(lower);
  if (!isZip && !isTar) {
    if (ext === '.7z') throw new Error('暂不支持 7z 自动解压，请手动解压到目标目录');
    return false;
  }

  // Windows 下部分 Release zip（Zip64 / 特殊 deflate 打包）bsdtar 会静默报错，
  // 先用 PowerShell Expand-Archive 解压 zip，失败再退回 bsdtar。
  if (isZip && process.platform === 'win32') {
    const psExe = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const psBin = fs.existsSync(psExe) ? psExe : 'powershell.exe';
    const q = function (s) { return "'" + String(s).replace(/'/g, "''") + "'"; };
    try {
      await execFileP(psBin, ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath ' + q(file) + ' -DestinationPath ' + q(dest) + ' -Force'], {
        timeout: 240000, windowsHide: true, env: cleanLaunchEnv()
      });
      return true;
    } catch (psFirstErr) { /* 退回 bsdtar 再试 */ }
  }
  // 优先用 Windows 系统自带 bsdtar（原生认盘符），并加 --force-local + 相对文件名三重保护：
  // 避免 PATH 里 PortableGit 的 GNU tar 把「C:\...」误当成「主机:路径」去联网连接 C。
  const sysTar = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : null;
  const tarBin = sysTar && fs.existsSync(sysTar) ? sysTar : 'tar';
  try {
    await execFileP(tarBin, ['--force-local', '-xf', path.basename(file), '-C', dest], {
      cwd: path.dirname(file), timeout: 240000, windowsHide: true, env: cleanLaunchEnv()
    });
    return true;
  } catch (tarErr) {
    // zip 兜底：Windows PowerShell Expand-Archive
    if (isZip && process.platform === 'win32') {
      const psExe = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
      const psBin = fs.existsSync(psExe) ? psExe : 'powershell.exe';
      const q = function (s) { return "'" + String(s).replace(/'/g, "''") + "'"; };
      try {
        await execFileP(psBin, ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath ' + q(file) + ' -DestinationPath ' + q(dest) + ' -Force'], {
          timeout: 240000, windowsHide: true, env: cleanLaunchEnv()
        });
        return true;
      } catch (psErr) {
        throw new Error('解压失败（tar: ' + (tarErr.message || tarErr).split('\n')[0] + '；Expand-Archive: ' + (psErr.message || psErr).split('\n')[0] + '）');
      }
    }
    throw new Error('解压失败：' + (tarErr.message || tarErr).split('\n')[0]);
  }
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
  const env = cleanLaunchEnv(process.env);

  if (target.kind === 'exe' || target.kind === 'cli') {
    if (target.kind === 'cli') {
      // 命令行工具开一个保持打开的终端，否则窗口一闪就消失
      const child = spawn('cmd.exe', ['/k', target.file], {
        cwd: path.dirname(target.file), env: env, detached: true, stdio: 'ignore', windowsHide: false
      });
      child.on('error', function () {});
      child.unref();
      return { launched: target.file, kind: 'cli', note: '命令行工具，已在新终端窗口中打开' };
    }
    // GUI 程序：工作目录设为 exe 所在目录，环境剔除 ELECTRON_RUN_AS_NODE / NODE_OPTIONS；
    // 监听前 1.2 秒内的启动错误与非零退出，避免「接口报成功但桌面什么都没弹出来」
    const cwdDir = path.dirname(target.file);
    await new Promise(function (resolve, reject) {
      let settled = false;
      let child = null;
      const timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        try { child.unref(); } catch (e) {}
        resolve();
      }, 1200);
      try {
        child = spawn(target.file, [], { cwd: cwdDir, env: env, detached: true, stdio: 'ignore', windowsHide: false });
      } catch (err) {
        clearTimeout(timer);
        settled = true;
        reject(new Error('启动失败：' + err.message));
        return;
      }
      child.on('error', function (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('启动失败：' + err.message));
      });
      child.on('exit', function (code) {
        // 单实例应用或便携包引导器可能以 0 码正常退出并交给子进程；非零退出才算启动异常
        if (settled || code === 0 || code === null) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('程序启动后立即退出（退出码 ' + code + '），可点「打开目录」手动双击排查'));
      });
    });
    return { launched: target.file, kind: 'exe', note: '已在后台启动（环境已清理，与手动双击一致）' };
  }
  if (target.kind === 'node') {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npmCmd, ['run', target.script], { cwd: target.dir, env: env, detached: true, stdio: 'ignore', shell: true, windowsHide: false });
    child.on('error', function () {});
    child.unref();
    return { launched: 'npm run ' + target.script, kind: 'node', dir: target.dir };
  }
  if (target.kind === 'python') {
    const child = spawn('python', [target.file], { cwd: target.dir, env: env, detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', function () {});
    child.unref();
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