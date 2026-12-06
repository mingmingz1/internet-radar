// 后台任务：状态跟踪 + 事件订阅（供 SSE 推送）+ 落盘持久化
import path from 'node:path';
import fs from 'node:fs';
import { DATA_DIR, ensureDir, readJSON, writeJSON } from './util.js';

const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const MAX_PERSIST = 100;
let seq = 0;
const jobs = new Map();

function persist(job) {
  try {
    const all = listJobs();
    const rec = {
      id: job.id, type: job.type, meta: job.meta, status: job.status,
      startedAt: job.startedAt, finishedAt: job.finishedAt,
      error: job.error, result: job.result,
      events: job.events.slice(-60)
    };
    const idx = all.findIndex(function (x) { return x.id === job.id; });
    if (idx === -1) all.unshift(rec); else all[idx] = rec;
    writeJSON(JOBS_FILE, { jobs: all.slice(0, MAX_PERSIST) });
  } catch (e) { /* 持久化失败不影响主流程 */ }
}

export function loadPersisted() {
  const saved = readJSON(JOBS_FILE, null);
  if (!saved || !Array.isArray(saved.jobs)) return;
  let dirty = false;
  saved.jobs.forEach(function (r) {
    // 服务重启后，之前标记为 running 的任务其实已经中断了
    let status = r.status;
    let error = r.error;
    let finishedAt = r.finishedAt;
    if (status === 'running') {
      status = 'failed';
      error = '服务重启，任务已中断';
      // 不伪造结束时间：真实耗时未知，标记为中断
      finishedAt = null;
      dirty = true;
    }
    jobs.set(r.id, {
      id: r.id, type: r.type, meta: r.meta || {},
      status: status, startedAt: r.startedAt, finishedAt: finishedAt,
      events: r.events || [], result: r.result, error: error, subs: new Set(),
      abort: null
    });
  });
  if (dirty) persistAll();
}

function persistAll() {
  try {
    const all = listJobs();
    writeJSON(JOBS_FILE, { jobs: all.slice(0, MAX_PERSIST) });
  } catch (e) { /* 忽略 */ }
}

export function createJob(type, meta) {
  const id = 'job-' + (++seq) + '-' + Date.now().toString(36);
  const job = {
    id: id, type: type, meta: meta || {},
    status: 'running', startedAt: Date.now(), finishedAt: null,
    events: [], result: null, error: null, subs: new Set(),
    abort: null
  };
  jobs.set(id, job);
  persist(job);
  return job;
}

/** 注册中止回调：任务被取消时执行（杀子进程 / 中断下载） */
export function setAbort(job, fn) {
  job.abort = fn;
}

export function isRunning(job) {
  return job && job.status === 'running';
}

/** 取消任务：调用中止回调并把状态置为 cancelled */
export function cancel(job, reason) {
  if (!job || job.status !== 'running') return false;
  job.status = 'cancelled';
  job.finishedAt = Date.now();
  job.error = reason || '用户取消';
  emit(job, { phase: 'error', message: reason || '任务已被用户取消' });
  try { if (typeof job.abort === 'function') job.abort(); } catch (e) { /* 中止回调异常不影响状态 */ }
  persist(job);
  for (const fn of job.subs) { try { fn({ ok: false, job: job, error: job.error, cancelled: true }); } catch (err) {} }
  return true;
}

export function emit(job, event) {
  if (job.status !== 'running' && (!event || event.phase !== 'error')) return;
  const e = Object.assign({ at: Date.now() }, event);
  job.events.push(e);
  if (job.events.length > 400) job.events.shift();
  for (const fn of job.subs) {
    try { fn(e); } catch (err) { /* 订阅者已断开 */ }
  }
}

export function finish(job, result) {
  if (job.status !== 'running') return;   // 已被取消，不再覆盖状态
  job.status = 'done';
  job.finishedAt = Date.now();
  job.result = result || null;
  emit(job, { phase: 'done', message: '任务完成' });
  persist(job);
  for (const fn of job.subs) { try { fn({ ok: true, job: job }); } catch (err) {} }
}

export function fail(job, error) {
  if (job.status !== 'running') return;   // 已被取消，不再覆盖状态
  job.status = 'failed';
  job.finishedAt = Date.now();
  job.error = error && error.message ? error.message : String(error);
  emit(job, { phase: 'error', message: job.error });
  persist(job);
  for (const fn of job.subs) { try { fn({ ok: false, job: job, error: job.error }); } catch (err) {} }
}

export function getJob(id) {
  return jobs.get(id) || null;
}

export function listJobs() {
  return Array.from(jobs.values()).map(function (j) {
    return {
      id: j.id, type: j.type, status: j.status, startedAt: j.startedAt,
      finishedAt: j.finishedAt, error: j.error, meta: j.meta,
      result: j.result, events: j.events
    };
  }).sort(function (a, b) { return b.startedAt - a.startedAt; }).slice(0, 50);
}

export function subscribe(job, fn) {
  job.subs.add(fn);
  return function () { job.subs.delete(fn); };
}

export function prune(maxAgeMs) {
  const cutoff = Date.now() - (maxAgeMs || 7 * 86400000);
  for (const [id, j] of jobs) {
    if (j.finishedAt && j.finishedAt < cutoff) jobs.delete(id);
  }
}

loadPersisted();
