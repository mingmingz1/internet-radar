# 互联网雷达 · Radar Hub

每天收录 **互联网热点 / AI 新技术 / GitHub 优质开源项目**，能看、能搜、能**一键装到本地**。
同时提供 **MCP 服务**，可接入 Trae / Cursor / Claude Desktop / DSH 等任何支持 MCP 的 AI 客户端。

---

## 一、项目简介

### 这是什么

互联网雷达是一个**本地运行的个人信息聚合工具**。它每天从 GitHub、RSS、Hacker News、AIHOT
等公开来源采集上百条内容，自动分类、评分、生成中文速览，最后整理成一页可以扫读的日报。

它不是新闻网站，也不是数据分析仪表盘。它只做一件事：
**让你在 3–5 分钟内判断「今天有什么值得点开」**。

### 它解决什么问题

| 没有它的时候 | 有了它之后 |
| --- | --- |
| 每天要挨个刷 GitHub Trending、Hacker News、十几个 RSS 源 | 所有来源自动聚合到一页 |
| 看到标题要先点进去才知道值不值得读 | 分数、讨论数、来源、一句话理由直接摆在标题旁 |
| 想装个开源工具要自己找 Release、挑平台、解压 | 卡片上点「一键安装」，自动挑包、下载、安装 |
| 昨天看过的内容今天又要从头扫一遍 | 已读条目自动变灰，顶部「未读 N」一键筛出新增 |
| 工具只认识固定的几个分类 | 领域和关键词全部可增删改查，能建自己的「岩土工程」「跨境电商」 |

### 核心功能

**① 今日雷达**
每天上百条内容的扫读主界面。支持两种视图：卡片视图适合细看摘要，密集列表视图一屏 16 条适合快速过滤。
按领域、类型、关键词筛选；点开详情、收藏、一键安装、导出 Markdown / CSV / JSON 全部齐备。

**② 今日日报**
把当天 100+ 条压缩成一页可读摘要：按领域分章、每章只展示最重要的几条并排序，
每条都有一句「为什么在这里」的解释。每章的「重点」最多 2 条——重点太多等于没有重点。

**③ 领域与关键词完全可配置**
内置 8 个领域（互联网热点、AI 前沿、DSH/Agent、开发工具、PPT、办公提效、JavaWeb、新技术），
也可以完全不关心这些，自己建想要的领域。每个领域的关键词、词根、同义词、推荐资讯源都能改，
新建领域有完整向导：填名字 → AI 或本地词根生成关键词 → 试采 → 确认启用。

**④ AI 强化 + 本地兜底（双机制）**
这是最重要的设计原则：**不配任何 API Key 也能跑通全流程**。
- 有 Key：AI 帮忙策划关键词、写中文摘要、给日报写导语
- 没 Key 或调用失败：自动退回本地词根表、机翻、规则拼装日报
- 换台机器、断网、Key 过期——界面不会变灰，内容不会消失

**⑤ 一键安装开源工具**
看到仓库卡片直接安装。自动识别平台、挑最小的 Release 包、解压、写安装记录，
装完自动区分 GUI 和 CLI 类型，还能「一键运行」和卸载。

**⑥ 已读 / 未读**
打开详情即标记已读，记录存在本地（跨浏览器、跨设备一致）。
工具栏「未读 N」显示还剩多少没看，「全部已读」一键收尾。

**⑦ 媒体资源**
搜索、下载、播放**合法公开**的影音图片：PeerTube、LibriVox、Wikimedia Commons、
Internet Archive、NASA 影像库、Europeana 六个来源，全部是公共领域或 CC 授权。
支持来源筛选、示例搜索词、带进度/速度/ETA 的流式下载。

**⑧ MCP 服务**
把上面大部分能力暴露成 26 个 `radar_*` 工具，供 Trae / Cursor / Claude Desktop / DSH 等 AI 客户端调用。
可以对外说「帮我找个能替代 Acrobat 的 PDF 工具」，AI 会自己去搜。

### 两个设计取向

**信息密度优先于留白。** 每天早晚各开一次、每次 3–5 分钟，所以默认推荐密集列表视图；
统计条压成一行，导航固定在顶栏，滚动时能感知层次。动效只用于真实反馈（采集进度、页面切换），
不做跑马灯、发光、hover 缩放这类在扫读场景里会变成噪声的装饰。

