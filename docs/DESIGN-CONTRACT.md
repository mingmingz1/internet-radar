# 设计契约 · 互联网雷达 v3

> 本文件是「开发 agent」与「产品经理 agent」的共同基准。
> 任何功能改动都必须先满足本文件的原则；产品经理据此审核，开发据此实现。

---

## 一、最高原则（不可妥协）

### 原则 1：AI 强化 + 本地兜底，双机制必须始终有效

**定义**：任何一项能力，都必须存在两条路径：

| 路径 | 触发条件 | 行为 |
|---|---|---|
| **AI 强化** | 有可用 AI（本机 Key 或 MCP 调用方模型） | 质量更高、更懂意图 |
| **本地兜底** | 无 Key / AI 报错 / 用户主动关闭 AI | **功能完整可用**，只是效果朴素 |

**硬性验收标准**（每条都必须能通过）：

1. **零 Key 可跑**：`config/ai.json` 为 `enabled: false` 时，完整跑通 `npm run update`，产出结构完整的当日数据与页面。
2. **AI 失败可回退**：把 AI 接口地址改成不可达的域名，采集仍必须成功，只是摘要降级为机翻/结构化说明。
3. **用户可完全弃用 AI**：设置里关闭 AI 后，界面上不再出现任何「AI 才能用」的入口或空状态；所有配置项都能用纯本地方式完成。
4. **兜底不是残废**：本地路径不是「返回空」，而是用规则/词表/启发式给出**可接受的结果**。
   - 关键词：内置查询 + 用户自定义词
   - 摘要：机翻 + 结构化模板（标题 + 语言 + 星数 + topics）
   - 分类：正则 + 语言 + 来源先验
   - 日报：模板拼装（按模块 top N + 信号标签），无需模型

**禁止事项**：
- ❌ 不允许出现「必须先配 AI 才能用」的功能
- ❌ 不允许 AI 异常导致整条流水线中断
- ❌ 不允许兜底路径返回空数组却假装成功

---

### 原则 2：领域（Domain）完全可配置

用户可能**完全不关心 AI 工具**，只想看「岩土工程」「跨境电商」这类自己的领域。

因此：

- 模块不是写死的 8 个，而是**用户可增删改的领域列表**
- 每个领域自带：名称、图标、颜色、描述、**关键词组**、**分类规则**、**内容配额**
- 内置 8 个领域作为**默认预设**，用户可禁用、修改、或从零建自己的
- 内置领域**只能禁用，不能删除**（`builtin: true`）。避免用户清空后渲染层无 `order` 而崩溃，也避免历史数据里的 `module` 字段指向不存在的领域
- 用户自建领域可自由删除；删除时其历史条目保留在数据里，归入「未分类」兜底领域，不静默丢弃

**命名统一**：对用户只说「领域」（domain）。`module` 仅作为代码内的过渡别名，新代码一律用 `domain`。MCP 工具描述里的「8 个模块」必须改为从配置动态生成，否则用户建了第 9 个领域，Agent 永远不知道它存在。

**数据结构**（`config/domains.json`）：

```jsonc
{
  "version": 3,
  "domains": [
    {
      "id": "ppt",                    // 稳定标识，用于数据归属
      "name": "PPT · 演示",
      "en": "Slides",
      "icon": "▤",
      "color": "#e64980",
      "desc": "把 Markdown / 大纲 / 文档变成好看幻灯片的开源工具",
      "enabled": true,
      "builtin": true,                // 内置预设标记，便于「恢复默认」

      // 该领域的关键词组（决定采集什么）
      "keywords": [
        { "q": "topic:presentation", "enabled": true, "source": "builtin" }
      ],

      // 分类规则：标题/正文命中即归入本领域
      "classify": {
        "strong": ["ppt", "幻灯片", "slide", "presentation", "deck"],
        "weak": ["markdown", "模板", "template"],
        "languages": ["html", "vue", "typescript"]
      },

      // 分类阈值：命中分低于此值视为「无本领域特征」。0 = 全部接收
      "minScore": 1.5,
      // 分类优先级：数值小优先。内置 200+，自建默认 100（用户领域天然压过内置）
      "priority": 100,
      // 领域级排除词，叠加在全局 globalExclude 之上
      "exclude": [],

      // 内容配额
      "quota": { "article": 4, "repo": 12 }
    }
  ]
}
```

