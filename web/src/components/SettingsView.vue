<script setup>
import { ref, onMounted, inject, provide } from 'vue';
import { api } from '../api.js';
import DomainManager from './DomainManager.vue';
import KeywordManager from './KeywordManager.vue';
import FeedManager from './FeedManager.vue';

const toast = inject('toast');
const form = ref({
  installRoot: '',
  mediaRoot: '',
  allowedRootsText: '',
  autoInstallDeps: false,
  githubToken: '',
  downloadTimeoutMs: 300000
});
const loading = ref(false);
const saving = ref(false);
const lockRoot = ref(false);

// 领域与关键词两个子面板：保存/刷新后互相通知一下，避免两边数据不一致
const domainMgr = ref(null);
const keywordMgr = ref(null);
const feedMgr = ref(null);

/* ---------- 领域卡片 → 资讯源面板的联动（Round 4） ---------- */
// 领域卡片上的「N 个资讯源」点进来时，把资讯源面板过滤到该领域并滚过去，
// 让用户一眼看到「这个领域到底订了哪些源」，而不是自己在一长串里找。
const feedFilter = ref(null);
function focusFeeds(target) {
  const t = target || {};
  feedFilter.value = t.domain ? { id: t.domain, name: t.name || '' } : null;
  // 等一帧让 FeedManager 收到新的 filterDomain 再滚动，否则滚到的是旧高度
  requestAnimationFrame(function () {
    const el = feedMgr.value && feedMgr.value.$el;
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}
provide('focusFeeds', focusFeeds);

// ===== AI 能力（可选）=====
const ai = ref({
  enabled: false, provider: 'deepseek', model: '', baseUrl: '',
  apiKey: '', features: { keywords: true, summarize: true },
  summarizeBudget: 40, maxKeywordQueries: 6,
  hasKey: false, keyFromEnv: false, reason: ''
});

const aiSaving = ref(false);
const aiTesting = ref(false);
const aiTestResult = ref('');
const aiKeywords = ref([]);
const aiSuggesting = ref(false);

const PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', model: 'deepseek-chat' },
  { id: 'openai', name: 'OpenAI', model: 'gpt-4o-mini' },
  { id: 'moonshot', name: 'Moonshot', model: 'moonshot-v1-8k' },
  { id: 'dashscope', name: '通义千问', model: 'qwen-plus' },
  { id: 'zhipu', name: '智谱 GLM', model: 'glm-4-flash' },
  { id: 'ollama', name: '本地 Ollama', model: 'qwen2.5:7b' },
  { id: 'anthropic', name: 'Anthropic', model: 'claude-3-5-haiku-20241022' }
];

async function loadAi() {
  try {
    const r = await api.getAi();
    ai.value = Object.assign({}, ai.value, r, {
      features: Object.assign({ keywords: true, summarize: true }, r.features || {}),
      apiKey: ''
    });
  } catch (e) { /* 忽略 */ }
}

async function saveAi() {
  aiSaving.value = true;
  try {
    const body = {
      enabled: ai.value.enabled,
      provider: ai.value.provider,
      model: ai.value.model,
      baseUrl: ai.value.baseUrl,
      features: ai.value.features,
      summarizeBudget: Number(ai.value.summarizeBudget) || 40,
      maxKeywordQueries: Number(ai.value.maxKeywordQueries) || 6
    };
    // 只有真正填了才提交，避免把界面上的空串覆盖掉已保存的 Key
    if (ai.value.apiKey && ai.value.apiKey.trim()) body.apiKey = ai.value.apiKey.trim();
    const r = await api.saveAi(body);
    ai.value = Object.assign({}, ai.value, r, { apiKey: '' });
    toast('AI 配置已保存', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { aiSaving.value = false; }
}

async function testAiConn() {
  aiTesting.value = true;
  aiTestResult.value = '';
  try {
    const r = await api.testAi();
    aiTestResult.value = '连通正常 · ' + r.ms + 'ms · 返回「' + r.reply + '」';
  } catch (e) { aiTestResult.value = '失败：' + e.message; }
  finally { aiTesting.value = false; }
}

async function previewKeywords() {
  aiSuggesting.value = true;
  aiKeywords.value = [];
  try {
    const r = await api.suggestKeywords();
    aiKeywords.value = r.queries || [];
    if (!aiKeywords.value.length) toast('模型没有给出可用关键词', 'err');
  } catch (e) { toast(e.message, 'err'); }
  finally { aiSuggesting.value = false; }
}

function onProviderChange() {
  const p = PROVIDERS.find(function (x) { return x.id === ai.value.provider; });
  if (p) { ai.value.model = p.model; ai.value.baseUrl = ''; }
}

const info = ref(null);

async function load() {
  loading.value = true;
  try {
    const c = await api.getConfig();
    form.value.installRoot = c.installRoot || '';
    form.value.mediaRoot = c.mediaRoot || '';
    form.value.allowedRootsText = (c.allowedRoots || []).join('\n');
    form.value.autoInstallDeps = !!c.autoInstallDeps;
    form.value.githubToken = c.githubToken || '';
    form.value.downloadTimeoutMs = c.downloadTimeoutMs || 300000;
    const roots = c.allowedRoots || [];
    lockRoot.value = roots.length === 1 && roots[0] && c.installRoot &&
      roots[0].toLowerCase().replace(/[\\/]+$/, '') === c.installRoot.toLowerCase().replace(/[\\/]+$/, '');
    info.value = await api.health();
  } catch (e) { toast(e.message, 'err'); }
  finally { loading.value = false; }
}

async function save() {
  saving.value = true;
  try {
    const root = form.value.installRoot.trim();
    const roots = lockRoot.value
      ? [root]
      : form.value.allowedRootsText.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    await api.saveConfig({
      installRoot: form.value.installRoot.trim(),
      mediaRoot: form.value.mediaRoot.trim(),
      allowedRoots: roots,
      autoInstallDeps: form.value.autoInstallDeps,
      githubToken: form.value.githubToken.trim(),
      downloadTimeoutMs: Number(form.value.downloadTimeoutMs) || 300000
    });
    toast('配置已保存', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { saving.value = false; }
}

onMounted(function () { load(); loadAi(); });
</script>

<template>
  <section>
    <div class="panel">
      <h2>安装配置</h2>

      <div class="field">
        <label>安装根目录</label>
        <input v-model="form.installRoot" aria-label="安装根目录" placeholder="D:\Programs\RadarApps" />
        <div class="hint">每个工具会安装到这个目录下以仓库名命名的子目录里。</div>
      </div>

      <div class="field">
        <label>媒体库目录</label>
        <input v-model="form.mediaRoot" aria-label="媒体库目录" placeholder="D:\Media" />
        <div class="hint">「媒体资源」页下载的影视/音乐存到这里。留空则用 ~/RadarMedia。</div>
      </div>

      <div class="field">
        <div class="row">
          <label class="switch">
            <input type="checkbox" v-model="lockRoot" />
            <span></span>
          </label>
          <span class="hint" style="margin:0">
            {{ lockRoot ? '可写范围 = 安装目录（推荐，所有工具集中在一个文件夹）' : '单独指定可写范围（高级）' }}
          </span>
        </div>
      </div>

      <div class="field" v-if="!lockRoot">
        <label>允许写入的根目录（每行一个）</label>
        <textarea v-model="form.allowedRootsText" rows="3" aria-label="允许写入的根目录，每行一个" placeholder="D:\Programs"></textarea>
        <div class="hint">安全边界：安装目录必须落在这里面，否则拒绝写入。</div>
      </div>

      <div class="field">
        <label>安装后自动装依赖</label>
        <div class="row">
          <label class="switch">
            <input type="checkbox" v-model="form.autoInstallDeps" />
            <span></span>
          </label>
          <span class="hint" style="margin:0">
            {{ form.autoInstallDeps ? '会执行 pnpm install / pip install' : '只下载文件，不执行任何依赖安装' }}
          </span>
        </div>
      </div>

      <div class="field">
        <label>GitHub Token（可选）</label>
        <input v-model="form.githubToken" type="password" aria-label="GitHub Token" placeholder="ghp_..." />
        <div class="hint">填入后 GitHub API 限流额度更高，安装更快。</div>
      </div>

      <div class="field">
        <label>下载超时（毫秒）</label>
        <input v-model.number="form.downloadTimeoutMs" type="number" min="30000" step="10000" />
      </div>

      <button class="primary" :disabled="saving" @click="save">
        {{ saving ? '保存中…' : '保存配置' }}
      </button>
    </div>

    <!-- 我的领域：Round 2 新增，零 Key 也能完整走完「建领域 → 试采 → 启用」 -->
    <DomainManager ref="domainMgr" />

    <!-- 资讯源：Round 3 新增。用户领域不能只有 GitHub 一条腿，
         行业资讯靠这里加（粘网址 → 自动发现 → 确认），零 Key 可用。
         Round 4：领域卡片上的「N 个资讯源」点进来会带上 filterDomain，直接过滤到该领域。 -->
    <FeedManager ref="feedMgr" :filter-domain="feedFilter" />

    <!-- 关键词管理：Round 2 升级，按领域分组 + 效果归因 + dead 告警 -->
    <KeywordManager ref="keywordMgr" />

    <div class="panel">
      <h2>AI 能力（可选）</h2>
      <div class="hint" style="margin-bottom:12px">
        不配也能用：雷达的采集、检索、安装全是本地规则，<b>不依赖 AI</b>。<br />
        配了之后，「AI 智能采集」按钮会用你的 Key 策划关键词、重写中文摘要；<br />
        「本地化采集」按钮则完全不用 AI，只跑内置查询 + 机翻。
      </div>

      <div class="field">
        <div class="row">
          <label class="switch">
            <input type="checkbox" v-model="ai.enabled" />
            <span></span>
          </label>
          <span class="hint" style="margin:0">
            {{ ai.enabled ? '已启用' : '未启用（关闭时完全走本地规则）' }}
          </span>
        </div>
      </div>

      <div class="field">
        <label>服务商</label>
        <select v-model="ai.provider" @change="onProviderChange">
          <option v-for="p in PROVIDERS" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <div class="hint">选本地 Ollama 时不需要 Key，只要 ollama 服务在跑。</div>
      </div>

      <div class="field">
        <label>API Key</label>
        <input v-model="ai.apiKey" type="password" aria-label="AI API Key"
          :placeholder="ai.hasKey ? '已保存（留空则不修改）' : 'sk-...'" />
        <div class="hint" v-if="ai.keyFromEnv">当前 Key 来自环境变量，界面里改不动它。</div>
        <div class="hint" v-else>只存在本机 config/ai.json，不会上传到任何地方。</div>
      </div>

      <div class="field">
        <label>模型</label>
        <input v-model="ai.model" aria-label="AI 模型名" placeholder="deepseek-chat" />
      </div>

      <div class="field">
        <label>接入地址（留空用默认）</label>
        <input v-model="ai.baseUrl" aria-label="AI 接入地址" placeholder="https://api.deepseek.com/v1" />
        <div class="hint">填到 /v1 这一层即可，程序自己拼 /chat/completions。</div>
      </div>

      <div class="field">
        <label>用在哪</label>
        <div class="row">
          <label class="switch">
            <input type="checkbox" v-model="ai.features.keywords" />
            <span></span>
          </label>
          <span class="hint" style="margin:0">采集前策划搜索关键词</span>
        </div>
        <div class="row">
          <label class="switch">
            <input type="checkbox" v-model="ai.features.summarize" />
            <span></span>
          </label>
          <span class="hint" style="margin:0">重写中文速览（每次最多 {{ ai.summarizeBudget }} 条）</span>
        </div>
      </div>

      <div class="field">
        <label>每次策划多少组关键词</label>
        <input v-model.number="ai.maxKeywordQueries" type="number" min="1" max="10" />
        <div class="hint">越多覆盖越广，但也越吃 GitHub 限流额度（每次查询之间会等 7 秒）。</div>
      </div>

      <div class="row" style="gap:10px;flex-wrap:wrap">
        <button class="primary" :disabled="aiSaving" @click="saveAi">
          {{ aiSaving ? '保存中…' : '保存 AI 配置' }}
        </button>
        <button :disabled="aiTesting" @click="testAiConn">
          {{ aiTesting ? '测试中…' : '测试连通' }}
        </button>
        <button :disabled="aiSuggesting || !ai.hasKey" @click="previewKeywords">
          {{ aiSuggesting ? '生成中…' : '试生成一批关键词' }}
        </button>
      </div>

      <div v-if="aiTestResult" class="hint" style="margin-top:10px">{{ aiTestResult }}</div>
      <div v-if="ai.reason" class="hint" style="margin-top:6px">当前状态：{{ ai.reason }}</div>

      <div v-if="aiKeywords.length" style="margin-top:14px">
        <div class="hint" style="margin-bottom:8px">模型给出 {{ aiKeywords.length }} 组，复制到下面「搜索关键词」里保存即可使用：</div>
        <div class="log">
          <div v-for="(k, i) in aiKeywords" :key="i">
            <b>{{ k.keyword || k.q }}</b>
            <span style="opacity:.6"> · {{ k.q }}</span>
            <div v-if="k.reason" style="opacity:.75">{{ k.reason }}</div>
          </div>
        </div>
      </div>
    </div>

    <div class="panel">
      <h2>服务信息</h2>
      <dl class="kv" v-if="info">
        <dt>版本</dt><dd>{{ info.version }}</dd>
        <dt>Node</dt><dd class="mono">{{ info.node }}</dd>
        <dt>已运行</dt><dd>{{ info.uptime }} 秒</dd>
      </dl>
      <div v-else class="hint">无法连接服务</div>
    </div>
  </section>
</template>