**AI 是增强位，不是必经路径。** 所有 AI 能力都有本地兜底。
规则生成的日报和 AI 生成的日报内容完整度一致，只是措辞不同。

### 技术栈

- 后端：Node.js 18+，原生 ESM，手写 HTTP 路由，JSON 文件存储，无数据库
- 前端：Vue 3 + Vite，手写 CSS，构建产物已随分发包一起提供
- 扩展：MCP（stdio JSON-RPC），开机可用，无需额外服务

### 适合谁

- 想每天花几分钟扫一遍技术圈动态、又不想装十几个 App 的开发者
- 想研究「AI 增强 + 本地兜底」双机制怎么落地的课程作业 / 项目演示
- 想把自己的兴趣领域做成可配置资讯雷达的人

---

## 二、开始使用

### 手动安装（最快，只要 Node.js）

1. 装 **Node.js 18+**：https://nodejs.org
2. 解压本项目到任意位置
3. **双击 `互联网雷达.bat`**

浏览器自动打开 `http://127.0.0.1:8790`。

**分发包已带构建好的前端**（`web/dist`），双击即用、秒开，
**不需要装 pnpm，也不用等构建**。只有你自己改前端源码后，
才需要 `cd web && pnpm install && pnpm build` 重建。
关掉黑窗口即停止服务。

---

### 接入 MCP（给 AI 客户端用）

如果你想让 AI 客户端直接调用雷达的能力（比如对它说"帮我找个 PDF 转 Word 的工具"），
按下面步骤把本项目注册成一个 MCP 服务。

**给 AI Agent 的说明**：如果你被要求"装好这个项目"或"启动这个 MCP"，按下面顺序做。

#### 第 1 步：确认环境