**三个易错点**（都有实际 bug 案例）：

1. `minScore` 用 `??` 而非 `||` 取默认值——`0` 是合法配置（表示全收），用 `||` 会被静默改成 1.5
2. 英文分类词必须加词边界。子串匹配会误命中：`java`→`javascript`、`rust`→`trust`、`word`→`password`
3. `languages` 不要跨领域重叠（如 ppt 和 devtools 都填 `typescript`），否则低 priority 的领域会变成垃圾场
4. 用户领域（`builtin: false`）的分类必须在全局 `lifestyle`/`hotPatterns` 闸门**之前**评估，
   否则「边坡监测设备评测」会因为命中「评测」被判成 hot，用户领域永远抢不到内容

---

### 原则 3：一切关键词可配置、可增删改查

四类关键词，全部外置、全部可编辑：

| 类型 | 位置 | 作用 |
|---|---|---|
| **采集关键词** | `config/domains.json` 各领域 `keywords` | 决定 GitHub 搜什么 |
| **同义词表** | `config/synonyms.json` | 决定搜索时如何扩展查询 |
| **分类关键词** | `config/domains.json` 各领域 `classify` | 决定内容归入哪个领域 |
| **关注词** | `data/user.json` → `watches` | 命中提醒 |

**关键词对象结构**（统一）：

```jsonc
{
  "q": "pptx mcp",
  "enabled": true,
  "source": "manual",              // manual | ai | builtin | imported
  "createdAt": "2026-12-09T...",
  "stats": {
    "runs": 12,                    // 被使用次数
    "raw": 340,                    // 抓到的原始条目
    "adopted": 28,                 // 最终入选条目
    "lastHitAt": "2026-12-09T..."
  }
}
```

**必须提供的 API**（RESTful，全部返回 JSON）：

```
GET    /api/domains                列出所有领域
POST   /api/domains                新建领域（**只传中文 name 也必须能生成稳定 id，并在响应里返回**）
PATCH  /api/domains/:id            修改领域（含 keywords / classify / quota）
DELETE /api/domains/:id            删除领域（**builtin: true 的内置领域拒绝删除，只能禁用**）
POST   /api/domains/:id/keywords   添加关键词
DELETE /api/domains/:id/keywords   删除关键词（body: {q}）
PATCH  /api/domains/:id/keywords   启用/禁用/改词（body: {from, to, enabled}）
POST   /api/domains/classify       分类诊断：给定标题/描述，返回会归入哪个领域及命中了什么词

GET    /api/synonyms               列出同义词表
PUT    /api/synonyms               整体保存

GET    /api/keywords/effectiveness 关键词效果统计
POST   /api/keywords/ai-expand     AI 扩展关键词（无 Key 时返回**本地兜底结果**，不是 400）
POST   /api/keywords/ai-expand?commit=1  AI 扩展并直接入库
```

> **注意**：`ai-expand` 在无 Key 时必须返回「内置领域词根表 + 用户历史词」生成的候选，
> 而不是错误。否则就违反了原则 1「不允许出现必须先配 AI 才能用的功能」。
>
> **同义词的作用范围要说清楚**：`SYNONYMS` 只服务 MCP 的 `radar_search` 本地检索，
> **不参与采集和分类**。界面上必须如实说明，不能让用户误以为改了同义词就影响采集。

---

### 原则 4：AI 只在「增强位」，不在「必经路径」

AI 的四个合法用途，每一个都必须有本地等价物：

| AI 用途 | AI 强化效果 | 本地兜底 |
|---|---|---|
| 关键词策划 | 理解意图、扩展新角度 | 内置查询 + 用户词表 |
| 中文摘要 | 40-70 字高质量速览 | 机翻 + 结构化模板 |
| 内容分类 | 语义理解，边界更准 | 正则 + 语言 + 来源先验 |
| 日报撰写 | 成文导语、串联逻辑 | 模板拼装（top N + 信号） |

**AI 调用统一约束**：
- 单次调用超时 → 跳过该批，不重试阻塞
- 连续失败 3 次 → 本次采集自动降级到纯本地，并记录原因
- 所有 AI 调用必须包在 `try/catch` 里，且 `catch` 分支**必须**有兜底产物

---

### 原则 5：可持续迭代

- 每个功能必须可独立开关（`config/features.json`）
- 新增数据源必须实现统一接口（见下），失败不影响其他源
- 新增配置项必须有默认值，旧配置文件无需迁移即可运行

