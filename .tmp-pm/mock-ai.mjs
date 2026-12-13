// PM 验收用 mock AI 端点：模拟 DeepSeek /chat/completions 的各种行为
// 用法：node .tmp-pm/mock-ai.mjs <port>
// mode 从请求路径里取：baseUrl 设为 http://127.0.0.1:PORT/<mode> 即可
//   good      正常返回（覆盖 2 个领域）
//   partial   只挑 1 条、只覆盖 1 个领域（验「AI 挑少了模板会不会补」）
//   garbage   返回非 JSON
//   english   返回英文 why + 英文 lead（应被丢弃，回落模板）
//   http500   返回 500
//   badidx    返回越界编号 i=99（不应崩）
//   emptysec  返回空 sections（不应变空日报）
import http from 'node:http';
import fs from 'node:fs';

const port = Number(process.argv[2] || 8811);

function reply(obj) {
  return JSON.stringify({
    id: 'mock', object: 'chat.completion', model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content: obj }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
  });
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    let parsed = null;
    try { parsed = JSON.parse(body); } catch { /* ignore */ }
    const mode = (req.url.split('/')[1] || 'good').toLowerCase();
    fs.writeFileSync('.tmp-pm/mock-ai-last-request.json',
      JSON.stringify({ url: req.url, mode, body: parsed }, null, 2));

    if (mode === 'http500') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'mock upstream 500' } }));
      return;
    }

    let content;
    if (mode === 'garbage') {
      content = '抱歉，我无法完成这个任务。';
    } else if (mode === 'english') {
      content = JSON.stringify({
        lead: 'Today we have several notable releases across AI and developer tooling.',
        sections: [{ domain: 'ai', picks: [{ i: 1, why: 'A very fast inference engine worth watching.' }] }],
      });
    } else if (mode === 'badidx') {
      content = JSON.stringify({
        lead: '今日重点集中在 AI 侧的性能优化。',
        sections: [{ domain: 'ai', picks: [{ i: 99, why: '编号越界的理由' }, { i: 0, why: '零号' }] }],
      });
    } else if (mode === 'emptysec') {
      content = JSON.stringify({ lead: '今天内容不多。', sections: [] });
    } else if (mode === 'good') {
      content = JSON.stringify({
        lead: '今日最值得关注的是 AI 推理引擎的突破，以及多个开发工具的重大更新。整体看，开源侧的热度集中在性能优化方向。',
        sections: [
          { domain: 'ai', picks: [{ i: 1, why: 'AI写的理由：这个项目的星速在当期最高，值得先看。' }, { i: 2, why: 'AI写的理由：工具链补齐了关键一环。' }] },
          { domain: 'hot', picks: [{ i: 1, why: 'AI写的理由：这条讨论覆盖了监管的核心争议。' }] },
        ],
      });
    } else {
      content = JSON.stringify({
        lead: '今日重点在 AI 侧。',
        sections: [{ domain: 'ai', picks: [{ i: 1, why: 'AI写的理由：星速最高。' }] }],
      });
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(reply(content));
  });
});

server.listen(port, '127.0.0.1', () => console.log('mock-ai listening on ' + port));
