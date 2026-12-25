<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick, inject } from 'vue';
import { api } from '../api.js';
import { downloadText, todayStamp } from '../utils/briefFormat.js';
import AppIcon from './AppIcon.vue';

const toast = inject('toast', null);

const version = ref('2.4.0');
const healthOk = ref(true);
const tocActive = ref('ab-why');
const mcpCatalog = ref(null);
const mcpQuery = ref('');
const mcpOpenGroups = ref(['router']);
let observer = null;

const mcpFiltered = computed(function () {
  const c = mcpCatalog.value;
  if (!c) return null;
  const q = mcpQuery.value.trim().toLowerCase();
  if (!q) return c;
  const matchTool = function (t) { return t.name.toLowerCase().indexOf(q) !== -1 || (t.desc || '').toLowerCase().indexOf(q) !== -1; };
  const groups = c.groups.map(function (g) {
    return Object.assign({}, g, { tools: g.tools.filter(matchTool) });
  }).filter(function (g) { return g.tools.length || g.label.toLowerCase().indexOf(q) !== -1; });
  // 搜索时把命中的分支自动展开
  mcpOpenGroups.value = ['router'].concat(groups.map(function (g) { return g.id; }));
  return { router: c.router.filter(matchTool), groups: groups };
});

function mcpToggle(id) {
  const i = mcpOpenGroups.value.indexOf(id);
  if (i === -1) mcpOpenGroups.value.push(id);
  else mcpOpenGroups.value.splice(i, 1);
}

function mcpExpandAll() {
  mcpOpenGroups.value = ['router'].concat((mcpCatalog.value ? mcpCatalog.value.groups : []).map(function (g) { return g.id; }));
}

const tocItems = [
  { id: 'ab-why', label: '01 为什么做这件事', group: '开场五幕' },
  { id: 'ab-giants', label: '02 站在巨人的肩膀上' },
  { id: 'ab-value', label: '03 它能帮我们做什么' },
  { id: 'ab-grow', label: '04 一个想法如何生长' },
  { id: 'ab-mindset', label: '05 用 AI 解决实际问题' },
  { id: 'ab-guide', label: '上手与页面地图', group: '日常查阅' },
  { id: 'ab-mcp', label: 'MCP 能力清单' },
  { id: 'ab-data', label: '数据存放与备份' },
  { id: 'ab-faq', label: '常见问题排查' }
];

function scrollTo(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  tocActive.value = id;
}

