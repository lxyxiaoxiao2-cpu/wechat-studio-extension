const EXT_ID = 'wechat-studio-extension';
const CARD_KEY = 'wechat_studio_episodes';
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

function getCharacterMeta() {
    const c = context();
    const charObj = c.characterId !== undefined ? c.characters?.[c.characterId] : null;
    const charName = c.name2 || charObj?.name || '角色';
    const userName = c.name1 || '我';
    const avatarFile = charObj?.avatar;
    const charAvatarUrl = avatarFile ? `/characters/${encodeURIComponent(avatarFile)}` : '';
    const data = charObj?.data || charObj || {};
    const personaParts = [
        data.description ? `【角色设定】\n${data.description}` : '',
        data.personality ? `【性格特征】\n${data.personality}` : '',
        data.scenario ? `【背景设定】\n${data.scenario}` : ''
    ].filter(Boolean);
    return {
        charName,
        userName,
        charAvatarUrl,
        personaText: personaParts.join('\n\n')
    };
}

function ensureModal() {
    if (modal) return modal;
    modal = el('div', { id: 'wx-studio-modal', class: 'wx-studio-modal' });
    const shell = el('div', { class: 'wx-studio-shell' });
    const bar = el('div', { class: 'wx-studio-toolbar' });
    bar.innerHTML = `
      <div class="wx-studio-brand"><strong>微信番外工作台</strong><span>左侧=Char · 右侧=User · 独立剧情</span></div>
      <div class="wx-studio-actions">
        <button data-action="import-chat">导入正篇消息</button>
        <button data-action="import-json">导入JSON</button>
        <button data-action="export-json">导出JSON</button>
        <button data-action="load-card">读角色卡</button>
        <button data-action="save-card">存角色卡</button>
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
    const meta = getCharacterMeta();
    const chatId = c.chatId || c.chat_metadata?.chat_id || c.characterId || 'unselected';
    const character = c.characterId === undefined ? 'no-character' : String(c.characterId);
    const key = `${character}_${chatId}`;
    frame.contentWindow.postMessage({
        type: 'WX_STUDIO_SET_STORAGE_KEY',
        key,
        meta
    }, location.origin);
}
function closeStudio() { modal?.classList.remove('open'); }

function showMessagePicker() {
    const chat = context().chat || [];
    const meta = getCharacterMeta();
    const usable = chat.map((m, index) => ({
        index, is_user: !!m.is_user, name: m.name || (m.is_user ? meta.userName : meta.charName),
        text: String(m.mes || '').replace(/\s*\[hidden image\].*/gi, '').trim()
    })).filter(m => m.text && !m.is_system);
    const picker = el('div', { class: 'wx-picker-backdrop' });
    const panel = el('div', { class: 'wx-picker-panel' });
    const header = el('div', { class: 'wx-picker-header' });
    header.innerHTML = `<div><strong>选择要导入的正篇消息</strong><small>左侧气泡为 Char（${escapeHtml(meta.charName)}），右侧气泡为 User（${escapeHtml(meta.userName)}）</small></div><button data-close>×</button>`;
    const list = el('div', { class: 'wx-picker-list' });
    if (!usable.length) list.innerHTML = '<p class="wx-empty">当前聊天没有可导入的文字消息。</p>';
    usable.forEach((m) => {
        const row = el('label', { class: 'wx-picker-row' });
        const cb = el('input', { type: 'checkbox', value: String(m.index), checked: 'checked' });
        const preview = el('span');
        preview.innerHTML = `<b>${escapeHtml(m.name)} (${m.is_user ? 'User/右侧' : 'Char/左侧'})</b><span>${escapeHtml(m.text.slice(0, 260))}${m.text.length > 260 ? '…' : ''}</span>`;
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
            frame.contentWindow.postMessage({ type: 'WX_STUDIO_IMPORT_MESSAGES', mode: action, characterName: meta.charName, messages: selected }, '*');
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

async function generateWechatReply(payload) {
    const c = context();
    const meta = getCharacterMeta();
    const { requestId, scenario, customRule, messages, includeMainChat } = payload;

    let mainChatSummary = '';
    if (includeMainChat && Array.isArray(c.chat) && c.chat.length) {
        const recent = c.chat.slice(-8).map(m => `${m.is_user ? meta.userName : meta.charName}: ${String(m.mes || '').slice(0, 180)}`).join('\n');
        mainChatSummary = `\n【正篇近期剧情参考（仅供背景记忆）】\n${recent}\n`;
    }

    const systemInstruction = [
        `你现在正在扮演「${meta.charName}」，与「${meta.userName}」在手机微信上进行线上聊天（番外剧情）。`,
        meta.personaText,
        scenario ? `【本次微信番外背景/开场设定】\n${scenario}` : '',
        mainChatSummary,
        `【必须严格遵守的微信聊天规则】`,
        `1. 角色方向：左侧消息代表 Char（${meta.charName}，即你）；右侧消息代表 User（${meta.userName}，即对方）。`,
        `2. 只输出「${meta.charName}」在微信对话框里发送的真实文字消息，严禁出现任何动作描写、神态描写、心理活动、旁白或括号叙述（例如禁止写 *叹气*、（低头看手机））。`,
        `3. 符合真实微信打字习惯：口语化、自然、简短有停顿感。如果你想连续发 2~4 条短消息，请直接用换行符分隔，每行一条气泡。`,
        `4. 不要在回复开头加「${meta.charName}：」或时间前缀，直接说正文。`,
        customRule ? `5. 补充规则：${customRule}` : ''
    ].filter(Boolean).join('\n\n');

    const historyLines = (messages || []).slice(-24).map(m => {
        const who = m.sender === 'right' ? `User(${meta.userName})` : `Char(${meta.charName})`;
        return `${who}: ${m.text}`;
    }).join('\n');

    const finalPrompt = `${systemInstruction}\n\n【当前微信聊天记录】\n${historyLines || '（聊天刚刚开始，请由你主动发第一条微信消息开启话题）'}\n\n请紧接上面的微信对话，以 Char(${meta.charName}) 的身份发送下一条（或多条换行分隔的）微信消息：`;

    try {
        let replyText = '';
        if (typeof c.generateQuietPrompt === 'function') {
            replyText = await c.generateQuietPrompt({ quietPrompt: finalPrompt, quietName: meta.charName });
        } else if (typeof c.generateRaw === 'function') {
            replyText = await c.generateRaw({ prompt: finalPrompt, systemPrompt: systemInstruction });
        } else {
            throw new Error('当前酒馆版本不支持后台静默生成接口，请先确认已连接 API。');
        }

        frame.contentWindow.postMessage({
            type: 'WX_STUDIO_REPLY_RESULT',
            requestId,
            ok: true,
            reply: String(replyText || '').trim()
        }, location.origin);
    } catch (err) {
        frame.contentWindow.postMessage({
            type: 'WX_STUDIO_REPLY_RESULT',
            requestId,
            ok: false,
            error: err?.message || String(err)
        }, location.origin);
    }
}

async function onFrameMessage(event) {
    if (event.source !== frame?.contentWindow || event.origin !== location.origin) return;
    if (event.data?.type === 'WX_STUDIO_READY') { sendStorageScope(); return; }
    if (event.data?.type === 'WX_STUDIO_GENERATE_REPLY') {
        await generateWechatReply(event.data);
        return;
    }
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
    const button = el('div', { id: 'wx-studio-open', class: 'wx-studio-launch' }, '<button class="menu_button">打开微信番外工作台</button><small>独立于正篇聊天；支持直接和角色实时微信对聊玩番外。</small>');
    button.querySelector('button').addEventListener('click', openStudio);
    host.append(button);
}

const observer = new MutationObserver(addSettingsButton);
observer.observe(document.body, { childList: true, subtree: true });
addSettingsButton();
window.addEventListener('extensions_loaded', addSettingsButton);
