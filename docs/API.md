# Radar Hub · API 契约

后端默认 `http://127.0.0.1:8790`，除 SSE 外均返回 JSON。

## 只读
- GET /api/health → {ok,version,node,uptime}
- GET /api/config → {installRoot,allowedRoots,autoInstallDeps,githubToken,downloadTimeoutMs}
- GET /api/editions → {editions:[{date,total,repos,articles}]}
- GET /api/edition?date=YYYY-MM-DD → {date,stats,modules,items}
- GET /api/installed → {installs:[{fullName,name,dir,strategy,assetName,tag,installedAt,depsNote}]}
- GET /api/jobs → {jobs:[...]}
- GET /api/jobs/:id → 单个任务
- GET /api/jobs/:id/events → SSE，data:{phase,message,percent?,at}，结束发 data:[DONE]
- GET /api/keywords → {enabled,custom}
- GET /api/ai → AI 配置的脱敏视图（永远不含 Key 明文，含 hasKey/reason）
- GET /api/stats → 概览，含 collecting（当前是否有采集在跑）

## 写操作
- POST /api/config {installRoot?,allowedRoots?,autoInstallDeps?,githubToken?,downloadTimeoutMs?}
- POST /api/collect {queries?:[{q,module}]} → {jobId,extraQueries}；queries 只对本次生效，不写盘
- POST /api/keywords {enabled,custom} → 保存关键词
- POST /api/ai {enabled,provider,apiKey?,baseUrl?,model?,features?,summarizeBudget?,maxKeywordQueries?} → 保存 AI 配置
- POST /api/ai/test → {ok,ms,reply}，验证 Key 是否可用
- POST /api/ai/keywords → {queries:[{q,module,keyword,reason}],model}，让模型现场策划一批关键词（不落盘）
- POST /api/install/plan {fullName} → {strategy,assetName?,tag?,note}
- POST /api/install {fullName} → {jobId}
- POST /api/uninstall {fullName}

## 错误
{error:{code,message}}，HTTP 4xx/5xx。
