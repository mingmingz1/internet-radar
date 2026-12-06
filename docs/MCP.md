# 接入 Harness / Agent（MCP）

Radar Hub 自带 MCP 服务，把雷达的检索与安装能力暴露给你的 AI 客户端。
**AI 由你的客户端提供，本服务不做推理、不产生 API 费用。**

## 提供的工具（13 个）

| 工具 | 作用 |
| --- | --- |
| `radar_search` | **主力**。自然语言检索工具与文章，按相关度排序；返回带 `freshness` |
| `radar_freshness` | 数据新鲜度：最新一期、是否今天、落后几天 |
| `radar_collect` | **触发采集**（异步，30-120 秒），可传 `keywords` |
| `radar_ai_status` | 本机 AI 是否可用 |
| `radar_search_all` | 跨所有历史日期检索、去重，找"以前出现过的"用它 |
| `radar_editions` | 列出所有期数 |
| `radar_modules` | 列出 8 个模块及说明 |
| `radar_item` | 按 owner/repo 精确查一条 |
| `radar_install_plan` | 预览安装方式（不实际安装） |
| `radar_install` | 一键安装到本地 |
| `radar_installed` | 列出已安装工具 |

## 采集该怎么触发（给 AI 的行为约定）

雷达**不会自动更新**，库里是上一次采集的快照。一次采集 30-120 秒且消耗 GitHub 限流额度，所以：

**该采的情况**
1. `radar_freshness` 返回 `hasTodayData: false`，且用户问的是「今天/最新/最近」这类时效问题；
2. 用户明确说「更新一下 / 采集 / 看看今天有什么」；
3. `radar_search` 明显搜不到，而 `radar_freshness` 显示 `staleDays >= 2`。

**不该采的情况**
用户随口问「有没有 PDF 工具」→ 直接 `radar_search`；同一天已经采过（`hasTodayData: true`）→ 不要再采。

**采集是异步的**：`radar_collect` 立刻返回「已开始」，不会阻塞。正确姿势是——告诉用户「正在采集，约 1-2 分钟」→ 期间可以用 `radar_discover` 先现场搜一版 → 之后调 `radar_freshness` 确认 `hasTodayData: true` → 再 `radar_search`。

**关键词归谁想**：`radar_ai_status.ready === true` 时本机会自动策划；为 `false` 时**由你自己设计英文关键词**，传给 `radar_collect.keywords` 或直接用 `radar_discover`。两种模式检索能力一样，差别只在谁出关键词。

## AI 能力（可选，不配也能用）

在「设置 → AI 能力」里填 Key 后，雷达本地会多做两件事：

| 能力 | 无 Key 时 | 有 Key 时 |
| --- | --- | --- |
| 搜索关键词 | 固定 18 组内置查询 + 你保存的自定义词 | 采集前让模型现场策划 5-6 组新角度 |
| 中文速览 | MyMemory 机翻 + 术语纠错 + 结构化兜底 | 模型批量重写（每次 ≤40 条），无编造约束 |

Key 存在 `config/ai.json`，**不会随分发包发出去**（`scripts/package.js` 已排除），也可用环境变量 `RADAR_AI_KEY` 覆盖。

## 搜索能力

`radar_search` 不只是关键词匹配：

- **自然语言**：`"把pdf转成word"` 会自动拆成 `pdf` / `转换` / `word` 三组
- **同义词扩展**：`pdf` 自动带出 `document`、`reader`；`命令行` 带出 `cli`、`terminal`
- **相关度打分**：标题命中权重 10，标签 5，仓库名 3，摘要 2
- **返回可解释**：每条带 `relevance`（分数）和 `matchedOn`（命中了哪些词），AI 可据此判断是否真的匹配

实测：

| 查询 | 命中 | 首位结果 |
| --- | --- | --- |
| `把pdf转成word` | 12 条 | pdfcraft (12.1) |
| `pdf` | 6 条 | pdfcraft (12.1) |
| `命令行` | 8 条 | graphify (6.0) |
| `AI agent` | 64 条 | 按相关度排序 |

## 安装方式

先运行一次生成配置：

```bash
node scripts/setup-mcp.js
```

它会打印已经填好本机路径的 JSON，复制到客户端即可。

- **Claude Desktop**：`%APPDATA%\Claude\claude_desktop_config.json`
- **Cursor**：设置 → MCP Servers
- **DSH / Harness**：设置 → 插件 → MCP
- **Trae**：设置 → MCP

> 注意：不同客户端把 MCP 配置放在不同位置，这一步需要人工确认。AI 能生成配置，但不知道你的客户端长什么样。

## 典型对话

> 用户：「帮我找个能把 PDF 转成 Word 的工具，装上」

模型的调用序列：

1. `radar_search({query:"把pdf转成word", kind:"repo"})` → 拿到 pdfcraft、wordcraft、Filee…
2. 模型自己判断哪个最合适（看 relevance、摘要、星数）
3. `radar_install_plan({fullName:"storytold/pdfcraft"})` → 得到下载包名和大小
4. 向用户确认
5. `radar_install({fullName:"storytold/pdfcraft"})` → 装到本地

**全程不需要 API Key**，推理用的是客户端自带的模型。

## 手动测试

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node src/mcp.js
```

应该看到 8 个工具名。
