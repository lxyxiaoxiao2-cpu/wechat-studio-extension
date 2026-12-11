const EXT_ID = 'wechat-studio-extension';
const CARD_KEY = 'wechat_studio_episodes';
const EXTENSION_KEY = 'wechat_studio_extension';
let modal;
let frame;
let pendingSnapshot = null;

function context() { return SillyTavern.getContext(); }
function el(tag, attrs = {}, html = '') {
    const node = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
    if (html) node.innerHTML = html;
    return node;
}

function ensureModal() {
    if (modal) return modal;
    modal = el('div', { id: 'wx-studio-modal', class: 'wx-studio-modal' });
    const shell = el('div', { class: 'wx-studio-shell' });
    const bar = el('div', { class: 'wx-studio-toolbar' });
    bar.innerHTML = `
      <div class="wx-studio-brand"><strong>微信番外工作台</strong><span>独立剧情 · 不自动同步正篇</span></div>
      <div class="wx-studio-actions">
        <button data-action="import-chat">从正篇选取消息</button>
        <button data-action="import-json">导入番外 JSON</button>
        <button data-action="export-json">导出番外 JSON</button>
        <button data-action="load-card">读取角色卡番外</button>
        <button data-action="save-card">写入角色卡</button>
        <button data-action="close" class="wx-close">关闭</button>
      </div>`;
    frame = el('iframe', { class: 'wx-studio-frame', title: '微信番外编辑器', src: new URL('./app.html', import.meta.url).href });
    shell.append(bar, frame);
    modal.append(shell);
    document.body.append(modal);
    bar.addEventListener('click', onToolbarClick);
    window.addEventListener('message', onFrameMessage);
    frame.addEventListener('load', () => sendStorageScope());
    return modal;
}

function openStudio() { ensureModal().classList.add('open'); sendStorageScope(); }
function sendStorageScope() {
    if (!frame?.contentWindow) return;
    const c = context();
    const chatId = c.chatId || c.chat_metadata?.chat_id || c.characterId || 'unselected';
    const character = c.characterId === undefined ? 'no-character' : String(c.characterId);
    const key = `${character}_${chatId}`;
    frame.contentWindow.postMessage({ type: 'WX_STUDIO_SET_STORAGE_KEY', key }, location.origin);
}
function closeStudio() { modal?.classList.remove('open'); }

function showMessagePicker() {
    const chat = context().chat || [];
    const c = context();
    const charName = c.name2 || c.characters?.[c.characterId]?.name || '角色';
    const usable = chat.map((m, index) => ({
        index, is_user: !!m.is_user, name: m.name || (m.is_user ? (c.name1 || '我') : charName),
        text: String(m.mes || '').replace(/\s*\[hidden image\].*/gi, '').trim()
    })).filter(m => m.text && !m.is_system);
    const picker = el('div', { class: 'wx-picker-backdrop' });
    const panel = el('div', { class: 'wx-picker-panel' });
    const header = el('div', { class: 'wx-picker-header' });
    header.innerHTML = `<div><strong>选择要导入的正篇消息</strong><small>只会导入你勾选的内容；不会监听后续聊天。</small></div><button data-close>×</button>`;
    const list = el('div', { class: 'wx-picker-list' });
    if (!usable.length) list.innerHTML = '<p class="wx-empty">当前聊天没有可导入的文字消息。</p>';
    usable.forEach((m) => {
        const row = el('label', { class: 'wx-picker-row' });
        const cb = el('input', { type: 'checkbox', value: String(m.index), checked: 'checked' });
        const preview = el('span');
        preview.innerHTML = `<b>${escapeHtml(m.name)}</b><span>${escapeHtml(m.text.slice(0, 260))}${m.text.length > 260 ? '…' : ''}</span>`;
        row.append(cb, preview); list.append(row);
    });
    const footer = el('div', { class: 'wx-picker-footer' });
    footer.innerHTML = '<button data-select="all">全选</button><button data-select="none">清空</button><span></span><button data-import="append" class="primary">追加到番外</button><button data-import="replace">替换番外内容</button>';
    panel.append(header, list, footer); picker.append(panel); document.body.append(picker);
    picker.addEventListener('click', (e) => {
        if (e.target === picker || e.target.closest('[data-close]')) picker.remove();
        if (e.target.closest('[data-select="all"]')) list.querySelectorAll('input').forEach(x => x.checked = true);
        if (e.target.closest('[data-select="none"]')) list.querySelectorAll('input').forEach(x => x.checked = false);
        const action = e.target.closest('[data-import]')?.dataset.import;
        if (action) {
            const selected = [...list.querySelectorAll('input:checked')].map(x => usable.find(m => m.index === Number(x.value))).filter(Boolean);
            if (!selected.length) return alert('请至少选择一条消息。');
            frame.contentWindow.postMessage({ type: 'WX_STUDIO_IMPORT_MESSAGES', mode: action, characterName: charName, messages: selected }, '*');
            picker.remove();
        }
    });
}