---

## 二、数据源统一接口

所有采集器必须实现：

```js
// 返回 { items: [], errors: [] }
export async function collect(config, options) {
  // config: 该源的配置
  // options: { domainFilter, extraKeywords, budget }
}
```

**新增源清单**（全部免费、无需 Key）：

| 源 | 端点 | 补充价值 | 优先级 |
|---|---|---|---|
| HN Algolia | `hn.algolia.com/api/v1/search` | 让 HN 可搜索，而非只看热榜 | P0 |
| Reddit | `reddit.com/r/{sub}/hot.json` | 垂直领域深度（r/LocalLLaMA 等） | P0 |
| Dev.to | `dev.to/api/articles` | 技术长文，带 tag | P1 |
| Lobste.rs | `lobste.rs/hottest.json` | 高信噪比技术社区 | P1 |
| arXiv | `export.arxiv.org/api/query` | 论文，喂 AI 领域 | P2 |
| npm/PyPI | registry API | 新包发现 | P2 |

---

## 三、每日简报（Digest）

**目标**：把当期 100+ 条压缩成一页可读的日报。

**产出**：
- `data/digest/YYYY-MM-DD.md`（Markdown）
- `GET /api/digest?date=YYYY-MM-DD`（JSON）
- 前端「今日日报」页签

**结构**：
```jsonc
{
  "date": "2026-12-09",
  "generatedBy": "ai" | "template",
  "lead": "今日导语，2-3 句",
  "sections": [
    { "domain": "ai", "title": "AI 前沿", "items": [
      { "title": "...", "url": "...", "why": "一句话说明为什么值得看" }
    ]}
  ],
  "stats": { "total": 108, "repos": 42, "articles": 66 }
}
```

**兜底**：无 AI 时 `generatedBy: "template"`，`lead` 由规则生成（如「今日收录 108 条，其中 AI 前沿 18 条、开发工具 16 条…」），`why` 用 `importanceSignals` 拼装。

---

## 四、用户流程（产品契约的核心）

### 4.1 「建一个自己的领域」——目标 3 步

```
[+ 新建领域]
  ├─ 领域叫什么？          必填，中文即可（如「岩土工程」）
  ├─ 想从哪找？            ☑ GitHub 项目  ☑ 行业资讯  ☐ 论文
  ├─ 大概想看什么？        可选，一句话，给 AI 用；无 AI 时忽略
  └─ [立即试采]  ← 关键，30 秒只跑这个领域
        ↓
  「找到 12 条，8 条看起来相关」→ 用户勾掉不相关的
        ↓ 勾掉的自动变成该领域的 exclude 词
  [确认，启用]
```

**必填 3 项，其余全默认**：图标/颜色/配额/分类规则藏在「高级」里，默认折叠，不展开。

**必须有「立即试采」**：不能让用户等到第二天才发现配错了。这是产品信任的基石。

### 4.2 「中文领域名 → 英文检索词」的无 AI 兜底

GitHub 上中文仓库名极少，「岩土工程」直接搜命中率接近零。无 AI 时必须给出候选：

| 中文 | 内置候选英文词 |
|---|---|
| 岩土工程 | geotech, geotechnical, slope stability, soil mechanics |
| 跨境电商 | cross-border ecommerce, dropshipping, shopify |
| 数据可视化 | data visualization, chart, dashboard |

**实现**：内置一份「领域词根表」（`config/domain-roots.json`），按关键词匹配给出 3 个候选，
用户点一下即可加入。**没有这张表，无 AI 用户的新领域永远采不到东西，直接违反原则 1。**

### 4.3 「领域建好了但采不到内容」——必须有诊断

每个领域卡片常驻状态，用人话说原因：

> 岩土工程 · 上次采集 **0 条** ⚠️
> 可能原因：关键词「岩土工程」是中文，GitHub 上几乎没有中文仓库名
> → [试试英文词 geotech]

诊断要覆盖这 6 个断点：没配 query / query 太窄 / 中文搜不到 / 被 exclude 清掉 /
被 minScore 判成 hot / 配额为 0。

### 4.4 「关键词写了但不生效」——必须有归因

采集结束时按关键词维度回写 `raw` / `adopted`。规则：
**连续 3 次采集 `adopted === 0` 的词，界面上标黄并给建议。**