async function downloadBackup() {
  try {
    const data = await api.exportBackup();
    downloadText('radar-hub-backup-' + todayStamp() + '.json', JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
    if (toast) toast('备份文件已下载（不含 API Key）', 'ok');
  } catch (e) {
    if (toast) toast('导出备份失败：' + e.message, 'err');
  }
}

onMounted(async function () {
  try {
    const r = await api.health();
    if (r && r.version) version.value = r.version;
    healthOk.value = !!(r && r.ok !== false);
  } catch (e) { healthOk.value = false; }
  try { mcpCatalog.value = await api.mcpCatalog(); } catch (e) { mcpCatalog.value = null; }
  await nextTick();
  if (!('IntersectionObserver' in window)) return;
  observer = new IntersectionObserver(function (entries) {
    for (const en of entries) {
      if (en.isIntersecting) tocActive.value = en.target.id;
    }
  }, { rootMargin: '-70px 0px -72% 0px', threshold: 0 });
  tocItems.forEach(function (t) {
    const el = document.getElementById(t.id);
    if (el) observer.observe(el);
  });
});

onUnmounted(function () {
  if (observer) { observer.disconnect(); observer = null; }
});
</script>

<template>
  <section class="about-page">
    <div class="ab-layout">
      <div class="ab-main">
        <!-- 开场特稿：一整张纸面，按演讲叙事展开 -->
        <article class="ab-sheet">
          <!-- 封面 / 开场 -->
          <header class="ab-cover">
            <div class="ab-meta">
              <span class="ab-brand">互联网雷达 · RADAR HUB</span>
              <span class="ab-ver">v{{ version }}</span>
              <span class="ab-tag-open">Apache-2.0 开源</span>
              <span class="ab-status" :class="{ off: !healthOk }">
                <i class="ab-dot"></i>{{ healthOk ? '本机运行中' : '服务未连接' }}
              </span>
            </div>
            <h1 class="ab-title">站在巨人的肩膀上，<br />把 AI 的能力接进日常。</h1>
            <p class="ab-lead">
              跟进时代的潮流，不是追着每一个新名词跑，而是用这个时代最趁手的工具，去解决手边最真实的问题。
              这是我们做「互联网雷达」的初衷，也是这个小项目想交给你的一种思路。
            </p>

          </header>

          <!-- 01 为什么做 -->
          <section id="ab-why" class="ab-chapter">
            <div class="ab-ch-head"><span class="ab-ch-no">01</span><span class="ab-ch-kicker">为什么做</span></div>
            <h2 class="ab-ch-title">信息从来不缺，缺的是把它变成手上的结果。</h2>
            <p class="ab-ch-p">
              我们每个人都有自己的信息渠道，也都不缺收藏夹。真正让人疲惫的，是每天在各种页面之间来回切换，
              以及看到了好内容之后，还得再花一遍功夫把它整理成别人能看懂、能接收的样子。
            </p>
            <div class="ab-cols3">
              <div class="ab-col">
                <h3>源太散，刷一圈一小时</h3>
                <p>公众号、政策与行业网站、GitHub、新闻客户端、工作群里转发的链接……没有一个地方能替你收齐。</p>
              </div>
              <div class="ab-col">
                <h3>存下来，不等于看过了</h3>
                <p>「稍后读」越攒越厚，真正回头点开的没几个；该跟进的竞品动向、政策变化转头就忘。</p>
              </div>
              <div class="ab-col">
                <h3>交付前还有一堆手工活</h3>
                <p>好不容易挑出一条有价值的，还要复制链接、摘重点、缩字数、调排版，才能发群里或放进材料。</p>
              </div>
            </div>
            <blockquote class="ab-quote">
              所以我们的思路很明确：不再造一个让你刷的信息流，而是做一个把信息收回来、筛出重点、直接整理成你能交出去的东西的工具。
            </blockquote>
          </section>

          <!-- 02 巨人的肩膀 -->
          <section id="ab-giants" class="ab-chapter">
            <div class="ab-ch-head"><span class="ab-ch-no">02</span><span class="ab-ch-kicker">时代机遇</span></div>
            <h2 class="ab-ch-title">站在巨人的肩膀上，和时代迎头并进。</h2>
            <p class="ab-ch-p">
              放在几年前，做一个能持续采集、自动总结、听懂人话还能联动工具的系统，需要不小的团队。
              今天这件事之所以能落到每个人手边，是因为我们脚下已经站好了两块巨人的肩膀。
            </p>
            <div class="ab-pillars">
              <div class="ab-pillar">
                <div class="ab-pillar-tag">肩膀之一 · 开放生态</div>
                <h3>开放的网络与开源世界</h3>
                <p>
                  RSS 订阅标准、GitHub 上的开源项目、Hacker News 和无数公开数据源，早已把全世界的知识摊开放在那里。
                  前人写好的采集器、解析库、转换工具，让我们不必从零发明轮子。
                </p>
              </div>
              <div class="ab-pillar">
                <div class="ab-pillar-tag">肩膀之二 · AI 工程能力</div>
                <h3>大模型与开放的工具协议</h3>
                <p>
                  大模型把「读懂一段话、提炼重点、按你的口径重新组织语言」的成本降了下来；
                  而 MCP 这样的开放协议，让 AI 助手不再只会聊天，而是能真正调用工具、读写数据。
                </p>
              </div>
            </div>
            <div class="ab-converge">
              <span>开放的信息源</span><i>+</i><span>大模型与 MCP</span><b>→</b><strong>一个懂你业务、跑在你自己电脑上的得力助手</strong>
            </div>
            <p class="ab-ch-p after-converge">
              对我们来说，「跟进潮流」不是追概念、赶热闹，而是把这些已经被世界验证过的成熟能力，稳稳地装到自己的车上，为我所用。
            </p>
          </section>

          <!-- 03 能帮我们做什么 -->
          <section id="ab-value" class="ab-chapter">
            <div class="ab-ch-head"><span class="ab-ch-no">03</span><span class="ab-ch-kicker">实际价值</span></div>
            <h2 class="ab-ch-title">它能帮我们做什么：把「看到」到「交付」的路缩短。</h2>
            <p class="ab-ch-p">
              理念说得再多，最后都要落到每天省下来的时间里。现在这版已经把办公室里最常走的一条路跑通了：
            </p>
            <div class="ab-flow">
              <div class="ab-flow-step">
                <div class="ab-flow-word">收</div>
                <h3>自动收回来</h3>
                <p>定时或一键采集 RSS、GitHub、HN 等公开源，按领域分门别类放好。</p>
              </div>
              <div class="ab-flow-step">
                <div class="ab-flow-word">筛</div>
                <h3>帮你筛重点</h3>
                <p>关注词命中高亮、只看命中；今日日报把上百条压成一页读完。</p>
              </div>
              <div class="ab-flow-step">
                <div class="ab-flow-word">交</div>
                <h3>直接交出去</h3>
                <p>今日日报支持一键复制群发版、简洁版，或直接导出 Word / Excel。</p>
              </div>
              <div class="ab-flow-step">
                <div class="ab-flow-word">办</div>
                <h3>顺手办小事</h3>
                <p>待办截止日提醒、排版清洗、金额大写、日期推算、名单去重整理。</p>
              </div>
            </div>
            <div class="ab-assure">
              <span>数据全部留在本机</span>
              <span>不配 API Key 零成本可用</span>
              <span>内置 50 个 MCP 能力可接 AI 客户端</span>
            </div>
          </section>

          <!-- 04 一个简单想法的生长 -->
          <section id="ab-grow" class="ab-chapter">
            <div class="ab-ch-head"><span class="ab-ch-no">04</span><span class="ab-ch-kicker">扩展与生长</span></div>
            <h2 class="ab-ch-title">这只是一个简单想法的实现，还能按你的需要慢慢长。</h2>
            <p class="ab-ch-p">
              说实话，这个项目最开始的想法很小，小到只有一句话：<b>「每天帮我把该看的东西收齐。」</b>
              先让这一件事跑顺，再长出办公工具、AI 联动——它没有停在今天的样子。
            </p>
            <div class="ab-cols3">
              <div class="ab-col">
                <h3>如果你是市场 / 销售</h3>
                <p>在「设置」里加几个竞品官网和行业公众号的 RSS，把品牌名、产品名设为关注词，每天打开就是一份竞品动态简报。</p>
              </div>
              <div class="ab-col">
                <h3>如果你是行政 / 财务 / 综合岗</h3>
                <p>把行业政策网站加进资讯源，用收藏和关注词沉淀通知依据，用金额大写、日期推算、排版清洗处理日常公文和单据。</p>
              </div>
              <div class="ab-col">
                <h3>如果你是开发 / 技术人员</h3>
                <p>代码开源、接口现成，可以加内部 Git 或工单数据源、写自己的导出格式，或者通过 MCP 让 AI 客户端直接调用它。</p>
              </div>
            </div>
            <p class="ab-ch-p">
              因为它数据就是本地几个看得懂的 JSON 文件，模块边界清楚，而且自带给 AI 用的工具接口——
              <b>有了新需求，你不用等别人排期，自己改一改，或者让 AI 帮你加一块就行。</b>
            </p>
          </section>

          <!-- 05 最重要的一件事（收尾深色块，像演讲最后一页） -->
          <section id="ab-mindset" class="ab-finale">
            <div class="ab-finale-kicker">05 · 最想分享的一件事</div>
            <h2 class="ab-finale-title">时刻去思考：<br />AI 的能力，能解决什么实际问题？</h2>
            <p class="ab-finale-p">
              工具会不断更新换代，今天的模型明年可能就不是最强，但有一件事不会过时——
              面对手头的活儿时，多问一句：<b>「这件事里哪一步最耗人？能不能交给 AI 替我走这一步？」</b>
            </p>
            <ul class="ab-finale-list">
              <li><span>不必追风口</span>先看清自己每天最耗时间的那 20%，问题往往就藏在那里。</li>
              <li><span>从小处起手</span>不用一上来做大系统，先解决一个真实的小痛点，做成一个能顺手用的小工具。</li>
              <li><span>用起来再长</span>在用的过程中发现下一个需求，改一点、长一点，好工具都是自己养出来的。</li>
            </ul>
            <div class="ab-finale-motto">站在巨人的肩膀上，迎头并进。</div>
            <div class="ab-finale-actions">
              <a href="#radar" class="ab-btn light">开始看产品：今日雷达</a>
              <a href="#digest" class="ab-btn ghost-light">看今日日报</a>
            </div>
          </section>
        </article>

        <!-- 日常查阅：使用手册（与开场演讲分开，备查用） -->
        <div id="ab-guide" class="ab-manual-divider">
          <span>日常查阅 · 使用说明与排障</span>
          <span class="ab-manual-sub">演示完功能后，日常用起来或遇到问题时看这里</span>
        </div>

        <section class="ab-card">
          <h2>三分钟上手</h2>
          <p class="ab-card-sub">按这四步走一遍，就能跑通「采集 → 筛选 → 发群 / 交报告」的完整流程。</p>
          <ol class="ab-steps">
            <li>
              <div class="ab-step-no">01</div>
              <div class="ab-step-body">
                <h3>定好你要盯的方向</h3>
                <p>内置了 AI、开源、科技等领域。想看自己行业的动态（比如行业政策、竞品公司），到「设置 → 我的领域」一句话添加；常看某几个网站，可以在「设置 → 资讯源」里加 RSS。</p>
                <a class="ab-inline-link" href="#settings">去配置领域和资讯源 →</a>
              </div>
            </li>
            <li>
              <div class="ab-step-no">02</div>
              <div class="ab-step-body">
                <h3>跑一次采集（每天 1–2 分钟即可）</h3>
                <p>点右上角的圆形箭头图标做「本地化采集」（只用内置查询和机翻，零成本），跑完会自动生成当天的「今日日报」。配了 API Key 也可以用「AI 智能采集」让模型写中文摘要。</p>
              </div>
            </li>
            <li>
              <div class="ab-step-no">03</div>
              <div class="ab-step-body">
                <h3>筛选重点与关注命中</h3>
                <p>设几个关注词（竞品名、政策关键词等），命中内容会自动提示并高亮；雷达支持只看未读、只看收藏和按领域筛选。</p>
              </div>
            </li>
            <li>
              <div class="ab-step-no">04</div>
              <div class="ab-step-body">
                <h3>一键整理成能发出去的成品</h3>
                <p>在「今日日报」顶部可直接复制群发版、简洁版，或导出 Word / Excel 文件。</p>
                <a class="ab-inline-link" href="#digest">去看今日日报 →</a>
              </div>
            </li>
          </ol>
        </section>

        <section id="ab-pages" class="ab-card">
          <h2>各页面是干什么的</h2>
          <div class="ab-table-wrap">
            <table class="ab-table">
              <thead>
                <tr><th style="width:120px">页面</th><th>主要用途</th><th style="width:200px">什么时候打开</th></tr>
              </thead>
              <tbody>
                <tr><td>我的工作台</td><td>待办与截止日期提醒、便签、办公小工具、常用网址、本地资料文件</td><td>每天开工先看一眼，或处理日常琐事时</td></tr>
                <tr><td>今日雷达</td><td>当期全部收录条目，支持关键词搜索、领域筛选、只看未读/收藏/关注、导出 CSV</td><td>想自己翻全量、挑条目时</td></tr>
                <tr><td>今日日报</td><td>按领域压缩成一页，每条附一句「为什么值得看」，支持一键发群与导出</td><td>只有 3 分钟时，或要直接转给领导/群里</td></tr>
                <tr><td>时间线</td><td>外部热点的实时滚动与事件演化脉络</td><td>想追某个热点是怎么发生的</td></tr>
                <tr><td>已安装 / 任务</td><td>管理通过「一键安装」下载到本地的 GitHub 工具；查看后台采集和安装日志</td><td>只有下载过开源工具或排查进度时</td></tr>
                <tr><td>设置</td><td>领域、资讯源、检索关键词、AI 模型接口（Key）与安装目录</td><td>首次配置，或想换关注方向时</td></tr>
              </tbody>
            </table>
          </div>
          <p class="ab-note">小提示：「已安装」只管理你在雷达里点过「一键安装」的 GitHub 项目。如果只看资讯不装工具，忽略它和「任务」页即可。</p>
        </section>

        <section id="ab-keys" class="ab-card">
          <h2>键盘快捷键（在「今日雷达」页面生效）</h2>
          <div class="ab-keys-grid">
            <div class="ab-key-row"><span>聚焦搜索框</span><kbd>/</kbd></div>
            <div class="ab-key-row"><span>在条目间上下移动</span><span><kbd>J</kbd> <kbd>K</kbd></span></div>
            <div class="ab-key-row"><span>打开选中条目的详情</span><span><kbd>Enter</kbd> <kbd>D</kbd></span></div>
            <div class="ab-key-row"><span>详情里切换上一条 / 下一条</span><span><kbd>←</kbd> <kbd>→</kbd></span></div>
            <div class="ab-key-row"><span>收藏当前详情条目</span><kbd>F</kbd></div>
            <div class="ab-key-row"><span>切换 精选 / 卡片 / 列表 视图</span><span><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd></span></div>
            <div class="ab-key-row"><span>打开命令面板（跳页、采集）</span><kbd>Ctrl K</kbd></div>
            <div class="ab-key-row"><span>关闭详情抽屉或弹窗</span><kbd>Esc</kbd></div>
          </div>
        </section>

        <section id="ab-mcp" class="ab-card ab-mcp-card">
          <h2>MCP 能力清单 <span class="ab-mcp-count" v-if="mcpCatalog">{{ mcpCatalog.total }} 个能力</span></h2>
          <p class="ab-card-sub">
            默认以「路由模式」只暴露 4 个入口，需要哪个能力按图索骥用 <code>radar_call</code> 调用即可，不占 AI 上下文。
            设 <code>RADAR_MCP_MODE=full</code> 可切换为全量平铺。
          </p>

          <div class="ab-mcp-bar">
            <input v-model="mcpQuery" class="ab-mcp-search" aria-label="搜索 MCP 能力" placeholder="搜索工具名或用途，如 shortcut / 备份 / 日报…" />
            <button class="ab-btn subtle" @click="mcpExpandAll">展开全部</button>
            <button class="ab-btn subtle" @click="mcpOpenGroups = ['router']">收起</button>
          </div>

          <div v-if="!mcpCatalog" class="ab-mcp-empty">能力清单加载中…</div>
          <div v-else-if="mcpFiltered && !mcpFiltered.router.length && !mcpFiltered.groups.length" class="ab-mcp-empty">没有匹配的能力</div>

          <!-- 搜索时自动展开命中的分支，避免结果藏在折叠节点里 -->
          <!-- 思维导图树：根节点 → 路由入口 + 7 个分组 → 具体工具 -->
          <div v-else class="ab-mindmap">
            <div class="ab-mm-root">
              <div class="ab-mm-root-icon"><AppIcon name="radar" :size="18" /></div>
              <div class="ab-mm-root-text">
                <strong>internet-radar</strong>
                <span>{{ mcpCatalog.mode === 'router' ? '路由模式 · 4 入口 / ' + mcpCatalog.total + ' 能力' : '全量模式 · ' + mcpCatalog.total + ' 能力' }}</span>
              </div>
            </div>

            <div class="ab-mm-trunk">
              <!-- 路由入口分支 -->
              <div class="ab-mm-branch" v-if="mcpFiltered.router.length">
                <button class="ab-mm-node" :class="{ on: mcpOpenGroups.includes('router') }" @click="mcpToggle('router')">
                  <span class="ab-mm-twist">{{ mcpOpenGroups.includes('router') ? '−' : '+' }}</span>
                  <span class="ab-mm-node-label">路由入口</span>
                  <span class="ab-mm-node-count">{{ mcpFiltered.router.length }}</span>
                </button>
                <div class="ab-mm-leaves" v-if="mcpOpenGroups.includes('router')">
                  <div class="ab-mm-leaf" v-for="t in mcpFiltered.router" :key="t.name">
                    <code>{{ t.name }}</code><span>{{ t.desc }}</span>
                  </div>
                </div>
              </div>

              <!-- 各能力分组 -->
              <div class="ab-mm-branch" v-for="g in mcpFiltered.groups" :key="g.id">
                <button class="ab-mm-node" :class="{ on: mcpOpenGroups.includes(g.id) }" @click="mcpToggle(g.id)">
                  <span class="ab-mm-twist">{{ mcpOpenGroups.includes(g.id) ? '−' : '+' }}</span>
                  <AppIcon :name="g.icon || 'radar'" :size="14" />
                  <span class="ab-mm-node-label">{{ g.label }}</span>
                  <span class="ab-mm-node-count">{{ g.tools.length }}</span>
                </button>
                <div class="ab-mm-leaves" v-if="mcpOpenGroups.includes(g.id)">
                  <div class="ab-mm-leaf" v-for="t in g.tools" :key="t.name">
                    <code>{{ t.name }}</code><span>{{ t.desc }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="ab-data" class="ab-card">
          <h2>数据存放与备份</h2>
          <p class="ab-card-sub">没有云端账号体系，所有数据就是项目文件夹里的几个 JSON 文件，看得见也搬得走：</p>
          <dl class="ab-kv">
            <dt>收藏、已读、关注词</dt><dd><code>data/user.json</code></dd>
            <dt>待办、便签、常用网址、上下班设置</dt><dd><code>data/workbench.json</code></dd>
            <dt>每天采集下来的历史期数</dt><dd><code>data/history/</code></dd>
            <dt>AI 接口密钥（API Key）</dt><dd>本地配置目录，仅发送给你配置的模型服务商；导出的备份文件里<b>不含</b> API Key</dd>
          </dl>
          <div class="ab-data-actions">
            <button class="ab-btn primary" @click="downloadBackup"><AppIcon name="export" :size="14" /> 立即下载完整备份</button>
            <a href="#workbench" class="ab-btn">去工作台恢复备份</a>
          </div>
          <p class="ab-note">换电脑时，除了用上面的备份恢复，也可以直接复制整个项目的 <code>data/</code> 和 <code>config/</code> 两个文件夹到新电脑，所有历史记录和配置原样保留。</p>
        </section>

        <section id="ab-faq" class="ab-card">
          <h2>常见问题排查</h2>
          <div class="ab-faq">
            <details open>
              <summary>日报提示「AI 摘要不可用（HTTP 402）」，是坏了吗？</summary>
              <p>不是坏了。这是你配置的 AI 接口账户额度不足或欠费返回的状态码，系统已经自动改用<b>本地规则</b>生成日报，页面上的内容完整可读。你可以忽略它直接用；想恢复 AI 摘要，去「设置 → AI 能力」检查账户余额或换一个有额度的 Key。</p>
            </details>
            <details>
              <summary>完全不想花钱配 API Key，能用哪些功能？</summary>
              <p>除了「AI 智能采集」和 AI 重写的摘要之外，其余功能都能用：本地化采集、规则日报、雷达筛选、关注词、收藏、办公小工具全部免费。如果你已经在用 WorkBuddy、Cursor 等带模型的 AI 客户端，还可以通过 MCP 借用客户端自己的模型来跑采集和总结（工作台 → AI 与自动化 里有一键配置和口令）。</p>
            </details>
            <details>
              <summary>怎么让它每天自动采集，不用我手动点？</summary>
              <p>到「工作台 → AI 与自动化」里复制「一句话开启每日自动巡检」口令发给你的 AI 客户端，它会用系统定时任务每天帮你跑一遍；点同页的「立即巡检」可以马上跑一次试试。</p>
            </details>
            <details>
              <summary>采集时提示某些源失败、速度比较慢？</summary>
              <p>海外站点（如 GitHub、Hacker News）对网络环境比较敏感，个别源超时时会被自动跳过，不影响其他源的结果。如果失败比例高，可以用项目自带的「互联网雷达.bat」启动（会自动探测本机 7890 / 7897 等常见代理端口），或到「设置 → 资讯源」检查源的可用状态。</p>
            </details>
            <details>
              <summary>为什么有些条目标题是英文、有些摘要比较短？</summary>
              <p>不开 AI 时，中文翻译和摘要来自内置机器翻译规则与源站简介，专业术语偶尔会翻得生硬。看重摘要质量的话，可以配一个有额度的模型 Key，日报会写得更像人话。</p>
            </details>
            <details>
              <summary>数据会上传吗？别人能看到我的收藏和待办吗？</summary>
              <p>不会。服务只监听本机回环地址 <code>127.0.0.1</code>，外部电脑访问不到。收藏、素材和待办只读写本机硬盘；只有当你主动点「采集」时，程序才会去请求公开的资讯网站。</p>
            </details>
          </div>
        </section>
      </div>

      <aside class="ab-toc" aria-label="本页目录">
        <template v-for="(t, idx) in tocItems" :key="t.id">
          <div v-if="t.group" class="ab-toc-title" :class="{ 'is-second': idx > 0 }">{{ t.group }}</div>
          <button
            class="ab-toc-item"
            :class="{ on: tocActive === t.id }"
            @click="scrollTo(t.id)"
          >{{ t.label }}</button>
        </template>
      </aside>
    </div>
  </section>
</template>

<style scoped>
/* MCP 能力思维导图树：单一主色 + 细连线，保持纸面阅读感 */
.ab-mcp-count { font-size: 11px; font-weight: 500; color: var(--accent-ink); background: var(--accent-soft); padding: 2px 9px; border-radius: var(--radius-pill); margin-left: 8px; vertical-align: middle; }
.ab-mcp-bar { display: flex; align-items: center; gap: 8px; margin: 14px 0 18px; flex-wrap: wrap; }
.ab-mcp-search { flex: 1 1 260px; }
.ab-mcp-empty { padding: 26px 0; text-align: center; font-size: 13px; color: var(--ink-4); }
.ab-mindmap { display: flex; flex-direction: column; align-items: flex-start; gap: 0; padding-left: 4px; }
.ab-mm-root {
  display: inline-flex; align-items: center; gap: 11px;
  padding: 10px 16px 10px 12px;
  background: var(--accent-soft); border: 1px solid rgba(var(--accent-rgb),.2);
  border-radius: var(--radius); box-shadow: inset 0 1px 0 rgba(255,255,255,.8);
}
.ab-mm-root-icon { width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; border-radius: 9px; color: #fff; background: var(--accent); }
.ab-mm-root-text { display: flex; flex-direction: column; gap: 1px; }
.ab-mm-root-text strong { font-size: 14px; font-weight: 600; color: var(--accent-ink); font-family: var(--font-mono); }
.ab-mm-root-text span { font-size: 11.5px; color: var(--ink-3); }
.ab-mm-trunk {
  margin-left: 26px; padding-left: 22px; padding-top: 12px;
  border-left: 1.5px solid rgba(var(--accent-rgb),.28);
  display: flex; flex-direction: column; gap: 10px; width: calc(100% - 26px);
}
.ab-mm-branch { position: relative; }
.ab-mm-branch::before {
  content: ''; position: absolute; left: -22px; top: 17px; width: 22px;
  border-top: 1.5px solid rgba(var(--accent-rgb),.28);
}
.ab-mm-node {
  display: inline-flex; align-items: center; gap: 8px;
  padding: 6px 12px; border-radius: var(--radius-pill);
  background: var(--surface-2); border: 1px solid var(--line);
  color: var(--ink-2); font-size: 12.5px; font-weight: 500;
  box-shadow: none; transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}
.ab-mm-node:hover, .ab-mm-node.on { background: var(--accent-soft); border-color: rgba(var(--accent-rgb),.28); color: var(--accent-ink); }
.ab-mm-twist { width: 12px; text-align: center; font-family: var(--font-mono); color: var(--ink-4); font-size: 12px; }
.ab-mm-node-label { letter-spacing: -.01em; }
.ab-mm-node-count { font-size: 10.5px; font-variant-numeric: tabular-nums; color: var(--ink-4); background: var(--bg-sunk); padding: 0 7px; border-radius: var(--radius-pill); }
.ab-mm-leaves {
  margin-left: 14px; margin-top: 8px; padding-left: 16px; padding-top: 2px;
  border-left: 1px dashed rgba(var(--accent-rgb),.22);
  display: flex; flex-direction: column; gap: 2px;
}
.ab-mm-leaf {
  display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap;
  padding: 5px 9px; border-radius: 8px; font-size: 12px;
}
.ab-mm-leaf:hover { background: var(--bg-sunk); }
.ab-mm-leaf code {
  font-family: var(--font-mono); font-size: 11.5px; font-weight: 500;
  color: var(--accent-ink); white-space: nowrap;
}
.ab-mm-leaf span { color: var(--ink-3); line-height: 1.55; }

.about-page { max-width: 1160px; margin: 0 auto; padding: 4px 0 48px; }

.ab-layout { display: grid; grid-template-columns: minmax(0, 1fr) 184px; gap: 24px; align-items: start; }
.ab-main { display: flex; flex-direction: column; gap: 16px; min-width: 0; }

/* ---------- 开场特稿：一整张纸面 ---------- */
.ab-sheet {
  background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
  padding: 40px 48px 0; overflow: hidden;
}

.ab-cover { padding-bottom: 36px; border-bottom: 1px solid var(--line); }
.ab-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 22px; }
.ab-brand { font-size: 12.5px; font-weight: 700; color: var(--ink-2); letter-spacing: .06em; }
.ab-ver {
  font-size: 12px; font-weight: 600; color: var(--ink-3);
  background: var(--bg-sunk); border: 1px solid var(--line); border-radius: 4px; padding: 1px 7px;
  font-variant-numeric: tabular-nums;
}
.ab-tag-open { font-size: 12px; color: var(--ink-4); }
.ab-status { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--ok); }
.ab-status.off { color: var(--err); }
.ab-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; display: inline-block; }

