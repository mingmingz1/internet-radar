#!/usr/bin/env node
/**
 * Round 6 回归验证：口径与日报质量
 *
 * 用法：node scripts/verify-round6.mjs
 *
 * 本轮要证明的两件事（契约 3.1 / 3.2）：
 *   1. 日报 why 的五项质量标准全部为 0：
 *        来源名重复 / 套话开头 / 单字+…结尾 / 空泛「来自X。」/ 截断不在句读边界
 *   2. 源条数显示口径：itemCount（源内总数）与 recentCount（14 天窗口）
 *      必须并存，且 recentCount 的窗口与采集实际用的窗口是同一个来源。
 *
 * ===== 关于测试数据真实性（契约 6.1）=====
 *   · why 质量断言跑在**真实日报数据**（data/digest/*.json）上，不是构造样本；
 *     若目录为空则跳过并明确说明，不假装通过。
 *   · 套话剥离用**真实出现过的样本**（IT之家「12 月 13 日消息」等）。
 *   · 窗口口径断言直接调 feeds.js 的 isWithinFeedWindow，与采集同源。
 *   · 合成数据一律标【合成数据】并说明验的是哪个行为。
 *
 * ===== 关于断言有效性（契约 6.1.1）=====
 *   · 不写 filter().every() 恒真、不写字面量 includes、不写 ok(..., true)
 *   · 每个「为 0」的断言都先断言「样本数 > 0」，否则空集合会让它恒真
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    failures.push(name);
    console.log('  ✗ ' + name + (extra != null ? '  → ' + String(extra).slice(0, 300) : ''));
  }
}
function section(t) { console.log('\n' + t + '\n' + '─'.repeat(60)); }

async function fresh(rel) {
  const abs = new URL('../' + rel.replace(/^\.\//, ''), import.meta.url).href;
  return import(abs + '?t=' + Date.now() + Math.random());
}

const D = await fresh('./src/lib/digest.js');
const F = await fresh('./src/lib/feeds.js');
const DF = await fresh('./src/lib/domain-feeds.js');

/* ================================================================== */
section('1. why 质量标准（契约 3.1）');

// ---- 1.1 套话剥离：真实样本 ----
// 这些都是真实资讯稿的开头形态，来自实际日报数据里的问题条目
const BOILER_CASES = [
  ['IT之家 12 月 13 日消息，漫步者旗下 HECATE G2 MAX 无线版头戴式电竞耳机现已在京东开启预售。',
    'IT之家日期套话'],
  ['快科技 12 月 13 日消息，这款产品将于下月发售。', '来源名+日期套话'],
  ['12 月 13 日消息，据外媒报道，该功能已上线。', '无来源名的纯日期套话'],
  ['2026 年 12 月 13 日消息，发布会定档。', '带年份的日期套话'],
  ['原标题：今天聊聊时间管理的一些心得。', '原标题前缀'],
  ['摘要：微服务架构的演进过程中，服务网格逐渐成为主流选择。', '摘要前缀'],
  ['据《EVE Online》官网于 12 月 11 日发布的安全公告，该游戏发生了一起大规模账号泄露事件。',
    '据…公告引导语'],
];
for (const [text, tag] of BOILER_CASES) {
  const w = D.whyOf({ kind: 'article', source: '测试来源', summaryZh: text });
  const stillBoiler = /^\S{0,12}\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*消息/.test(w)
    || /^(?:原标题|摘要|导语|编者按)\s*[：:]/.test(w)
    || /^据[^，。]{2,30}?(?:报道|消息|公告|通报|介绍)[，,]/.test(w);
  ok('套话被剥掉：' + tag, !stillBoiler, w);
}

// ---- 1.2 套话剥离不能误伤正文中间的同形文本 ----
// 【合成数据】这条验的是「只剥开头，不碰正文」
const midText = '该公司在 12 月 13 日发布公告，宣布了新的产品线。';
const midWhy = D.whyOf({ kind: 'article', source: '测试来源', summaryZh: midText });
ok('正文中间的「12 月 13 日」不会被误剥', midWhy.indexOf('12 月 13 日') !== -1, midWhy);

