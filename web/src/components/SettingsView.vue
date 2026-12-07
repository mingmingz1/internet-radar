<script setup>
import { ref, onMounted, inject } from 'vue';
import { api } from '../api.js';

const toast = inject('toast');
const form = ref({
  installRoot: '',
  allowedRootsText: '',
  autoInstallDeps: false,
  githubToken: '',
  downloadTimeoutMs: 300000
});
const loading = ref(false);
const saving = ref(false);
const lockRoot = ref(false);

// 搜索关键词：采集时追加到 GitHub 查询里
const kw = ref({ enabled: true, custom: [] });
const kwText = ref('');
const kwSaving = ref(false);

async function loadKeywords() {
  try {
    const r = await api.getKeywords();
    kw.value = { enabled: r.enabled !== false, custom: r.custom || [] };
    kwText.value = (r.custom || []).map(function (k) { return typeof k === 'string' ? k : k.q; }).join('\n');
  } catch (e) { /* 忽略 */ }
}

async function saveKeywords() {
  kwSaving.value = true;
  try {
    const lines = kwText.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    const r = await api.saveKeywords({ enabled: kw.value.enabled, custom: lines });
    kw.value = { enabled: r.enabled !== false, custom: r.custom || [] };
    toast('关键词已保存，下次采集生效', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { kwSaving.value = false; }
}

// ===== AI 能力（可选）=====
const ai = ref({
  enabled: false, provider: 'deepseek', model: '', baseUrl: '',
  apiKey: '', features: { keywords: true, summarize: true },
  summarizeBudget: 40, maxKeywordQueries: 6,
  hasKey: false, keyFromEnv: false, reason: ''
});
const aiMode = ref('auto');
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

async function saveMode() {
  try {
    const r = await api.setAiMode(aiMode.value);
    ai.value = Object.assign({}, ai.value, r);
    toast('已切换为 ' + aiMode.value + ' 模式', 'ok');
  } catch (e) { toast(e.message, 'err'); }
}

async function loadAi() {
  try {
    const r = await api.getAi();
    ai.value = Object.assign({}, ai.value, r, {
      features: Object.assign({ keywords: true, summarize: true }, r.features || {}),
      apiKey: ''
    });
    aiMode.value = r.mode || 'auto';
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
      allowedRoots: roots,
      autoInstallDeps: form.value.autoInstallDeps,
      githubToken: form.value.githubToken.trim(),
      downloadTimeoutMs: Number(form.value.downloadTimeoutMs) || 300000
    });
    toast('配置已保存', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { saving.value = false; }
}

onMounted(function () { load(); loadKeywords(); loadAi(); });
</script>

<template>
  <section>
    <div class="panel">
      <h2>安装配置</h2>

      <div class="field">
        <label>安装根目录</label>
        <input v-model="form.installRoot" placeholder="D:\Programs\RadarApps" />
        <div class="hint">每个工具会安装到这个目录下以仓库名命名的子目录里。</div>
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
        <textarea v-model="form.allowedRootsText" rows="3" placeholder="D:\Programs"></textarea>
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
        <input v-model="form.githubToken" type="password" placeholder="ghp_..." />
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

    <div class="panel">
      <h2>搜索关键词</h2>
      <div class="hint" style="margin-bottom:12px">
        这些关键词会在每次采集时追加到 GitHub 搜索里，用来发现固定 18 组查询之外的项目。
        填英文效果最好，例如 <code>pdf converter</code>、<code>topic:cli stars:&gt;500</code>。
        <br />也可以让 AI 用 <code>radar_discover</code> 现场搜索，那边不需要预先配关键词。
      </div>

      <div class="field">
        <div class="row">
          <label class="switch">
            <input type="checkbox" v-model="kw.enabled" />
            <span></span>
          </label>
          <span class="hint" style="margin:0">{{ kw.enabled ? '采集时会使用下面的自定义关键词' : '已关闭，只用内置查询' }}</span>
        </div>
      </div>

      <div class="field">
        <label>自定义关键词（每行一个，最多 20 条）</label>
        <textarea v-model="kwText" rows="6" placeholder="pdf converter&#10;markdown editor&#10;topic:cli stars:>500"></textarea>
        <div class="hint">当前已保存 {{ kw.custom.length }} 条</div>
      </div>

      <button class="primary" :disabled="kwSaving" @click="saveKeywords">
        {{ kwSaving ? '保存中…' : '保存关键词' }}
      </button>
    </div>

    <div class="panel">
      <h2>AI 使用模式</h2>
      <div class="hint" style="margin-bottom:12px">
        两条使用渠道，各自的 AI 策略不同。默认 <b>自动</b> 会按渠道判断。
      </div>

      <div class="channel-note">
        <b>渠道一：MCP 模式</b>
        <span>AI 助手调用雷达时。<b>关键词、结果质检、中文摘要全部交给调用方模型</b>，本机一次 AI 都不调，不花你的 Key。</span>
      </div>

      <div class="channel-note">
        <b>渠道二：本地运行</b>
        <span>你双击 bat 打开网页时。可以选「用本机 AI 自动干」或「只用预置查询，零成本」。</span>
      </div>

      <div class="mode-list">
        <label class="mode-item" :class="{ on: aiMode === 'auto' }">
          <input type="radio" value="auto" v-model="aiMode" @change="saveMode" />
          <div class="mode-body">
            <b>自动（推荐）</b>
            <span>MCP 调用 → 全交给调用方 AI；本地打开 → 用本机 AI。两边都最优。</span>
          </div>
        </label>
        <label class="mode-item" :class="{ on: aiMode === 'mcp' }">
          <input type="radio" value="mcp" v-model="aiMode" @change="saveMode" />
          <div class="mode-body">
            <b>MCP 模式</b>
            <span>强制不调本机 AI。关键词、质检、摘要都由调用的 AI 负责。</span>
          </div>
        </label>
        <label class="mode-item" :class="{ on: aiMode === 'local' }">
          <input type="radio" value="local" v-model="aiMode" @change="saveMode" />
          <div class="mode-body">
            <b>本地 AI 模式</b>
            <span>强制用本机 Key 自动策划关键词、写摘要、做质检。消耗 API Key。</span>
          </div>
        </label>
        <label class="mode-item" :class="{ on: aiMode === 'off' }">
          <input type="radio" value="off" v-model="aiMode" @change="saveMode" />
          <div class="mode-body">
            <b>纯预制模式</b>
            <span>两条渠道都不调 AI。只用内置 18 组查询 + 机翻，零成本兜底。</span>
          </div>
        </label>
      </div>

      <div class="mode-status" v-if="ai.responsibility">
        <b>{{ ai.mode }}</b> · {{ ai.responsibility }}
      </div>
    </div>

    <div class="panel">
      <h2>AI 能力（可选）</h2>
      <div class="hint" style="margin-bottom:12px">
        不配也能用：雷达的采集、检索、安装全是本地规则，<b>不依赖 AI</b>。<br />
        配了之后多两件事：① 每次采集前让模型现场策划搜索关键词；② 把机翻味的英文简介重写成中文速览。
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
        <input v-model="ai.apiKey" type="password"
          :placeholder="ai.hasKey ? '已保存（留空则不修改）' : 'sk-...'" />
        <div class="hint" v-if="ai.keyFromEnv">当前 Key 来自环境变量，界面里改不动它。</div>
        <div class="hint" v-else>只存在本机 config/ai.json，不会上传到任何地方。</div>
      </div>

      <div class="field">
        <label>模型</label>
        <input v-model="ai.model" placeholder="deepseek-chat" />
      </div>

      <div class="field">
        <label>接入地址（留空用默认）</label>
        <input v-model="ai.baseUrl" placeholder="https://api.deepseek.com/v1" />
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