\`\`\`bash
node -v
\`\`\`

需要 **Node.js 18 或更高**。如果没有，告诉用户去 https://nodejs.org 安装（这一步无法代劳）。

#### 第 2 步：生成 MCP 配置

\`\`\`bash
node scripts/setup-mcp.js
\`\`\`

它会输出一段已经填好本机绝对路径的 JSON。

> ⚠️ **不要照抄下文示例里的路径**——那是作者机器上的。你每次都要以 `setup-mcp.js` 实际打印的为准。
> 移动了项目目录之后，也要重新运行一次。

示例（**你的结果会不同**）：

\`\`\`json
{
  "mcpServers": {
    "internet-radar": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["<项目绝对路径>/src/mcp.js"]
    }
  }
}
\`\`\`

#### 第 3 步：把配置写进客户端

**这一步需要用户参与**，因为不同 AI 客户端的配置位置不一样，你通常无法直接写入：

| 客户端 | 配置位置 |
| --- | --- |
| Claude Desktop | \`%APPDATA%\\Claude\\claude_desktop_config.json\` |
| Cursor | 设置 → MCP Servers |
| **Trae** | 右上角齿轮 → 设置 → 左侧 **MCP** → 添加（详见下方） |
| DSH / Harness | 设置 → 插件 → MCP |

把第 2 步输出的 JSON 交给用户，让他粘贴进去，然后**重启客户端**。

#### Trae 具体操作（实测环境）

Trae 的 MCP 是**界面管理**的，没有独立配置文件，所以只能从界面加：

1. 打开 Trae → 右上角齿轮 → **设置**
2. 左侧菜单找 **MCP**（或 MCP Servers）
3. 点 **添加 / Add** → 类型选 **手动配置**（stdio / command）
4. 填两行：
   - **命令**：`C:\Users\<用户名>\node.js\node.exe`（`node scripts/setup-mcp.js` 会打印确切路径）
   - **参数**：`<项目绝对路径>\src\mcp.js`
5. 保存 → 列表里出现 `internet-radar`，状态变「已连接」
6. **新开对话**，问「你现在有哪些工具」，应看到 10 个 `radar_*`

> 有些版本只接受 JSON：直接粘贴 `config/mcp-trae.json` 的内容。

#### 第 4 步：验证

重启后客户端应该显示 **10 个工具**：

\`\`\`
radar_search       radar_search_all    radar_discover
radar_keyword_hints radar_editions     radar_modules
radar_item         radar_install_plan  radar_install
radar_installed
\`\`\`

看到这些就说明接入成功。让用户试着说一句"帮我找个 PDF 转 Word 的工具"，你应该能调用 \`radar_search\`。

#### 如果用户不想配 MCP

也可以直接把项目当**普通文件夹**处理——你有文件读取权限的话，直接读 \`data/history/*.json\` 就能拿到全部数据，用 \`src/lib/installer.js\` 就能安装。不配 MCP 也能干活，只是没那么规范。

---

## 界面能做什么

| 标签 | 功能 |
| --- | --- |
| **今日雷达** | 模块筛选、类型筛选、关键词搜索（支持自然语言）、收藏、详情抽屉、导出 |
| **已安装** | 查看装了什么、装在哪、**一键运行**（自动区分 GUI 与 CLI）、卸载 |
| **任务** | 采集与安装的历史记录，带完整日志和状态筛选 |
| **设置** | 安装目录、安全边界、GitHub Token、下载超时 |

顶部 **「立即采集」** 按钮可随时手动更新，不必等定时任务。

---

## 一键安装怎么工作

点「一键安装」后：

1. 查该仓库的 **Release**，自动挑 **Windows x64 的便携包**（\`.zip\` 优先于 \`setup.exe\`，因为前者解压即用）
2. 没有 Release 则 \`git clone\` 源码
3. 下载走代理（自动探测 7890/7897/10808/1080），失败回退直连
4. 解压到 \`<安装根目录>/<仓库名>/\`

**安全边界**：只能装进 \`allowedRoots\` 内，写别处会被拒绝（返回 \`FORBIDDEN\`）。

默认装到 \`~/RadarApps\`，可在「设置」里改。

---

## 本地用户数据（收藏 / 关注 / 搜索历史）

三样东西都存在 `data/user.json`，**纯本地、不上传**，MCP 也能读写。

| 功能 | 界面 | MCP 工具 | 接口 |
| --- | --- | --- | --- |
| **收藏夹** | 卡片右上角 ★；筛选栏「★ 收藏 N」 | `radar_favorites` | `/api/favorites` |
| **关注词** | 筛选栏「🔔 关注 N」；命中时顶部提示条 | `radar_watches` | `/api/watches` |
| **搜索历史** | 搜索框聚焦时下拉 | `radar_searches` | `/api/searches` |

**关注词怎么用**：设几个词（如 mpv、Rust、MCP），采集后自动匹配标题、摘要、标签、仓库名，命中就在页面顶部显示「关注命中 N 条」。

**收藏为什么存后端**：以前只存浏览器 localStorage，换设备就没了。现在存 `data/user.json`，AI 也能通过 MCP 读到。

---

## 媒体资源模块（搜索 / 下载 / 播放）

在导航栏的「**媒体资源**」页里，可以搜索、下载、播放**公开版权**的影音内容。

### 只接合法来源

| 来源 | 内容类型 | 授权 |
| --- | --- | --- |
| **PeerTube** | 视频（去中心化平台） | CC 授权为主，每条标注 licence |
| **LibriVox** | 有声书 | 公共领域，志愿者朗读 |
| **Wikimedia Commons** | 图片 / 音频 / 视频 | CC 或公共领域 |
| **Internet Archive** | 影视 / 音频 | 公共领域为主 |
| **NASA 影像库** | 官方图片 / 视频 | 公共领域（Public Domain） |
| **Europeana** | 欧洲艺术品 / 历史影像 | CC 授权，标注 rights |

**不含任何盗版影视站。** 每条结果都带 `licence` 字段，下载前可以看清楚授权。

**来源筛选**：搜索框下面有一排来源 chip，默认全选（搜全部来源）。
想只搜某类内容时点一下——比如只勾「NASA 影像库」再搜 `apollo`，
就不会混进 PeerTube 的无关视频。不选 = 搜全部。

**示例词**：`apollo` / `monet` / `chaplin` / `classical` / `nature`，
点一下直接出结果，演示时不用现想关键词。

### 全流程

```
搜索（多源并行，10-30 秒）
  → 选出想要的条目
  → 点「下载」（流式写入本地媒体库，带进度/速度/ETA）
  → 点「播放」（调系统默认播放器）