// ---- 1.3 来源名不重复 ----
// 【合成数据】验「摘要已含来源名时不再加『来自 X，』前缀」
const dupCase = D.whyOf({
  kind: 'article', source: 'IT之家',
  summaryZh: 'IT之家 12 月 13 日消息，某公司发布了新产品。',
});
ok('摘要已含来源名时不重复加前缀', !/^来自 IT之家，IT之家/.test(dupCase), dupCase);

// ---- 1.4 截断必须落在句读边界 ----
// 【合成数据】超长无标点文本，验「不会切出半个词 + …」
const longText = '这是一段没有任何句号的很长的描述文字用来测试截断行为它应该在某处逗号'
  + '或者边界处停下来而不是把词语切成两半导致阅读体验很差的情况发生';
const longWhy = D.whyOf({ kind: 'article', source: '测试来源', summaryZh: longText });
ok('超长文本截断后不以裸…开头或产生半个括号',
  !/[（(][^）)]*…$/.test(longWhy), longWhy);

// 【合成数据】带逗号的长文本：截断必须停在逗号处，不能硬切。
// 这条专门抓 M2（把句读边界判断改成 false 后会硬切，末尾 … 前是半个词）。
//
// 注意输入必须**整段没有句号**：一旦首句以「。」结尾，firstSentence 会直接
// 返回整句、根本不进截断分支，断言就变成恒真（第一版就是这么漏掉 M2 的）。
const punctText = '这是很长的一段描述内容，包含逗号分隔的多个分句，'
  + '第一个分句讲的是背景信息，第二个分句讲的是具体做法，第三个分句讲的是最终结果，'
  + '后面还有很多没有句号的内容会一直延续下去直到超出长度限制为止最后才结束';
const punctWhy = D.whyOf({ kind: 'article', source: '测试来源', summaryZh: punctText });
// 注意：why 末尾会追加「（来自 X）。」，所以要看整句里那个截断标记的位置。
const cutIdx = punctWhy.indexOf('…');
ok('前置：这段文本确实触发了截断（否则下面断言恒真）', cutIdx > 0, punctWhy);

// 正确的判据：截断**落在句读边界**，指的是「被切掉的部分紧跟在某个句读之后」。
// 由于句读本身就是切点，它不会出现在 … 前面（「最终结果，…」的逗号会被去掉，
// 变成「最终结果…」，这是中文排版的标准做法，不是 bug）。
// 所以要从原文反推：why 去掉 … 后的前缀，在原文里的下一个字符必须是句读。
const cutPrefix = punctWhy.slice(0, cutIdx);
const inOriginal = punctText.indexOf(cutPrefix);
ok('前置：截断前缀能在原文里定位到（否则无法判断切点）', inOriginal >= 0, cutPrefix.slice(-12));
const nextChar = inOriginal >= 0 ? punctText[inOriginal + cutPrefix.length] : '';
ok('★ 截断落在句读边界（被切掉的内容紧跟句读之后，不是切在词中间）',
  inOriginal >= 0 && /[，、；：。！？,;]/.test(nextChar),
  '切点后一个字符 = ' + JSON.stringify(nextChar) + '，前缀尾部 = ' + JSON.stringify(cutPrefix.slice(-10)));

// ---- 1.5 真实日报数据上的五项标准 ----
const DIGEST_DIR = path.join(ROOT, 'data', 'digest');
let digestFiles = [];
try {
  digestFiles = fs.readdirSync(DIGEST_DIR).filter(function (f) { return f.endsWith('.json'); });
} catch { digestFiles = []; }

