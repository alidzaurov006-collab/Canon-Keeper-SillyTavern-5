
const MODULE = 'canon-guardian';

function st() {
  if (!globalThis.SillyTavern?.getContext) throw new Error('SillyTavern API is not ready');
  return globalThis.SillyTavern.getContext();
}

function getContext() { return st(); }
function extension_settings() { return st().extensionSettings; }
function saveMetadataDebounced() { return st().saveMetadataDebounced?.(); }
function saveSettingsDebounced() { return st().saveSettingsDebounced?.(); }
function getRequestHeaders() { return st().getRequestHeaders?.() || {}; }
function renderExtensionTemplateAsync(path, template) { return st().renderExtensionTemplateAsync(path, template); }

const DEFAULTS = {
  enabled: true,
  autoScan: true,
  webEnabled: true,
  inject: true,
  webProvider: 'auto',
  searxngUrl: '',
  llmUrl: '',
  llmModel: '',
  llmKey: '',
  maxEvents: 16,
  maxChars: 10000,
};

const state = {
  tab: 'overview',
  busy: false,
  webBusy: false,
  lastError: '',
  notices: [],
};

function cfg() {
  const settings = extension_settings();
  if (!settings[MODULE]) settings[MODULE] = { ...DEFAULTS };
  settings[MODULE] = { ...DEFAULTS, ...settings[MODULE] };
  return settings[MODULE];
}

function currentMetadata() {
  const ctx = getContext();
  if (!ctx.chatMetadata) ctx.chatMetadata = {};
  if (!ctx.chatMetadata.canon_guardian) {
    ctx.chatMetadata.canon_guardian = {
      version: 1,
      universe: '',
      premise: '',
      hardFacts: [],
      timeline: [],
      openQuestions: [],
      contradictions: [],
      sources: [],
      lastScanAt: null,
      scanCursor: 0,
    };
  }
  return ctx.chatMetadata.canon_guardian;
}

function normalizeCanon(canon) {
  const base = currentMetadata();
  const next = { ...base, ...(canon || {}) };
  for (const key of ['hardFacts','timeline','openQuestions','contradictions','sources']) {
    if (!Array.isArray(next[key])) next[key] = [];
  }
  if (!next.lastScanAt) next.lastScanAt = null;
  return next;
}

function saveCanon() {
  saveMetadataDebounced();
  syncPrompt();
  renderPanel();
}

function toast(type, text) {
  const fn = window.toastr?.[type] || window.toastr?.info;
  if (fn) fn(text);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>'"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
}

function fmtDate(value) {
  if (!value) return '—';
  try { return new Date(value).toLocaleString(); } catch { return String(value); }
}

function chatSnapshot(limit = 120) {
  const ctx = getContext();
  const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
  return chat.slice(Math.max(0, chat.length - limit)).map((m, i) => ({
    index: Math.max(0, chat.length - limit) + i,
    name: m.name || (m.is_user ? 'User' : 'Assistant'),
    role: m.is_user ? 'user' : (m.is_system ? 'system' : 'assistant'),
    text: String(m.mes || '').slice(0, 5000),
    extra: m.extra || {},
  }));
}

function renderTimeline() {
  const c = normalizeCanon();
  if (!c.timeline.length) return '<div class="cg-empty">Временная линия пока пуста. Запусти сканирование.</div>';
  return `<div class="cg-list">${c.timeline.slice().reverse().map((e) => `
    <div class="cg-item">
      <div class="cg-item-head"><span class="cg-item-title">${esc(e.title || 'Событие')}</span><span class="cg-pill">${esc(e.when || 'неизвестно')}</span></div>
      <div>${esc(e.summary || '')}</div>
      <div class="cg-muted">${esc(e.source || '')}</div>
    </div>`).join('')}</div>`;
}

function renderSources() {
  const c = normalizeCanon();
  if (!c.sources.length) return '<div class="cg-empty">Источников пока нет.</div>';
  return `<div class="cg-list">${c.sources.slice().reverse().map((s) => `
    <div class="cg-item cg-source">
      <div class="cg-item-head"><span class="cg-item-title">${esc(s.title || s.domain || 'Источник')}</span><span class="cg-pill ${s.confidence === 'high' ? 'good' : s.confidence === 'low' ? 'warn' : ''}">${esc(s.confidence || 'medium')}</span></div>
      <div class="cg-muted">${esc(s.domain || '')} · ${esc(s.publishedAt || '')}</div>
      <a href="${esc(s.url || '#')}" target="_blank" rel="noopener noreferrer">${esc(s.url || '')}</a>
      <div style="margin-top:6px">${esc(s.claim || '')}</div>
    </div>`).join('')}</div>`;
}