> 现实样本：`config/keywords.json` 里有一条 `"Domain Drive Design"`（`Domain-Driven Design` 的拼写错误），
> 跑了多轮从未命中，且没有任何机制告诉用户。这就是缺归因的代价。

---

## 五、场景级验收（每轮迭代的准入门槛）

功能级验收见「原则 1」，但那不够。**每轮迭代必须通过这条场景级验收**：

> **零 Key 用户从零建一个「岩土工程」领域，到看见第一条相关内容，
> 全程不碰配置文件、不碰终端、不配 AI Key。**

这条能过，原则 1 才算真的守住了。任何一轮做不到，该轮不予合并。

---

## 六、评审流程

每一轮迭代：

```
开发 agent 实现
   ↓
产品经理 agent 审核（对照本契约 + 用户体验）
   ↓ 输出「问题清单 + 改进建议」，按 必须改/建议改/可延后 分级
开发 agent 执行修正
   ↓
回归验证（零 Key 跑通 / AI 失败回退 / 配置增删改查 / 场景级验收）
   ↓
合并，进入下一轮
```

**产品经理审核清单**：
- [ ] 零 Key 能跑通吗？
- [ ] AI 挂掉会怎样？有兜底吗？
- [ ] 用户能完全不要 AI 吗？
- [ ] 领域能自由增删改吗？改坏了会崩吗？
- [ ] 关键词能增删改查吗？配了不生效能排查吗？
- [ ] 新配置项有默认值吗？旧配置能用吗？
- [ ] 界面上有对应的操作入口吗？还是必须手改 JSON？
- [ ] 空态会崩吗？删光了会怎样？

---

## 七、当前代码的已知债务（按契约逐条对照）

### 5.1 七处硬编码（「领域可配置」的真正阻塞点）

任何一处不做，用户新建的领域都是假功能。

| # | 位置 | 内容 | 后果 |
|---|---|---|---|
| 1 | `curate.js:179` | `QUOTA` 配额表 | 改配置无变化 |
| 2 | `curate.js:191` | `MODULE_KEYWORDS` 分类正则+权重 | 新领域分类不到内容 |
| 3 | `curate.js:222` | `OFF_TOPIC` 全局黑名单 | **非技术领域内容被当垃圾清掉** |
| 4 | `curate.js:225` | `HOT_ONLY` 泛新闻闸门 | **行业新闻被归入 hot** |
| 5 | `curate.js:232` | `LIFESTYLE` 消费电子闸门 | **垂直领域内容被误判** |
| 6 | `curate.js:326` | `rawKeyword < 1.5 → hot` 全局阈值 | **新领域 100% 被判成热点** |
| 7 | `web/src/theme.js:2` | `MODULE_THEME` 只有 8 个 key | 新领域显示为灰色，配了色也不生效 |

### 5.2 其他债务

| 契约条款 | 现状 | 债务 |
|---|---|---|
| 原则 2 领域可配置 | `config/modules.json` 只有展示信息 | ❌ 见 5.1 |
| 原则 3 关键词可配置 | `keywords.json` 只有扁平 `custom[]`，无分组、无启停、无统计 | ❌ 无 CRUD |
| 原则 3 同义词可配置 | `SYNONYMS` 硬编码在 `hub.js:11`（70+ 组） | ❌ 完全不可改 |
| 原则 4 AI 兜底 | `suggestKeywords` 失败时无本地替代方案 | ⚠️ 部分 |
| 原则 4 摘要兜底 | 机翻 + `isWeakSummary` 已有 | ✅ 达标 |
| 原则 5 功能开关 | 无 `features.json` | ⚠️ 改为就近挂在所属配置里，不新建文件 |
| 第三节 日报 | `aihot.fetchDaily` 未被主流程调用 | ❌ 完全缺失 |
| 数据源 | 仅 RSS / HN / GitHub / AIHOT | ⚠️ 待扩展；**RSS 源 CRUD 优先于接新源** |
| 死配置 | `sources.json` 的 `watchKeywords`（220 行） | ❌ 全项目零引用 |
| 死配置 | `sources.json` 的 `github.perQuery`（3 行） | ❌ 全项目零引用 |
| 死配置 | `sources.json` 的 `limits.perModule` | ❌ `buildEdition` 收了参数但函数体内从未使用 |
| 崩溃隐患 | `render.js:232-235` 在 `order` 为空时 TypeError | ❌ 需空态兜底 |
| 静默丢数据 | `curate.js:469` 在 `order` 为空时丢弃全部条目 | ❌ 需兜底 |

