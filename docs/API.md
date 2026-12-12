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
- GET /api/keywords/effectiveness → 关键词效果汇总
  `{items:[{domain,q,runs,raw,adopted,adoptRate,verdict,zeroStreak,lastHitAt}],total,empty,summary:{keywords,runs,raw,adopted,dead,good}}`
  · `verdict`：`untested` | `dead` | `weak` | `ok` | `good`
  · `dead` = 一次都没采到（raw=0）或连续 3 次没入选（zeroStreak>=3，慢性死）
  · `empty:true` 是正常状态（还没跑过任何采集），不是错误
- GET /api/domains → {domains:[...]}，每个领域的 keywords 已内联 stats
- GET /api/domains/:id → 单个领域
- GET /api/domains/:id/diagnose → 采集诊断，回答「为什么采不到内容」
  `{domain,name,lastRun,lastDate,collected,history,status,healthy,reasons[],suggestions[],keywords[],quotaTotal,excludeCount,checkedAt}`
  · `status`：`ok` | `bad` | `idle`
  · `reasons[].code` 覆盖 6 个断点：`no-keyword` `all-keywords-disabled` `chinese-only`
    `too-narrow` `filtered-by-exclude` `below-min-score`，另有 `quota-zero` `disabled` `no-history` `no-result`
  · 纯本地推断，不联网，秒回；诊断失败也不返回 5xx（兜底成「暂时无法诊断」）
- GET /api/ai → AI 配置的脱敏视图（永远不含 Key 明文，含 hasKey/reason）
- GET /api/stats → 概览，含 collecting（当前是否有采集在跑）
- GET /api/domain-roots → 领域词根表（中文领域名 → 英文搜索词）

## 写操作
- POST /api/config {installRoot?,allowedRoots?,autoInstallDeps?,githubToken?,downloadTimeoutMs?}
- POST /api/collect {queries?:[{q,module}]} → {jobId,extraQueries}；queries 只对本次生效，不写盘
- POST /api/keywords {enabled,custom} → 保存关键词
- POST /api/domains → 新建领域，返回创建后的完整领域对象（含 id）
- PUT /api/domains/:id → 更新领域（内置领域可改不可删）
- DELETE /api/domains/:id → 删除自建领域；内置领域返回 400
- POST /api/domains/:id/keywords {q,...} → 添加单个关键词
- POST /api/domains/:id/keywords/batch {items:[{q}]} → 批量添加（试采「确认启用」用）
  → `{domain,added,skipped,failed,addedItems,skippedItems,failedItems,keywords}`
  · 已存在的算 `skipped` 不算失败；部分失败不回滚，能存的存上；单次最多 20 条
- POST /api/domains/:id/trial {limit?} → 立即试采（契约 4.1 第 3-4 步）
  也接受 `{limit,draft:{...}}` 直接对**未保存的向导草稿**试采
  → `{domain,name,keywords,keywordSources,fromRoots,droppedChinese,note,thresholds,sources,items,
      relevantCount,excludedCount,emptyReason,timedOut,elapsedMs,errors}`
  · 30 秒硬超时；超时不是错误（HTTP 200，`timedOut:true`）
  · `thresholds` = `{minStars,windowDays}`，与正式采集完全一致（领域级门槛优先）
  · `emptyReason` 在 0 条时给出明确原因（是门槛卡住了还是没词），不让用户对着空列表发呆
  · 领域不存在返回 404 `DOMAIN_NOT_FOUND`；其它异常一律 200 + 结构完整的空结果
- POST /api/ai {enabled,provider,apiKey?,baseUrl?,model?,features?,summarizeBudget?,maxKeywordQueries?} → 保存 AI 配置
- POST /api/ai/test → {ok,ms,reply}，验证 Key 是否可用
- POST /api/ai/keywords → {queries:[{q,module,keyword,reason}],model}，让模型现场策划一批关键词（不落盘）
- POST /api/ai/expand-keywords {name} → 零 Key 也能用的词根表扩展（无 Key 时返回本地建议）
- POST /api/install/plan {fullName} → {strategy,assetName?,tag?,note}
- POST /api/install {fullName} → {jobId}
- POST /api/uninstall {fullName}
- POST /api/wishlist {kind:'rss'|'paper',note?} → 记录「想要 RSS / 论文源」的诉求到 data/user.json

## 错误
{error:{code,message}}，HTTP 4xx/5xx。
