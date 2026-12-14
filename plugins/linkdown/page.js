const state = {
  detect: null,
  share: null,
  video: null,
  task: null,
  panTasks: [],
  settings: null,
  dialog: null,
  runtime: null,
  bili: {login: {state: 'idle'}, account: null, loggedIn: false, checked: false},
  busy: false,
};
try {
  window.Atoll?.theme?.follow?.(true);
} catch {
  // 旧宿主没有主题 Hook 时保持普通实底样式。
}
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]));
const bytes = value => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
};
const percent = task => task?.result?.download?.total
  ? `${Math.min(100, Math.round((task.result.download.downloaded / task.result.download.total) * 100))}%`
  : '';
const runtimeLabels = {
  missing: '未安装',
  invalid: '需要修复',
  unavailable: '不可用',
  ready: '已就绪',
};
const browserLabels = {
  edge: 'Edge',
  chrome: 'Chrome',
  firefox: 'Firefox',
  brave: 'Brave',
  opera: 'Opera',
  vivaldi: 'Vivaldi',
  chromium: 'Chromium',
};
const phaseLabels = {
  download: '下载',
  verify: '校验',
  extract: '解包',
  install: '安装',
  ready: '完成',
};

function error(message) {
  $('error').textContent = message || '';
}

function renderRuntime() {
  const runtime = state.runtime;
  const installation = runtime?.installation || {};
  const running = installation.state === 'running';
  const status = runtime?.state || 'invalid';
  const label = running ? '下载中' : runtimeLabels[status] || '检查中';
  $('runtime-state').textContent = label;
  $('runtime-install').classList.toggle('hidden', running || !['missing', 'invalid'].includes(status) || !runtime?.assetId);
  $('runtime-install').disabled = running;
  $('runtime-install').textContent = installation.state === 'error' ? '重试下载' : status === 'invalid' ? '重新安装组件' : '下载组件';
  $('runtime-progress').classList.toggle('hidden', !running);
  const runtimeError = status === 'ready' ? '' : installation.error || runtime?.error || '';
  $('runtime-error').textContent = running ? '' : runtimeError;
  if (running) {
    const total = Number(installation.total) || Number(runtime?.compressedBytes) || 0;
    const received = Number(installation.received) || 0;
    const pct = Math.max(0, Math.min(100, Number(installation.percent) || 0));
    $('runtime-progress-bar').style.width = `${pct}%`;
    $('runtime-progress-text').textContent = `${phaseLabels[installation.phase] || installation.phase || '安装'} ${pct}% · ${bytes(received)} / ${bytes(total)}`;
  }
  if (status === 'ready') {
    $('runtime-detail').textContent = `ffmpeg ${runtime.version || ''} · 合并/转码已就绪`;
  } else if (status === 'missing' || status === 'invalid') {
    const size = bytes(runtime.compressedBytes);
    const installed = bytes(runtime.installBytes);
    $('runtime-detail').textContent = `首次下载 ${size || '未知大小'}，安装后约 ${installed || '未知大小'}；下载前会校验 SHA-256。`;
  } else if (status === 'unavailable') {
    $('runtime-detail').textContent = 'runtime 清单不可用，视频合并和转码不可用。';
  }
}

function renderBili() {
  const bili = state.bili || {};
  const login = bili.login || {state: 'idle'};
  const account = bili.account || login.account || null;
  const running = login.state === 'running' || login.state === 'starting';
  const wrap = $('bili-qr-wrap');
  const qr = $('bili-qr');
  wrap.classList.toggle('hidden', !running);
  if (running && login.png) {
    qr.src = `data:image/png;base64,${login.png}`;
    qr.classList.remove('hidden');
  } else {
    qr.classList.add('hidden');
    qr.removeAttribute('src');
  }
  if (running) {
    $('bili-qr-hint').textContent = !login.png
      ? '正在生成二维码…'
      : login.status === 'scanned' ? '已扫码，请在手机上确认' : '请用 B 站 App 扫码';
  }
  let text = '未登录';
  if (running) text = '扫码登录中…';
  else if (login.state === 'success' || bili.loggedIn) {
    text = account
      ? `已登录：${account.name || 'B 站账号'}${account.vip ? `（${account.vip_label || '大会员'}）` : ''}`
      : '已登录';
  } else if (login.state === 'error') text = login.error || login.message || '登录失败';
  $('bili-status-text').textContent = text;
  $('bili-error').textContent = login.state === 'error' ? (login.error || login.message || '') : '';
  $('bili-login').classList.toggle('hidden', running);
  $('bili-login').textContent = bili.loggedIn ? '重新扫码' : '扫码登录';
  $('bili-logout').classList.toggle('hidden', running || !(bili.loggedIn || login.state === 'success'));
}