if (!digestFiles.length) {
  console.log('  ⚠ data/digest/ 为空，跳过真实数据断言（不假装通过）');
} else {
  let total = 0;
  let dupSrc = 0;
  let boiler = 0;
  let badCut = 0;
  let vague = 0;
  const samples = { dup: [], boiler: [], cut: [], vague: [] };

  for (const f of digestFiles) {
    const d = JSON.parse(fs.readFileSync(path.join(DIGEST_DIR, f), 'utf8'));
    for (const sec of d.sections || []) {
      for (const it of sec.items || []) {
        const w = D.whyOf(it);
        total++;
        if (/^来自 ([^，。]{1,20})，\1/.test(w)) { dupSrc++; samples.dup.push(w.slice(0, 60)); }
        if (/^\S{0,12}\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*消息/.test(w)) { boiler++; samples.boiler.push(w.slice(0, 60)); }
        if (/[\u4e00-\u9fa5]…$/.test(w)) { badCut++; samples.cut.push(w.slice(-30)); }
        if (/^来自 [^，。]{1,20}[。，]?$/.test(w)) { vague++; samples.vague.push(w); }
      }
    }
  }

  ok('前置：真实日报里有条目可验（否则下面几条恒真）', total > 0, String(total));
  ok('★ 真实数据：来源名重复 = 0（共 ' + total + ' 条）', dupSrc === 0, JSON.stringify(samples.dup.slice(0, 3)));
  ok('★ 真实数据：套话开头 = 0', boiler === 0, JSON.stringify(samples.boiler.slice(0, 3)));
  ok('★ 真实数据：单字+…结尾 = 0', badCut === 0, JSON.stringify(samples.cut.slice(0, 3)));
  ok('★ 真实数据：空泛「来自X。」 = 0', vague === 0, JSON.stringify(samples.vague.slice(0, 3)));
}

// ---- 1.6 why 永远不能为空，也不能是「只报来源」这种零信息句 ----
// 【合成数据】最坏输入：所有字段都空
const worst = D.whyOf({ kind: 'article', source: '某来源' });
ok('所有字段为空时 why 仍非空', worst.length > 0, worst);
// 「空泛」的完整定义：整句除了来源名没有别的信息。
// 只匹配「来自 X。」会漏掉「X 今天有新内容。」这类变体（M3 变异就是从这里溜过去的）。
// 注意：这里是**合成数据的最坏情况**（连标题都没有），此时退到「X 今天有新内容」
// 是可以接受的——它至少说明了「有新内容」这个事实。真正要禁止的是
// **明明有标题却只报来源**，那才是浪费信息。所以这条只验「非空且不裸报来源」。
ok('★ 所有字段为空时 why 不裸报来源名',
  !/^来自 [^，。]{1,20}[。，]?$/.test(worst) && worst.replace(/[。，\s]/g, '').length > 4,
  worst);
ok('有标题时 why 必须包含标题内容（不能只报来源）',
  D.whyOf({ kind: 'article', source: 'OSCHINA', title: '某产品发布了新版本' }).indexOf('某产品发布了新版本') !== -1,
  D.whyOf({ kind: 'article', source: 'OSCHINA', title: '某产品发布了新版本' }));

// 【合成数据】有信号但无摘要无标题时，不能补「X 今天有新内容」——
// 信号里已经含来源名，再补一遍只是重复，等于零信息。
const signalNoTitle = D.whyOf({
  kind: 'article', source: 'Hacker News', title: '',
  summaryZh: 'Hacker News 热议（191 分），141 条讨论，原文未提供摘要。',
  points: 191, comments: 141,
  importanceSignals: ['Hacker News 热议（191 分）'],
});
ok('★ 有信号时不再补「今天有新内容」（那只是重复来源名）',
  !/今天有新内容/.test(signalNoTitle), signalNoTitle);

// 【合成数据】摘要整段是 HTML 实体转义 URL 时（真实踩到过）：
//   summaryZh = "https:&#x2F;&#x2F;lwn.net&#x2F;Articles&#x2F;..."
// 剥掉 URL 后只剩模板串，此时必须改用标题，不能输出
// 「Hacker News 热议（191 分），141 条讨论…。」
//
// 注意：这个用例必须**没有 points / 没有 signals**，否则 HN 分数分支会先补上
// bits，摘要分支根本不被执行，变异点也就观测不到（第一版就是这么漏掉 M6 的）。
const escapedUrlItem = {
  kind: 'article', source: 'Hacker News',
  title: 'Critical security update in Home Assistant',
  // 剥掉 URL 后剩下「News 热议（191 分），141 条讨论）」——长度足够，
  // 但仍然是零信息模板串，必须被 descUsable 判为不可用
  summaryZh: 'https:&#x2F;&#x2F;lwn.net&#x2F;Articles&#x2F;1113166&#x2F; News 热议（191 分），141 条讨论）',
};
const escapedWhy = D.whyOf(escapedUrlItem);
ok('★ 摘要是转义 URL 时改用标题（不输出模板串）',
  escapedWhy.indexOf('Critical security update') !== -1,
  escapedWhy);
