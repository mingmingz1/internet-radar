// PM 验收：feed discover 三种场景（真实网站）
const base = process.env.BASE || 'http://127.0.0.1:8799';

async function discover(url, timeoutMs) {
  const t0 = Date.now();
  const r = await fetch(base + '/api/feeds/discover', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, timeoutMs }),
  });
  const j = await r.json().catch(() => null);
  const ms = Date.now() - t0;
  return { status: r.status, ms, j };
}

const cases = process.argv.slice(2);
for (const u of cases) {
  const r = await discover(u);
  console.log('\n===== ' + u + '  -> HTTP ' + r.status + ' / ' + r.ms + 'ms');
  if (!r.j) { console.log('(no json)'); continue; }
  console.log('ok=' + r.j.ok + '  reason=' + (r.j.reason || '') + '  note=' + (r.j.note || ''));
  if (r.j.advice) console.log('advice=' + r.j.advice);
  if (r.j.pageTitle) console.log('pageTitle=' + r.j.pageTitle);
  for (const c of r.j.candidates || []) {
    console.log('   - [' + c.from + '] ' + c.url + '  type=' + c.type + ' items=' + c.itemCount
      + ' verified=' + c.verified + ' title=' + (c.title || ''));
  }
}