### 5.3 配额语义冲突（必须先定义清楚）现在同时存在三套配额概念，且互相打架：

| 来源 | 值 | 是否生效 |
|---|---|---|
| `curate.js:179` `QUOTA` | 硬编码 | ✅ 唯一生效 |
| `sources.json:227` `limits.perModule: 14` | 配置文件 | ❌ 从未被使用 |
| `domains.json.quota`（计划中） | — | ❌ 尚不存在 |

且 `takeBy`（上限，到量即停）与第二轮 `floor = Math.min(8, target)`（下限借位）语义冲突，
导致 `ppt` 只有 6 条却不再补位（实测 2026-12-09 数据：ppt 6 条 / javaweb 5 条，而 hot 15 条）。

**决定**：配额只有一个来源 `domains.json` 的 `quota`。语义为**上限**；
下限只用于「借位补足」，且必须显式记录在 `borrowedFrom` 里，便于解释。

### 5.4 时效门槛必须按领域区分（Round 2 修正）

原 `curate.js` 的三档星速门槛（365天→300/天、90天→100/天、30天→30/天）是给
「AI/开发工具」这类高热度赛道设计的。**星速 300/天意味着 10 万星级别的爆发项目**，
任何垂直领域（岩土、水利、测绘、医学影像、法律、财会）的仓库都是「几百星、几年历史、
稳定维护」，星速永远个位数，会被 100% 清掉。

实测岩土仓库：

| 仓库 | 星 | 年龄 | 星速 | 旧门槛 |
|---|---|---|---|---|
| awesome-geotechnics | 53 | 3142 天 | 0.02 | 拒 |
| geotecha | 42 | 4945 天 | 0.01 | 拒 |
| specfem3d_geotech | 40 | 4779 天 | 0.01 | 拒 |

**决定**：每个领域配 `freshness: strict | relaxed | off`
- `strict`（内置领域）：原三档门槛，一字不改
- `relaxed`（自建领域默认）：年龄不设上限，但要求 `vel >= 1` **或** `stars >= 50`
- `off`：仍保留底线 `vel >= 1` 或 `stars >= 100` 或「最近 push ≤ 180 天」

**为什么底线必须存在**：`off` 若不设底线，用户可以把 3000 天 / 500 星的僵尸仓库
通过自建领域洗进内置 `tech`（实测可复现），绕过内置领域的质量门。
`isJunkRepo` 在所有模式下都必须照跑。

**阈值必须可解释**：「涨得快 / 有人用 / 还在维护」能一句话说清；
`vel < 20` 这种阈值等于「不看年龄」，解释不了，是无效设计。

### 5.5 试采必须与正式采集口径一致（Round 2 修正）

试采是「信任基石」，不能说谎。

原实现：试采 `minStars = 10`、十年窗口；正式采集 `minStars = 120`。
同一批结果：试采 21 条 → 星数 ≥120 的只有 2 条 → 正式采集最终入选 1 条。
用户看到「找到 21 条」，第二天只得到 1 条，信任崩塌。

**决定**：试采用与正式采集相同的 `minStars` 和时间窗。若门槛下返回 0 条，
必须给出明确解释（「★≥120 的项目里暂时没有内容，可以调低门槛或换个词」），
而不是让用户看到空列表。

### 5.6 排除词（exclude）必须真正丢弃条目（Round 2 修正）

「勾掉不相关 → 变成排除词 → 以后不再出现」是用户唯一的负反馈机制。
原实现命中 exclude 后调 `fallbackDomain`，而它优先返回 `item.module`——
**正是刚刚排除它的那个领域**，条目原地留下，排除形同虚设。

**决定**：
- 命中 exclude 返回显式 `dropped: true`
- `curate.js` 看到 `dropped` 立即丢弃条目
- `fallbackDomain` 不得回落到排除它的那个领域

### 5.7 内部标识符绝不泄漏到界面（Round 2 修正）

`classifyReason` 是给开发者看的（`below-min-score:1.2<1.5`、`excluded:d-xxx:geotechnical`），
**必须在展示前翻译成人话**。`explainReason` 的 `default` 分支必须返回空串，
不能拼原值——未知 reason 宁可不显示，也不能漏 id。

---

*最后更新：2026-12-09*