ok('★ 摘要是转义 URL 时不出现「热议（N 分），N 条讨论…」这种半截模板',
  !/热议（\d+ 分），\d+ 条讨论…/.test(escapedWhy),
  escapedWhy);

/* ================================================================== */
section('2. 源条数口径（契约 3.2）');

// ---- 2.1 窗口常量是唯一来源 ----
ok('feeds.js 导出 FEED_WINDOW_DAYS', typeof F.FEED_WINDOW_DAYS === 'number', String(F.FEED_WINDOW_DAYS));
ok('FEED_WINDOW_MS 与 FEED_WINDOW_DAYS 一致',
  F.FEED_WINDOW_MS === F.FEED_WINDOW_DAYS * 86400000,
  F.FEED_WINDOW_MS + ' vs ' + (F.FEED_WINDOW_DAYS * 86400000));

// ---- 2.2 isWithinFeedWindow 的行为 ----
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0); // 【合成数据】固定时钟，避免测试随日期漂移
ok('窗口内的条目判定为 true',
  F.isWithinFeedWindow({ publishedAt: new Date(NOW - 3 * 86400000).toISOString() }, NOW) === true);
ok('窗口外的条目判定为 false',
  F.isWithinFeedWindow({ publishedAt: new Date(NOW - 60 * 86400000).toISOString() }, NOW) === false);
ok('无日期条目的策略是「计入」（乐观，见代码注释）',
  F.isWithinFeedWindow({}, NOW) === true);
ok('日期无法解析的条目也计入',
  F.isWithinFeedWindow({ publishedAt: 'not-a-date' }, NOW) === true);

// ---- 2.3 toFeed 白名单带上 recentCount ----
// 【合成数据】验白名单不会把新字段过滤掉（Round 5 的 toFeed 白名单 bug 同型）
const feedWithRecent = DF.__testToFeed
  ? DF.__testToFeed({ name: 'x', url: 'https://example.com/feed', itemCount: 60, recentCount: 10 })
  : null;
if (feedWithRecent) {
  ok('toFeed 保留 recentCount（不会被白名单过滤）', feedWithRecent.recentCount === 10, JSON.stringify(feedWithRecent));
  ok('toFeed 标记 recentKnown', feedWithRecent.recentKnown === true);
} else {
  // 没导出内部函数时，改从真实配置读：验证字段确实存在
  const cfg = DF.loadDomainFeeds();
  const anyFeed = cfg.mappings[0] && cfg.mappings[0].feeds[0];
  ok('配置里的源对象带 recentCount 字段', anyFeed && 'recentCount' in anyFeed,
    anyFeed ? JSON.stringify(Object.keys(anyFeed)) : 'no feed');
}

// ---- 2.4 真实配置：两个字段并存 ----
const cfg = DF.loadDomainFeeds();
const allFeeds = [];
for (const m of cfg.mappings) for (const f of m.feeds) allFeeds.push(f);
ok('前置：配置里确实有源（否则下面恒真）', allFeeds.length > 0, String(allFeeds.length));
const withRecent = allFeeds.filter(function (f) { return f.recentKnown === true; });
ok('★ 至少一部分源有近期条数（recentKnown=true）', withRecent.length > 0,
  withRecent.length + '/' + allFeeds.length);
ok('★ 没有任何源的 recentCount 超过 itemCount（近期不可能比总数多）',
  allFeeds.filter(function (f) { return f.recentKnown && Number(f.recentCount) > Number(f.itemCount); }).length === 0,
  JSON.stringify(allFeeds.filter(function (f) {
    return f.recentKnown && Number(f.recentCount) > Number(f.itemCount);
  }).map(function (f) { return f.name + ':' + f.recentCount + '>' + f.itemCount; }).slice(0, 3)));

// ---- 2.5 写回链路：verify 成功后 recentCount 必须真的落盘 ----
// 这条专抓 M5（把 recentCount 从写回里删掉）。
// 用本地起的 mock HTTP 服务当源，避免依赖外网（契约 6.2.2 的教训：外部源不稳定）。
const http = await import('node:http');
const CONFIG_DIR = path.join(ROOT, 'config');
const DF_FILE = path.join(CONFIG_DIR, 'domain-feeds.json');
const dfBackup = fs.readFileSync(DF_FILE);