function renderOverview() {
  const c = normalizeCanon();
  const contradictionCount = c.contradictions.filter(x => x.status !== 'resolved').length;
  return `<div class="cg-grid">
    <div class="cg-card"><h4>Вселенная</h4><div>${esc(c.universe || 'Не определена')}</div><div class="cg-muted">${esc(c.premise || 'Контекст ещё не зафиксирован')}</div></div>
    <div class="cg-card"><h4>Статус</h4><div class="cg-stat">${contradictionCount}</div><div class="cg-muted">активных противоречий</div></div>
    <div class="cg-card"><h4>Факты</h4><div class="cg-stat">${c.hardFacts.length}</div><div class="cg-muted">зафиксированных фактов</div></div>
    <div class="cg-card"><h4>События</h4><div class="cg-stat">${c.timeline.length}</div><div class="cg-muted">точек временной линии</div></div>
  </div>
  <div class="cg-card" style="margin-top:10px"><h4>Последняя проверка</h4><div>${esc(fmtDate(c.lastScanAt))}</div><div class="cg-muted">Канон не считается истиной автоматически: пользователь может исправить/удалить любую запись.</div></div>`;
}

function renderFacts() {
  const c = normalizeCanon();
  if (!c.hardFacts.length) return '<div class="cg-empty">Фактов нет.</div>';
  return `<div class="cg-list">${c.hardFacts.map((f, i) => `
    <div class="cg-item"><div class="cg-item-head"><span class="cg-item-title">${esc(f.subject || 'Факт')}</span><span class="cg-pill">${esc(f.type || 'fact')}</span></div><div>${esc(f.statement || f.text || '')}</div><div class="cg-muted">источник: ${esc(f.source || 'чат')}</div></div>`).join('')}</div>`;
}

function renderContradictions() {
  const c = normalizeCanon();
  if (!c.contradictions.length) return '<div class="cg-empty">Явных противоречий не найдено.</div>';
  return `<div class="cg-list">${c.contradictions.slice().reverse().map((x, i) => `
    <div class="cg-item">
      <div class="cg-item-head"><span class="cg-item-title">${esc(x.title || 'Противоречие')}</span><span class="cg-pill ${x.severity === 'high' ? 'bad' : x.severity === 'medium' ? 'warn' : ''}">${esc(x.severity || 'low')}</span></div>
      <div>${esc(x.description || '')}</div>
      <div class="cg-muted" style="margin-top:5px">${esc(x.suggestion || '')}</div>
    </div>`).join('')}</div>`;
}

function panelHtml() {
  return `<div class="cg-header"><div class="cg-title"><i class="fa-solid fa-shield-halved"></i> Canon Guardian</div><div class="cg-subtitle">canon / timeline / web</div><i id="cg_close" class="fa-solid fa-xmark cg-close"></i></div>
  <div class="cg-tabs">
    ${['overview','timeline','facts','conflicts','sources'].map(t => `<div class="cg-tab ${state.tab===t?'active':''}" data-cg-tab="${t}">${({overview:'Обзор',timeline:'Время',facts:'Канон',conflicts:'Конфликты',sources:'Источники'}[t])}</div>`).join('')}
  </div>
  <div class="cg-content" id="cg_content"></div>`;
}

