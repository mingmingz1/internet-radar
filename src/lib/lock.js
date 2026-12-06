// 采集互斥锁：跨进程共享（界面按钮 / MCP 的 radar_collect / 命令行 run.js）
//
// 为什么需要：一次采集要跑 30-120 秒并写 data/history 与 latest.json，
// 两个进程并发会互相覆盖。锁文件放在 data/.collect.lock，内容形如
// { pid, at, pending }：
//   - pending=true 表示「触发方已经占位、子进程还没起来」，用来消灭
//     spawn 到 run.js 真正落锁之间那几十毫秒的窗口；
//   - pid 为真实进程号，run.js 看到是自己就接管，看到活的别人就拒绝。
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDir } from './util.js';

export const LOCK_FILE = path.join(DATA_DIR, '.collect.lock');
// 超过这个时间视为上一次异常退出留下的残留，可以被抢占
export const LOCK_TTL_MS = 15 * 60 * 1000;
// 占位锁只保护 spawn 这一小段，超时就当没写成功过
export const PENDING_TTL_MS = 60 * 1000;

function readLock() {
  try {
    const raw = fs.readFileSync(LOCK_FILE, 'utf8');
    const info = JSON.parse(raw);
    if (!info || typeof info !== 'object') return null;
    return {
      pid: Number(info.pid) || 0,
      at: Number(info.at) || 0,
      pending: !!info.pending
    };
  } catch {
    return null;
  }
}

function isProcessAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 当前是否有采集在跑；返回 null 或 {pid, startedAt, runningSeconds, pending} */
export function collectingNow() {
  const info = readLock();
  if (!info) return null;
  const age = Date.now() - info.at;
  if (age > LOCK_TTL_MS) return null;
  if (info.pending) {
    // 占位锁：只在很短时间内算「正在启动」
    return age <= PENDING_TTL_MS
      ? { pid: info.pid || null, startedAt: info.at, runningSeconds: Math.round(age / 1000), pending: true }
      : null;
  }
  if (!isProcessAlive(info.pid)) return null;
  return { pid: info.pid, startedAt: info.at, runningSeconds: Math.round(age / 1000), pending: false };
}

/**
 * 触发方在 spawn 之前抢占位。成功返回 {ok:true}，
 * 已有任务在跑返回 {ok:false, holder}。
 * 用 openSync 'wx' 保证原子性（两个并发调用只有一个能创建成功）。
 */
export function tryAcquirePending() {
  ensureDir(DATA_DIR);
  const now = Date.now();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(LOCK_FILE, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: 0, at: now, pending: true }));
      fs.closeSync(fd);
      return { ok: true };
    } catch (e) {
      if (e.code !== 'EEXIST') {
        // 权限问题等：不要让锁机制本身把采集堵死
        return { ok: true, degraded: true };
      }
      const holder = collectingNow();
      if (holder) return { ok: false, holder: holder };
      // 残留锁：清掉后重试一次
      try { fs.unlinkSync(LOCK_FILE); } catch { return { ok: true, degraded: true }; }
    }
  }
  return { ok: false, holder: null };
}

/** 触发方 spawn 成功/失败后，把占位锁补成真实 pid 或撤掉 */
export function finishPending(pid) {
  try {
    if (pid) {
      fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: pid, at: Date.now(), pending: false }), 'utf8');
    } else {
      const info = readLock();
      if (info && info.pending) fs.unlinkSync(LOCK_FILE);
    }
  } catch { /* 忽略 */ }
}

/**
 * run.js 侧：尝试拿到执行业务的锁。
 * 返回 {ok:true} 或 {ok:false, message}。
 */
export function acquireCollectLock() {
  ensureDir(DATA_DIR);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(LOCK_FILE, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), pending: false }));
      fs.closeSync(fd);
      return { ok: true };
    } catch (e) {
      if (e.code !== 'EEXIST') return { ok: true, degraded: true };
      const info = readLock();
      // 锁里记的就是我自己：触发方 spawn 后已经把 pid 补成我的 → 我本来就是持有者
      if (info && Number(info.pid) === process.pid) return { ok: true, adopted: true };
      // 占位锁是给我写的（触发方先占位再 spawn 我）→ 直接接管
      if (info && info.pending && Date.now() - info.at <= PENDING_TTL_MS) {
        try {
          fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, at: Date.now(), pending: false }), 'utf8');
          return { ok: true, adopted: true };
        } catch {
          return { ok: true, degraded: true };
        }
      }
      const holder = collectingNow();
      if (holder) {
        const started = new Date(holder.startedAt).toLocaleTimeString('zh-CN');
        return { ok: false, message: `已有采集任务在运行（pid ${holder.pid || '启动中'}，开始于 ${started}）` };
      }
      try { fs.unlinkSync(LOCK_FILE); } catch { return { ok: true, degraded: true }; }
    }
  }
  return { ok: false, message: '无法获取采集锁，请稍后重试' };
}

/** 只释放自己持有的锁，避免误删别人的 */
export function releaseCollectLock() {
  try {
    const info = readLock();
    if (!info) return;
    if (info.pid === process.pid || info.pending) {
      if (info.pid === process.pid) fs.unlinkSync(LOCK_FILE);
    }
  } catch { /* 忽略 */ }
}