```

**媒体库位置**：默认 `~/RadarMedia`，可在设置里改。页面上有「打开目录」按钮直达。

### 支持的播放方式

| 场景 | 做法 |
| --- | --- |
| 已下载到本地 | 点「播放」，用系统默认播放器打开 |
| 想用 mpv 之类指定播放器 | MCP 的 `radar_media_library` 传 `player` 参数 |
| 浏览器内预览 | `GET /api/media/file?id=xxx` 支持 Range，可直接给 `<video>` 用 |

### 借用本机网络（重要）

**所有媒体请求都走 `fetchTextProxied()`：优先用你本机已经开着的代理（Clash / CuteCloud / V2Ray / 系统代理），失败再回退直连。**

我们的立场：**网络问题由用户自己的代理解决，软件不内置任何翻墙能力**，只是复用本机已有的通道。

实测效果（开着系统代理）：

```
Wikimedia Commons  原本 TCP 超时 → 现在 1 秒
Internet Archive   原本 TCP 超时 → 现在 1 秒
全源搜索            原本 9 秒且只有 2 个源 → 现在 4 秒、4 个源全通
```

自动探测端口：`7890`（Clash/CuteCloud）、`7897`（Clash Verge）、`10808`（V2RayN）、`1080`（SS）。

### 云端模型辅助（可选）

搜索框上方有个开关「**让云端模型帮我审一遍**」，勾上之后：

1. 搜索结果会先用你配置的模型过一遍
2. 每一条给出推荐分（0-100）和推荐理由
3. 顶部显示一句话总览：「这批结果以完整长片为主，但存在重复上传」
4. 列表按 AI 评分重排，值得看的排最前

还可以填一句**想要什么样的**（如「想看高质量自然纪录片，不要教程」），模型会按这个标准审。

**没配 API Key 时这个开关自动降级**，搜索照常返回原始列表，不会报错。

### MCP 工具

| 工具 | 作用 |
| --- | --- |
| `radar_media_search` | 搜索公开版权影视/音乐/图片（可选 `wantsReview` 让本机模型审） |
| `radar_media_describe` | 给某条媒体写 40-70 字中文简介 |
| `radar_media_download` | 把搜索结果下载到本地媒体库 |
| `radar_media_library` | 查看 / 播放 / 删除本地媒体 |

对 AI 说「找个卓别林的电影下载下来」就能走完整个流程。

> **MCP 渠道默认不做本机 AI 审核**（token 该由调用方出）。需要时传 `wantsReview: true` 才用本机 Key。

---

## MCP 提供的 20 个工具

| 工具 | 用途 |
| --- | --- |
| \`radar_search\` | **主力检索**。支持自然语言，自动拆词 + 同义词扩展 + 相关度打分；返回里带 \`freshness\` |
| \`radar_freshness\` | 查数据新鲜度（最新一期是哪天、是否今天、落后几天） |
| \`radar_collect\` | **触发采集**（异步）。可传 \`keywords\` 临时追加搜索词 |
| \`radar_collect_cancel\` | **终止正在运行的采集**，用户说"停一下 / 别采了"时用 |
| \`radar_ai_status\` | 查本机 AI 是否配置好 |
| \`radar_search_all\` | 跨所有历史日期检索、去重。找"以前出现过的"用它 |
| \`radar_discover\` | **实时查 GitHub**。模型自己出关键词，找雷达库里没有的新项目 |
| \`radar_keyword_hints\` | 获取"怎么想关键词"的建议和模块结构 |
| \`radar_editions\` | 列出所有期数 |
| \`radar_modules\` | 列出 8 个模块 |
| \`radar_item\` | 按 owner/repo 精确查一条 |
| \`radar_install_plan\` | 预览安装方式（不实际安装） |
| \`radar_install\` | 一键安装 |
| \`radar_installed\` | 列出已装工具 |
| \`radar_favorites\` | 管理收藏夹（list / add / remove） |
| \`radar_watches\` | 管理关注词（list / add / remove / hits） |
| \`radar_searches\` | 查看或清空搜索历史 |

### 搜索到底有多聪明

\`radar_search\` 不是简单的关键词匹配：

| 输入 | 会发生什么 |
| --- | --- |
| \`把pdf转成word\` | 拆成 \`pdf\` / \`转换\` / \`word\` 三组，各自扩展同义词，按相关度排序 |
| \`命令行\` | 自动带出 \`cli\` / \`terminal\` / \`shell\` / \`tui\` |
| \`找能截图的工具\` | 丢掉"找/能/的/工具"这些停用词，只保留 \`截图\` 检索 |

每条结果带 \`relevance\`（相关度）和 \`matchedOn\`（命中了哪些词），方便判断是否真匹配。

### 动态发现（radar_discover）

当雷达库里没有合适的东西时，模型可以自己想关键词去 GitHub 实时搜：

\`\`\`
radar_discover({ keywords: ["pdf converter", "document ocr"], days: 180 })
→ 返回按星数排序的候选，模型再决定装哪个
\`\`\`

**这让工具库不再是封闭的**——今天没收录的工具，AI 也能现场找出来。

---

## 目录结构

\`\`\`
internet-radar/
├── 互联网雷达.bat        # ← 双击启动
├── _launcher.ps1        # 启动逻辑（勿改）
├── start.sh             # Linux/macOS
├── config/
│   ├── domains.json     # ★ 领域配置（唯一事实来源：展示/关键词/分类/配额）
│   ├── synonyms.json    # ★ 同义词表（搜索时扩展查询）
│   ├── modules.json     # 由 domains.json 自动派生（保留给旧代码/前端读）
│   ├── keywords.json    # 全局追加关键词
│   ├── sources.json     # 数据源（domains 无关键词时用它的内置查询兜底）
│   └── install.json     # 安装配置（首次运行自动生成）
├── scripts/
│   ├── setup-mcp.js     # 生成 MCP 配置
│   ├── verify-domains.mjs # 领域配置回归验证（node scripts/verify-domains.mjs）
│   └── package.js       # 打包分发
├── src/
│   ├── server.js        # 本地服务（零依赖）
│   ├── mcp.js           # MCP 服务
│   ├── run.js           # 采集主流程
│   └── lib/             # 采集 / 整理 / 搜索 / 安装 / 代理
├── web/                 # Vue 3 前端
├── data/                # 每日数据 + 安装记录
└── docs/                # API 与 MCP 详细文档
\`\`\`

---

## 采集控制

界面顶部有「立即采集」按钮，采集开始后显示黄色提示条，带**「终止采集」**。

| 接口 | 作用 |
| --- | --- |
| `POST /api/collect` | 开始采集，返回 jobId |
| `GET /api/collect/status` | 查是否在跑（running / pid / runningSeconds） |
| `POST /api/collect/cancel` | 终止采集（杀进程树 + 释放锁） |

MCP 里对应 `radar_collect` 和 `radar_collect_cancel`。采集是独立子进程，终止会真的杀掉进程树。

---

## 领域配置（domains.json）

**`config/domains.json` 是领域配置的唯一事实来源**，取代了原来硬编码在代码里的三张表：

| 原来写在哪 | 现在 | 用户能改吗 |
| --- | --- | --- |
| `curate.js` 的 `QUOTA` 常量 | 每个领域的 `quota` | ✅ |
| `curate.js` 的 `MODULE_KEYWORDS` 正则 | 每个领域的 `classify.strong / weak / languages` | ✅ |
| `curate.js` 的 `OFF_TOPIC / HOT_ONLY / LIFESTYLE` | 顶层 `globalExclude / hotPatterns / lifestylePatterns` | ✅ |
| `modules.json` 的展示信息 | 每个领域的 `name/en/icon/color/desc` | ✅ |
| `sources.json` 的 `github.queries` | 每个领域的 `keywords[]` | ✅ |

### 为什么 `modules.json` 还留着

`modules.json` 保留但**降级为派生文件**：`loadDomains()` / `saveDomains()` 每次都会把它按当前领域配置重新写一遍。
这样做的理由：

- 前端 `web/src/theme.js`、`render.js`、部分 API 响应仍在读 `{ order, modules }` 这个结构，直接删会连锁改动；
- 派生而不是删掉，能保证「旧代码读到的永远是当前配置」，不会出现两份配置打架；
- 用户手改 `modules.json` 会在下次 `loadDomains()` 时被覆盖——这是**有意的**，避免出现「改了没生效」的困惑。

派生规则：只包含 `enabled: true` 的领域；如果一个都没启用，退回全部领域（避免渲染层拿到空 order 崩掉）。

### 分类冲突怎么裁决

一条内容同时命中多个领域时，按以下顺序：

1. **分数高**（`strong` 命中数 × 3 + `weak` 命中数 × 1.2）
2. **`priority` 小**（用户自建领域默认 100，内置领域 200+ → 新领域天然优先）
3. **在 `domains` 数组里靠前**

每个领域还有自己的 `minScore`（默认 1.5）：低于阈值视为「没有本领域特征」，走兜底。
这一条是原实现的致命 bug 修复——原来阈值全局硬编码 1.5，用户新领域的词不在任何规则里，
得分恒为 0，**所有内容都会被判成 hot**。

### 空态兜底

领域全部禁用 / 删光时不会崩，也不会静默丢数据：

- `deriveModulesConfig()` 退回全部领域（`order` 永不为空）
- 万一 `order` 真的为空（直接调 `buildEdition` 的场景），采集结果统一落到 `uncategorized` 领域

### 配置接口

| 接口 | 作用 |
| --- | --- |
| `GET /api/domains` | 列出全部领域 + 派生的 modules / queries |
| `POST /api/domains` | 新建领域 |
| `PATCH /api/domains/:id` | 修改领域（含 classify / quota / minScore / priority / exclude） |
| `DELETE /api/domains/:id` | 删除领域（至少保留一个） |
| `POST /api/domains/:id/keywords` | 添加采集关键词 |
| `DELETE /api/domains/:id/keywords?q=...` | 删除采集关键词（也支持 body `{q}`） |
| `PATCH /api/domains/:id/keywords` | 改词 / 启停（body `{from, to, enabled}`） |
| `POST /api/domains/classify` | 分类诊断：给标题看会落到哪个领域、为什么 |
| `GET /api/domains/meta/patterns` | 查看全局过滤词 |
| `GET /api/synonyms` | 同义词表 |
| `PUT /api/synonyms` | 整体保存同义词表 |

回归验证：`node scripts/verify-domains.mjs`（55 项断言，覆盖兜底 / CRUD / 分类 / 空态）。

---

## 两个采集按钮：本地化 vs AI 智能

界面上只有两个按钮，**不再需要配置「模式」**：

| 按钮 | 做什么 | 花费 |
| --- | --- | --- |
| **本地化采集** | 只用内置 18 组查询 + 机翻，不调任何 AI | **0** |
| **AI 智能采集** | 让模型现场策划关键词 → 采集 → 重写中文摘要 | 你的 API Key |

点「AI 智能采集」会弹一个输入框，可以填一段**自然语言方向提示**（留空也行）：

```
例如：帮我找生活娱乐类的小工具
     帮用户找能替代 Acrobat 的 PDF 工具
