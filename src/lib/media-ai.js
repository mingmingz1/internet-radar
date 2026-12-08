// 云端模型辅助：对媒体结果做「审核 + 总结 + 推荐」
// 设计：网络由用户自己的代理解决（fetchTextProxied），模型用用户配置的 Key。
// 没有 Key 时安静降级 —— 所有函数返回 null，调用方保留原始列表。
import { loadAiConfig, isAiReady, chat } from './ai.js';
import { log } from './util.js';

/** 把一批媒体条目压缩成给模型看的上下文 */
function compact(items, max) {
  return (items || []).slice(0, max || 20).map(function (it, i) {
    return {
      i: i,
      title: String(it.title || '').slice(0, 90),
      kind: it.kind,
      source: it.sourceName,
      licence: it.licence,
      author: it.author,
      dur: it.duration || 0,
      views: it.views || 0
    };
  });
}

/**
 * 审核 + 排序：让模型判断哪些条目真的值得看。
 * 返回 { ranked: [{i, why, score}], summary: '...' } 或 null（AI 不可用）
 */
export async function reviewMedia(items, ctx) {
  const cfg = loadAiConfig();
  if (!isAiReady(cfg)) return null;
  if (!items || !items.length) return null;
  const o = ctx || {};

  const sys = [
    '你是影音内容编辑，帮用户从搜索结果里挑出真正值得看的。',
    '判断标准：',
    '1. 优先「有完整内容、不是花絮/直播切片/测试视频」的条目；',
    '2. 授权清晰的优先（Public Domain > CC BY > Unknown）；',
    '3. 时长合理（3-120 分钟为佳），太短多半是片段；',
    '4. 标题和作者能看出内容主题的加分，纯编号/随机字符串的减分；',
    '只输出 JSON：{"summary":"一句话总览这批结果的质量","ranked":[{"i":0,"score":85,"why":"一句话推荐理由"}]}',
    'ranked 按 score 从高到低，最多 8 条，why 不超过 30 字。'
  ].join('\n');

  const user = JSON.stringify({
    query: o.query || '',
    userWants: o.wants || '',
    items: compact(items, 20)
  });

  try {
    const r = await chat([
      { role: 'system', content: sys },
      { role: 'user', content: user }
    ], { maxTokens: 3000 });
    const j = extractJsonLoose(r.text);
    if (!j) return null;
    const ranked = Array.isArray(j.ranked) ? j.ranked.filter(function (x) {
      return x && typeof x.i === 'number' && x.i >= 0 && x.i < items.length;
    }) : [];
    return {
      summary: String(j.summary || ''),
      ranked: ranked,
      model: cfg.model
    };
  } catch (e) {
    log('  媒体审核失败（保留原始列表）：' + e.message);
    return null;
  }
}

/** 给某一条媒体写一段中文简介（用于详情展示） */
export async function describeMedia(item) {
  const cfg = loadAiConfig();
  if (!isAiReady(cfg)) return null;
  try {
    const r = await chat([
      {
        role: 'system',
        content: '用 40-70 字中文介绍这个影音内容：它是什么、大概讲什么、适合什么场景看。只用给定信息，不要编造剧情细节。只输出介绍文字，不要 JSON。'
      },
      {
        role: 'user',
        content: JSON.stringify({
          title: item.title, kind: item.kind, source: item.sourceName,
          author: item.author, duration: item.duration, licence: item.licence,
          description: String(item.description || '').slice(0, 300)
        })
      }
    ], { maxTokens: 1200 });
    return { text: String(r.text || '').trim().slice(0, 240), model: cfg.model };
  } catch (e) {
    return null;
  }
}

function extractJsonLoose(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch (e) { return null; }
}