async function call(method, params = {}) {
  if (!window.Atoll?.call) throw Error('Atoll 页面桥不可用');
  return window.Atoll.call(method, params);
}

function render() {
  $('state').textContent = state.task?.state === 'running' ? '运行中' : '就绪';
  $('download-dir').textContent = state.settings?.downloadDir || '';
  const cookieBrowser = state.settings?.cookieBrowser || '';
  $('cookie-browser').value = cookieBrowser;
  $('cookie-status').textContent = cookieBrowser
    ? `已启用：从 ${browserLabels[cookieBrowser] || cookieBrowser} 读取 Cookie`
    : '未启用，仅匿名解析';
  $('detect-card').classList.toggle('hidden', !state.detect);
  $('share-card').classList.toggle('hidden', !state.share);
  $('video-card').classList.toggle('hidden', !state.video?.result);
  $('task-card').classList.toggle('hidden', !state.task);
  $('pan-card').classList.toggle('hidden', !state.panTasks.length);
  $('error').textContent = state.settings?.error || state.dialog?.error || '';
  renderRuntime();
  renderBili();

  if (state.detect) {
    const shares = state.detect.shares || [];
    const direct = state.detect.direct || [];
    const unknown = state.detect.unknown || [];
    $('detect-result').innerHTML = [
      ...shares.map((row, index) =>
        `<div class="entry"><span>${esc(row.providerName || row.provider)}</span><button data-share="${index}">打开分享</button></div>`),
      ...direct.map((url, index) =>
        `<div class="entry"><span>${esc(url)}</span><button data-direct="${index}">解析视频</button></div>`),
      ...unknown.map(url => `<div class="entry"><span>${esc(url)}</span><small>未识别</small></div>`),
    ].join('') || '<p class="muted">没有识别到可下载链接。</p>';
  }

  if (state.share) {
    $('share-title').textContent = state.share.title || '';
    $('share-entries').innerHTML = (state.share.entries || []).map((entry, index) =>
      `<label class="entry"><input type="checkbox" data-entry="${index}" ${entry.isDir ? 'disabled' : ''}><span>${esc(entry.path || entry.name)}</span><small>${entry.isDir ? '文件夹（首版不展开）' : bytes(entry.size)}</small></label>`,
    ).join('') || '<p class="muted">分享里没有文件。</p>';
  }

  if (state.video?.result) {
    const needs = state.task?.needsFfmpegByOption || [];
    const runtimeReady = state.runtime?.state === 'ready';
    $('video-title').textContent = state.video.result.title || '';
    const locked = String(state.video.result.locked || '').trim();
    const loginHint = $('video-login-hint');
    if (locked && !state.bili?.loggedIn) {
      loginHint.textContent = `该视频的部分清晰度需要 B 站登录（${locked}）；扫码登录后重新解析。`;
      loginHint.classList.remove('hidden');
    } else {
      loginHint.textContent = '';
      loginHint.classList.add('hidden');
    }
    $('video-options').innerHTML = (state.video.result.options || []).map((option, index) => {
      const need = option.needsFfmpeg === true || needs[index] === true;
      return `<label class="option"><input type="radio" name="quality" value="${index}" data-needs="${need ? 1 : 0}" ${index === 0 ? 'checked' : ''}><span>${esc(option.label)}</span><small>${bytes(option.size)}</small>${need && !runtimeReady ? '<em class="hint">首次需下载合并组件</em>' : ''}</label>`;
    }).join('');
  }

  if (state.task) {
    const task = state.task;
    const pct = task.state === 'done' ? 100 : 0;
    const progress = task.result?.download
      ? (task.result.download.total ? Math.round(task.result.download.downloaded / task.result.download.total * 100) : pct)
      : pct;
    $('task').innerHTML = `
      <div class="task-line"><span>${esc(task.kind === 'video-download' ? '视频下载' : '视频解析')}</span><span>${esc(task.state)}</span></div>
      <div class="progress"><i style="width:${Math.max(0, Math.min(100, progress))}%"></i></div>
      <div class="task-line"><span>${esc(task.result?.download?.filepath || task.url)}</span><small>${percent(task)}</small></div>
      ${task.error ? `<p class="error">${esc(task.error)}</p>` : ''}
      ${task.ffmpeg?.fallback ? `<p class="error">${esc(task.ffmpeg.note)}</p>` : ''}
      ${task.state === 'running' ? '<button id="cancel-task">取消</button>' : ''}
      ${task.logs?.length ? `<pre>${esc(task.logs.join('\n'))}</pre>` : ''}
    `;
    $('cancel-task')?.addEventListener('click', () => cancelTask());
  }

  if (state.panTasks.length) {
    $('pan-tasks').innerHTML = state.panTasks.map(task => {
      const pct = task.size > 0 ? Math.round(task.downloaded / task.size * 100) : 0;
      return `<div class="entry"><span>${esc(task.name)}</span><small>${esc(task.status)} ${pct}%</small></div>`;
    }).join('');
  }
}

