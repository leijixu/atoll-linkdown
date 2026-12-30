const state = {
  detect: null,
  share: null,
  shareStack: [],
  shareSelected: new Map(),
  shareEpoch: 0,
  shareOpenBusy: false,
  shareOpenAttempt: 0,
  shareDirToken: 0,
  panAlert: '',
  video: null,
  videoQualityIndex: 0,
  expand: null,
  expandKey: '',
  collectionReturn: null,
  expandPinned: false,
  collectionSelected: new Set(),
  task: null,
  videoQueue: [],
  queuePaused: false,
  history: [],
  historyFilter: 'all',
  historySelected: new Set(),
  panTasks: [],
  settings: null,
  dialog: null,
  runtime: null,
  bili: {account: null, loggedIn: false, checked: false},
  actionError: '',
  historyNotice: '',
  collectionBusy: false,
  shareBusy: false,
  shareDirBusy: false,
  queueBusy: false,
  batchQualityInit: false,
  queueConcurrencyInit: false,
  hostGlass: false,
  glass: false,
  glassPreference: '',
  appearanceSaving: false,
  appearanceVersion: 0,
};
const $ = id => document.getElementById(id);

function hostGlassState() {
  const root = document.documentElement;
  if (root.dataset.dockGlass === '1' || root.dataset.dockMode === 'glass') return true;
  try {
    const current = window.Atoll?.theme?.current?.();
    return current?.dockMode === 'glass' || current?.appearance?.glass?.enabled === true;
  } catch {
    return false;
  }
}

function applyAppearance() {
  const glass = state.glassPreference ? state.glassPreference === 'glass' : state.hostGlass;
  state.glass = glass;
  const root = document.documentElement;
  root.dataset.dockGlass = glass ? '1' : '0';
  root.dataset.pageGlass = glass ? '1' : '0';
  const button = $('toggle-appearance');
  if (!button) return;
  button.textContent = glass ? '外观：玻璃' : '外观：简约';
  button.title = glass ? '当前为玻璃外观，点击切换为简约' : '当前为简约外观，点击切换为玻璃';
  button.setAttribute('aria-pressed', glass ? 'true' : 'false');
}

function applyGlassTints(theme) {
  const tinted = theme?.appearance?.glassTinted;
  if (typeof tinted !== 'boolean') return;
  const style = document.documentElement.style;
  style.setProperty('--dock-glass-tint-surface', tinted ? '14%' : '0%');
  style.setProperty('--dock-glass-tint-card', tinted ? '10%' : '0%');
  style.setProperty('--dock-glass-tint-overlay', tinted ? '12%' : '0%');
  style.setProperty('--dock-glass-tint-rim', tinted ? '26%' : '0%');
}

state.hostGlass = hostGlassState();
applyAppearance();
try {
  // 玻璃外观由 page.css 统一接管；宿主只负责下发 --dock-glass-* 变量。
  window.Atoll?.theme?.follow?.(false);
  window.Atoll?.theme?.onChange?.(theme => {
    state.hostGlass = theme?.dockMode === 'glass' || theme?.appearance?.glass?.enabled === true;
    applyGlassTints(theme);
    applyAppearance();
  });
} catch {
  // 旧宿主没有主题 Hook 时使用当前 DOM 状态与默认简约样式。
}
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]));
const bytes = value => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
};
const percent = task => {
  const total = Number(task?.progress?.total) || Number(task?.result?.download?.total) || 0;
  const downloaded = Number(task?.progress?.downloaded) || Number(task?.result?.download?.downloaded) || 0;
  if (total > 0) return `${Math.min(100, Math.round((downloaded / total) * 100))}%`;
  const live = Number(task?.progress?.progress);
  return Number.isFinite(live) && live > 0 ? `${Math.min(100, Math.round(live * 100))}%` : '';
};
const runtimeLabels = {
  missing: '未安装',
  invalid: '需要修复',
  unavailable: '不可用',
  ready: '已就绪',
};
const phaseLabels = {
  download: '下载',
  verify: '校验',
  extract: '解包',
  install: '安装',
  ready: '完成',
};
const errorKindLabels = {
  login: '需要登录或权限',
  unavailable: '资源不可用',
  network: '网络问题',
  region: '地区限制',
};
const errorTagHtml = task => {
  const label = task?.errorKind && errorKindLabels[task.errorKind];
  return label ? `<span class="error-tag">${esc(label)}</span>` : '';
};

function error(message) {
  state.actionError = message || '';
  $('error').textContent = state.actionError || state.panAlert || state.settings?.error || state.dialog?.error || '';
}

let historyNoticeTimer = null;

function replaceEntries(id, html) {
  const container = $(id);
  if (!container) return;
  const active = document.activeElement;
  const focused = active && container.contains(active) ? active : null;
  const focusKey = focused?.dataset?.focusKey || '';
  const selectionStart = focusKey && typeof focused.selectionStart === 'number' ? focused.selectionStart : null;
  const selectionEnd = focusKey && typeof focused.selectionEnd === 'number' ? focused.selectionEnd : null;
  const scrollTop = container.scrollTop;
  if (container.innerHTML !== html) container.innerHTML = html;
  container.scrollTop = scrollTop;
  if (focusKey) {
    const target = [...container.querySelectorAll('[data-focus-key]')].find(node => node.dataset.focusKey === focusKey);
    if (target) {
      target.focus({preventScroll: true});
      if (selectionStart !== null && typeof target.setSelectionRange === 'function') {
        try {
          target.setSelectionRange(selectionStart, selectionEnd);
        } catch {}
      }
    }
  }
}

function setHistoryNotice(message) {
  state.historyNotice = message;
  clearTimeout(historyNoticeTimer);
  historyNoticeTimer = setTimeout(() => {
    state.historyNotice = '';
    historyNoticeTimer = null;
    renderHistory();
  }, 1500);
  renderHistory();
}

function setStatus(message) {
  $('status').textContent = message || '';
}

