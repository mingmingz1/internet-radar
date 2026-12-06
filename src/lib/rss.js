// 极简 RSS / Atom 解析（无第三方依赖）
import { cleanText } from './util.js';

function decodeEntities(str = '') {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&apos;/g, "'");
}

function pickTag(block, tags) {
  for (const tag of tags) {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i');
    const m = block.match(re);
    if (m && m[1]) return decodeEntities(m[1]).trim();
  }
  return '';
}

function pickLink(block) {
  // atom: <link href="..." rel="alternate"/>
  const atom = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  const relAlternate = block.match(/<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (relAlternate) return decodeEntities(relAlternate[1]);
  if (atom) return decodeEntities(atom[1]);
  const rss = pickTag(block, ['link']);
  return rss ? decodeEntities(rss) : '';
}

function pickDate(block) {
  const raw = pickTag(block, ['pubDate', 'published', 'updated', 'dc:date', 'date', 'created']);
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/**
 * 从 feed 条目里抓真实的互动数据。
 * 各源标签不统一，且大多数中文 RSS 根本不带阅读量——拿不到就返回空对象，
 * 上层会据此显示「来源 / 时效」而不是伪造一个数字。
 */
function pickMetrics(block) {
  const num = (tags) => {
    const raw = pickTag(block, tags);
    if (!raw) return null;
    const n = Number(String(raw).replace(/[^\d.]/g, ''));
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  };

  const out = {};
  // 通用互动量标签（部分聚合站会带）
  const points = num(['slash:comments', 'thr:total', 'total_count', 'comment_count', 'comments', 'points', 'votes', 'score']);
  if (points != null) out.points = points;

  // 少数派 / 掘金等偶尔在 description 里嵌 "N 阅读"
  const desc = pickTag(block, ['content:encoded', 'description', 'summary', 'content']);
  const readMatch = desc && desc.match(/(\d[\d,.]*)\s*(?:次)?\s*(?:阅读|浏览|views?)/i);
  if (readMatch) {
    const n = Number(readMatch[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) out.views = n;
  }
  return out;
}

export function parseFeed(xml, feedMeta) {
  const items = [];
  const blocks = [];
  const itemRe = /<item\b[\s\S]*?<\/item>/gi;
  const entryRe = /<entry\b[\s\S]*?<\/entry>/gi;
  let m;
  while ((m = itemRe.exec(xml))) blocks.push(m[0]);
  if (!blocks.length) {
    while ((m = entryRe.exec(xml))) blocks.push(m[0]);
  }

  for (const block of blocks) {
    const title = cleanText(pickTag(block, ['title']));
    const url = pickLink(block);
    if (!title || !url) continue;
    let summary = cleanText(
      pickTag(block, ['content:encoded', 'description', 'summary', 'content'])
    );
    // Product Hunt 等源的描述尾部常带 "Discussion | Link" 之类的噪声
    summary = summary.replace(/\s*(Discussion|Comments?|Link|Read more)\s*\|.*$/i, '').trim();
    const author = cleanText(pickTag(block, ['dc:creator', 'author', 'name']));

    // 互动数据：不同源用不同标签，能拿到就带上，拿不到就留空（绝不编造）
    const metrics = pickMetrics(block);

    items.push({
      kind: 'article',
      title,
      url,
      summary,
      author,
      publishedAt: pickDate(block),
      source: feedMeta.name,
      module: feedMeta.module,
      weight: feedMeta.weight ?? 1,
      ...metrics,
    });
  }
  return items;
}