async function refresh() {
  const view = await call('linkdown.view');
  state.settings = view.settings;
  state.dialog = view.dialog;
  state.task = view.task;
  try {
    state.runtime = await call('linkdown.runtimeStatus');
  } catch (reason) {
    state.runtime = {state: 'unavailable', error: reason.message || 'runtime 状态读取失败', installation: {state: 'idle'}};
  }
  try {
    state.bili.login = await call('linkdown.biliLoginStatus');
    if (state.bili.login?.state === 'success' && state.bili.login.account) {
      state.bili.account = state.bili.login.account;
      state.bili.loggedIn = true;
    }
  } catch {}
  if (state.task?.state === 'done' && state.task.result?.options && state.task.kind === 'video-parse') {
    state.video = {url: state.task.url, result: state.task.result};
  }
  try {
    state.panTasks = await call('linkdown.tasks');
  } catch {
    state.panTasks = [];
  }
  render();
  if (!state.bili.checked) void loadBiliStatus();
}

let biliStatusLoading = false;
async function loadBiliStatus() {
  if (biliStatusLoading) return;
  biliStatusLoading = true;
  try {
    const status = await call('linkdown.biliStatus');
    state.bili.account = status.account || null;
    state.bili.loggedIn = status.loggedIn === true;
    state.bili.checked = true;
    render();
  } catch {
    state.bili.checked = true;
  } finally {
    biliStatusLoading = false;
  }
}

let polling = null;
function poll() {
  clearTimeout(polling);
  polling = setTimeout(async () => {
    try {
      await refresh();
    } catch (reason) {
      error(reason.message);
    }
    if (state.task?.state === 'running' || state.dialog?.pending || state.runtime?.installation?.state === 'running'
      || state.bili?.login?.state === 'running' || state.bili?.login?.state === 'starting'
      || state.panTasks.some(row => ['queued', 'running'].includes(row.status))) poll();
  }, 1000);
}

async function detect() {
  error('');
  try {
    state.detect = await call('linkdown.detect', {text: $('input').value});
    state.share = null;
    render();
  } catch (reason) {
    error(reason.message);
  }
}

async function openShare(index) {
  const link = state.detect?.shares?.[index];
  if (!link) return;
  error('');
  try {
    state.share = await call('linkdown.openShare', {link, pwd: link.pwd || ''});
    render();
  } catch (reason) {
    error(reason.message);
  }
}

async function startVideo(url, download = false, optionIndex = null, needsFfmpeg = false) {
  error('');
  try {
    const row = await call('linkdown.startVideo', {url, download, optionIndex, needsFfmpeg: needsFfmpeg === true});
    state.video = download ? state.video : {url, result: null};
    state.task = {
      id: row.id,
      kind: download ? 'video-download' : 'video-parse',
      state: 'running',
      url,
      download,
      optionIndex,
      ffmpeg: row.ffmpeg || null,
      logs: [],
      result: null,
    };
    render();
    poll();
  } catch (reason) {
    error(reason.message);
  }
}

