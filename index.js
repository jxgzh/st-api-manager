/**
 * API 管理器：TauriTavern / SillyTavern 第三方 UI 扩展

 * 安装位置：public/scripts/extensions/third-party/<仓库名>/index.js
 */
import { extension_settings } from '../../../extensions.js';
import { saveSettingsDebounced } from '../../../../script.js';

const MODULE = 'amx_api_manager';
const LOG = '[API管理器]';
const SWIPE_WIDTH = 72;
const LONG_PRESS_MS = 450;

const PROVIDERS = {
    custom: { label: '自定义 / 中转站', url: '', protocol: 'auto' },
    openai: { label: 'OpenAI', url: 'https://api.openai.com/v1', protocol: 'openai' },
    claude: { label: 'Anthropic Claude', url: 'https://api.anthropic.com/v1', protocol: 'claude' },
    gemini: { label: 'Google Gemini (AI Studio)', url: 'https://generativelanguage.googleapis.com', protocol: 'gemini' },
    openrouter: { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', protocol: 'openai' },
    deepseek: { label: 'DeepSeek', url: 'https://api.deepseek.com/v1', protocol: 'openai' },
    xai: { label: 'xAI Grok', url: 'https://api.x.ai/v1', protocol: 'openai' },
    siliconflow: { label: '硅基流动 SiliconFlow', url: 'https://api.siliconflow.cn/v1', protocol: 'openai' },
};

const PROTOCOLS = {
    auto: '自动检测',
    openai: 'OpenAI 兼容',
    claude: 'Claude (Anthropic)',
    gemini: 'Gemini (Google)',
};

const URL_HINTS = {
    openai: '一般以 /v1 结尾，例如 https://example.com/v1',
    claude: '例如 https://api.anthropic.com/v1，中转站同样填写到 /v1',
    gemini: '例如 https://generativelanguage.googleapis.com，不要带 /v1beta',
};

let root = null;
let drag = null;
let sortDrag = null;
let openSwipeEl = null;
let suppressClickUntil = 0;
let secretsModule = null;

const state = {};

/* ---------------- 工具函数 ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clone = (v) => JSON.parse(JSON.stringify(v));

function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
}

function fingerprint(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
}

function getCtx() {
    return globalThis.SillyTavern?.getContext?.() ?? globalThis.TauriTavern?.getContext?.() ?? null;
}

function toast(type, msg) {
    const t = globalThis.toastr;
    const html = esc(msg).replace(/\n/g, '<br>');
    if (t && typeof t[type] === 'function') t[type](html);
    else console.log(LOG, msg);
}

async function confirmBox(text) {
    const c = getCtx();
    if (typeof c?.callGenericPopup === 'function' && c.POPUP_TYPE) {
        const r = await c.callGenericPopup(esc(text), c.POPUP_TYPE.CONFIRM);
        return r === 1 || r === true;
    }
    return window.confirm(text);
}

function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

function detectProtocol(url) {
    let u;
    try { u = new URL(url); } catch { return 'openai'; }
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    if (path.includes('/openai')) return 'openai';
    if (host === 'api.anthropic.com') return 'claude';
    if (host === 'generativelanguage.googleapis.com') return 'gemini';
    return 'openai';
}

function resolveProtocol(site) {
    return site.protocol && site.protocol !== 'auto' ? site.protocol : detectProtocol(site.url);
}

/* ---------------- 设置存储 ---------------- */

function getSettings() {
    if (!extension_settings[MODULE] || typeof extension_settings[MODULE] !== 'object') {
        extension_settings[MODULE] = {};
    }
    const s = extension_settings[MODULE];
    s.version ??= 1;
    if (!Array.isArray(s.sites)) s.sites = [];
    s.defaultSiteId ??= null;
    s.active ??= null;
    s.collapsed ??= {};
    s.keyMarks ??= {};
    for (const site of s.sites) {
        if (!Array.isArray(site.models)) site.models = [];
        if (!Array.isArray(site.availableModels)) site.availableModels = [];
    }
    // v2：顺序改为完全由用户决定（置顶 / 拖动）。旧版默认站点总在最前，迁移时先把它放到第一位
    if (s.version < 2) {
        const i = s.sites.findIndex((x) => x.id === s.defaultSiteId);
        if (i > 0) s.sites.unshift(s.sites.splice(i, 1)[0]);
        s.version = 2;
    }
    return s;
}

function save() {
    saveSettingsDebounced();
}

function findSite(id) {
    return getSettings().sites.find((x) => x.id === id) ?? null;
}

function sortedSites() {
    return [...getSettings().sites];
}

/* ---------------- 应用到酒馆 ---------------- */

async function setControl(selector, value, eventName) {
    const $el = globalThis.jQuery(selector);
    if (!$el.length) throw new Error(`找不到酒馆界面元素 ${selector}，可能是版本不兼容`);
    const v = String(value ?? '');
    if (String($el.val() ?? '') === v) return;
    $el.val(v);
    if (String($el.val() ?? '') !== v) throw new Error(`无法把 ${selector} 设置为「${v}」`);
    $el.trigger(eventName);
    await sleep(50);
}

function ensureOption(selector, value) {
    const sel = document.querySelector(selector);
    if (sel && ![...sel.options].some((o) => o.value === value)) {
        sel.add(new Option(value, value));
    }
}

async function loadSecrets() {
    if (!secretsModule) secretsModule = await import('../../../secrets.js');
    return secretsModule;
}

async function ensureSecret(secretKey, site) {
    if (!site.key) {
        toast('warning', '这个站点没有填写 API 密钥，将沿用酒馆当前保存的密钥');
        return;
    }
    const mod = await loadSecrets();
    if (typeof mod.writeSecret !== 'function') throw new Error('无法调用酒馆的密钥接口 writeSecret');

    const s = getSettings();
    const tag = `[amx:${site.id}]`;
    const fp = fingerprint(site.key);
    const markKey = `${secretKey}|${site.id}`;
    const entries = mod.secret_state?.[secretKey];

    if (Array.isArray(entries) && typeof mod.rotateSecret === 'function') {
        // 新版酒馆支持一个类型存多把密钥：已写入过就直接切换，不重复写
        const found = entries.find((x) => String(x?.label ?? '').startsWith(tag));
        if (found && s.keyMarks[markKey] === fp) {
            if (!found.active) await mod.rotateSecret(secretKey, found.id);
            return;
        }
    } else if (s.keyMarks[secretKey] === `${site.id}|${fp}`) {
        return;
    }

    await mod.writeSecret(secretKey, site.key, `${tag} ${site.name}`);
    s.keyMarks[markKey] = fp;
    s.keyMarks[secretKey] = `${site.id}|${fp}`;
    save();
}

async function applyToSillyTavern(site, model) {
    if (typeof globalThis.jQuery !== 'function') throw new Error('未找到 jQuery，无法操作酒馆界面');
    const proto = resolveProtocol(site);

    await setControl('#main_api', 'openai', 'change');

    if (proto === 'openai') {
        await setControl('#chat_completion_source', 'custom', 'change');
        await setControl('#custom_api_url_text', site.url, 'input');
        await setControl('#custom_model_id', model, 'input');
        await ensureSecret('api_key_custom', site);
    } else {
        const isClaude = proto === 'claude';
        await setControl('#chat_completion_source', isClaude ? 'claude' : 'makersuite', 'change');
        const officialHost = isClaude ? 'api.anthropic.com' : 'generativelanguage.googleapis.com';
        if (hostOf(site.url) === officialHost) {
            await setControl('#openai_reverse_proxy', '', 'input');
            await setControl('#openai_proxy_password', '', 'input');
            await ensureSecret(isClaude ? 'api_key_claude' : 'api_key_makersuite', site);
        } else {
            await setControl('#openai_reverse_proxy', site.url, 'input');
            await setControl('#openai_proxy_password', site.key, 'input');
        }
        const sel = isClaude ? '#model_claude_select' : '#model_google_select';
        ensureOption(sel, model);
        await setControl(sel, model, 'change');
    }

    globalThis.jQuery('#api_button_openai').trigger('click');
}

/* ---------------- 获取模型列表 ---------------- */

async function getJson(url, headers = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
        const res = await fetch(url, { method: 'GET', headers, signal: ctrl.signal });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            let msg = text;
            try {
                const j = JSON.parse(text);
                msg = j?.error?.message || j?.message || text;
            } catch { /* 非 JSON */ }
            throw new Error(`HTTP ${res.status}${msg ? '：' + String(msg).slice(0, 160) : ''}`);
        }
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

function parseOpenAIModels(r) {
    const arr = Array.isArray(r) ? r : (r?.data || r?.models || []);
    return arr.map((m) => (typeof m === 'string' ? m : (m?.id || m?.name))).filter(Boolean).map(String);
}

async function fetchModelList(d) {
    const base = d.url.trim().replace(/\/+$/, '');
    if (!base) throw new Error('请先填写接口地址');
    const proto = resolveProtocol(d);

    if (proto === 'gemini') {
        const r = await getJson(`${base}/v1beta/models?pageSize=1000&key=${encodeURIComponent(d.key)}`);
        return (r?.models || [])
            .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
            .map((m) => String(m.name).replace(/^models\//, ''));
    }

    if (proto === 'claude') {
        const r = await getJson(`${base}/models?limit=1000`, {
            'x-api-key': d.key,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
        });
        return parseOpenAIModels(r);
    }

    const headers = d.key ? { Authorization: `Bearer ${d.key}` } : {};
    try {
        return parseOpenAIModels(await getJson(`${base}/models`, headers));
    } catch (err) {
        if (/\/v\d+$/.test(base)) throw err;
        const list = parseOpenAIModels(await getJson(`${base}/v1/models`, headers));
        d.url = `${base}/v1`;
        setField('url', d.url);
        toast('info', '已自动在接口地址后补上 /v1');
        return list;
    }
}

function describeError(err) {
    if (err?.name === 'AbortError') return '请求超时';
    if (err instanceof TypeError) return '网络请求失败，可能是地址错误，或该站点不允许跨域（CORS）访问。';
    return err?.message || String(err);
}

/* ---------------- 打开 / 关闭 ---------------- */

function resetState() {
    Object.assign(state, {
        page: 'list',
        search: '',
        multi: false,
        selected: new Set(),
        sheet: null,
        draft: null,
        draftSnapshot: '',
        copyFrom: null,
        pickerSearch: '',
        pickerItems: [],
        fetching: false,
        applying: false,
    });
}

function openManager() {
    globalThis.jQuery?.('#extensionsMenu').hide();
    if (root) return;
    resetState();
    root = document.createElement('div');
    root.id = 'amx-root';
    root.className = 'amx-root';
    root.innerHTML = `
        <div class="amx-backdrop" data-amx="exit"></div>
        <div class="amx-panel" role="dialog" aria-modal="true" aria-label="API 管理器"></div>
        <div class="amx-sheet-layer"></div>`;
    document.body.appendChild(root);

    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('keydown', onRootKeydown);
    root.addEventListener('pointerdown', onPointerDown);
    root.addEventListener('pointermove', onPointerMove, { passive: false });
    root.addEventListener('pointerup', onPointerUp);
    root.addEventListener('pointercancel', onPointerUp);
    root.addEventListener('touchmove', onTouchMove, { passive: false });
    root.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('keydown', onGlobalKey, true);

    renderPage();
}

function closeManager() {
    if (!root) return;
    endSort(false);
    document.removeEventListener('keydown', onGlobalKey, true);
    root.remove();
    root = null;
    drag = null;
    openSwipeEl = null;
}

const isDirty = () => !!state.draft && JSON.stringify(state.draft) !== state.draftSnapshot;

async function leaveForm() {
    if (isDirty() && !(await confirmBox('有未保存的修改，确定放弃吗？'))) return;
    state.page = 'list';
    state.draft = null;
    state.copyFrom = null;
    renderPage();
}

async function requestClose() {
    if (state.page === 'form' && isDirty() && !(await confirmBox('有未保存的修改，确定放弃并退出吗？'))) return;
    closeManager();
}

function goBack() {
    if (state.sheet) return closeSheet();
    if (state.page === 'form') return leaveForm();
    if (state.multi) return exitMulti();
    closeManager();
}

/* ---------------- 渲染：列表页 ---------------- */

function headerHtml(title, right = '') {
    return `
    <header class="amx-header">
        <button type="button" class="amx-hbtn" data-amx="back"><i class="fa-solid fa-chevron-left"></i><span>返回</span></button>
        <div class="amx-title">${esc(title)}</div>
        <div class="amx-header-right">${right}</div>
    </header>`;
}

function listPageHtml() {
    const newBtn = state.multi ? '' :
        '<button type="button" class="menu_button amx-new-btn" data-amx="new"><i class="fa-solid fa-plus"></i><span>新建</span></button>';
    const multiBtn = !state.multi && getSettings().sites.length
        ? '<button type="button" class="amx-hbtn" data-amx="multi"><i class="fa-regular fa-square-check"></i><span>多选</span></button>'
        : '';
    return `
        ${headerHtml(state.multi ? '选择站点' : 'API 管理器', multiBtn)}
        <div class="amx-searchbar">
            <div class="amx-search-wrap">
                <i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" class="text_pole amx-search-input" data-amx-input="search"
                    placeholder="搜索模型或站点" value="${esc(state.search)}"
                    autocomplete="off" autocapitalize="off" spellcheck="false">
            </div>
            ${newBtn}
        </div>
        <div class="amx-list" role="list"></div>
        <div class="amx-multibar-slot"></div>`;
}

function modelHtml(site, model, index) {
    const s = getSettings();
    const active = s.active?.siteId === site.id && s.active?.model === model;
    const sid = esc(site.id);
    return `
    <div class="amx-swipe${active ? ' amx-active' : ''}">
        <button type="button" class="amx-swipe-del" data-amx="del-model" data-site="${sid}" data-index="${index}" aria-label="删除模型" tabindex="-1">
            <i class="fa-solid fa-trash-can"></i>
        </button>
        <div class="amx-swipe-content" data-amx="apply" data-site="${sid}" data-index="${index}" role="button" tabindex="0" title="${esc(model)}">
            <span class="amx-model-name">${esc(model)}</span>
            ${active ? '<i class="fa-solid fa-circle-check amx-active-mark" title="当前使用中"></i>' : ''}
            <button type="button" class="amx-icon-btn amx-info-btn" data-amx="model-info" data-site="${sid}" data-index="${index}" aria-label="详情">
                <i class="fa-solid fa-circle-info"></i>
            </button>
        </div>
    </div>`;
}

function siteHtml(site, models, expanded) {
    const s = getSettings();
    const isDefault = s.defaultSiteId === site.id;
    const selected = state.selected.has(site.id);
    const sid = esc(site.id);
    const lead = state.multi
        ? `<i class="fa-regular ${selected ? 'fa-square-check' : 'fa-square'} amx-check"></i>`
        : `<i class="fa-solid fa-chevron-${expanded ? 'down' : 'right'} amx-chevron"></i>`;
    const showModels = !state.multi && expanded;
    const modelsHtml = models.length
        ? models.map(({ m, i }) => modelHtml(site, m, i)).join('')
        : '<div class="amx-empty amx-empty-small">这个站点还没有模型，点右侧「⋯」→「编辑」添加</div>';

    return `
    <section class="amx-site${selected ? ' amx-selected' : ''}" role="listitem" data-site-id="${sid}">
        <div class="amx-site-row">
            <button type="button" class="amx-site-main" data-amx="${state.multi ? 'select-site' : 'toggle-site'}" data-site="${sid}" aria-expanded="${showModels}">
                ${lead}
                <span class="amx-site-text">
                    <span class="amx-site-name"><span class="amx-ellipsis">${esc(site.name)}</span>${isDefault ? '<span class="amx-badge">默认</span>' : ''}</span>
                    <span class="amx-site-sub">${esc(PROTOCOLS[resolveProtocol(site)])} · ${site.models.length} 个模型</span>
                </span>
            </button>
            ${state.multi ? '' : `<button type="button" class="amx-icon-btn" data-amx="site-menu" data-site="${sid}" aria-label="更多操作"><i class="fa-solid fa-ellipsis"></i></button>`}
        </div>
        ${showModels ? `<div class="amx-models">${modelsHtml}</div>` : ''}
    </section>`;
}

function renderList() {
    const listEl = root?.querySelector('.amx-list');
    if (!listEl) return;
    openSwipeEl = null;
    const s = getSettings();
    const q = state.search.trim().toLowerCase();
    const sites = sortedSites();

    if (!sites.length) {
        listEl.innerHTML = '<div class="amx-empty">还没有保存任何站点。<br>点击搜索框旁的「新建」添加第一个 API 站点。</div>';
        renderMultiBar();
        return;
    }

    const html = [];
    for (const site of sites) {
        const nameHit = !!q && site.name.toLowerCase().includes(q);
        const models = site.models
            .map((m, i) => ({ m, i }))
            .filter(({ m }) => !q || nameHit || m.toLowerCase().includes(q));
        if (q && !nameHit && !models.length) continue;
        html.push(siteHtml(site, models, q ? true : !s.collapsed[site.id]));
    }
    listEl.innerHTML = html.join('') || `<div class="amx-empty">没有匹配「${esc(state.search)}」的模型或站点</div>`;
    renderMultiBar();
}

function renderMultiBar() {
    const slot = root?.querySelector('.amx-multibar-slot');
    if (!slot) return;
    if (!state.multi) { slot.innerHTML = ''; return; }
    const total = getSettings().sites.length;
    const n = state.selected.size;
    slot.innerHTML = `
    <div class="amx-multibar">
        <span class="amx-muted amx-grow">已选 ${n}/${total}</span>
        <button type="button" class="menu_button amx-btn" data-amx="multi-all">${n === total && total ? '全不选' : '全选'}</button>
        <button type="button" class="menu_button amx-btn amx-danger" data-amx="multi-delete" ${n ? '' : 'disabled'}>删除</button>
        <button type="button" class="menu_button amx-btn" data-amx="multi-cancel">完成</button>
    </div>`;
}

function enterMulti() {
    state.sheet = null;
    renderSheet();
    state.multi = true;
    state.selected = new Set();
    renderPage();
}

function exitMulti() {
    state.multi = false;
    state.selected.clear();
    renderPage();
}

/* ---------------- 渲染：编辑页 ---------------- */

function newDraft(site) {
    const d = site ? clone(site) : {
        id: '',
        name: '',
        provider: 'custom',
        protocol: 'auto',
        url: '',
        key: '',
        models: [],
        availableModels: [],
    };
    d.models ??= [];
    d.availableModels ??= [];
    return d;
}

function openForm(site) {
    state.draft = newDraft(site);
    state.draftSnapshot = JSON.stringify(state.draft);
    state.copyFrom = null;
    state.page = 'form';
    state.sheet = null;
    renderSheet();
    renderPage();
}

// 复制：打开预填好的「新建站点」页面，点保存后才真正创建
function openCopyForm(site) {
    const d = newDraft(site);
    d.id = '';                    // 没有 id，保存时按新建处理
    d.name = `${site.name} 副本`;
    d.models = [];                // 模型留空，重新选择；想连模型一起复制就删掉这一行
    state.draft = d;
    state.draftSnapshot = JSON.stringify(d);
    state.copyFrom = site.id;
    state.page = 'form';
    state.sheet = null;
    renderSheet();
    renderPage();
}

function formPageHtml() {
    const d = state.draft;
    const providerOpts = Object.entries(PROVIDERS)
        .map(([k, v]) => `<option value="${k}"${d.provider === k ? ' selected' : ''}>${esc(v.label)}</option>`).join('');
    const protoOpts = Object.entries(PROTOCOLS)
        .map(([k, v]) => `<option value="${k}"${d.protocol === k ? ' selected' : ''}>${esc(v)}</option>`).join('');
    const exitBtn = '<button type="button" class="amx-hbtn" data-amx="exit" aria-label="退出"><span>退出</span><i class="fa-solid fa-xmark"></i></button>';

    return `
    ${headerHtml(d.id ? '编辑站点' : '新建站点', exitBtn)}
    <div class="amx-form">
        <label class="amx-field">
            <span class="amx-label">名称</span>
            <input type="text" class="text_pole" data-field="name" value="${esc(d.name)}" placeholder="配置名称" maxlength="60" autocomplete="off">
        </label>
        <label class="amx-field">
            <span class="amx-label">服务提供方</span>
            <select class="text_pole" data-field="provider">${providerOpts}</select>
            <small class="amx-hint">官方直连选对应厂商；中转站或其它 OpenAI 兼容服务选「自定义 / 中转站」。</small>
        </label>
        <label class="amx-field">
            <span class="amx-label">协议</span>
            <select class="text_pole" data-field="protocol">${protoOpts}</select>
            <small class="amx-hint" data-amx-hint="protocol"></small>
        </label>
        <label class="amx-field">
            <span class="amx-label">接口地址</span>
            <input type="url" class="text_pole" data-field="url" value="${esc(d.url)}" inputmode="url"
                autocomplete="off" autocapitalize="off" spellcheck="false">
            <small class="amx-hint" data-amx-hint="url"></small>
        </label>
        <div class="amx-field">
            <span class="amx-label">API 密钥</span>
            <div class="amx-inline">
                <input type="password" class="text_pole" data-field="key" value="${esc(d.key)}" placeholder="sk-..."
                    autocomplete="new-password" autocapitalize="off" spellcheck="false">
                <button type="button" class="menu_button amx-btn amx-square" data-amx="toggle-key" aria-label="显示或隐藏密钥">
                    <i class="fa-solid fa-eye"></i>
                </button>
            </div>
        </div>
        <div class="amx-field">
            <span class="amx-label">模型</span>
            <button type="button" class="text_pole amx-picker-trigger" data-amx="open-picker">
                <span data-amx-hint="models"></span><i class="fa-solid fa-caret-down"></i>
            </button>
            <div class="amx-chips" data-amx-hint="chips"></div>
        </div>
    </div>
    <div class="amx-footer">
        <button type="button" class="menu_button amx-btn amx-primary" data-amx="save">保存</button>
    </div>`;
}

function setField(name, value) {
    const el = root?.querySelector(`[data-field="${name}"]`);
    if (el) el.value = value;
}

function updateFormDerived() {
    const d = state.draft;
    if (!d || !root) return;
    const proto = resolveProtocol(d);

    const ph = root.querySelector('[data-amx-hint="protocol"]');
    if (ph) ph.textContent = d.protocol === 'auto' ? `自动检测结果：${PROTOCOLS[proto]}` : '';

    const uh = root.querySelector('[data-amx-hint="url"]');
    if (uh) uh.textContent = URL_HINTS[proto];

    const urlInput = root.querySelector('[data-field="url"]');
    if (urlInput) urlInput.placeholder = PROVIDERS[d.provider]?.url || 'https://example.com/v1';

    const mh = root.querySelector('[data-amx-hint="models"]');
    if (mh) mh.textContent = d.models.length ? `已选 ${d.models.length} 个模型` : '点击选择模型';

    const chips = root.querySelector('[data-amx-hint="chips"]');
    if (chips) {
        const shown = d.models.slice(0, 8).map((m) => `<span class="amx-chip" title="${esc(m)}">${esc(m)}</span>`);
        if (d.models.length > 8) shown.push(`<span class="amx-chip">+${d.models.length - 8}</span>`);
        chips.innerHTML = shown.join('');
    }
}

function saveDraft() {
    const d = state.draft;
    if (!d) return;
    d.name = d.name.trim();
    d.url = d.url.trim().replace(/\/+$/, '');
    d.key = d.key.trim();
    if (!d.name) {
        toast('warning', '请填写名称');
        root?.querySelector('[data-field="name"]')?.focus();
        return;
    }
    if (!/^https?:\/\/[^\s]+$/i.test(d.url)) return toast('warning', '接口地址需要以 http:// 或 https:// 开头');
    if (!d.models.length) toast('info', '还没有选择模型，之后可以再编辑添加');

    const s = getSettings();
    const data = {
        id: d.id || uid(),
        name: d.name,
        provider: d.provider,
        protocol: d.protocol,
        url: d.url,
        key: d.key,
        models: [...new Set(d.models)],
        availableModels: [...new Set(d.availableModels)],
    };
    const idx = s.sites.findIndex((x) => x.id === data.id);
    if (idx >= 0) {
        s.sites[idx] = data;
    } else {
        // 复制出来的新站点插到源站点后面，普通新建放到最后
        const src = state.copyFrom ? s.sites.findIndex((x) => x.id === state.copyFrom) : -1;
        if (src >= 0) s.sites.splice(src + 1, 0, data);
        else s.sites.push(data);
    }
    state.copyFrom = null;

    if (s.active?.siteId === data.id) {
        if (!data.models.includes(s.active.model)) s.active = null;
        else toast('info', '这是正在使用的站点，重新点一下模型即可让新配置生效');
    }
    save();
    state.page = 'list';
    state.draft = null;
    renderPage();
    toast('success', `已保存「${data.name}」`);
}

/* ---------------- 底部弹层：操作菜单 / 模型选择 ---------------- */

function actionSheetHtml() {
    const site = findSite(state.sheet.siteId);
    if (!site) return '';
    const s = getSettings();
    const isDefault = s.defaultSiteId === site.id;
    const isTop = s.sites[0]?.id === site.id;
    return `
    <div class="amx-sheet-backdrop" data-amx="close-sheet"></div>
    <div class="amx-sheet" role="menu">
        <div class="amx-sheet-handle"></div>
        <div class="amx-sheet-title">${esc(site.name)}</div>
        <button type="button" class="amx-action" data-amx="act-pin" ${isTop ? 'disabled' : ''}>${isTop ? '已在顶部' : '置顶'}</button>
        <button type="button" class="amx-action" data-amx="act-default">${isDefault ? '取消默认' : '设为默认'}</button>
        <button type="button" class="amx-action" data-amx="act-edit">编辑</button>
        <button type="button" class="amx-action" data-amx="act-copy">复制</button>
        <div class="amx-sep"></div>
        <button type="button" class="amx-action amx-danger" data-amx="act-delete">删除</button>
        <button type="button" class="amx-action amx-muted" data-amx="close-sheet">取消</button>
    </div>`;
}

function pickerSheetHtml() {
    return `
    <div class="amx-sheet-backdrop" data-amx="close-sheet"></div>
    <div class="amx-sheet amx-sheet-picker">
        <div class="amx-sheet-handle"></div>
        <div class="amx-sheet-title">模型 <span class="amx-muted" data-amx-hint="pick-count"></span></div>
        <div class="amx-picker-tools">
            <div class="amx-search-wrap amx-grow">
                <i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" class="text_pole" data-amx-input="picker-search" placeholder="搜索模型..."
                    autocomplete="off" autocapitalize="off" spellcheck="false">
            </div>
            <button type="button" class="menu_button amx-btn" data-amx="fetch-models"><i class="fa-solid fa-rotate"></i><span>获取列表</span></button>
        </div>
        <div class="amx-picker-list"></div>
        <div class="amx-sheet-footer">
            <button type="button" class="menu_button amx-btn amx-primary" data-amx="close-sheet">完成</button>
        </div>
    </div>`;
}

function renderSheet() {
    const layer = root?.querySelector('.amx-sheet-layer');
    if (!layer) return;
    if (!state.sheet) { layer.innerHTML = ''; return; }
    layer.innerHTML = state.sheet.type === 'actions' ? actionSheetHtml() : pickerSheetHtml();
    if (state.sheet.type === 'picker') {
        updateFetchBtn();
        renderPickerList();
    }
}

function closeSheet() {
    state.sheet = null;
    renderSheet();
    if (state.page === 'form') updateFormDerived();
}

function openPicker() {
    state.sheet = { type: 'picker' };
    state.pickerSearch = '';
    renderSheet();
    const d = state.draft;
    if (!d.availableModels.length && d.url.trim()) doFetch();
}

function renderPickerList() {
    const box = root?.querySelector('.amx-picker-list');
    const d = state.draft;
    if (!box || !d) return;
    const q = state.pickerSearch.trim().toLowerCase();
    state.pickerItems = [...new Set([...d.models, ...d.availableModels])]
        .sort((a, b) => a.localeCompare(b))
        .filter((m) => !q || m.toLowerCase().includes(q));
    const selected = new Set(d.models);

    if (!state.pickerItems.length) {
        box.innerHTML = state.fetching
            ? '<div class="amx-empty"><i class="fa-solid fa-spinner fa-spin"></i> 正在获取模型列表…</div>'
            : `<div class="amx-empty">${q ? '没有匹配的模型' : '暂无模型。点「获取列表」从接口读取。'}</div>`;
    } else {
        box.innerHTML = state.pickerItems.map((m, i) => {
            const on = selected.has(m);
            return `<button type="button" class="amx-pick-row${on ? ' amx-picked' : ''}" data-amx="pick" data-index="${i}" aria-pressed="${on}">
                <span class="amx-model-name">${esc(m)}</span>
                <i class="fa-solid ${on ? 'fa-circle-minus' : 'fa-circle-plus'} amx-pick-icon"></i>
            </button>`;
        }).join('');
    }
    updatePickerCount();
}

function updatePickerCount() {
    const el = root?.querySelector('[data-amx-hint="pick-count"]');
    if (el && state.draft) el.textContent = `已选 ${state.draft.models.length}`;
}

function updateFetchBtn() {
    const btn = root?.querySelector('[data-amx="fetch-models"]');
    if (!btn) return;
    btn.disabled = state.fetching;
    btn.querySelector('i').className = state.fetching ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-rotate';
}

function togglePick(index, el) {
    const d = state.draft;
    const m = state.pickerItems[index];
    if (!d || m === undefined) return;
    const pos = d.models.indexOf(m);
    if (pos >= 0) d.models.splice(pos, 1);
    else d.models.push(m);
    const on = pos < 0;
    el.classList.toggle('amx-picked', on);
    el.setAttribute('aria-pressed', String(on));
    el.querySelector('.amx-pick-icon').className = `fa-solid ${on ? 'fa-circle-minus' : 'fa-circle-plus'} amx-pick-icon`;
    updatePickerCount();
    updateFormDerived();
}

async function doFetch() {
    const d = state.draft;
    if (!d || state.fetching) return;
    state.fetching = true;
    updateFetchBtn();
    renderPickerList();
    try {
        const list = await fetchModelList(d);
        d.availableModels = [...new Set(list)];
        toast('success', `获取到 ${d.availableModels.length} 个模型`);
    } catch (err) {
        console.warn(LOG, err);
        toast('error', `获取模型列表失败：${describeError(err)}`);
    } finally {
        state.fetching = false;
        updateFetchBtn();
        renderPickerList();
    }
}

/* ---------------- 页面切换 ---------------- */

function renderPage() {
    const panel = root?.querySelector('.amx-panel');
    if (!panel) return;
    openSwipeEl = null;
    panel.innerHTML = state.page === 'form' ? formPageHtml() : listPageHtml();
    if (state.page === 'list') renderList();
    else updateFormDerived();
}

/* ---------------- 列表操作 ---------------- */

async function applyFromList(siteId, index) {
    if (state.multi || state.applying) return;
    const site = findSite(siteId);
    const model = site?.models[index];
    if (!model) return;
    state.applying = true;
    try {
        await applyToSillyTavern(site, model);
        const s = getSettings();
        s.active = { siteId, model };
        save();
        toast('success', `已切换到 ${site.name} / ${model}`);
        closeManager();
    } finally {
        state.applying = false;
    }
}

function showModelInfo(siteId, index) {
    const site = findSite(siteId);
    const model = site?.models[index];
    if (!model) return;
    toast('info', `模型：${model}\n站点：${site.name}\n协议：${PROTOCOLS[resolveProtocol(site)]}\n地址：${site.url}`);
}

function deleteModel(siteId, index) {
    const site = findSite(siteId);
    const model = site?.models[index];
    if (!model) return;
    site.models.splice(index, 1);
    const s = getSettings();
    if (s.active?.siteId === siteId && s.active?.model === model) s.active = null;
    save();
    renderList();
    toast('info', `已删除模型 ${model}`);
}

async function deleteSites(ids) {
    const s = getSettings();
    const set = new Set(ids);
    s.sites = s.sites.filter((x) => !set.has(x.id));
    if (set.has(s.defaultSiteId)) s.defaultSiteId = null;
    if (s.active && set.has(s.active.siteId)) s.active = null;
    for (const id of set) delete s.collapsed[id];
    save();
}

async function handleSheetAction(action) {
    const s = getSettings();
    const site = findSite(state.sheet?.siteId);
    if (!site) return closeSheet();

    switch (action) {
        case 'act-pin': {
            const i = s.sites.indexOf(site);
            if (i > 0) {
                s.sites.splice(i, 1);
                s.sites.unshift(site);
                save();
            }
            closeSheet();
            renderList();
            root?.querySelector('.amx-list')?.scrollTo({ top: 0 });
            toast('success', `已将「${site.name}」置顶`);
            break;
        }
        case 'act-default':
            s.defaultSiteId = s.defaultSiteId === site.id ? null : site.id;
            save();
            closeSheet();
            renderList();
            break;
        case 'act-edit':
            openForm(site);
            break;
        case 'act-copy':
            openCopyForm(site);
            break;
        case 'act-delete':
            if (!(await confirmBox(`确定删除站点「${site.name}」及其中的 ${site.models.length} 个模型吗？此操作无法撤销。`))) return;
            await deleteSites([site.id]);
            closeSheet();
            renderPage();
            toast('info', `已删除「${site.name}」`);
            break;
    }
}

/* ---------------- 事件处理 ---------------- */

async function onClick(e) {
    if (Date.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
        return;
    }
    const el = e.target.closest('[data-amx]');

    // 有展开的滑动行时，点其它任意位置先收起
    if (openSwipeEl && !(el?.dataset.amx === 'del-model' && el.parentElement === openSwipeEl)) {
        closeSwipe();
        if (!el || ['apply', 'model-info'].includes(el.dataset.amx)) return;
    }
    if (!el) return;

    const action = el.dataset.amx;
    const siteId = el.dataset.site;
    const index = Number(el.dataset.index);
    const s = getSettings();

    try {
        switch (action) {
            case 'back': await goBack(); break;
            case 'exit': await requestClose(); break;
            case 'new': openForm(null); break;
            case 'multi': enterMulti(); break;
            case 'toggle-site':
                if (state.search.trim()) break;
                s.collapsed[siteId] = !s.collapsed[siteId];
                save();
                renderList();
                break;
            case 'select-site':
                if (state.selected.has(siteId)) state.selected.delete(siteId);
                else state.selected.add(siteId);
                renderList();
                break;
            case 'site-menu':
                state.sheet = { type: 'actions', siteId };
                renderSheet();
                break;
            case 'apply': await applyFromList(siteId, index); break;
            case 'model-info': showModelInfo(siteId, index); break;
            case 'del-model': deleteModel(siteId, index); break;
            case 'close-sheet': closeSheet(); break;
            case 'act-pin':
            case 'act-default':
            case 'act-edit':
            case 'act-copy':
            case 'act-delete':
                await handleSheetAction(action);
                break;
            case 'multi-all': {
                const all = s.sites.map((x) => x.id);
                state.selected = state.selected.size === all.length ? new Set() : new Set(all);
                renderList();
                break;
            }
            case 'multi-delete': {
                const n = state.selected.size;
                if (!n || !(await confirmBox(`确定删除选中的 ${n} 个站点吗？此操作无法撤销。`))) break;
                await deleteSites([...state.selected]);
                toast('info', `已删除 ${n} 个站点`);
                exitMulti();
                break;
            }
            case 'multi-cancel': exitMulti(); break;
            case 'toggle-key': {
                const input = root.querySelector('[data-field="key"]');
                const show = input.type === 'password';
                input.type = show ? 'text' : 'password';
                el.querySelector('i').className = `fa-solid ${show ? 'fa-eye-slash' : 'fa-eye'}`;
                break;
            }
            case 'open-picker': openPicker(); break;
            case 'fetch-models': await doFetch(); break;
            case 'pick': togglePick(index, el); break;
            case 'save': saveDraft(); break;
        }
    } catch (err) {
        console.error(LOG, err);
        toast('error', err?.message || String(err));
    }
}

function onInput(e) {
    const t = e.target;
    const kind = t.dataset.amxInput;
    if (kind === 'search') { state.search = t.value; renderList(); return; }
    if (kind === 'picker-search') { state.pickerSearch = t.value; renderPickerList(); return; }
    const f = t.dataset.field;
    if (f && state.draft && f !== 'provider' && f !== 'protocol') {
        state.draft[f] = t.value;
        if (f === 'url') updateFormDerived();
    }
}

function onChange(e) {
    const t = e.target;
    const f = t.dataset.field;
    const d = state.draft;
    if (!d || !f) return;
    if (f === 'provider') {
        const prev = PROVIDERS[d.provider];
        const next = PROVIDERS[t.value];
        d.provider = t.value;
        if (!d.url.trim() || d.url.trim() === (prev?.url || '')) {
            d.url = next.url;
            setField('url', next.url);
        }
        d.protocol = next.protocol;
        setField('protocol', next.protocol);
        updateFormDerived();
    } else if (f === 'protocol') {
        d.protocol = t.value;
        updateFormDerived();
    }
}

function onRootKeydown(e) {
    if (e.key === 'Escape') return; // 由 onGlobalKey 处理
    e.stopPropagation(); // 防止在本扩展输入框里打字时触发酒馆快捷键
    if (e.key !== 'Enter') return;
    const t = e.target;
    if (t.classList?.contains('amx-swipe-content')) {
        e.preventDefault();
        applyFromList(t.dataset.site, Number(t.dataset.index)).catch((err) => toast('error', err.message));
    }
}

function onGlobalKey(e) {
    if (!root || e.key !== 'Escape') return;
    if (document.querySelector('dialog[open]')) return; // 酒馆确认弹窗在最上层时交给它处理
    e.preventDefault();
    e.stopPropagation();
    if (sortDrag) { endSort(false); return; }
    goBack();
}

/* ---------------- 向左滑动删除 ---------------- */

function openSwipe(wrap) {
    wrap.style.setProperty('--amx-off', `${SWIPE_WIDTH}px`);
    wrap.classList.add('amx-open');
    openSwipeEl = wrap;
}

function closeSwipe(wrap = openSwipeEl) {
    if (!wrap) return;
    wrap.style.setProperty('--amx-off', '0px');
    wrap.classList.remove('amx-open');
    if (openSwipeEl === wrap) openSwipeEl = null;
}

function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest('.amx-site-main')) {
        startSortPress(e);
        return;
    }
    const content = e.target.closest('.amx-swipe-content');
    if (!content || state.multi) return;
    const wrap = content.parentElement;
    drag = {
        wrap,
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        base: wrap === openSwipeEl ? SWIPE_WIDTH : 0,
        off: null,
        mode: null,
    };
}

function onPointerMove(e) {
    if (sortDrag && e.pointerId === sortDrag.id) {
        moveSort(e);
        return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.mode) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        drag.mode = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'h' : 'v';
        if (drag.mode === 'v') { drag = null; return; }
        if (openSwipeEl && openSwipeEl !== drag.wrap) closeSwipe();
        drag.wrap.classList.add('amx-dragging');
        try { drag.wrap.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    }
    e.preventDefault();
    // 手指向左（dx 为负）时偏移变大，删除键从右侧露出；向右滑则收回
    drag.off = Math.max(0, Math.min(SWIPE_WIDTH, drag.base - dx));
    drag.wrap.style.setProperty('--amx-off', `${drag.off}px`);
}

function onPointerUp(e) {
    if (sortDrag && e.pointerId === sortDrag.id) {
        endSort(e.type === 'pointerup');
        return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (d.mode !== 'h') return;
    d.wrap.classList.remove('amx-dragging');
    suppressClickUntil = Date.now() + 350;
    if ((d.off ?? d.base) > SWIPE_WIDTH / 2) openSwipe(d.wrap);
    else closeSwipe(d.wrap);
}

/* ---------------- 长按拖动排序站点 ---------------- */

function startSortPress(e) {
    if (state.page !== 'list' || state.multi || state.search.trim() || sortDrag) return;
    const section = e.target.closest('.amx-site');
    if (!section) return;
    sortDrag = {
        section,
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        lastY: e.clientY,
        active: false,
        timer: setTimeout(activateSort, LONG_PRESS_MS),
    };
}

function activateSort() {
    const d = sortDrag;
    if (!d || d.active) return;
    const list = root?.querySelector('.amx-list');
    if (!list || !d.section.isConnected) { sortDrag = null; return; }
    const items = [...list.querySelectorAll('.amx-site')];
    const from = items.indexOf(d.section);
    if (from < 0 || items.length < 2) { sortDrag = null; return; }

    closeSwipe();
    const gap = parseFloat(getComputedStyle(list).rowGap) || 10;
    Object.assign(d, {
        active: true,
        list,
        items,
        from,
        to: from,
        startScroll: list.scrollTop,
        boxes: items.map((el) => ({ top: el.offsetTop, h: el.offsetHeight })),
    });
    d.shift = d.boxes[from].h + gap;
    list.classList.add('amx-sorting');
    d.section.classList.add('amx-dragging-site');
    try { navigator.vibrate?.(15); } catch { /* 部分设备不支持 */ }
    d.raf = requestAnimationFrame(sortTick);
}

function moveSort(e) {
    const d = sortDrag;
    if (!d.active) {
        // 长按计时期间手指移动过多，当作普通滚动
        if (Math.abs(e.clientX - d.x) > 8 || Math.abs(e.clientY - d.y) > 8) endSort(false);
        return;
    }
    e.preventDefault();
    d.lastY = e.clientY;
    layoutSort();
}

function layoutSort() {
    const d = sortDrag;
    if (!d?.active) return;
    const b = d.boxes;
    const from = d.from;
    const last = b[b.length - 1];
    let dy = d.lastY - d.y + (d.list.scrollTop - d.startScroll);
    // 限制在列表内容范围内，避免把滚动区域越撑越大
    dy = Math.max(b[0].top - b[from].top, Math.min(last.top + last.h - (b[from].top + b[from].h), dy));

    const center = b[from].top + b[from].h / 2 + dy;
    let to = from;
    for (let i = from + 1; i < b.length; i++) if (center > b[i].top + b[i].h / 2) to = i;
    for (let i = from - 1; i >= 0; i--) if (center < b[i].top + b[i].h / 2) to = i;
    d.to = to;

    d.items.forEach((el, i) => {
        if (i === from) { el.style.transform = `translateY(${dy}px)`; return; }
        let s = 0;
        if (from < i && i <= to) s = -d.shift;
        else if (to <= i && i < from) s = d.shift;
        el.style.transform = s ? `translateY(${s}px)` : '';
    });
}

function sortTick() {
    const d = sortDrag;
    if (!d?.active) return;
    // 手指靠近列表上下边缘时自动滚动
    const r = d.list.getBoundingClientRect();
    const edge = 56;
    let v = 0;
    if (d.lastY < r.top + edge) v = -Math.ceil((r.top + edge - d.lastY) / 6);
    else if (d.lastY > r.bottom - edge) v = Math.ceil((d.lastY - (r.bottom - edge)) / 6);
    if (v) {
        const before = d.list.scrollTop;
        d.list.scrollTop += v;
        if (d.list.scrollTop !== before) layoutSort();
    }
    d.raf = requestAnimationFrame(sortTick);
}

function endSort(commit) {
    const d = sortDrag;
    sortDrag = null;
    if (!d) return;
    clearTimeout(d.timer);
    if (!d.active) return;

    cancelAnimationFrame(d.raf);
    suppressClickUntil = Date.now() + 400;
    d.list.classList.remove('amx-sorting');
    d.section.classList.remove('amx-dragging-site');

    if (commit && d.to !== d.from) {
        const s = getSettings();
        const ids = d.items.map((el) => el.dataset.siteId);
        const [moved] = ids.splice(d.from, 1);
        ids.splice(d.to, 0, moved);
        const map = new Map(s.sites.map((x) => [x.id, x]));
        const ordered = ids.map((id) => map.get(id)).filter(Boolean);
        s.sites = [...ordered, ...s.sites.filter((x) => !ordered.includes(x))];
        save();
    }

    const top = d.list.scrollTop;
    renderList();
    const list = root?.querySelector('.amx-list');
    if (list) list.scrollTop = top;
}

function onTouchMove(e) {
    // 拖动排序时阻止页面跟着滚动
    if (sortDrag?.active && e.cancelable) e.preventDefault();
}

function onContextMenu(e) {
    // 安卓长按会弹出系统菜单，排序时屏蔽
    if (sortDrag || e.target.closest?.('.amx-site-main')) e.preventDefault();
}

/* ---------------- 魔法棒菜单入口 ---------------- */

function addWandButton(retry = 0) {
    if (document.getElementById('amx_wand_button')) return;
    const menu = document.getElementById('extensionsMenu');
    if (!menu) {
        if (retry < 20) setTimeout(() => addWandButton(retry + 1), 500);
        else console.warn(LOG, '未找到 #extensionsMenu，无法添加菜单按钮');
        return;
    }
    const btn = document.createElement('div');
    btn.id = 'amx_wand_button';
    btn.className = 'list-group-item flex-container flexGap5 interactable';
    btn.tabIndex = 0;
    btn.title = '打开 API 管理器';
    btn.innerHTML = '<div class="fa-solid fa-plug extensionsMenuExtensionButton"></div><span>API 管理器</span>';
    btn.addEventListener('click', openManager);
    btn.addEventListener('keydown', (e) => { if (e.key === 'Enter') openManager(); });
    menu.appendChild(btn);
}

jQuery(() => {
    getSettings();
    addWandButton();
});