```

这段提示会作为强指令塞进关键词策划的 system prompt，AI 会围绕它设计搜索词。实测：

```
[16:00] 采集方式：AI 智能（本机 Key） | 模型 deepseek-flash
[16:00] 用户指定方向：帮我找生活娱乐类的小工具
[16:01] AI 追加关键词 6 组：recipe manager / movie tracker / workout planner
       / expense tracker / habit tracker / wallpaper generator
```

### 核心：两条调用路径完全分开

| | MCP 模式 | 本地模式 |
| --- | --- | --- |
| **谁触发** | AI 助手调 `radar_collect` | 你点界面按钮 / 跑命令行 |
| **谁出关键词** | **调用方的模型**（对话里的那个 AI） | 本机 AI（AI 智能采集）或用内置查询（本地化采集） |
| **谁做质检** | **调用方的模型** | 本机 AI |
| **谁写中文摘要** | **调用方的模型** | 本机 AI |
| **花谁的钱** | 当前会话的额度 | 你配置的 API Key |
| **本机读 ai.json 吗** | ❌ 完全不读 | ✅ 读 |
| **判定代码** | `RADAR_CHANNEL=mcp` → `resolveCollectMode()==='mcp'` → `shouldUseLocalAi()===false` | `RADAR_CHANNEL=server` + `RADAR_COLLECT_MODE=local\|ai` |

**换句话说：MCP 服务借用「客户端自己的模型」，本地服务调用「用户配置的 API」。两条路互不干扰。**

实测验证：

```bash
# MCP 渠道
RADAR_CHANNEL=mcp node -e "..."
→ channel: mcp | mode: mcp | useLocal: false     # 本机 AI 一次都不调