async function downloadShare() {
  if (!state.share) return;
  const entries = [...document.querySelectorAll('[data-entry]:checked')]
    .map(input => state.share.entries[Number(input.dataset.entry)])
    .filter(Boolean);
  if (!entries.length) return error('请选择至少一个文件');
  try {
    await call('linkdown.addShareTasks', {
      sessionId: state.share.sessionId,
      entries,
      saveDir: state.settings?.downloadDir || '',
    });
    state.panTasks = await call('linkdown.tasks');
    render();
    poll();
  } catch (reason) {
    error(reason.message);
  }
}

async function chooseFolder() {
  try {
    await call('linkdown.chooseFolder');
    poll();
  } catch (reason) {
    error(reason.message);
  }
}

async function installRuntime() {
  const runtime = state.runtime;
  if (!runtime?.assetId) return;
  const size = bytes(runtime.compressedBytes) || '未知大小';
  if (!window.confirm(`下载 ffmpeg runtime？\n约 ${size}，来源为 GitHub Release。下载前会校验 SHA-256。`)) return;
  error('');
  try {
    const result = await call('linkdown.runtimeInstall');
    if (result?.status) state.runtime = result.status;
    render();
    poll();
  } catch (reason) {
    error(reason.message);
  }
}

async function cancelTask() {
  if (!state.task?.id) return;
  try {
    const view = await call('linkdown.cancel', {id: state.task.id});
    state.task = view.task;
    render();
  } catch (reason) {
    error(reason.message);
  }
}

$('detect').onclick = detect;
$('parse').onclick = () => startVideo($('input').value.trim(), false);
$('choose').onclick = chooseFolder;
$('cookie-save').onclick = async () => {
  error('');
  try {
    const view = await call('linkdown.setCookieBrowser', {browser: $('cookie-browser').value});
    state.settings = view.settings;
    render();
  } catch (reason) {
    error(reason.message);
  }
};
$('bili-login').onclick = async () => {
  error('');
  try {
    state.bili.login = await call('linkdown.biliLoginStart');
    state.bili.checked = true;
    renderBili();
    poll();
  } catch (reason) {
    error(reason.message);
  }
};
$('bili-logout').onclick = async () => {
  error('');
  try {
    state.bili.login = await call('linkdown.biliLogout');
    state.bili.account = null;
    state.bili.loggedIn = false;
    renderBili();
  } catch (reason) {
    error(reason.message);
  }
};
$('bili-qr-cancel').onclick = async () => {
  error('');
  try {
    state.bili.login = await call('linkdown.biliLoginCancel');
    renderBili();
  } catch (reason) {
    error(reason.message);
  }
};
$('runtime-install').onclick = installRuntime;
$('share-download').onclick = downloadShare;
$('video-download').onclick = () => {
  const option = document.querySelector('input[name="quality"]:checked');
  if (!option || !state.video?.url) return error('请先解析并选择清晰度');
  const index = Number(option.value);
  const flagged = state.task?.needsFfmpegByOption?.[index] === true
    || state.video?.result?.options?.[index]?.needsFfmpeg === true;
  if (flagged && state.runtime?.state !== 'ready') {
    const size = bytes(state.runtime?.compressedBytes) || '约 80 MB';
    const ok = window.confirm(`该清晰度需要视频合并组件。\n首次使用会自动下载 ffmpeg runtime（${size}），已固定 SHA-256，安装到插件数据目录。\n现在下载并继续？`);
    if (!ok) return;
  }
  startVideo(state.video.url, true, index, flagged);
};
$('detect-result').onclick = event => {
  if (event.target.dataset.share !== undefined) openShare(Number(event.target.dataset.share));
  if (event.target.dataset.direct !== undefined) {
    const url = state.detect.direct[Number(event.target.dataset.direct)];
    if (url) startVideo(url, false);
  }
};

refresh().then(() => poll()).catch(reason => error(reason.message));