function onToolbarClick(e) {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'close') return closeStudio();
    if (action === 'import-chat') return showMessagePicker();
    if (action === 'import-json') return importJson();
    if (action === 'export-json') return requestSnapshot('export');
    if (action === 'save-card') return requestSnapshot('save-card');
    if (action === 'load-card') return loadCardEpisode();
}

function requestSnapshot(action) {
    pendingSnapshot = action;
    frame.contentWindow.postMessage({ type: 'WX_STUDIO_EXPORT_SNAPSHOT', requestId: `${Date.now()}` }, '*');
}

async function onFrameMessage(event) {
    if (event.source !== frame?.contentWindow || event.origin !== location.origin) return;
    if (event.data?.type === 'WX_STUDIO_READY') { sendStorageScope(); return; }
    if (event.data?.type !== 'WX_STUDIO_SNAPSHOT') return;
    const snapshot = event.data.snapshot;
    const action = pendingSnapshot; pendingSnapshot = null;
    if (action === 'export') downloadJson({ format: 'wechat-studio-episode', version: 1, title: snapshot.title || '微信番外', snapshot });
    if (action === 'save-card') {
        const c = context();
        if (c.characterId === undefined || !c.writeExtensionField) return alert('请先切换到单角色聊天，再保存到角色卡。');
        const current = c.characters?.[c.characterId]?.data?.extensions?.[CARD_KEY] || { format: 'wechat-studio-card-pack', version: 1, episodes: [] };
        const pack = structuredClone(current);
        pack.episodes ||= [];
        const title = snapshot.title || `番外 ${pack.episodes.length + 1}`;
        const entry = { id: `episode-${Date.now()}`, title, snapshot };
        pack.episodes.push(entry);
        const bytes = new Blob([JSON.stringify(pack)]).size;
        if (bytes > 7 * 1024 * 1024 && !confirm(`番外包约 ${(bytes / 1024 / 1024).toFixed(1)} MB，可能使角色卡变得很大。仍然写入吗？`)) return;
        await c.writeExtensionField(c.characterId, CARD_KEY, pack);
        alert(`已将「${title}」写入当前角色卡的扩展数据。导出角色卡时请使用酒馆的角色卡导出功能。`);
    }
}

function loadCardEpisode() {
    const c = context();
    const pack = c.characterId === undefined ? null : c.characters?.[c.characterId]?.data?.extensions?.[CARD_KEY];
    if (!pack?.episodes?.length) return alert('当前角色卡没有附带微信番外。');
    const choices = pack.episodes.map((ep, i) => `${i + 1}. ${ep.title || '未命名番外'}`).join('\n');
    const answer = prompt(`输入要载入的番外序号：\n${choices}`, '1');
    const index = Number(answer) - 1;
    if (!Number.isInteger(index) || !pack.episodes[index]) return;
    frame.contentWindow.postMessage({ type: 'WX_STUDIO_LOAD_SNAPSHOT', snapshot: pack.episodes[index].snapshot }, '*');
}

function importJson() {
    const input = el('input', { type: 'file', accept: '.json,application/json' });
    input.addEventListener('change', async () => {
        const file = input.files?.[0]; if (!file) return;
        try {
            const data = JSON.parse(await file.text());
            const snapshot = data.snapshot || data;
            if (!Array.isArray(snapshot.script)) throw new Error('找不到剧本数据');
            frame.contentWindow.postMessage({ type: 'WX_STUDIO_LOAD_SNAPSHOT', snapshot }, '*');
        } catch (err) { alert(`导入失败：${err.message}`); }
    });
    input.click();
}

function downloadJson(data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const a = el('a', { href: url, download: 'wechat-studio-episode.json' });
    document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }

function addSettingsButton() {
    if (document.getElementById('wx-studio-open')) return;
    const host = document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings');
    if (!host) return;
    const button = el('div', { id: 'wx-studio-open', class: 'wx-studio-launch' }, '<button class="menu_button">打开微信番外工作台</button><small>独立于正篇聊天；仅在你主动选择时导入消息。</small>');
    button.querySelector('button').addEventListener('click', openStudio);
    host.append(button);
}

const observer = new MutationObserver(addSettingsButton);
observer.observe(document.body, { childList: true, subtree: true });
addSettingsButton();
window.addEventListener('extensions_loaded', addSettingsButton);
window.addEventListener('chat_changed', () => { /* No automatic import or sync by design. */ });
