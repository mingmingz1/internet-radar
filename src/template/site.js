/* 互联网雷达 · 前端交互（无依赖） */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const state = {
    module: 'all',
    kind: 'all',
    sort: 'heat',
    query: '',
    favOnly: false,
  };

  /* ---------- 收藏（localStorage） ---------- */
  const FAV_KEY = 'radar.favs.v1';
  let favs = new Set();
  try {
    favs = new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]'));
  } catch { favs = new Set(); }

  function saveFavs() {
    try { localStorage.setItem(FAV_KEY, JSON.stringify([...favs])); } catch {}
    updateFavCount();
  }

  function updateFavCount() {
    const el = $('#favCount');
    if (el) {
      el.textContent = favs.size;
      el.dataset.zero = favs.size === 0 ? '1' : '0';
    }
    $$('.fav-btn').forEach((b) => b.classList.toggle('on', favs.has(b.dataset.id)));
  }

  /* ---------- 主题 ---------- */
  const THEME_KEY = 'radar.theme';
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const btn = $('#themeBtn');
    if (btn) btn.innerHTML = theme === 'light' ? sunIcon() : moonIcon();
    try { localStorage.setItem(THEME_KEY, theme); } catch {}
  }
  const moonIcon = () => '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  const sunIcon = () => '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';

  let savedTheme = null;
  try { savedTheme = localStorage.getItem(THEME_KEY); } catch {}
  applyTheme(savedTheme || 'dark');

  /* ---------- 吐司 ---------- */
  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
  }

  /* ---------- 卡片筛选 ---------- */
  const cards = $$('.card');
  cards.forEach((card, i) => {
    card.style.animationDelay = Math.min(i * 18, 420) + 'ms';
  });

  function applyFilters() {
    const q = state.query.trim().toLowerCase();
    let shown = 0;
    const moduleHits = {};

    cards.forEach((card) => {
      const mod = card.dataset.module;
      const kind = card.dataset.kind;
      const hay = card.dataset.search || '';
      const id = card.dataset.id;

      let ok = true;
      // 模块 chip 与卡片区块已经承担了「按模块筛选」，
      // 这里只判断类型 / 收藏 / 搜索，避免两套筛选互相打架
      if (ok && state.kind !== 'all' && kind !== state.kind) ok = false;
      if (ok && state.favOnly && !favs.has(id)) ok = false;
      if (ok && q && !hay.includes(q)) ok = false;

      card.classList.toggle('hidden', !ok);
      if (ok) {
        shown++;
        moduleHits[mod] = (moduleHits[mod] || 0) + 1;
      }
    });

    // 模块区块显隐：由「该模块是否有命中」决定，而不是被 state.module 二次过滤
    $$('.module').forEach((sec) => {
      const mod = sec.dataset.module;
      const n = moduleHits[mod] || 0;
      sec.classList.toggle('hidden', n === 0);
      const cnt = $('.module-count', sec);
      if (cnt) cnt.textContent = n + ' 条';
    });

    $('#empty').classList.toggle('show', shown === 0);
    const hint = $('#resultHint');
    if (hint) {
      const parts = [];
      if (state.query) parts.push(`“${state.query}”`);
      if (state.favOnly) parts.push('仅收藏');
      if (state.kind !== 'all') parts.push(state.kind === 'repo' ? '开源项目' : '资讯');
      hint.textContent = parts.length ? `${parts.join(' · ')} → ${shown} 条` : `${shown} 条`;
    }
    updateChipCounts(moduleHits);
  }

  function updateChipCounts(hits) {
    $$('.chip[data-module]').forEach((chip) => {
      const mod = chip.dataset.module;
      const num = $('.num', chip);
      if (!num) return;
      if (mod === 'all') {
        num.textContent = cards.filter((c) => !c.classList.contains('hidden')).length;
      } else {
        num.textContent = hits[mod] || 0;
      }
    });
  }

  /* ---------- 排序 ---------- */
  function applySort() {
    const RANK = { top: 2, high: 1, normal: 0 };
    const grids = $$('.grid');
    grids.forEach((grid) => {
      const list = [...grid.children].filter((c) => c.classList.contains('card'));
      list.sort((a, b) => {
        if (state.sort === 'stars') return Number(b.dataset.stars || 0) - Number(a.dataset.stars || 0);
        if (state.sort === 'velocity') return Number(b.dataset.velocity || 0) - Number(a.dataset.velocity || 0);
        if (state.sort === 'new') return (b.dataset.time || '').localeCompare(a.dataset.time || '');
        // 按热度：重要度优先，其次内部分数
        const d = Number(b.dataset.rank || 0) - Number(a.dataset.rank || 0);
        if (d) return d;
        return Number(b.dataset.score || 0) - Number(a.dataset.score || 0);
      });
      list.forEach((el) => grid.appendChild(el));
    });
  }

  /* ---------- 事件绑定 ---------- */
  $('#themeBtn')?.addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
  });

  const searchInput = $('#search');
  searchInput?.addEventListener('input', (e) => {
    state.query = e.target.value;
    applyFilters();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== searchInput) {
      e.preventDefault();
      searchInput?.focus();
      searchInput?.select();
    }
    if (e.key === 'Escape' && document.activeElement === searchInput) {
      searchInput.value = '';
      state.query = '';
      applyFilters();
      searchInput.blur();
    }
  });

  $$('.chip[data-module]').forEach((chip) => {
    chip.addEventListener('click', () => {
      $$('.chip[data-module]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      const mod = chip.dataset.module;

      // 模块 chip 是「导航」不是「过滤器」：滚动到该模块并短暂高亮，
      // 其它模块保持可见，避免出现「切到 DSH 后所有模块变成 0 条」的错觉
      $$('.module').forEach((sec) => sec.classList.remove('focus'));

      if (mod === 'all') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      const target = $(`#mod-${mod}`);
      if (!target) return;
      target.classList.add('focus');
      const y = target.getBoundingClientRect().top + window.scrollY - 118;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    });
  });

  $$('.seg button[data-kind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.seg button[data-kind]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.kind = btn.dataset.kind;
      applyFilters();
    });
  });

  $$('.seg button[data-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.seg button[data-sort]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.sort = btn.dataset.sort;
      applySort();
    });
  });

  $('#favToggle')?.addEventListener('click', () => {
    state.favOnly = !state.favOnly;
    $('#favToggle').classList.toggle('active', state.favOnly);
    applyFilters();
  });

  // 收藏按钮（事件委托）
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.fav-btn');
    if (!btn) return;
    const id = btn.dataset.id;
    if (favs.has(id)) {
      favs.delete(id);
      toast('已取消收藏');
    } else {
      favs.add(id);
      toast('已加入收藏');
    }
    saveFavs();
    applyFilters();
  });

  // 复制链接
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('.copy-btn');
    if (!btn) return;
    const url = btn.dataset.url;
    const markDone = () => {
      btn.classList.add('done');
      setTimeout(() => btn.classList.remove('done'), 1100);
    };
    try {
      await navigator.clipboard.writeText(url);
      markDone();
      toast('链接已复制');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      markDone();
      toast('链接已复制');
    }
  });

  // 回到顶部
  const toTop = $('#toTop');
  window.addEventListener('scroll', () => {
    toTop?.classList.toggle('show', window.scrollY > 900);
  }, { passive: true });
  toTop?.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

  // 顶部阅读进度：一条 1px 的线，随滚动推进
  const progress = document.createElement('div');
  progress.className = 'read-progress';
  document.body.appendChild(progress);
  let ticking = false;
  const updateProgress = () => {
    const h = document.documentElement.scrollHeight - window.innerHeight;
    const pct = h > 0 ? (window.scrollY / h) * 100 : 0;
    progress.style.width = Math.min(100, Math.max(0, pct)) + '%';
    ticking = false;
  };
  window.addEventListener('scroll', () => {
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(updateProgress);
    }
  }, { passive: true });
  updateProgress();

  // 归档跳转
  $('#archive')?.addEventListener('change', (e) => {
    const v = e.target.value;
    if (v) window.location.href = v;
  });

  /* ---------- 初始化 ---------- */
  updateFavCount();
  applySort();
  applyFilters();
})();