function renderPanel() {
  const panel = document.getElementById('cg_panel');
  if (!panel) return;
  const content = panel.querySelector('#cg_content');
  if (!content) return;
  if (state.tab === 'overview') content.innerHTML = `<div class="cg-actions"><div class="menu_button" id="cg_scan"><i class="fa-solid fa-wand-magic-sparkles"></i> Сканировать</div><div class="menu_button" id="cg_web"><i class="fa-solid fa-globe"></i> Обновить веб-источники</div><div class="menu_button" id="cg_export"><i class="fa-solid fa-file-export"></i> Экспорт</div></div>${renderOverview()}`;
  if (state.tab === 'timeline') content.innerHTML = `<div class="cg-actions"><div class="menu_button" id="cg_scan2"><i class="fa-solid fa-clock-rotate-left"></i> Пересобрать время</div></div>${renderTimeline()}`;
  if (state.tab === 'facts') content.innerHTML = `<div class="cg-actions"><div class="menu_button" id="cg_scan3"><i class="fa-solid fa-book-bookmark"></i> Извлечь факты</div></div>${renderFacts()}`;
  if (state.tab === 'conflicts') content.innerHTML = `<div class="cg-actions"><div class="menu_button" id="cg_rescan_conflicts"><i class="fa-solid fa-scale-balanced"></i> Проверить противоречия</div></div>${renderContradictions()}`;
  if (state.tab === 'sources') content.innerHTML = renderSources();
  panel.querySelectorAll('[data-cg-tab]').forEach((el) => el.onclick = () => { state.tab = el.dataset.cgTab; renderPanel(); });
  panel.querySelector('#cg_close')?.addEventListener('click', () => panel.classList.add('cg-hidden'));
  panel.querySelectorAll('#cg_scan,#cg_scan2,#cg_scan3,#cg_rescan_conflicts').forEach((el) => el.onclick = () => scanCurrentChat());
  panel.querySelector('#cg_web')?.addEventListener('click', () => refreshWebSources());
  panel.querySelector('#cg_export')?.addEventListener('click', exportCanon);
}

function createUi() {
  if (document.getElementById('cg_float_button')) return;
  const button = document.createElement('div');
  button.id = 'cg_float_button';
  button.title = 'Canon Guardian';
  button.innerHTML = '<i class="fa-solid fa-shield-halved"></i><span id="cg_float_badge">0</span>';
  document.body.appendChild(button);
  const panel = document.createElement('div');
  panel.id = 'cg_panel';
  panel.className = 'cg-hidden';
  panel.innerHTML = panelHtml();
  document.body.appendChild(panel);
  button.addEventListener('click', () => { panel.classList.toggle('cg-hidden'); renderPanel(); });
}

function updateBadge() {
  const b = document.getElementById('cg_float_badge');
  if (!b) return;
  const c = normalizeCanon();
  b.textContent = String(c.contradictions.filter(x => x.status !== 'resolved').length);
}

async function searchSearxng(query) {
  const base = String(cfg().searxngUrl || '').trim().replace(/\/$/, '');
  if (!base) throw new Error('Не указан SearXNG URL');
  const url = `${base}/search?q=${encodeURIComponent(query)}&format=json&language=all&safesearch=0`;
  const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}`);
  const data = await res.json();
  return (data.results || []).slice(0, 8).map((r) => ({
    title: r.title, url: r.url, snippet: r.content || r.snippet || '', domain: r.domain || '', publishedAt: r.publishedDate || ''
  }));
}

async function searchViaNative(query) {
  const parser = window.SlashCommandParser;
  if (!parser) throw new Error('SlashCommandParser недоступен');
  const command = await parser.parse(`/websearch ${query}`);
  const result = await command.execute();
  if (typeof result === 'string') return [{ title: 'SillyTavern Web Search', url: '', snippet: result, domain: 'websearch' }];
  return [{ title: 'SillyTavern Web Search', url: '', snippet: JSON.stringify(result), domain: 'websearch' }];
}

async function webSearch(query) {
  const provider = cfg().webProvider;
  if (provider === 'searxng') return searchSearxng(query);
  if (provider === 'st-websearch') return searchViaNative(query);
  try { return await searchViaNative(query); } catch {}
  return searchSearxng(query);
}

function heuristicTimeline(messages) {
  const events = [];
  const monthMap = {
    january:'01', february:'02', march:'03', april:'04', may:'05', june:'06', july:'07', august:'08', september:'09', october:'10', november:'11', december:'12',
    январь:'01', февраля:'02', март:'03', апреля:'04', май:'05', июня:'06', июля:'07', августа:'08', сентября:'09', октября:'10', ноября:'11', декабря:'12',
  };
  for (const m of messages) {
    const text = m.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    let when = '';
    const ymd = text.match(/\b(\d{4})[-./](\d{1,2})[-./](\d{1,2})\b/);
    if (ymd) when = `${ymd[1]}-${String(ymd[2]).padStart(2,'0')}-${String(ymd[3]).padStart(2,'0')}`;
    if (!when) {
      const md = text.toLowerCase().match(/\b(\d{1,2})\s+(january|february|march|april|may|june|july|august|september|october|november|december|января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)\b/);
      if (md) when = `${md[2]}-${md[1]}`;
    }
    if (!when && /(через|спустя|на следующий день|на следующий вечер|через час|later|the next day|afterwards)/i.test(text)) when = 'relative';
    if (!when) continue;
    events.push({ title: text.slice(0, 100), when, summary: text.slice(0, 280), source: `${m.name}, msg #${m.index}` });
  }
  return events.slice(-cfg().maxEvents);
}