# 本地渠道（AI 智能采集）
RADAR_CHANNEL=server RADAR_COLLECT_MODE=ai node -e "..."
→ channel: server | mode: ai | useLocal: true    # 用本机 Key
```

### MCP 渠道呢？

**AI 助手调用 `radar_collect` 时，本机永不调用 AI。** 关键词、结果质检、中文摘要全部由调用方模型（也就是对话里的那个 AI）负责，**不花你的 Key**。

这不是一个要配置的开关，而是渠道本身决定的：

```
MCP 拉起  → RADAR_CHANNEL=mcp  → 永远不调本机 AI
网页按钮  → RADAR_CHANNEL=server + RADAR_COLLECT_MODE=local|ai
```

调用方也可以传 `prompt` 给 `radar_collect`，同样会作为方向提示。

### 配置项

「设置 → AI 能力」里只配两件事：

1. **服务商 + API Key**（DeepSeek / OpenAI / Moonshot / 通义 / 智谱 / Ollama / Anthropic）
2. **搜索关键词**：自己填的词会**追加到内置全量查询**里，每次采集都带上

---

## 旧接口（已废弃）

`POST /api/ai/mode` 已移除，`config/ai.json` 里的 `mode` 字段会被自动丢弃。

---

## 摘要保护

重新采集时，**已有的 AI 中文摘要不会被覆盖**。

原因：`noAi` 采集只有机翻，如果直接覆盖会把之前 AI 写好的速览冲掉。
实现：`buildEdition` 建立 `summaryQuality === 'ai'` 的历史索引（按 url + 标题），命中就复用旧摘要。

实测：连续跑两次 `RADAR_NO_AI=1 node src/run.js`，AI 摘要数量保持 97+，没有被机翻替换。

---

## 接入 AI（可选，但推荐）

配好之后有三个增强：采集时自动策划关键词、AI 重写中文速览、`radar_ai_status` 返回 ready=true。

配置文件 `config/ai.json`（**不会打进分发包**）：

```json
{
  "enabled": true,
  "provider": "deepseek",
  "apiKey": "sk-...",
  "baseUrl": "https://api.deepseek.com",
  "model": "deepseek-flash",
  "features": { "keywords": true, "summarize": true }
}
```

**DeepSeek 官方写法**：

```js
const openai = new OpenAI({
  baseURL: 'https://api.deepseek.com',   // 不要加 /v1
  apiKey: process.env.DEEPSEEK_API_KEY,
});
```

可用模型：`deepseek-flash`、`deepseek-v4-pro`

> ⚠️ 踩过的坑：baseUrl 写成 `/v1`、或模型名写成 `DeepSeek-V4.1-Flash`，都会 400。API 报错原文会提示可用模型名。

其他 provider：openai / moonshot / dashscope / zhipu / ollama / anthropic。

---

## 安装后的类型引导

装完自动识别项目类型并给出下一步：

| 识别 | 徽章 | 提示 |
| --- | --- | --- |
| 可执行程序 | 绿色 | 点击「运行」直接启动 |
| 命令行工具 | 青色 | 点击「运行」打开终端 |
| MCP / 插件 | 橙色 | 需配置到 AI 客户端，给出文件路径 |
| Node 项目 | 绿色 | `npm run dev` 或 `npm start`，带复制按钮 |
| Python 项目 | 蓝色 | `python main.py` |
| Rust / Go / Java 源码 | 红色 | 提示需要编译工具链 |
| 文档仓库 | 灰色 | 说明这不是程序 |

很多项目只有源码没有二进制，克隆下来是一堆文件。以前装完不知道下一步干什么，现在会直接给出命令。

---

## 命令行

```bash
node src/run.js          # 采集一次
node src/build.js        # 只重新渲染静态站
node src/server.js       # 启动工作台
node src/mcp.js          # MCP 服务（stdio）
node scripts/setup-mcp.js  # 生成 MCP 配置
\`\`\`

---

## 常见问题

**Q：双击 bat 闪一下就没了？**
Node.js 没装或不在 PATH。装好后重试。

**Q：下载很慢或失败？**
GitHub 需要代理。启动器会自动探测本地代理；也可以在「设置」里填 GitHub Token 提高 API 额度。

**Q：能装非 GitHub 的东西吗？**
目前只支持 GitHub 仓库。

**Q：数据存在哪？**
全在 \`data/\`，纯 JSON，可随时备份或删除。

**Q：MCP 要不要配 API Key？**
**不需要。** 推理用的是你客户端自带的模型，这个 MCP 只提供数据和文件操作。

配了也可以（设置 → AI 能力），那时雷达自己会做两件事：采集前策划搜索关键词、把英文简介重写成中文速览。
没配则完全走规则，功能不缺，只是简介更「机翻味」、关键词靠固定 18 组查询。

**Q：AI 采集按钮和普通采集有什么区别？**
\`立即采集\` 用内置查询 + 你保存的关键词；\`AI 采集\` 先让模型现场策划一批关键词，再带着它们采。
两条路最终都跑同一个 \`src/run.js\`，数据处理完全一致。
