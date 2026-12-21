# Radar Hub · API 契约

后端默认 `http://127.0.0.1:8790`，除 SSE 外均返回 JSON。

**路径参数写法**：`/api/domains/:id/xxx` 这类路由在 `server.js` 里用
`p.match(/^\/api\/domains\/([^/]+)\/xxx$/)` 手写正则匹配，不是 `p === '...'`。
本文件用 `:id` 表示该位置是变量。

**本文档与实际代码的一致性**：`scripts/verify-apidoc.mjs` 会逐条比对
本文件里的路由和 `src/server.js` 里的真实路由，缺一条就报错。
写文档时不要凭印象——上一版就有 3 条不存在的接口（`/api/jobs/:id/events`、
`/api/ai/expand-keywords`、`/api/wishlist`）在文档里挂了很久。

## 只读
- GET /api/health → {ok,version,node,uptime}
- GET /api/config → {installRoot,allowedRoots,autoInstallDeps,githubToken,downloadTimeoutMs}
- GET /api/editions → {editions:[{date,total,repos,articles}]}
- GET /api/edition?date=YYYY-MM-DD → {date,stats,modules,items}
- GET /api/installed → {installs:[{fullName,name,dir,strategy,assetName,tag,installedAt,depsNote}]}
- GET /api/jobs → {jobs:[...]}
- GET /api/jobs/:id → 单个任务详情
- GET /api/jobs/:id/events → SSE 事件流，`data:{phase,message,percent?,at}`，结束发 `data:[DONE]`
- POST /api/jobs/:id/cancel → 取消该任务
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
- POST /api/keywords/ai-expand {domain?} → 扩展关键词；无 Key 时回退词根表（零 Key 也能用）
- POST /api/install/plan {fullName} → {strategy,assetName?,tag?,note}
- POST /api/install {fullName} → {jobId}
- POST /api/uninstall {fullName}

## 资讯源管理（Round 3 / 4）
- GET /api/feeds → {feeds:[{id,url,name,domain,domains,builtin,enabled,health:{...}}]}
  · `domains` 是**多归属**数组（同一个源可以同时属于多个领域），`domain` 是主归属
  · `health.lastErrorKind` 是错误分类（`dns`/`notfound`/`server`/`blocked`/`ratelimit`/`nofeed`/`invalid`），
    前端按类别给不同文案，不再一律「源坏了」
- POST /api/feeds {url,name?,domain?,domains?} → 添加源；URL 重复返回 400
- POST /api/feeds/restore {id?} → 恢复内置源的默认配置（内置源被改坏后的退路）
- POST /api/feeds/discover {url} → 从任意网页自动发现 RSS 地址
  → `{found:[{url,title,itemCount}],tried[],note}`；发现不到时 `found:[]` + 人话说明
- GET /api/feeds/health → 所有源的健康总览 `{total,ok,dead,blocked,items:[...]}`
- POST /api/feeds/verify-all → 全量验证（慢，会真的去拉每个源）
- GET /api/domain-feeds → 领域 → 推荐源映射 `{mappings:[{domain,aliases,feeds:[...]}]}`
- POST /api/domain-feeds/verify {url} → 单个源验证，写回 `verified` + `itemCount`

## 领域推荐源（Round 4）
- GET /api/domains/:id/suggested-feeds → 该领域的推荐资讯源
  → `{matched:[],suggested:[{url,name,itemCount,verified,reason}],keywords:[],note}`
  · 匹配不到时 `suggested:[]` + `note` 说明「这个领域暂时没有对口源」，
    并给出兜底建议（**不是**把 14 个内置源全塞进来）
- POST /api/domains/:id/feeds/apply {feeds:[{url}]} → 应用推荐
  → `{added,skipped,failed,addedItems,skippedItems,failedItems}`
  · 已存在的算 `skipped`；部分失败不回滚

## 领域词根表
- GET /api/domain-roots → 全部词根组 `{roots:[{zh,en,fallback?}]}`
- GET /api/domain-roots/lookup?q=岩土 → 单个中文名查英文词根
  · `fallback:true` 表示是弱别名（借别的领域的词），前端必须显式标注且默认不勾选

## 日报（Round 3 / 7）
- GET /api/digest?date=YYYY-MM-DD → 日报
  → `{date,generatedBy:'rule'|'ai',lead,sections:[{domain,title,count,items:[...]}],stats,meta}`
  · `meta.aiError` 非空表示 AI 调用失败、已回退到规则生成
- POST /api/digest/generate {date?} → 重新生成（会写文件）

## 搜索 / 趋势 / 导出
- GET /api/trends → 每日条数趋势 `{days:[{date,total,repos,articles}]}`
- GET /api/trends/analysis → 趋势分析（领域分布、来源分布、变化）
- GET /api/tags → 全量标签及计数
- GET /api/export?format=md|csv|json&date=YYYY-MM-DD → 下载导出文件

## 关注词 / 收藏 / 搜索历史
- GET /api/watches → {watches:[]}
- POST /api/watches {word} → 添加关注词
- DELETE /api/watches?word=x → 删除
- GET /api/watches/hits → 当前期命中关注词的条目 `{hits:[]}`
- GET /api/favorites → {favorites:[]}
- POST /api/favorites {fullName?,url?,title,kind?,module?,note?} → 添加
- DELETE /api/favorites?key=x → 删除
- GET /api/searches → 搜索历史 `{searches:[]}`
- DELETE /api/searches → 清空