function setActionsBusy(busy) {
  for (const id of ['detect', 'parse', 'paste']) {
    const el = $(id);
    if (el) el.disabled = !!busy;
  }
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

const formatDuration = value => {
  const total = Math.round(Number(value) || 0);
  if (!total) return '';
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`;
};

function setExpand(url, expand) {
  const entries = Array.isArray(expand?.entries) ? expand.entries : [];
  const key = `${url}|${expand?.kind || ''}|${expand?.title || ''}|${expand?.source || ''}|${entries.length}`;
  if (state.expandKey !== key) {
    state.expandKey = key;
    state.collectionSelected = new Set();
    const current = Number.isInteger(expand?.current) ? expand.current : -1;
    if (current >= 0 && current < entries.length) state.collectionSelected.add(current);
  }
  state.expand = {url, result: expand};
}

function renderCollection() {
  const expand = state.expand?.result;
  $('collection-card').classList.toggle('hidden', !expand);
  if (!expand) return;
  const entries = Array.isArray(expand.entries) ? expand.entries : [];
  const sources = Array.isArray(expand.sources) ? expand.sources : [];
  const nested = expand.nested === true;
  const heading = expand.platform === 'YouTube'
    ? (expand.kind === '频道视频' ? 'YouTube 频道' : expand.kind === '频道播放列表' ? 'YouTube 频道播放列表' : 'YouTube 播放列表')
    : (expand.kind || '选集');
  $('collection-heading').textContent = `${heading} · ${entries.length} ${nested ? '个' : '集'}`;
  $('collection-title').textContent = expand.title || state.expand.url || '';
  $('collection-source-label').classList.toggle('hidden', sources.length <= 1);
  $('collection-source').classList.toggle('hidden', sources.length <= 1);
  if (sources.length > 1) {
    const optionsHtml = sources.map(source =>
      `<option value="${esc(source.key || '')}">${esc(source.label || source.title || source.kind || source.key || '')}</option>`,
    ).join('');
    if ($('collection-source').innerHTML !== optionsHtml) $('collection-source').innerHTML = optionsHtml;
    const selected = expand.source || sources[0]?.key || '';
    if ($('collection-source').value !== selected) $('collection-source').value = selected;
  }
  $('collection-back').classList.toggle('hidden', !state.collectionReturn);
  // 频道 Playlists 子页的条目是「播放列表」而不是视频：不直接下载，改为点「打开」进入该列表再选集。
  $('collection-all').classList.toggle('hidden', nested);
  $('collection-none').classList.toggle('hidden', nested);
  $('collection-download').classList.toggle('hidden', nested);
  if (nested) {
    replaceEntries('collection-entries', entries.map((entry, index) =>
      `<div class="entry"><span>${esc(entry.title || entry.url)}</span><button type="button" data-open-playlist="${index}" data-focus-key="open-playlist-${index}">打开</button></div>`,
    ).join('') || '<p class="muted">这个频道没有可用的播放列表。</p>');
    $('collection-status').textContent = '选择一个播放列表打开后再选集下载。';
    return;
  }
  replaceEntries('collection-entries', entries.map((entry, index) => {
    const checked = state.collectionSelected.has(index) ? 'checked' : '';
    const current = index === Number(expand.current) ? ' current' : '';
    return `<label class="entry${current}"><input type="checkbox" data-episode="${index}" data-focus-key="episode-${index}" ${checked}><span>${esc(entry.title || entry.url)}</span><small>${esc(formatDuration(entry.duration))}</small></label>`;
  }).join('') || '<p class="muted">没有可选择的剧集。</p>');
  $('collection-status').textContent = `已选 ${state.collectionSelected.size} / ${entries.length} 集`;
}

function renderQueue() {
  const queue = state.videoQueue || [];
  $('queue-card').classList.toggle('hidden', !queue.length);
  if (!queue.length) return;
  const labels = {
    queued: '排队中',
    paused: '已暂停',
    starting: '准备中',
    running: '下载中',
    done: '已完成',
    error: '失败',
    cancelled: '已取消',
  };
  const done = queue.filter(task => task.state === 'done').length;
  $('queue-count').textContent = `${done}/${queue.length} 完成`;
  $('queue-resume').classList.toggle('hidden', !state.queuePaused || !queue.some(task => ['queued', 'paused'].includes(task.state)));
  $('queue-pause-all').classList.toggle('hidden', !queue.some(task => ['starting', 'running'].includes(task.state)));
  replaceEntries('queue-entries', queue.map(task => {
    const download = task.result?.download;
    const live = task.progress || {};
    const total = Number(live.total) || Number(download?.total) || 0;
    const downloaded = Number(live.downloaded) || Number(download?.downloaded) || 0;
    const pct = task.state === 'done'
      ? 100
      : total > 0
        ? Math.max(0, Math.min(100, Math.round(downloaded / total * 100)))
        : Math.max(0, Math.min(100, Math.round((Number(live.progress) || 0) * 100)));
    const canCancel = ['queued', 'paused', 'starting', 'running'].includes(task.state);
    const canPause = ['starting', 'running'].includes(task.state);
    const canRetry = ['error', 'cancelled'].includes(task.state);
    const showProgress = ['running', 'done'].includes(task.state) && (pct > 0 || task.state === 'done');
    const speed = Number(live.speed) > 0 ? `${bytes(live.speed)}/s` : '';
    const eta = Number(live.eta) > 0 ? `剩余 ${formatDuration(live.eta)}` : '';
    const label = task.state === 'queued' && state.queuePaused ? '待继续' : labels[task.state] || task.state;
    const stage = task.state === 'running' && live.stage ? live.stage : '';
    const actions = [
      canPause ? `<button data-queue-action="pause" data-id="${task.id}" data-focus-key="queue-${task.id}-pause">暂停</button>` : '',
      canCancel ? `<button data-queue-action="cancel" data-id="${task.id}" data-focus-key="queue-${task.id}-cancel">取消</button>` : '',
      canRetry ? `<button data-queue-action="retry" data-id="${task.id}" data-focus-key="queue-${task.id}-retry">重试</button>` : '',
    ].join('');
    return `<div class="entry queue-entry">
      <span class="queue-title">${esc(task.title || task.url)}</span>
      <div class="queue-actions">${actions}</div>
      <span class="queue-meta">${esc(label)}${stage ? ` · ${esc(stage)}` : ''}${pct > 0 ? ` · ${pct}%` : ''}${speed ? ` · ${esc(speed)}` : ''}${eta ? ` · ${esc(eta)}` : ''}</span>
      ${showProgress ? `<div class="progress"><i style="width:${pct}%"></i></div>` : ''}
      ${task.error ? `<p class="error">${errorTagHtml(task)}${esc(task.error)}</p>` : ''}
    </div>`;
  }).join(''));
}

function renderHistory() {
  const all = state.history || [];
  $('history-card').classList.toggle('hidden', !all.length);
  if (!all.length) return;
  const known = new Set(all.map(row => row.id));
  state.historySelected = new Set([...state.historySelected].filter(id => known.has(id)));
  const rows = state.historyFilter === 'all'
    ? all
    : all.filter(row => row.state === state.historyFilter);
  $('history-count').textContent = state.historyNotice || `${rows.length}/${all.length} 条`;
  replaceEntries('history-entries', rows.map(row => {
    const finished = row.finishedAt ? new Date(row.finishedAt).toLocaleString('zh-CN', {hour12: false}) : '';
    const size = bytes(row.bytes);
    return `<div class="entry history-entry">
      <label class="history-select"><input type="checkbox" data-history-select="${esc(row.id)}" data-focus-key="history-select-${esc(row.id)}"${state.historySelected.has(row.id) ? ' checked' : ''}><span class="queue-title">${esc(row.title || row.url)}</span></label>
      <div class="queue-actions">
        <button data-history-action="folder" data-id="${esc(row.id)}" data-focus-key="history-folder-${esc(row.id)}">打开目录</button>
        ${row.filepath ? `<button data-history-action="file" data-id="${esc(row.id)}" data-focus-key="history-file-${esc(row.id)}">打开文件</button>` : ''}
        ${row.url ? `<button data-history-action="copy" data-id="${esc(row.id)}" data-focus-key="history-copy-${esc(row.id)}">复制链接</button>` : ''}
        ${row.kind !== 'pan' || row.state === 'error' ? `<button data-history-action="retry" data-id="${esc(row.id)}" data-focus-key="history-retry-${esc(row.id)}">${row.state === 'error' ? '重试' : '重新下载'}</button>` : ''}
        <button data-history-action="delete" data-id="${esc(row.id)}" data-focus-key="history-delete-${esc(row.id)}">删除</button>
      </div>
      <span class="queue-meta">${row.state === 'done' ? '完成' : '失败'}${size ? ` · ${size}` : ''}${finished ? ` · ${esc(finished)}` : ''}</span>
      ${row.error ? `<p class="error">${esc(row.error)}</p>` : ''}
    </div>`;
  }).join('') || '<p class="muted">没有符合条件的记录。</p>');
}

async function call(method, params = {}) {
  if (!window.Atoll?.call) throw Error('Atoll 页面桥不可用');
  return window.Atoll.call(method, params);
}

const shareEntryKey = entry => String(entry?.id ?? entry?.path ?? entry?.name ?? '');

function filterShareEntries(entries) {
  const folderPrefixes = entries
    .filter(entry => entry.isDir && entry.path)
    .map(entry => `${String(entry.path).replace(/\/+$/, '')}/`);
  const seen = new Set();
  return entries.filter(entry => {
    const path = String(entry.path || entry.name || '');
    if (folderPrefixes.some(prefix => path.startsWith(prefix))) return false;
    const key = shareEntryKey(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function currentShareDir() {
  return state.shareStack[state.shareStack.length - 1] || null;
}

function renderShare() {
  const share = state.share;
  $('share-card').classList.toggle('hidden', !share);
  if (!share) return;
  $('share-title').textContent = share.title || share.providerName || '';
  const note = String(share.downloadNote || '').trim();
  $('share-note').textContent = note;
  $('share-note').classList.toggle('hidden', !note);
  $('share-login').classList.toggle('hidden', !/登录/.test(note));
  const stack = state.shareStack || [];
  const current = currentShareDir();
  const entries = Array.isArray(current?.entries) ? current.entries : (Array.isArray(share.entries) ? share.entries : []);
  $('share-nav').classList.toggle('hidden', stack.length <= 1);
  $('share-back').classList.toggle('hidden', stack.length <= 1);
  $('share-back').disabled = state.shareDirBusy;
  $('share-path').textContent = stack.map(seg => seg.name || '根目录').join(' / ');
  $('share-selected-count').textContent = state.shareBusy
    ? '正在添加下载任务…'
    : state.shareDirBusy
      ? '正在读取文件夹…'
      : state.shareSelected.size
        ? `已选 ${state.shareSelected.size} 项`
        : '';
  $('share-download').disabled = state.shareBusy || state.shareDirBusy || state.shareSelected.size === 0;
  replaceEntries('share-entries', entries.map((entry, index) => {
    const key = shareEntryKey(entry);
    const checked = state.shareSelected.has(key) ? ' checked' : '';
    const isDir = entry.isDir === true;
    const name = entry.name || entry.path || '';
    return `<div class="entry share-entry">
      <input type="checkbox" data-entry="${index}" data-focus-key="share-entry-${esc(key)}"${checked} aria-label="选择 ${esc(name)}">
      <span class="queue-title">${esc(name)}</span>
      ${isDir ? `<button type="button" data-share-open="${index}" data-focus-key="share-open-${esc(key)}">打开</button>` : ''}
      <small>${isDir ? '文件夹（勾选则下载全部）' : bytes(entry.size)}</small>
    </div>`;
  }).join('') || `<p class="muted">${state.shareDirBusy ? '正在读取文件夹…' : '这个文件夹是空的。'}</p>`);
}

function render() {
  $('state').textContent = ['starting', 'running'].includes(state.task?.state) ? '运行中' : '就绪';
  $('download-dir').textContent = state.settings?.downloadDir || '';
  $('detect-card').classList.toggle('hidden', !state.detect);
  $('share-card').classList.toggle('hidden', !state.share);
  $('video-card').classList.toggle('hidden', !state.video?.result);
  const taskInQueue = state.task && state.videoQueue.some(task => task.id === state.task.id);
  const parseDoneInCollection = state.expand && state.task?.kind === 'video-parse' && state.task?.state === 'done';
  $('task-card').classList.toggle('hidden', !state.task || taskInQueue || parseDoneInCollection);
  $('pan-card').classList.toggle('hidden', !state.panTasks.length);
  $('error').textContent = state.actionError || state.panAlert || state.settings?.error || state.dialog?.error || '';
  setActionsBusy(!!state.task && (state.task.state === 'starting' || state.task.state === 'running'));
  renderRuntime();
  renderCollection();
  renderQueue();
  renderHistory();
  renderShare();
  if (state.detect) {
    const shares = state.detect.shares || [];
    const direct = state.detect.direct || [];
    const unknown = state.detect.unknown || [];
    replaceEntries('detect-result', [
      ...shares.map((row, index) =>
        `<div class="entry"><span>${esc(row.providerName || row.provider)}</span><button data-share="${index}" data-focus-key="share-${index}">打开分享</button></div>`),
      ...direct.map((url, index) =>
        `<div class="entry"><span>${esc(url)}</span><button data-direct="${index}" data-focus-key="direct-${index}">解析视频</button></div>`),
      ...unknown.map(url => `<div class="entry"><span>${esc(url)}</span><small>未识别</small></div>`),
    ].join('') || '<p class="muted">没有识别到可下载链接。</p>');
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
    replaceEntries('video-options', (state.video.result.options || []).map((option, index) => {
      const need = option.needsFfmpeg === true || needs[index] === true;
      const checked = index === (Number.isInteger(state.videoQualityIndex) ? state.videoQualityIndex : 0) ? 'checked' : '';
      return `<label class="option"><input type="radio" name="quality" value="${index}" data-needs="${need ? 1 : 0}" data-focus-key="quality-${index}" ${checked}><span>${esc(option.label)}</span>${need && !runtimeReady ? '<em class="hint">首次需下载合并组件</em>' : ''}<small>${bytes(option.size)}</small></label>`;
    }).join(''));
  }

  if (state.task) {
    const task = state.task;
    const live = task.progress || {};
    const download = task.result?.download;
    const total = Number(live.total) || Number(download?.total) || 0;
    const downloaded = Number(live.downloaded) || Number(download?.downloaded) || 0;
    const progress = task.state === 'done'
      ? 100
      : total > 0
        ? Math.max(0, Math.min(100, Math.round(downloaded / total * 100)))
        : Math.max(0, Math.min(100, Math.round((Number(live.progress) || 0) * 100)));
    replaceEntries('task', `
      <div class="task-line"><span>${esc(task.kind === 'video-download' ? '视频下载' : '视频解析')}</span><span>${esc(task.state)}</span></div>
      <div class="progress"><i style="width:${Math.max(0, Math.min(100, progress))}%"></i></div>
      <div class="task-line"><span>${esc(task.result?.download?.filepath || task.url)}</span><small>${percent(task)}</small></div>
      ${task.error ? `<p class="error">${errorTagHtml(task)}${esc(task.error)}</p>` : ''}
      ${task.ffmpeg?.fallback ? `<p class="error">${esc(task.ffmpeg.note)}</p>` : ''}
      ${['running', 'starting'].includes(task.state) && task.id ? '<button id="cancel-task" data-focus-key="cancel-task">取消</button>' : ''}
      ${task.state === 'error' ? '<button id="retry-task" data-focus-key="retry-task">重试</button>' : ''}
      ${task.logs?.length ? `<pre>${esc(task.logs.join('\n'))}</pre>` : ''}
    `);
    const cancel = $('cancel-task');
    if (cancel) cancel.onclick = () => cancelTask();
    const retry = $('retry-task');
    if (retry) retry.onclick = () => retryTask();
  }

  if (state.panTasks.length) {
    const hasCompleted = state.panTasks.some(task => task.status === 'completed');
    $('pan-clear-completed').classList.toggle('hidden', !hasCompleted);
    replaceEntries('pan-tasks', state.panTasks.map(task => {
      const pct = task.size > 0 ? Math.round(task.downloaded / task.size * 100) : 0;
      const label = {queued: '排队中', running: '下载中', paused: '已暂停', completed: '已完成', failed: '失败'}[task.status] || task.status;
      const active = ['queued', 'running'].includes(task.status);
      const retry = ['paused', 'failed'].includes(task.status);
      const cancel = !['completed', 'cancelled'].includes(task.status);
      const speed = task.speed > 0 ? `${bytes(task.speed)}/s` : '';
      return `<div class="entry pan-entry">
        <span class="queue-title">${esc(task.name || task.id)}</span>
        <div class="queue-actions">
          ${active ? `<button data-pan-action="pause" data-id="${esc(task.id)}">暂停</button>` : ''}
          ${retry ? `<button data-pan-action="resume" data-id="${esc(task.id)}">${task.status === 'failed' ? '重试' : '继续'}</button>` : ''}
          ${cancel ? `<button data-pan-action="cancel" data-id="${esc(task.id)}">取消</button>` : ''}
        </div>
        <small>${esc(label)} ${pct}%${speed ? ` · ${esc(speed)}` : ''}${task.error ? ` · ${esc(task.error)}` : ''}</small>
      </div>`;
    }).join(''));
  } else {
    $('pan-clear-completed').classList.add('hidden');
    replaceEntries('pan-tasks', '');
  }
}

async function refresh() {
  const appearanceVersion = state.appearanceVersion;
  const view = await call('linkdown.view');
  const viewSettings = view.settings || {};
  if (state.appearanceSaving || state.appearanceVersion !== appearanceVersion) {
    state.settings = {...viewSettings, appearance: state.glassPreference || viewSettings.appearance || ''};
  } else {
    state.settings = viewSettings;
    const appearance = String(viewSettings.appearance || '');
    state.glassPreference = appearance === 'glass' || appearance === 'plain' ? appearance : '';
    applyAppearance();
  }
  state.panAlert = view.panAlert || '';
  if (!state.batchQualityInit && state.settings) {
    if (state.settings.batchQuality) $('batch-quality').value = state.settings.batchQuality;
    state.batchQualityInit = true;
  }
  if (!state.queueConcurrencyInit && state.settings) {
    $('queue-concurrency').value = String(state.settings.queueConcurrency || 1);
    state.queueConcurrencyInit = true;
  }
  state.dialog = view.dialog;
  state.task = view.task;
  state.videoQueue = Array.isArray(view.videoQueue) ? view.videoQueue : [];
  state.queuePaused = view.queuePaused === true;
  state.history = Array.isArray(view.history) ? view.history : [];
  try {
    state.runtime = await call('linkdown.runtimeStatus');
  } catch (reason) {
    state.runtime = {state: 'unavailable', error: reason.message || 'runtime 状态读取失败', installation: {state: 'idle'}};
  }
  if (state.task?.state === 'done' && state.task.kind === 'video-parse') {
    // expandPinned：用户从「频道 Playlists → 打开某列表」点「返回」后，禁止下一次后台刷新
    // 用已完成的子列表解析结果把视图重新拉回子列表（后台 Mega/ffmpeg/设置变更都可能触发刷新）。
    if (!state.expandPinned) {
      if (state.task.result?.options) {
        if (state.video?.result !== state.task.result) state.videoQualityIndex = 0;
        state.video = {url: state.task.url, result: state.task.result};
        if (state.task.result.collection) {
          setExpand(state.task.url, state.task.result.collection);
        } else {
          state.expand = null;
          state.expandKey = '';
          state.collectionSelected = new Set();
        }
      } else if (state.task.result?.expand) {
        setExpand(state.task.url, state.task.result.expand);
        state.video = null;
      }
    }
  }
  // 任务结束后清掉「解析中…/提交下载…」这类瞬时状态；真正的错误由任务卡展示。
  if (state.task && (state.task.state === 'done' || state.task.state === 'error')) {
    const hint = $('status')?.textContent || '';
    if (hint === '解析中…' || hint === '提交下载…') setStatus('');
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
    if (['starting', 'running'].includes(state.task?.state) || state.dialog?.pending || state.runtime?.installation?.state === 'running'
      || state.videoQueue.some(task => ['queued', 'starting', 'running'].includes(task.state))
      || state.panTasks.some(row => ['queued', 'running'].includes(row.status))) poll();
  }, 1000);
}

async function detect() {
  error('');
  const text = $('input').value.trim();
  if (!text) {
    error('请先粘贴链接或分享文案');
    $('input').focus();
    return;
  }
  setActionsBusy(true);
  setStatus('识别中…');
  state.shareOpenAttempt += 1;
  state.shareOpenBusy = false;
  try {
    state.detect = await call('linkdown.detect', {text});
    if (state.share?.sessionId) call('linkdown.closeShare', {sessionId: state.share.sessionId}).catch(() => {});
    state.shareEpoch += 1;
    state.shareDirToken += 1;
    state.shareDirBusy = false;
    state.share = null;
    state.shareStack = [];
    state.shareSelected = new Map();
    const count = (state.detect?.shares?.length || 0) + (state.detect?.direct?.length || 0);
    const unsupported = Array.isArray(state.detect?.unsupported) ? state.detect.unsupported : [];
    setStatus(count
      ? `识别到 ${count} 个可下载链接`
      : unsupported.length
        ? `暂不支持该网盘：${[...new Set(unsupported)].join('、')}`
        : '未识别到链接，可直接点「解析视频」试试');
    render();
  } catch (reason) {
    setStatus('');
    error(reason.message);
  } finally {
    setActionsBusy(false);
  }
}

function applyOpenedShare(row) {
  const previous = state.share?.sessionId;
  state.shareEpoch += 1;
  state.shareDirToken += 1;
  state.share = row;
  state.shareStack = [{id: '', name: '根目录', entries: Array.isArray(row.entries) ? row.entries : []}];
  state.shareSelected = new Map();
  state.shareDirBusy = false;
  if (previous && previous !== row.sessionId) call('linkdown.closeShare', {sessionId: previous}).catch(() => {});
  render();
}

async function openShareRequest(link, pwd, allowPrompt) {
  if (state.shareOpenBusy) return;
  error('');
  const attempt = ++state.shareOpenAttempt;
  state.shareOpenBusy = true;
  try {
    const row = await call('linkdown.openShare', {link, pwd});
    if (state.shareOpenAttempt !== attempt) return;
    if (row.needPassword || row.wrongPassword) {
      const label = row.passwordLabel || '提取码';
      if (allowPrompt) {
        state.shareOpenBusy = false;
        const entered = window.prompt(`${label}${row.wrongPassword ? '错误，请重新输入' : '（链接未包含）'}`, '');
        if (entered && entered.trim()) return openShareRequest(link, entered.trim(), false);
      }
      error(row.wrongPassword ? `${label}错误，请检查链接或分享文案后重试` : `需要${label}，请把提取码一起粘贴或放在链接后面`);
      return;
    }
    applyOpenedShare(row);
  } catch (reason) {
    if (state.shareOpenAttempt === attempt) error(reason.message);
  } finally {
    if (state.shareOpenAttempt === attempt) state.shareOpenBusy = false;
  }
}

async function openShare(index) {
  const link = state.detect?.shares?.[index];
  if (!link) return;
  const pwd = link.pwd || '';
  return openShareRequest(link, pwd, true);
}

async function openShareDir(index) {
  const current = currentShareDir();
  const entry = current?.entries?.[index];
  if (!state.share?.sessionId || !entry?.isDir || state.shareDirBusy) return;
  const epoch = state.shareEpoch;
  const sessionId = state.share.sessionId;
  const depth = state.shareStack.length;
  const token = ++state.shareDirToken;
  error('');
  state.shareDirBusy = true;
  renderShare();
  try {
    const entries = await call('linkdown.listShareDir', {sessionId, dirId: entry.id});
    if (state.shareEpoch !== epoch || state.share?.sessionId !== sessionId || state.shareStack.length !== depth) return;
    state.shareStack.push({
      id: entry.id,
      name: entry.name || '文件夹',
      entries: Array.isArray(entries) ? entries : [],
    });
    render();
  } catch (reason) {
    if (state.shareEpoch === epoch && state.share?.sessionId === sessionId) error(reason.message);
  } finally {
    if (state.shareDirToken === token) {
      state.shareDirBusy = false;
      if (state.share) renderShare();
    }
  }
}

async function refreshShareNote() {
  if (!state.share?.sessionId) return;
  const epoch = state.shareEpoch;
  const sessionId = state.share.sessionId;
  try {
    const row = await call('linkdown.shareDownloadNote', {sessionId});
    if (state.shareEpoch !== epoch || state.share?.sessionId !== sessionId) return;
    state.share = {...state.share, downloadNote: String(row?.note ?? '')};
    renderShare();
  } catch {}
}

async function startVideo(url, download = false, optionIndex = null, needsFfmpeg = false, keepCollectionReturn = false) {
  if (!keepCollectionReturn) state.collectionReturn = null;
  state.expandPinned = false;
  error('');
  if (!String(url || '').trim()) {
    error('请先粘贴链接或分享文案');
    $('input').focus();
    return;
  }
  setStatus(download ? '提交下载…' : '解析中…');
  const pendingTask = {id: null, kind: download ? 'video-download' : 'video-parse', state: 'starting', url, download, optionIndex, logs: [], result: null, ffmpeg: null};
  state.task = pendingTask;
  render();
  try {
    const row = await call('linkdown.startVideo', {url, download, optionIndex, needsFfmpeg: needsFfmpeg === true});
    if (!download) {
      state.expand = null;
      state.expandKey = '';
      state.collectionSelected = new Set();
    }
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
    if (state.task === pendingTask) state.task = null;
    setStatus('');
    error(reason.message);
    render();
  }
}

async function downloadShare() {
  if (!state.share || state.shareBusy || state.shareDirBusy) return;
  const entries = filterShareEntries([...state.shareSelected.values()]);
  if (!entries.length) return error('请选择至少一个文件或文件夹');
  const epoch = state.shareEpoch;
  const sessionId = state.share.sessionId;
  error('');
  state.shareBusy = true;
  renderShare();
  try {
    const result = await call('linkdown.addShareTasks', {
      sessionId,
      entries,
      saveDir: state.settings?.downloadDir || '',
    });
    if (state.shareEpoch !== epoch || state.share?.sessionId !== sessionId) return;
    const errors = Array.isArray(result?.errors) ? result.errors : [];
    const added = Array.isArray(result?.added) ? result.added : [];
    let panTasks = state.panTasks;
    try {
      panTasks = await call('linkdown.tasks');
    } catch {}
    if (state.shareEpoch !== epoch || state.share?.sessionId !== sessionId) return;
    state.panTasks = panTasks;
    if (added.length) state.shareSelected = new Map();
    if (errors.length) {
      error(`${added.length ? `已加入 ${added.length} 项；` : ''}${errors.slice(0, 3).join('；')}`);
    } else if (!added.length) {
      error('没有可下载的文件（文件夹可能是空的）');
    }
    render();
    poll();
  } catch (reason) {
    if (state.shareEpoch === epoch && state.share?.sessionId === sessionId) error(reason.message);
  } finally {
    state.shareBusy = false;
    if (state.share) renderShare();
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

function retryTask() {
  const task = state.task;
  if (!task?.url) return;
  if (task.kind === 'video-download') {
    startVideo(task.url, true, Number.isInteger(task.optionIndex) ? task.optionIndex : null, task.ffmpeg?.required === true);
  } else {
    startVideo(task.url, false);
  }
}

async function downloadCollection() {
  const expand = state.expand?.result;
  if (!expand || state.collectionBusy) return;
  const entries = (expand.entries || []).filter((_, index) => state.collectionSelected.has(index));
  if (!entries.length) return error('请至少选择一集');
  const quality = $('batch-quality').value;
  const preferKind = quality === 'audio' ? 'audio' : 'video';
  const preferRes = preferKind === 'audio' || quality === 'best' ? 0 : Number(quality);
  error('');
  state.collectionBusy = true;
  $('collection-download').disabled = true;
  try {
    const result = await call('linkdown.enqueueVideos', {
      items: entries.map(entry => ({url: entry.url, title: entry.title || ''})),
      preferRes,
      preferKind,
    });
    state.videoQueue = Array.isArray(result.videoQueue) ? result.videoQueue : [];
    state.task = result.task || state.task;
    if (typeof result.queuePaused === 'boolean') state.queuePaused = result.queuePaused;
    render();
    poll();
  } catch (reason) {
    error(reason.message);
  } finally {
    state.collectionBusy = false;
    $('collection-download').disabled = false;
  }
}

async function loadMyFavorites() {
  error('');
  try {
    const row = await call('linkdown.myFavorites');
    state.expand = null;
    state.expandKey = '';
    state.collectionReturn = null;
    state.expandPinned = false;
    state.collectionSelected = new Set();
    state.video = null;
    state.task = {
      id: row.id,
      kind: 'video-parse',
      state: 'running',
      url: 'https://www.bilibili.com/account/favlist',
      download: false,
      logs: [],
      result: null,
      ffmpeg: row.ffmpeg || null,
    };
    render();
    poll();
  } catch (reason) {
    error(reason.message);
  }
}

async function handleQueueAction(event) {
  const button = event.target.closest?.('button[data-queue-action]');
  if (!button) return;
  error('');
  try {
    const id = Number(button.dataset.id);
    const action = button.dataset.queueAction;
    const view = action === 'retry'
      ? await call('linkdown.retryVideo', {id})
      : action === 'pause'
        ? await call('linkdown.pauseVideo', {id})
        : await call('linkdown.cancel', {id});
    if (Array.isArray(view?.videoQueue)) state.videoQueue = view.videoQueue;
    if (view?.task) state.task = view.task;
    if (typeof view?.queuePaused === 'boolean') state.queuePaused = view.queuePaused;
    render();
    poll();
  } catch (reason) {
    error(reason.message);
  }
}

async function copyHistoryLink(id) {
  const row = (state.history || []).find(item => item.id === String(id));
  if (!row?.url) return;
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(row.url);
      copied = true;
    }
  } catch {}
  if (!copied) {
    const area = document.createElement('textarea');
    area.value = row.url;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    copied = document.execCommand('copy');
    area.remove();
  }
  if (copied) {
    setHistoryNotice('链接已复制');
  } else {
    setHistoryNotice('复制失败，请手动复制');
  }
}

async function handleHistoryAction(event) {
  const button = event.target.closest?.('button[data-history-action]');
  if (!button) return;
  error('');
  try {
    const id = button.dataset.id;
    const action = button.dataset.historyAction;
    if (action === 'folder') {
      await call('linkdown.openFolder', {id});
      return;
    }
    if (action === 'file') {
      await call('linkdown.openFile', {id});
      return;
    }
    if (action === 'copy') {
      await copyHistoryLink(id);
      return;
    }
    if (action === 'delete') {
      if (!window.confirm('删除这条下载记录？不会删除已下载的文件。')) return;
      const view = await call('linkdown.deleteHistory', {id});
      state.history = Array.isArray(view?.history) ? view.history : state.history.filter(row => row.id !== id);
      render();
      return;
    }
    const view = await call('linkdown.retryDownload', {id});
    if (Array.isArray(view?.videoQueue)) state.videoQueue = view.videoQueue;
    if (view?.task) state.task = view.task;
    if (typeof view?.queuePaused === 'boolean') state.queuePaused = view.queuePaused;
    if (Array.isArray(view?.history)) state.history = view.history;
    render();
    poll();
  } catch (reason) {
    error(reason.message);
  }
}

async function handlePanAction(event) {
  const button = event.target.closest?.('button[data-pan-action]');
  if (!button) return;
  const action = button.dataset.panAction;
  const id = button.dataset.id;
  if (!id) return;
  if (action === 'cancel' && !window.confirm('取消这个网盘任务？已下载的部分不会保留。')) return;
  const method = {pause: 'linkdown.panPause', resume: 'linkdown.panResume', cancel: 'linkdown.panCancel'}[action];
  if (!method) return;
  error('');
  try {
    const rows = await call(method, {id});
    state.panTasks = Array.isArray(rows) ? rows : state.panTasks;
    render();
    poll();
  } catch (reason) {
    error(reason.message);
  }
}

async function clearPanCompleted() {
  if (!window.confirm('清空已完成的网盘任务？只清任务列表，不删除已下载的文件。')) return;
  error('');
  try {
    const rows = await call('linkdown.panClearCompleted');
    state.panTasks = Array.isArray(rows) ? rows : state.panTasks.filter(task => task.status !== 'completed');
    render();
  } catch (reason) {
    error(reason.message);
  }
}

async function pasteFromClipboard() {
  const input = $('input');
  error('');
  let text = '';
  try {
    if (!navigator.clipboard?.readText) throw Error('unsupported');
    text = String((await navigator.clipboard.readText()) || '').trim();
  } catch {
    input.focus();
    setStatus('无法读取剪贴板，已聚焦输入框，请按 Ctrl+V 粘贴');
    return;
  }
  if (!text) {
    input.focus();
    setStatus('剪贴板为空，先复制链接再试');
    return;
  }
  input.value = text;
  input.focus();
  setStatus('已粘贴剪贴板内容');
}

$('detect').onclick = detect;
$('parse').onclick = () => startVideo($('input').value.trim(), false);
$('paste').onclick = pasteFromClipboard;
$('choose').onclick = chooseFolder;
$('my-favorites').onclick = loadMyFavorites;
$('watch-later').onclick = () => startVideo('https://www.bilibili.com/list/watchlater', false);
$('youtube-channel').onclick = () => {
  const input = $('input');
  const value = input.value.trim();
  error('');
  if (/youtube\.com\/(?:@[^/?#\s]+|channel\/[^/?#\s]+|c\/[^/?#\s]+|user\/[^/?#\s]+)/i.test(value)) {
    startVideo(value, false);
    return;
  }
  input.placeholder = '粘贴 YouTube 频道链接，例如 https://www.youtube.com/@handle 或 https://www.youtube.com/channel/UC...';
  input.focus();
};
$('youtube-playlist').onclick = () => {
  const input = $('input');
  const value = input.value.trim();
  error('');
  if (/youtube\.com\/playlist\?[^#]*\blist=|youtu\.be\/[^#]*\blist=/.test(value)) {
    startVideo(value, false);
    return;
  }
  input.placeholder = '粘贴 YouTube 播放列表链接，例如 https://www.youtube.com/playlist?list=...';
  input.focus();
};
const openSettings = async () => {
  try {
    if (!window.LinkdownSettings?.open) throw Error('设置页尚未加载');
    window.LinkdownSettings.open();
  } catch (reason) {
    error(reason.message);
  }
};
$('open-settings').onclick = openSettings;
$('toggle-appearance').onclick = async () => {
  error('');
  const previousPreference = state.glassPreference;
  const next = state.glass ? 'plain' : 'glass';
  state.appearanceVersion += 1;
  state.appearanceSaving = true;
  state.glassPreference = next;
  applyAppearance();
  try {
    const view = await call('linkdown.saveSettings', {appearance: next});
    state.settings = view?.settings || {...(state.settings || {}), appearance: next};
    const saved = String(state.settings.appearance || '');
    state.glassPreference = saved === 'glass' || saved === 'plain' ? saved : next;
  } catch (reason) {
    state.glassPreference = previousPreference;
    error('外观设置保存失败：' + (reason.message || reason));
  } finally {
    state.appearanceSaving = false;
    applyAppearance();
  }
};
$('runtime-install').onclick = installRuntime;
$('share-download').onclick = downloadShare;
$('share-entries').onchange = event => {
  const box = event.target.closest?.('input[data-entry]');
  if (!box) return;
  const entry = currentShareDir()?.entries?.[Number(box.dataset.entry)];
  if (!entry) return;
  const key = shareEntryKey(entry);
  if (box.checked) state.shareSelected.set(key, entry);
  else state.shareSelected.delete(key);
  renderShare();
};
$('share-entries').onclick = event => {
  const button = event.target.closest?.('button[data-share-open]');
  if (!button) return;
  openShareDir(Number(button.dataset.shareOpen));
};
$('share-back').onclick = () => {
  if (state.shareDirBusy || state.shareStack.length <= 1) return;
  state.shareStack.pop();
  error('');
  render();
};
$('share-login').onclick = () => {
  const provider = state.share?.provider === 'quark' ? 'quark' : 'baidu';
  $('open-settings').click();
  setTimeout(() => {
    const target = $(`cloud-${provider}-status`) || $('cloud-baidu-status');
    target?.scrollIntoView({block: 'start'});
  }, 50);
};
$('video-options').onchange = event => {
  const radio = event.target.closest?.('input[name="quality"]');
  if (radio) state.videoQualityIndex = Number(radio.value);
};
$('collection-all').onclick = () => {
  const entries = state.expand?.result?.entries || [];
  state.collectionSelected = new Set(entries.map((_, index) => index));
  renderCollection();
};
$('collection-none').onclick = () => {
  state.collectionSelected = new Set();
  renderCollection();
};
$('collection-entries').onchange = event => {
  const input = event.target.closest?.('input[data-episode]');
  if (!input) return;
  const index = Number(input.dataset.episode);
  if (input.checked) state.collectionSelected.add(index);
  else state.collectionSelected.delete(index);
  renderCollection();
};
$('collection-entries').onclick = event => {
  const button = event.target.closest?.('button[data-open-playlist]');
  if (!button) return;
  const entry = state.expand?.result?.entries?.[Number(button.dataset.openPlaylist)];
  if (!entry?.url) return;
  state.collectionReturn = state.expand;
  startVideo(entry.url, false, null, false, true);
};
$('collection-back').onclick = () => {
  if (!state.collectionReturn) return;
  state.expand = state.collectionReturn;
  state.collectionReturn = null;
  state.expandPinned = true;
  state.collectionSelected = new Set();
  error('');
  render();
};
$('collection-source').onchange = async event => {
  if (!state.expand?.url || state.collectionBusy) return;
  const key = event.target.value;
  state.collectionReturn = null;
  state.expandPinned = false;
  error('');
  state.collectionBusy = true;
  $('collection-source').disabled = true;
  $('collection-download').disabled = true;
  $('collection-status').textContent = '正在读取列表…';
  try {
    const row = await call('linkdown.switchCollection', {url: state.expand.url, key});
    state.task = {
      id: row.id,
      kind: 'video-parse',
      state: 'running',
      url: state.expand.url,
      download: false,
      logs: [],
      result: null,
      ffmpeg: row.ffmpeg || null,
    };
    render();
    poll();
  } catch (reason) {
    error(reason.message);
  } finally {
    state.collectionBusy = false;
    if ($('collection-source')) $('collection-source').disabled = false;
    if ($('collection-download')) $('collection-download').disabled = false;
    renderCollection();
  }
};
$('collection-download').onclick = downloadCollection;
$('queue-entries').onclick = handleQueueAction;
$('pan-tasks').onclick = handlePanAction;
$('pan-clear-completed').onclick = clearPanCompleted;
$('queue-resume').onclick = async () => {
  error('');
  try {
    const view = await call('linkdown.resumeQueue');
    if (Array.isArray(view?.videoQueue)) state.videoQueue = view.videoQueue;
    if (view?.task) state.task = view.task;
    if (typeof view?.queuePaused === 'boolean') state.queuePaused = view.queuePaused;
    render();
    poll();
  } catch (reason) {
    error(reason.message);
  }
};
$('history-entries').onclick = handleHistoryAction;
$('history-entries').onchange = event => {
  const box = event.target.closest?.('[data-history-select]');
  if (!box) return;
  if (box.checked) state.historySelected.add(box.dataset.historySelect);
  else state.historySelected.delete(box.dataset.historySelect);
};
$('history-filter').onchange = event => {
  state.historyFilter = event.target.value;
  state.historySelected = new Set();
  renderHistory();
};
$('history-clear').onclick = async () => {
  if (!state.history?.length) return;
  if (!window.confirm('清空全部下载记录？不会删除已下载的文件。')) return;
  error('');
  try {
    const view = await call('linkdown.clearHistory');
    state.history = Array.isArray(view?.history) ? view.history : [];
    state.historySelected = new Set();
    render();
  } catch (reason) {
    error(reason.message);
  }
};
$('history-delete-selected').onclick = deleteSelectedHistory;
$('queue-pause-all').onclick = pauseAllQueue;
$('queue-retry-failed').onclick = retryFailedQueue;
$('queue-cancel-queued').onclick = cancelQueued;
$('queue-concurrency').onchange = () => {
  const value = Number($('queue-concurrency').value);
  state.settings = {...(state.settings || {}), queueConcurrency: value};
  call('linkdown.saveSettings', {queueConcurrency: value}).catch(reason => error('并发设置保存失败：' + (reason?.message || reason)));
};
$('batch-quality').onchange = () => {
  const value = $('batch-quality').value;
  state.settings = {...(state.settings || {}), batchQuality: value};
  call('linkdown.saveSettings', {batchQuality: value}).catch(reason => error('清晰度偏好保存失败：' + (reason?.message || reason)));
};

function applyQueueView(view) {
  if (Array.isArray(view?.videoQueue)) state.videoQueue = view.videoQueue;
  if (view?.task) state.task = view.task;
  if (typeof view?.queuePaused === 'boolean') state.queuePaused = view.queuePaused;
  render();
  poll();
}

async function retryFailedQueue() {
  if (state.queueBusy) return;
  const failed = (state.videoQueue || []).filter(task => ['error', 'cancelled'].includes(task.state));
  if (!failed.length) return error('没有失败或取消的任务');
  error('');
  state.queueBusy = true;
  try {
    for (const task of failed) {
      const view = await call('linkdown.retryVideo', {id: task.id});
      if (view) applyQueueView(view);
    }
  } catch (reason) {
    error(reason.message);
  } finally {
    state.queueBusy = false;
    await refresh().catch(() => {});
  }
}

async function cancelQueued() {
  if (state.queueBusy) return;
  const queued = (state.videoQueue || []).filter(task => task.state === 'queued');
  if (!queued.length) return error('没有排队中的任务');
  error('');
  state.queueBusy = true;
  try {
    for (const task of queued) {
      const current = (state.videoQueue || []).find(row => row.id === task.id);
      if (!current || current.state !== 'queued') continue;
      const view = await call('linkdown.cancel', {id: task.id});
      if (view) applyQueueView(view);
    }
  } catch (reason) {
    error(reason.message);
  } finally {
    state.queueBusy = false;
    await refresh().catch(() => {});
  }
}

async function pauseAllQueue() {
  error('');
  try {
    const view = await call('linkdown.pauseQueue');
    applyQueueView(view);
  } catch (reason) {
    error(reason.message);
  }
}

async function deleteSelectedHistory() {
  const ids = [...state.historySelected];
  if (!ids.length) return error('请勾选要删除的记录');
  if (!window.confirm(`删除选中的 ${ids.length} 条记录？只改记录，不删文件。`)) return;
  error('');
  try {
    const view = await call('linkdown.deleteHistoryMany', {ids});
    state.historySelected = new Set();
    if (Array.isArray(view?.history)) state.history = view.history;
    render();
  } catch (reason) {
    error(reason.message);
  }
}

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

window.addEventListener('linkdown:settings-changed', () => {
  state.bili.checked = false;
  void refreshShareNote();
  refresh().then(() => poll()).catch(reason => error(reason.message));
});

refresh().then(() => poll()).catch(reason => error(reason.message));