const nowIso = new Date().toISOString();
const recentIso = new Date(Date.now() - 2 * 86400000).toISOString();
const oldIso = new Date(Date.now() - 90 * 86400000).toISOString();
// 【合成数据】3 条：2 条在 14 天内，1 条在窗口外 → recentCount 必须是 2
const mockXml = '<?xml version="1.0"?><rss version="2.0"><channel>'
  + '<title>Mock Feed</title><link>http://127.0.0.1/</link><description>d</description>'
  + '<item><title>Recent A</title><link>http://127.0.0.1/a</link><pubDate>' + recentIso + '</pubDate></item>'
  + '<item><title>Recent B</title><link>http://127.0.0.1/b</link><pubDate>' + nowIso + '</pubDate></item>'
  + '<item><title>Old C</title><link>http://127.0.0.1/c</link><pubDate>' + oldIso + '</pubDate></item>'
  + '</channel></rss>';

let mockPort = 0;
const mockSrv = http.createServer(function (req, res) {
  res.writeHead(200, { 'content-type': 'application/rss+xml' });
  res.end(mockXml);
});
await new Promise(function (resolve) { mockSrv.listen(0, '127.0.0.1', resolve); });
mockPort = mockSrv.address().port;

try {
  // 把配置换成只有一个指向 mock 的映射
  const testCfg = {
    version: 1,
    verifiedAt: '2026-12-14',
    mappings: [{
      domain: 'earth',
      aliases: ['测试'],
      feeds: [{
        name: 'Mock 源',
        url: 'http://127.0.0.1:' + mockPort + '/feed.xml',
        verified: false,
        itemCount: 0,
        note: '',
      }],
    }],
  };
  fs.writeFileSync(DF_FILE, JSON.stringify(testCfg, null, 2), 'utf8');

  const vr = await DF.verifyDomainFeeds({ max: 1, update: true, timeoutMs: 5000 });
  ok('前置：mock 源验证成功（否则下面的写回断言无意义）', vr.alive === 1, JSON.stringify({ alive: vr.alive, dead: vr.dead }));

  const after = JSON.parse(fs.readFileSync(DF_FILE, 'utf8'));
  const wf = after.mappings[0].feeds[0];
  ok('★ 写回后 itemCount = 3（源内总数）', wf.itemCount === 3, String(wf.itemCount));
  ok('★ 写回后 recentCount = 2（14 天窗口内），说明窗口计算真的生效',
    wf.recentCount === 2, String(wf.recentCount));
  ok('★ 写回后 verified = true', wf.verified === true, String(wf.verified));
} finally {
  fs.writeFileSync(DF_FILE, dfBackup);
  await new Promise(function (r) { mockSrv.close(r); });
}
// 还原校验：注意 dfBackup 是 Buffer，比较时必须统一成 string，
// 否则 Buffer === string 恒为 false，这条断言会永远红（真实踩过）。
ok('config/domain-feeds.json 已还原',
  fs.readFileSync(DF_FILE, 'utf8') === dfBackup.toString('utf8'));

/* ================================================================== */
section('3. 前端显示口径');

const rescueSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'FeedSelfRescue.vue'), 'utf8');
ok('★ 自救组件显示「近 14 天」而不是只显示源内总数', /近\s*14\s*天/.test(rescueSrc));
ok('★ 自救组件同时给出源内总数作为次要信息', /源内共/.test(rescueSrc));
ok('自救组件对 recentKnown 为假时有降级显示', /recentKnown/.test(rescueSrc));
// 近 14 天 0 条必须明确提示「可能已停更」。实测 6 个 IEEE Spectrum 源都是
// 源内 30 条但 14 天内 0 条，不提示的话用户订了个死源还以为正常。
ok('★ 近 14 天 0 条时提示「可能已停更」', /停更/.test(rescueSrc));
ok('★ 提示文案不吓唬人（说明先订上也不影响）', /收不到再换|不影响/.test(rescueSrc));

/* ================================================================== */
console.log('\n' + '─'.repeat(60));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  · ' + f);
  process.exitCode = 1;
}