## 已读记录（Round 11）
这是「上次之后来了什么新的」的实现基础。每天早晚各开一次的工具，
没有已读态时 103 条每次都要从头看一遍。

- GET /api/reads → `{reads:{[key]:时间戳}, total}`
- POST /api/reads `{items:[{url|fullName|title}]}` → `{added,total,reads}`
  · 也接受单条对象直接传（不带 items 数组）
  · `added` 只算**新增**的，重复标记返回 0
  · 上限 800 条，超出按时间淘汰最旧的
- DELETE /api/reads?key=x → 取消单条 `{removed,total,reads}`
- DELETE /api/reads → 不带 key 时清空全部 `{total:0,reads:{}}`

**key 规则**（前后端必须一致，否则会出现「收藏了但点开不算已读」）：
`url` > `fullName` > `title`，取第一个非空值。

**前端约定**：打开详情即标记已读（不是另加按钮）；
前端做乐观更新（点开立刻变灰，不等网络），请求失败回滚。

## 采集任务
- POST /api/collect {queries?:[{q,module}],keywords?:[],prompt?} → `{jobId,extraQueries}`
  · `queries`/`keywords` 只对本次生效，**不写盘**
- GET /api/collect/status → {collecting,phase,percent,startedAt}
- POST /api/collect/cancel → 终止正在跑的采集

## 文件系统（Round 7）
- POST /api/fs/pick-dir {initial?} → 弹 **Windows 原生**目录选择框
  → `{path}` | `{cancelled:true}` | `{available:false,reason}`
  · 非 Windows 平台返回 `available:false`，前端要显示降级提示而不是报错
  · 用原生框而不是浏览器 `<input webkitdirectory>`：浏览器只给文件名，拿不到绝对路径
- GET /api/fs/list-dir?path=x → 服务端列目录（兜底路径，主流程用原生框）

## 媒体库
- GET /api/media/sources → 可用媒体源（只含公共领域 / CC 授权）
  6 个源：`peertube` `librivox` `wikimedia` `archive` `nasa` `europeana`
- GET /api/media/search?q=x&limit=5 → 搜索
  → `{query,items:[{id,title,url,licence,...}],errors,okSources,hint}`
  · **参数名是 `q` 不是 `query`**（文档曾写错）
  · `sources=nasa,europeana` 可选：只查指定源；不传 = 全部源
  · `ai=0` 跳过 AI 审核；`wants=` 给 AI 的方向提示
  · `okSources` 是这次真正返回结果的源；`errors` 是没连上的源（不拖累整体）
- GET /api/media/movies / /api/media/movie-files / /api/media/collections → 影视索引
- GET /api/media/library → 本地已下载 `{items:[]}`
- POST /api/media/describe {item} → 生成中文简介（消耗 AI Key）
- POST /api/media/download {item} → `{jobId}`，异步下载
- POST /api/media/play {id} / POST /api/media/remove {id} / GET /api/media/file?id=x
- POST /api/media/audit → 校验媒体源可用性

## 采集诊断补充
- GET /api/hn/queries → 当前 Hacker News 使用的搜索词（调试用）
- GET /api/synonyms → 同义词表（中文词 → 英文近义词）
- GET /api/aihot → AI 热点时间线的源配置
- GET /api/sources → 所有内容源的汇总视图（GitHub / RSS / HN / AIHOT 各自条数与状态）
- POST /api/run {jobId?} → 手动触发一次指定任务
- POST /api/reveal {path} → 在资源管理器里打开该路径（安装目录用）

## 领域辅助
- GET /api/domains/meta/patterns → 领域分类用的词根模式表（前端展示「怎么判定」用）
- POST /api/domains/classify {text} → 把一段文字归类到某个领域，返回命中原因
- GET /api/domains/related?id=x → 与某领域同族/相关的领域列表（推荐源时用来借源）

## 单源操作
- GET /api/feeds/:id → 单个源的详情
- POST /api/feeds/:id/test → 立即测试该源能不能拉到内容
  → `{ok,itemCount,ms,errorKind?,reason?,advice?}`
  · `errorKind` 与 `explainFetchError()` 的分类一致；`advice` 是给人看的下一步建议

## 媒体补充
- GET /api/media/movie-files → 影视文件索引
- GET /api/media/collections → 合集/系列分组
- POST /api/media/remove {id} → 从本地媒体库删除
- GET /api/media/file?id=x → 取媒体文件本身（流式）

## 诉求记录
- GET /api/wishes → 用户记录过的「想要某类源」的诉求 `{wishes:[]}`
- POST /api/wishes {kind:'rss'|'paper',note?} → 记录一条诉求到 data/user.json
  （这是**本地记录**，不会联网提交，用途是让用户自己回头看「我还缺什么源」）
- GET /api/keywords/effectiveness → 关键词效果（见上）
- POST /api/keywords/ai-expand {domain?} → 让 AI 扩展关键词（无 Key 时回退词根表）

## 错误
{error:{code,message}}，HTTP 4xx/5xx。