function localContradictions(canon, messages) {
  const found = [];
  const knownNames = new Map();
  for (const f of canon.hardFacts) {
    const key = String(f.subject || '').trim().toLowerCase();
    if (key) knownNames.set(key, f.statement || f.text || '');
  }
  for (const m of messages) {
    const t = m.text.toLowerCase();
    for (const [subject, statement] of knownNames.entries()) {
      if (!subject || !statement) continue;
      if (statement.toLowerCase().includes('dead') && /(alive|жив|жива|в живых)/i.test(t)) found.push({ title:`Возможное противоречие: ${subject}`, description:`Канон говорит: ${statement}. Новое сообщение: ${m.text.slice(0, 260)}`, severity:'medium', suggestion:'Проверить хронологию или уточнить условие.', status:'open' });
    }
  }
  return found.slice(-10);
}

function buildAnalysisPrompt(messages, existing, webResults) {
  return `Ты — Canon Guardian для ролевой игры. Твоя задача — поддерживать непротиворечивый канон, а не переписывать сюжет.

Правила:
1) Отделяй факты канона от догадок, мета-комментариев и OOC.
2) Не принимай пользовательский текст за истину, если он противоречит ранее подтвержденному канону — помечай конфликт.
3) Следи за временем: даты, порядок событий, длительности, «на следующий день», возраст/статус персонажей.
4) Интернет нужен только для внешнего канона оригинала (игра/сериал/фильм), а не для переопределения событий нашей RP.
5) Источники оценивай по надежности: official/wiki/credits > агрегаторы > случайные посты.
6) Если данных недостаточно, оставляй openQuestions, не выдумывай.

ТЕКУЩИЙ КАНОН:
${JSON.stringify(existing, null, 2)}

СООБЩЕНИЯ ЧАТА:
${JSON.stringify(messages, null, 2)}

ВЕБ-ИСТОЧНИКИ:
${JSON.stringify(webResults, null, 2)}

Верни ТОЛЬКО JSON следующей формы:
{
  "universe":"",
  "premise":"",
  "hardFacts":[{"subject":"","statement":"","type":"canon|rp|inference|rule","source":"chat|web:<url>"}],
  "timeline":[{"title":"","when":"","summary":"","source":""}],
  "openQuestions":[""],
  "contradictions":[{"title":"","description":"","severity":"low|medium|high","suggestion":"","status":"open|resolved"}],
  "sources":[{"title":"","url":"","domain":"","publishedAt":"","claim":"","confidence":"high|medium|low"}]
}`;
}

async function llmAnalyze(messages, existing, webResults) {
  const url = String(cfg().llmUrl || '').trim();
  if (!url) return null;
  const body = {
    model: cfg().llmModel || 'local-model',
    messages: [
      { role:'system', content:'Return valid JSON only. No markdown fences.' },
      { role:'user', content: buildAnalysisPrompt(messages, existing, webResults) }
    ],
    temperature: 0.1,
    max_tokens: 4500,
    stream: false,
  };
  const headers = { 'Content-Type':'application/json' };
  if (cfg().llmKey) headers.Authorization = `Bearer ${cfg().llmKey}`;
  const res = await fetch(url, { method:'POST', headers, body:JSON.stringify(body) });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? data?.content ?? '';
  const cleaned = String(text).replace(/^```json\s*/i,'').replace(/```$/,'').trim();
  return JSON.parse(cleaned);
}