.ab-title {
  margin: 0 0 16px; font-size: 36px; font-weight: 750; line-height: 1.28;
  letter-spacing: -.03em; color: var(--ink);
}
.ab-lead { margin: 0; max-width: 64ch; font-size: 15.5px; line-height: 1.85; color: var(--ink-2); }

/* 章节通用 */
.ab-chapter { padding: 36px 0; border-bottom: 1px solid var(--line); scroll-margin-top: 20px; }
.ab-ch-head { display: flex; align-items: baseline; gap: 10px; margin-bottom: 12px; }
.ab-ch-no { font-size: 15px; font-weight: 750; color: var(--accent); font-variant-numeric: tabular-nums; letter-spacing: .02em; }
.ab-ch-kicker { font-size: 12.5px; font-weight: 600; color: var(--ink-4); letter-spacing: .08em; }
.ab-ch-title { margin: 0 0 14px; font-size: 23px; font-weight: 750; line-height: 1.4; letter-spacing: -.02em; color: var(--ink); }
.ab-ch-p { margin: 0 0 20px; font-size: 14.5px; line-height: 1.9; color: var(--ink-2); max-width: 76ch; }
.ab-ch-p b { color: var(--ink); font-weight: 650; }
.ab-ch-p.after-converge { margin: 16px 0 0; }

