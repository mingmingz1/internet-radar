// RSS 与 Hacker News 采集
import { parseFeed } from './rss.js';
import { fetchJSON, fetchText, hashId, log, pool } from './util.js';

export async function collectRSS(config) {
  const feeds = config.rss || [];
  const errors = [];
  const results = await pool(
    feeds,
    async (feed) => {
      const xml = await fetchText(feed.url, { timeout: 18000, retries: 1 });
      let items = parseFeed(xml, feed);
      // 只保留最近 14 天，并按发布时间倒序截断，避免历史长库刷屏
      const cutoff = Date.now() - 14 * 86400000;
      items = items
        .filter((it) => !it.publishedAt || Date.parse(it.publishedAt) >= cutoff)
        .sort((a, b) => Date.parse(b.publishedAt || 0) - Date.parse(a.publishedAt || 0))
        .slice(0, feed.limit || 25);
      log(`  RSS ${feed.name} → ${items.length} 条`);
      return items;
    },
    5
  );

  const items = [];
  results.forEach((res, i) => {
    if (!res || res.__error) {
      errors.push(`rss:${feeds[i].name}: ${res?.__error || 'unknown'}`);
      log(`  RSS ${feeds[i].name} 失败：${res?.__error || 'unknown'}`);
      return;
    }
    items.push(...res);
  });
  return { items, errors };
}

export async function collectHN(config) {
  const hn = config.hn || {};
  if (!hn.enabled) return { items: [], errors: [] };
  const errors = [];
  try {
    const ids = await fetchJSON('https://hacker-news.firebaseio.com/v0/topstories.json', {
      timeout: 15000,
    });
    const slice = ids.slice(0, 80);
    const details = await pool(
      slice,
      async (id) => {
        const s = await fetchJSON(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, {
          timeout: 12000,
          retries: 1,
        });
        if (!s || s.type !== 'story' || s.dead || s.deleted) return null;
        if ((s.score || 0) < (hn.minPoints ?? 40)) return null;
        return {
          kind: 'article',
          module: 'hot',
          title: s.title,
          url: s.url || `https://news.ycombinator.com/item?id=${s.id}`,
          hnUrl: `https://news.ycombinator.com/item?id=${s.id}`,
          summary: s.text ? String(s.text).slice(0, 400) : '',
          points: s.score || 0,
          comments: s.descendants || 0,
          publishedAt: s.time ? new Date(s.time * 1000).toISOString() : null,
          source: 'Hacker News',
          weight: 1.1,
        };
      },
      8
    );
    const items = details.filter((x) => x && !x.__error);
    log(`  Hacker News → ${items.length} 条`);
    return { items, errors };
  } catch (err) {
    errors.push(`hn: ${err.message}`);
    return { items: [], errors };
  }
}