function mergeCanon(base, analyzed, fallbackTimeline, webResults) {
  const out = normalizeCanon(base);
  if (analyzed) {
    if (analyzed.universe) out.universe = analyzed.universe;
    if (analyzed.premise) out.premise = analyzed.premise;
    out.hardFacts = Array.isArray(analyzed.hardFacts) ? analyzed.hardFacts : out.hardFacts;
    out.timeline = Array.isArray(analyzed.timeline) ? analyzed.timeline : out.timeline;
    out.openQuestions = Array.isArray(analyzed.openQuestions) ? analyzed.openQuestions : out.openQuestions;
    out.contradictions = Array.isArray(analyzed.contradictions) ? analyzed.contradictions : out.contradictions;
    out.sources = Array.isArray(analyzed.sources) ? analyzed.sources : out.sources;
  } else {
    out.timeline = fallbackTimeline;
    out.contradictions = localContradictions(out, chatSnapshot(120));
  }
  if (webResults.length && !out.sources.length) {
    out.sources = webResults.map(r => ({ title:r.title, url:r.url, domain:r.domain, publishedAt:r.publishedAt, claim:r.snippet, confidence:'medium' }));
  }
  out.lastScanAt = new Date().toISOString();
  out.scanCursor = (getContext().chat || []).length;
  return out;
}

async function scanCurrentChat() {
  if (state.busy) return;
  state.busy = true;
  try {
    const messages = chatSnapshot(140);
    const existing = normalizeCanon();
    let webResults = [];
    if (cfg().webEnabled && cfg().searxngUrl) {
      const seed = [existing.universe, ...existing.hardFacts.slice(0,2).map(x=>x.statement)].filter(Boolean).join(' ');
      if (seed) {
        try { webResults = await webSearch(seed.slice(0, 260)); } catch (e) { state.lastError = e.message; }
      }
    }
    let analyzed = null;
    try { analyzed = await llmAnalyze(messages, existing, webResults); } catch (e) { state.lastError = e.message; }
    const next = mergeCanon(existing, analyzed, heuristicTimeline(messages), webResults);
    Object.assign(currentMetadata(), next);
    saveCanon();
    updateBadge();
    toast('success', analyzed ? 'Канон обновлён через LLM.' : 'Канон обновлён в локальном режиме.');
  } catch (e) {
    state.lastError = e?.message || String(e);
    toast('error', `Canon Guardian: ${state.lastError}`);
  } finally {
    state.busy = false;
    renderPanel();
    updateBadge();
  }
}

async function refreshWebSources() {
  if (state.webBusy) return;
  state.webBusy = true;
  try {
    const c = normalizeCanon();
    const q = [c.universe, c.premise, ...c.openQuestions.slice(0,2)].filter(Boolean).join(' ');
    if (!q) throw new Error('Сначала определите вселенную или отсканируйте чат.');
    const results = await webSearch(q.slice(0, 320));
    c.sources = results.map(r => ({ title:r.title, url:r.url, domain:r.domain, publishedAt:r.publishedAt, claim:r.snippet, confidence:'medium' }));
    saveCanon();
    state.tab = 'sources';
    renderPanel();
    toast('success', `Найдено источников: ${results.length}`);
  } catch (e) { toast('error', `Веб-поиск: ${e.message}`); }
  finally { state.webBusy = false; }
}

