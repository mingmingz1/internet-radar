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

## 写操作
- POST /api/config {installRoot?,allowedRoots?,autoInstallDeps?,githubToken?,downloadTimeoutMs?}
- POST /api/collect → {jobId}
- POST /api/install/plan {fullName} → {strategy,assetName?,tag?,note}
- POST /api/install {fullName} → {jobId}
- POST /api/uninstall {fullName}

## 错误
{error:{code,message}}，HTTP 4xx/5xx。