/* 三分栏：发丝竖线分隔，不做小卡片 */
.ab-cols3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); margin-bottom: 22px; }
.ab-col { padding: 0 20px; border-left: 1px solid var(--line); min-width: 0; }
.ab-col:first-child { padding-left: 0; border-left: 0; }
.ab-col:last-child { padding-right: 0; }
.ab-col h3 { margin: 0 0 8px; font-size: 15px; font-weight: 700; color: var(--ink); line-height: 1.5; }
.ab-col p { margin: 0; font-size: 13.5px; line-height: 1.8; color: var(--ink-3); }

.ab-quote {
  margin: 0; padding: 4px 0 4px 20px; border-left: 3px solid var(--ink);
  font-size: 17px; font-weight: 650; line-height: 1.75; color: var(--ink); letter-spacing: -.01em;
}

/* 两块巨人肩膀 */
.ab-pillars { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.ab-pillar { padding: 20px 22px; background: var(--surface-2); min-width: 0; }
.ab-pillar:first-child { border-right: 1px solid var(--line); }
.ab-pillar-tag { font-size: 12px; font-weight: 600; color: var(--ink-4); margin-bottom: 8px; }
.ab-pillar h3 { margin: 0 0 8px; font-size: 17px; font-weight: 700; color: var(--ink); }
.ab-pillar p { margin: 0; font-size: 13.5px; line-height: 1.8; color: var(--ink-2); }

.ab-converge {
  margin-top: 14px; padding: 12px 16px; border: 1px solid var(--line); border-radius: 8px; background: #FFFFFF;
  display: flex; align-items: center; flex-wrap: wrap; gap: 10px; font-size: 13.5px; color: var(--ink-2);
}
.ab-converge i { font-style: normal; color: var(--ink-4); font-weight: 600; }
.ab-converge b { margin-left: 6px; color: var(--ink-4); font-weight: 500; }
.ab-converge strong { color: var(--ink); font-weight: 700; }

/* 收筛交办四步 */
.ab-flow { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
.ab-flow-step { padding: 20px 16px 20px 0; border-right: 1px solid var(--line); min-width: 0; }
.ab-flow-step + .ab-flow-step { padding-left: 16px; }
.ab-flow-step:last-child { border-right: 0; padding-right: 0; }
.ab-flow-word {
  width: 38px; height: 38px; border-radius: 8px; background: var(--ink); color: #FFFFFF;
  font-size: 18px; font-weight: 700; display: flex; align-items: center; justify-content: center; margin-bottom: 12px;
}
.ab-flow-step h3 { margin: 0 0 6px; font-size: 15px; font-weight: 700; color: var(--ink); }
.ab-flow-step p { margin: 0; font-size: 13px; line-height: 1.75; color: var(--ink-3); }

.ab-assure { display: flex; flex-wrap: wrap; gap: 8px 24px; margin-top: 16px; font-size: 12.5px; color: var(--ink-3); }
.ab-assure span { display: inline-flex; align-items: center; gap: 6px; }
.ab-assure span::before { content: '✓'; color: var(--ok); font-weight: 700; }

/* 收尾深色金句块：投屏最后一页效果 */
.ab-finale {
  margin: 0 -48px; padding: 42px 48px 40px; background: #22221F; color: #F5F3EE; scroll-margin-top: 20px;
}
.ab-finale-kicker { font-size: 12.5px; font-weight: 600; letter-spacing: .1em; color: #B8B5AC; margin-bottom: 16px; }
.ab-finale-title { margin: 0 0 16px; font-size: 28px; font-weight: 750; line-height: 1.38; letter-spacing: -.02em; color: #FFFFFF; }
.ab-finale-p { margin: 0 0 24px; max-width: 68ch; font-size: 15px; line-height: 1.9; color: #D2CFC7; }
.ab-finale-p b { color: #FFFFFF; font-weight: 650; }
.ab-finale-list { list-style: none; margin: 0 0 28px; padding: 0; border-top: 1px solid rgba(255,255,255,.14); }
.ab-finale-list li { display: flex; gap: 18px; padding: 12px 0; border-bottom: 1px solid rgba(255,255,255,.14); font-size: 14px; line-height: 1.75; color: #D2CFC7; }
.ab-finale-list li span { flex: 0 0 86px; font-weight: 700; color: #FFFFFF; }
.ab-finale-motto {
  font-size: 24px; font-weight: 800; color: #FFFFFF; letter-spacing: .06em;
  padding-left: 14px; border-left: 4px solid var(--accent, #D9482B);
}
.ab-finale-actions { display: flex; flex-wrap: wrap; gap: 9px; margin-top: 26px; }
.ab-btn.light { background: #FFFFFF; border-color: #FFFFFF; color: #1F1F1C; }
.ab-btn.light:hover { background: #ECEAE3; border-color: #ECEAE3; color: #1F1F1C; }
.ab-btn.ghost-light { background: transparent; border-color: rgba(255,255,255,.3); color: #F5F3EE; }
.ab-btn.ghost-light:hover { background: rgba(255,255,255,.1); border-color: rgba(255,255,255,.5); color: #FFFFFF; }

/* ---------- 按钮 ---------- */
.ab-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 34px; padding: 0 13px; border-radius: 7px;
  border: 1px solid var(--line-strong); background: #FFFFFF; color: var(--ink);
  font-size: 12.5px; font-weight: 600; text-decoration: none; cursor: pointer; box-shadow: none !important;
  transition: background .15s, border-color .15s; white-space: nowrap;
}
.ab-btn:hover:not(:disabled) { background: var(--bg-sunk); border-color: var(--ink-4); color: var(--ink); transform: none; }
.ab-btn.subtle { background: transparent; border-color: transparent; color: var(--ink-3); }
.ab-btn.subtle:hover { background: var(--bg-sunk); color: var(--ink); }
.ab-btn.primary { background: var(--ink); border-color: var(--ink); color: #FFFFFF; }
.ab-btn.primary:hover:not(:disabled) { background: #33332E; border-color: #33332E; color: #FFFFFF; }

/* ---------- 下半部分日常手册 ---------- */
.ab-manual-divider {
  margin: 26px 0 4px; padding-top: 22px; border-top: 2px solid var(--ink);
  display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 8px;
  font-size: 16px; font-weight: 750; color: var(--ink); scroll-margin-top: 20px;
}
.ab-manual-sub { font-size: 12.5px; font-weight: 400; color: var(--ink-4); }

.ab-card { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 22px 26px; scroll-margin-top: 18px; }
.ab-card h2 { margin: 0; font-size: 17.5px; font-weight: 700; letter-spacing: -.015em; color: var(--ink); }
.ab-card-sub { margin: 7px 0 16px; font-size: 13.5px; color: var(--ink-4); line-height: 1.7; }

.ab-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.ab-steps > li { display: flex; gap: 16px; padding: 15px 0; border-bottom: 1px solid var(--line-soft); }
.ab-steps > li:first-child { padding-top: 4px; }
.ab-steps > li:last-child { border-bottom: 0; padding-bottom: 2px; }
.ab-step-no { flex-shrink: 0; width: 28px; font-size: 15px; font-weight: 700; color: var(--accent); font-variant-numeric: tabular-nums; line-height: 1.5; }
.ab-step-body { flex: 1; min-width: 0; }
.ab-step-body h3 { margin: 0 0 6px; font-size: 15px; font-weight: 650; color: var(--ink); }
.ab-step-body p { margin: 0; font-size: 14px; color: var(--ink-2); line-height: 1.8; }
.ab-inline-link { display: inline-block; margin-top: 8px; font-size: 13px; font-weight: 600; color: var(--accent-ink); text-decoration: none; border-bottom: 1px solid transparent; }
.ab-inline-link:hover { border-bottom-color: currentColor; }
.ab-inline-link.as-btn { border: 0; background: transparent; padding: 0; cursor: pointer; box-shadow: none; }
.ab-inline-link.as-btn:hover { background: transparent; }

.ab-table-wrap { overflow-x: auto; margin-top: 14px; }
.ab-table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
.ab-table th { text-align: left; font-weight: 600; color: var(--ink-3); font-size: 12.5px; padding: 9px 10px; background: var(--surface-2); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
.ab-table td { padding: 11px 10px; border-bottom: 1px solid var(--line-soft); color: var(--ink-2); line-height: 1.7; vertical-align: top; }
.ab-table td:first-child { font-weight: 600; color: var(--ink); white-space: nowrap; }

.ab-note { margin: 14px 0 0; padding: 10px 12px; background: var(--surface-2); border-left: 2px solid var(--line-strong); font-size: 12.5px; color: var(--ink-3); line-height: 1.75; border-radius: 0 6px 6px 0; }

.ab-keys-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 28px; margin-top: 12px; }
.ab-key-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-bottom: 1px solid var(--line-soft); font-size: 13.5px; color: var(--ink-2); }
.ab-key-row kbd { font-family: var(--font-mono); font-size: 12px; color: var(--ink-2); background: var(--bg-sunk); border: 1px solid var(--line-strong); border-bottom-width: 2px; border-radius: 5px; padding: 2px 7px; line-height: 1.4; }

.ab-kv { display: grid; grid-template-columns: 210px minmax(0, 1fr); gap: 10px 16px; margin: 0; font-size: 13.5px; }
.ab-kv dt { color: var(--ink-3); }
.ab-kv dd { margin: 0; color: var(--ink); line-height: 1.65; }
.ab-kv code, .ab-note code { font-family: var(--font-mono); font-size: 12.5px; background: var(--bg-sunk); padding: 1px 5px; border-radius: 4px; color: var(--ink); }
.ab-data-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }

.ab-faq details { border-bottom: 1px solid var(--line-soft); }
.ab-faq details:last-child { border-bottom: 0; }
.ab-faq summary { list-style: none; cursor: pointer; padding: 14px 28px 14px 0; position: relative; font-size: 14.5px; font-weight: 600; color: var(--ink); line-height: 1.5; }
.ab-faq summary::-webkit-details-marker { display: none; }
.ab-faq summary::after { content: '+'; position: absolute; right: 4px; top: 14px; font-size: 17px; font-weight: 400; color: var(--ink-4); }
.ab-faq details[open] summary::after { content: '−'; color: var(--ink); }
.ab-faq summary:hover { color: var(--accent-ink); }
.ab-faq details p { margin: 0 0 14px; padding-right: 20px; font-size: 14px; line-height: 1.85; color: var(--ink-2); }

/* 右侧目录 */
.ab-toc { position: sticky; top: 18px; }
.ab-toc-title { font-size: 12px; font-weight: 600; color: var(--ink-4); padding: 2px 0 7px 13px; border-left: 1px solid var(--line); margin-left: 0; letter-spacing: .04em; }
.ab-toc-title.is-second { margin-top: 16px; }
.ab-toc-item {
  display: block; width: 100%; text-align: left; border: 0; border-left: 2px solid var(--line);
  background: transparent; box-shadow: none !important; padding: 7px 8px 7px 12px; margin-left: 0;
  font-size: 12.5px; color: var(--ink-3); line-height: 1.45; cursor: pointer; border-radius: 0;
}
.ab-toc-item:hover { color: var(--ink); background: transparent !important; transform: none; }
.ab-toc-item.on { color: var(--ink); font-weight: 650; border-left-color: var(--accent); background: transparent !important; }

@media (max-width: 1020px) {
  .ab-layout { grid-template-columns: 1fr; }
  .ab-toc { display: none; }
}
@media (max-width: 760px) {
  .ab-sheet { padding: 26px 22px 0; }
  .ab-title { font-size: 27px; }
  .ab-ch-title { font-size: 20px; }
  .ab-cols3 { grid-template-columns: 1fr; gap: 16px; }
  .ab-col, .ab-col:first-child { padding: 0 0 14px; border-left: 0; border-bottom: 1px solid var(--line-soft); }
  .ab-pillars { grid-template-columns: 1fr; }
  .ab-pillar:first-child { border-right: 0; border-bottom: 1px solid var(--line); }
  .ab-flow { grid-template-columns: 1fr 1fr; }
  .ab-flow-step { border-bottom: 1px solid var(--line); }
  .ab-finale { margin: 0 -22px; padding: 30px 22px; }
  .ab-finale-title { font-size: 23px; }
  .ab-finale-motto { font-size: 20px; }
  .ab-card { padding: 18px; }
  .ab-keys-grid { grid-template-columns: 1fr; }
  .ab-kv { grid-template-columns: 1fr; gap: 4px; }
}
</style>

