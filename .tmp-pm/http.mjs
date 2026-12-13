// PM 验收用的小 HTTP 客户端：node .tmp-pm/http.mjs METHOD PATH [json]
const [, , method, p, bodyArg] = process.argv;
const base = process.env.BASE || 'http://127.0.0.1:8799';
const url = p.startsWith('http') ? p : base + p;
const opts = { method, headers: {} };
if (bodyArg) {
  opts.headers['content-type'] = 'application/json';
  opts.body = bodyArg;
}
const t0 = Date.now();
try {
  const r = await fetch(url, opts);
  const txt = await r.text();
  let parsed = null;
  try { parsed = JSON.parse(txt); } catch { /* not json */ }
  console.log('HTTP ' + r.status + '  ' + (Date.now() - t0) + 'ms');
  if (parsed) console.log(JSON.stringify(parsed, null, 2));
  else console.log(txt.slice(0, 3000));
} catch (e) {
  console.log('FETCH ERROR: ' + (e && e.message));
  if (e && e.cause) console.log('cause: ' + e.cause.message);
}