function exportCanon() {
  const c = normalizeCanon();
  const blob = new Blob([JSON.stringify(c, null, 2)], { type:'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `canon-${new Date().toISOString().replace(/[:.]/g,'-')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function resetCanon() {
  const fresh = { version:1, universe:'', premise:'', hardFacts:[], timeline:[], openQuestions:[], contradictions:[], sources:[], lastScanAt:null, scanCursor:0 };
  const ctx = getContext();
  ctx.chatMetadata.canon_guardian = fresh;
  saveMetadataDebounced();
  renderPanel(); updateBadge();
  toast('success', 'Канон сброшен.');
}

async function mountSettings() {
  const html = await renderExtensionTemplateAsync('third-party/canon-guardian', 'settings');
  $('#extensions_settings2').append(html);
  const c = cfg();
  const ids = ['enabled','autoScan','webEnabled','inject','webProvider','searxngUrl','llmUrl','llmModel','llmKey','maxEvents','maxChars'];
  for (const id of ids) {
    const el = document.getElementById(`cg_${id}`);
    if (!el) continue;
    const val = c[id];
    if (el.type === 'checkbox') el.checked = !!val; else el.value = val ?? '';
    el.addEventListener('change', () => {
      c[id] = el.type === 'checkbox' ? el.checked : (el.type === 'number' ? Number(el.value) : el.value);
      saveSettingsDebounced();
    });
  }
  document.getElementById('cg_settings_scan')?.addEventListener('click', scanCurrentChat);
  document.getElementById('cg_settings_export')?.addEventListener('click', exportCanon);
  document.getElementById('cg_settings_reset')?.addEventListener('click', resetCanon);
}

function interceptor(chat) {
  const c = cfg();
  if (!c.enabled || !c.inject) return chat;
  const canon = normalizeCanon();
  const compact = {
    universe: canon.universe,
    premise: canon.premise,
    hardFacts: canon.hardFacts.slice(0, 14),
    timeline: canon.timeline.slice(-c.maxEvents),
    contradictions: canon.contradictions.filter(x => x.status !== 'resolved').slice(-8),
    openQuestions: canon.openQuestions.slice(0, 8),
  };
  let text = `\n[CANO​N GUARDIAN — NON-NEGOTIABLE RP CONTINUITY]\nUse this as continuity memory. Do not invent fixes for contradictions. Preserve the established RP unless the user explicitly retcons it.\n${JSON.stringify(compact)}\n[/CANO​N GUARDIAN]\n`;
  text = text.replace('CANO​N','CANON');
  const copy = Array.isArray(chat) ? chat.map(x => ({...x})) : chat;
  if (!Array.isArray(copy)) return chat;
  copy.unshift({ role: 'system', content: text });
  return copy;
}

globalThis.canonGuardianGenerateInterceptor = interceptor;

globalThis.canonGuardian = {
  scan: scanCurrentChat,
  search: refreshWebSources,
  getCanon: () => JSON.parse(JSON.stringify(normalizeCanon())),
  reset: resetCanon,
};

async function init() {
  cfg();
  await mountSettings();
  createUi();
  updateBadge();
  const ctx = st();
  const events = ctx.eventSource;
  const types = ctx.eventTypes || {};
  const messageReceived = types.MESSAGE_RECEIVED || 'MESSAGE_RECEIVED';
  const appReady = types.APP_READY || 'APP_READY';
  events?.on?.(messageReceived, async () => {
    if (!cfg().enabled || !cfg().autoScan) return;
    const canon = normalizeCanon();
    const count = Array.isArray(getContext().chat) ? getContext().chat.length : 0;
    if (count - (canon.scanCursor || 0) >= 1) {
      const timer = setTimeout(() => scanCurrentChat(), 800);
      window.canonGuardianTimers = window.canonGuardianTimers || [];
      window.canonGuardianTimers.push(timer);
    }
  });
  events?.on?.(appReady, () => { createUi(); renderPanel(); updateBadge(); });
  await syncPrompt();
}

async function syncPrompt() {
  try {
    const ctx = st();
    if (!ctx.setExtensionPrompt) return;
    const c = normalizeCanon();
    const enabled = cfg().enabled && cfg().inject;
    if (!enabled) {
      await ctx.setExtensionPrompt(MODULE, '', -1, 0, false, 0);
      return;
    }
    const compact = {
      universe: c.universe, premise: c.premise,
      hardFacts: c.hardFacts.slice(0, 14),
      timeline: c.timeline.slice(-cfg().maxEvents),
      contradictions: c.contradictions.filter(x => x.status !== 'resolved').slice(-8),
      openQuestions: c.openQuestions.slice(0, 8),
    };
    const text = `[CANON GUARDIAN — RP CONTINUITY]
Treat established canon and timeline as continuity constraints. Do not silently retcon them. If the current user explicitly changes canon, follow the user's retcon.
${JSON.stringify(compact)}
[/CANON GUARDIAN]`;
    await ctx.setExtensionPrompt(MODULE, text, 1, 0, false, 0);
  } catch (e) {
    console.warn('[Canon Guardian] prompt sync failed:', e);
  }
}

export { init, interceptor };

// Third-party extensions are loaded as loose modules; initialize explicitly.
if (globalThis.jQuery) {
  globalThis.jQuery(async () => {
    try { await init(); console.info('[Canon Guardian] initialized'); }
    catch (e) { console.error('[Canon Guardian] initialization failed:', e); }
  });
} else {
  window.addEventListener('load', async () => {
    try { await init(); console.info('[Canon Guardian] initialized'); }
    catch (e) { console.error('[Canon Guardian] initialization failed:', e); }
  }, { once: true });
}
