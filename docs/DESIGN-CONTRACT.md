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
- 用户可一键清空内置领域，只留自己的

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

      // 内容配额
      "quota": { "article": 4, "repo": 12 }
    }
  ]
}
```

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
POST   /api/domains                新建领域
PATCH  /api/domains/:id            修改领域（含 keywords / classify / quota）
DELETE /api/domains/:id            删除领域
POST   /api/domains/:id/keywords   添加关键词
DELETE /api/domains/:id/keywords   删除关键词（body: {q}）
PATCH  /api/domains/:id/keywords   启用/禁用/改词（body: {from, to, enabled}）

GET    /api/synonyms               列出同义词表
PUT    /api/synonyms               整体保存

GET    /api/keywords/effectiveness 关键词效果统计
POST   /api/keywords/ai-expand     AI 扩展关键词（可选，无 Key 时返回 400 + 明确原因）
POST   /api/keywords/ai-expand?commit=1  AI 扩展并直接入库
```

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

## 四、评审流程

每一轮迭代：

```
开发 agent 实现
   ↓
产品经理 agent 审核（对照本契约 + 用户体验）
   ↓ 输出「问题清单 + 改进建议」
开发 agent 执行修正
   ↓
回归验证（零 Key 跑通 / AI 失败回退 / 配置增删改查）
   ↓
合并，进入下一轮
```

**产品经理审核清单**：
- [ ] 零 Key 能跑通吗？
- [ ] AI 挂掉会怎样？有兜底吗？
- [ ] 用户能完全不要 AI 吗？
- [ ] 领域能自由增删改吗？
- [ ] 关键词能增删改查吗？
- [ ] 新配置项有默认值吗？旧配置能用吗？
- [ ] 界面上有对应的操作入口吗？
- [ ] 有没有「点了没反应」或「必须改 JSON 文件」的坑？

---

## 五、当前代码的已知债务（按契约逐条对照）

| 契约条款 | 现状 | 债务 |
|---|---|---|
| 原则 2 领域可配置 | `config/modules.json` 只有展示信息，**分类规则 `MODULE_KEYWORDS` 和配额 `QUOTA` 硬编码在 `curate.js`** | ❌ 用户改不了分类 |
| 原则 3 关键词可配置 | `keywords.json` 只有扁平 `custom[]`，无分组、无启停、无统计 | ❌ 无 CRUD |
| 原则 3 同义词可配置 | `SYNONYMS` 硬编码在 `hub.js:11`（70+ 组） | ❌ 完全不可改 |
| 原则 4 AI 兜底 | AI 相关逻辑已有 `try/catch`，但 `suggestKeywords` 失败时无本地替代方案 | ⚠️ 部分 |
| 原则 4 摘要兜底 | 机翻 + `isWeakSummary` 已有 | ✅ 达标 |
| 原则 5 功能开关 | 无 `features.json` | ❌ 缺失 |
| 第三节 日报 | `aihot.fetchDaily` 未被主流程调用 | ❌ 完全缺失 |
| 数据源 | 仅 RSS / HN / GitHub / AIHOT | ⚠️ 待扩展 |
| 死配置 | `sources.json` 的 `watchKeywords` 无任何引用 | ❌ 应清理 |

---

*最后更新：2026-12-09*
