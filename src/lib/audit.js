// 安装包安全审计：装之前给用户一个风险画像
// 目标不是「判定安全与否」，而是把可观测的事实摊开：签名、体积、协议、可疑信号
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

const RISKY_PATTERNS = [
  { re: /(setup|install)\.(exe|msi)$/i, why: '安装器会写注册表/系统目录，建议优先选便携版' },
  { re: /\.(bat|cmd|ps1|vbs)$/i, why: '脚本文件，执行前务必看清内容' },
  { re: /\.(scr|pif)$/i, why: '屏幕保护/快捷方式伪装，历史上常被滥用' }
];

const PERMISSIVE_LICENSES = ['GPL-3.0', 'GPL-2.0', 'AGPL-3.0', 'MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC', 'Unlicense', 'MPL-2.0'];

/**
 * 审计一个待安装的资产。
 * 返回 { level, score, checks[], warnings[] }
 */
export async function auditAsset(info) {
  const it = info || {};
  const checks = [];
  const warnings = [];

  // 1. 体积合理性
  const size = Number(it.size || 0);
  if (size > 800 * 1024 * 1024) {
    warnings.push('安装包超过 800MB，请确认是否有必要');
    checks.push({ name: '体积', status: 'warn', detail: fmtSize(size) });
  } else if (size > 0) {
    checks.push({ name: '体积', status: 'ok', detail: fmtSize(size) });
  }

  // 2. 文件名风险
  const name = String(it.assetName || it.name || '');
  let nameRisk = false;
  for (const p of RISKY_PATTERNS) {
    if (p.re.test(name)) {
      checks.push({ name: '文件类型', status: 'warn', detail: name + ' — ' + p.why });
      warnings.push(p.why);
      nameRisk = true;
      break;
    }
  }
  if (!nameRisk && name) {
    checks.push({ name: '文件类型', status: 'ok', detail: name });
  }

  // 3. 开源协议
  const lic = String(it.license || '');
  if (!lic) {
    checks.push({ name: '开源协议', status: 'warn', detail: '仓库未声明 license，商用需谨慎' });
  } else if (PERMISSIVE_LICENSES.indexOf(lic) !== -1) {
    checks.push({ name: '开源协议', status: 'ok', detail: lic + '（允许商用/修改）' });
  } else {
    checks.push({ name: '开源协议', status: 'warn', detail: lic + '（请确认条款）' });
  }

  // 4. 最近更新活跃度
  const pushed = it.pushedAt ? new Date(it.pushedAt).getTime() : 0;
  if (pushed) {
    const days = Math.round((Date.now() - pushed) / 86400000);
    if (days > 730) {
      checks.push({ name: '活跃度', status: 'warn', detail: '已 ' + days + ' 天未更新，可能有安全问题未修' });
      warnings.push('项目长期未更新');
    } else {
      checks.push({ name: '活跃度', status: 'ok', detail: days + ' 天前更新' });
    }
  }

  // 5. 星数与社区
  const stars = Number(it.stars || 0);
  if (stars >= 1000) checks.push({ name: '社区规模', status: 'ok', detail: stars + ' stars' });
  else if (stars > 0) checks.push({ name: '社区规模', status: 'warn', detail: stars + ' stars（较小，请谨慎评估）' });
  else checks.push({ name: '社区规模', status: 'info', detail: '暂无星标数据' });

  // 6. 是否为 Windows 原生二进制
  if (it.assetName) {
    if (/\.(exe|msi)$/i.test(it.assetName)) {
      checks.push({ name: '安装方式', status: 'warn', detail: '直接可执行文件，无法验证签名，建议先查 VirusTotal' });
    } else if (/\.zip$/i.test(it.assetName)) {
      checks.push({ name: '安装方式', status: 'ok', detail: '压缩包，解压后可先检查内容再运行' });
    }
  }

  // 计算风险分：0 最安全，100 最危险
  let score = 0;
  score += warnings.length * 18;
  score += checks.filter(function (c) { return c.status === 'warn'; }).length * 8;
  score -= checks.filter(function (c) { return c.status === 'ok'; }).length * 5;
  score = Math.max(0, Math.min(100, score));

  const level = score >= 55 ? 'high' : (score >= 25 ? 'medium' : 'low');

  return {
    level: level,
    score: score,
    checks: checks,
    warnings: warnings,
    summary: level === 'low' ? '风险较低，可以放心试'
      : (level === 'medium' ? '有一些需要注意的点，建议看完再装' : '风险较高，建议先确认来源可信')
  };
}

/** 审计一个已下载到本地、还没解压的文件 */
export async function auditFile(filePath) {
  const out = { exists: false, size: 0, sha256: '', magic: '', isExecutable: false, checks: [] };
  try {
    const st = fs.statSync(filePath);
    out.exists = true;
    out.size = st.size;

    // 计算 sha256（大文件只算前 8MB，够做对比）
    const buf = Buffer.alloc(Math.min(st.size, 8 * 1024 * 1024));
    const fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    out.sha256 = crypto.createHash('sha256').update(buf).digest('hex');

    // magic number 识别真实类型
    const head = buf.slice(0, 4);
    if (head[0] === 0x4d && head[1] === 0x5a) { out.magic = 'Windows PE (exe/dll)'; out.isExecutable = true; }
    else if (head[0] === 0x50 && head[1] === 0x4b) { out.magic = 'ZIP 压缩包'; }
    else if (head[0] === 0x7f && head[1] === 0x45) { out.magic = 'ELF (Linux)'; }
    else if (head[0] === 0x1f && head[1] === 0x8b) { out.magic = 'GZIP'; }
    else { out.magic = '未知（可能是文本或其它格式）'; }

    out.checks.push({ name: '真实类型', status: out.isExecutable ? 'warn' : 'ok', detail: out.magic });
    out.checks.push({ name: '文件大小', status: 'ok', detail: fmtSize(out.size) });
    out.checks.push({ name: 'SHA-256（前 8MB）', status: 'info', detail: out.sha256.slice(0, 32) + '…' });
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

function fmtSize(n) {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
