// PM 验收：日报 AI 路径（mock 端点）——验逻辑链路，不验模型质量
// 用法：node .tmp-pm/digest-ai-test.mjs <mockBaseRoot> <mode>
// 用真实历史数据 data/history/2026-12-12.json
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const AI_FILE = path.join(ROOT, 'config', 'ai.json');
const mockRoot = process.argv[2] || 'http://127.0.0.1:8811';
const mode = process.argv[3] || 'good';

const backup = fs.readFileSync(AI_FILE);
function setAi(patch) {
  const cur = JSON.parse(backup.toString('utf8'));
  fs.writeFileSync(AI_FILE, JSON.stringify({ ...cur, ...patch }, null, 2));
}

const DG = await import('../src/lib/digest.js?t=' + Date.now());
const D = await import('../src/lib/domains.js?t=' + Date.now());

const edition = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/history/2026-12-12.json'), 'utf8'));
const items = edition.items;
const modulesConfig = D.deriveModulesConfig();

function summarize(dg, name) {
  const total = dg.sections.reduce((n, s) => n + s.items.length, 0);
  const aiWhy = dg.sections.flatMap((s) => s.items).filter((i) => /^AI写的理由/.test(i.why)).length;
  console.log('\n----- ' + name + ' -----');
  console.log('generatedBy = ' + dg.generatedBy);
  console.log('meta.note   = ' + dg.meta.note);
  console.log('meta.aiError= ' + JSON.stringify(dg.meta.aiError));
  console.log('lead        = ' + (dg.lead || '').slice(0, 110));
  console.log('sections    = ' + dg.sections.length + ' 节 / ' + total + ' 条  [' + dg.sections.map((s) => s.domain + ':' + s.items.length).join(',') + ']');
  console.log('AI why      = ' + aiWhy + ' / ' + total);
  return { total, aiWhy };
}

try {
  setAi({ enabled: false });
  const tpl = await DG.generateDigest({ date: '2026-12-12', items, modulesConfig, useAi: false });
  const a = summarize(tpl, 'A. 基线模板（enabled:false）');

  setAi({ enabled: true, baseUrl: mockRoot + '/' + mode, apiKey: 'mock-key', model: 'mock-model' });
  const dg = await DG.generateDigest({ date: '2026-12-12', items, modulesConfig });
  const b = summarize(dg, 'B. AI 路径（mock mode=' + mode + '）');

  console.log('\n===== 断言（mode=' + mode + '）=====');
  console.log('  AI 路径条目数 >= 模板条目数 : ' + (b.total >= a.total ? 'PASS (' + b.total + '>=' + a.total + ')' : 'FAIL (' + b.total + '<' + a.total + ')'));
  console.log('  每节都有内容（不为空）      : ' + (dg.sections.every((s) => s.items.length > 0) ? 'PASS' : 'FAIL'));
  console.log('  每节条数都 <= topN(5)       : ' + (dg.sections.every((s) => s.items.length <= 5) ? 'PASS' : 'FAIL'));
  console.log('  每条都有非空 why            : ' + (dg.sections.every((s) => s.items.every((i) => i.why && i.why.length >= 4)) ? 'PASS' : 'FAIL'));
  if (mode === 'garbage' || mode === 'http500' || mode === 'english') {
    console.log('  降级为 template             : ' + (dg.generatedBy === 'template' ? 'PASS' : 'FAIL'));
    console.log('  aiError 记录了真实原因      : ' + (dg.meta.aiError ? 'PASS (' + dg.meta.aiError + ')' : 'FAIL (空)'));
  }
  if (mode === 'good' || mode === 'partial') {
    console.log('  generatedBy=ai              : ' + (dg.generatedBy === 'ai' ? 'PASS' : 'FAIL'));
    console.log('  AI 的 why 真被用上          : ' + (b.aiWhy > 0 ? 'PASS (' + b.aiWhy + ' 条)' : 'FAIL'));
    console.log('  AI 少挑的领域被模板补满     : ' + (b.total === a.total ? 'PASS' : 'FAIL'));
  }
  if (mode === 'badidx') {
    console.log('  越界编号不崩                : ' + (dg.sections.length > 0 ? 'PASS' : 'FAIL'));
    console.log('  越界后仍标 template         : ' + (dg.generatedBy === 'template' ? 'PASS（没有采纳垃圾 why）' : 'FAIL（generatedBy=ai 但没有有效 why）'));
  }
  if (mode === 'emptysec') {
    console.log('  空 sections 不变空日报      : ' + (b.total >= a.total ? 'PASS' : 'FAIL'));
    console.log('  generatedBy 如实标注        : ' + (dg.generatedBy === 'template' ? 'PASS' : 'FAIL (' + dg.generatedBy + ')'));
  }
} finally {
  fs.writeFileSync(AI_FILE, backup);
}
