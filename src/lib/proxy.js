// 代理探测：自动发现本地代理，用于 GitHub 大文件下载
// 零依赖：用 node:net 做 TCP 探测，不引入 undici
import net from 'node:net';

const CANDIDATES = [
  { name: 'Clash / CuteCloud', port: 7890 },
  { name: 'Clash Verge', port: 7897 },
  { name: 'V2RayN', port: 10808 },
  { name: 'Shadowsocks', port: 1080 }
];

let cached = undefined;
let cachedAt = 0;
const TTL = 60000;

function probe(port, timeoutMs) {
  return new Promise(function (resolve) {
    const sock = new net.Socket();
    let done = false;
    const finish = function (ok) {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs || 1200);
    sock.once('connect', function () { finish(true); });
    sock.once('timeout', function () { finish(false); });
    sock.once('error', function () { finish(false); });
    try { sock.connect(port, '127.0.0.1'); } catch (e) { finish(false); }
  });
}

/**
 * 统一的「带代理抓文本」入口。
 * 设计原则：**网络问题由用户自己的代理解决，我们不内置任何翻墙能力**，
 * 只是复用本机已经开着的代理（Clash / V2Ray / 系统代理）。
 *
 * 用法：const txt = await fetchTextProxied(url, { timeout, headers })
 * 失败时会回退直连再试一次，两边都失败才抛错。
 */
export async function fetchTextProxied(url, opts) {
  const o = opts || {};
  const timeout = Number(o.timeout || 15000);
  const headers = o.headers || {};
  const ua = o.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36 radar/2.0';

  const proxy = await detectProxy();
  if (proxy) {
    try {
      const tunnel = await openViaProxy(proxy.url, url, timeout);
      const body = await readAll(tunnel.response, o.maxBytes);
      return { ok: true, text: body, status: tunnel.response.statusCode || 200, via: proxy.source || 'proxy' };
    } catch (e) {
      // 代理这条不通，落到下面直连
    }
  }

  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, timeout);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: Object.assign({ 'user-agent': ua, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' }, headers)
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    return { ok: true, text: text, status: res.status, via: 'direct' };
  } finally {
    clearTimeout(timer);
  }
}

function readAll(response, maxBytes) {
  return new Promise(function (resolve, reject) {
    let chunks = [];
    let size = 0;
    const cap = Number(maxBytes || 12 * 1024 * 1024);
    response.on('data', function (c) {
      size += c.length;
      if (size > cap) { response.destroy(); return resolve(Buffer.concat(chunks).toString('utf8')); }
      chunks.push(c);
    });
    response.once('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
    response.once('error', reject);
  });
}

/** 探测本地可用代理，返回 { url, port } 或 null */
export async function detectProxy(force) {
  if (!force && cached !== undefined && Date.now() - cachedAt < TTL) return cached;

  const envProxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (envProxy) {
    cached = { url: envProxy, port: 0, source: 'env' };
    cachedAt = Date.now();
    return cached;
  }

  for (const c of CANDIDATES) {
    if (await probe(c.port)) {
      cached = { url: 'http://127.0.0.1:' + c.port, port: c.port, source: c.name };
      cachedAt = Date.now();
      return cached;
    }
  }

  cached = null;
  cachedAt = Date.now();
  return null;
}

/** 用 HTTP CONNECT 隧道下载，自动跟随重定向，返回 { response, socket } */
export async function openViaProxy(proxyUrl, targetUrl, timeoutMs, depth) {
  const d = depth || 0;
  if (d > 6) throw new Error('重定向次数过多');
  const result = await openViaProxyOnce(proxyUrl, targetUrl, timeoutMs);
  const status = result.response.statusCode || 0;
  if (status >= 300 && status < 400) {
    const loc = result.response.headers.location;
    result.response.resume();
    result.socket.destroy();
    if (!loc) throw new Error('重定向缺少 Location');
    const next = new URL(loc, targetUrl).toString();
    return openViaProxy(proxyUrl, next, timeoutMs, d + 1);
  }
  return result;
}

async function openViaProxyOnce(proxyUrl, targetUrl, timeoutMs) {
  const http = await import('node:http');
  const https = await import('node:https');
  const { URL } = await import('node:url');

  const p = new URL(proxyUrl);
  const t = new URL(targetUrl);

  return new Promise(function (resolve, reject) {
    const req = http.request({
      host: p.hostname,
      port: p.port || 80,
      method: 'CONNECT',
      path: t.hostname + ':443',
      timeout: timeoutMs || 30000
    });
    req.once('connect', function (res, socket) {
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error('代理拒绝连接（HTTP ' + res.statusCode + '）'));
      }
      const r = https.request({
        host: t.hostname,
        path: t.pathname + t.search,
        method: 'GET',
        headers: { 'user-agent': 'internet-radar-installer', accept: '*/*' },
        socket: socket,
        agent: false,
        servername: t.hostname
      }, function (response) {
        resolve({ response: response, socket: socket });
      });
      r.once('error', reject);
      r.end();
    });
    req.once('error', reject);
    req.once('timeout', function () { req.destroy(new Error('代理连接超时')); });
    req.end();
  });
}

export function clearProxyCache() {
  cached = undefined;
  cachedAt = 0;
}
