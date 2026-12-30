import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createFfmpegRuntimeInstaller, createRuntimeAvailability} from './ffmpeg-runtime.mjs';

const VIDEO_URL = /^https?:\/\//i;
const MAX_TEXT = 4096;
const MAX_URL = 2048;
const RUNTIME_WAIT_MS = 90 * 1000;
const BROWSER_COOKIE_SOURCES = new Set(['firefox', 'edge', 'chrome', 'brave', 'opera', 'vivaldi', 'chromium']);
const FILENAME_TEMPLATES = new Set(['title_quality', 'title', 'title_id', 'uploader_title']);
const CODEC_PREFERENCES = new Set(['compat', 'quality', 'best']);
const SUBFOLDER_MODES = new Set(['none', 'platform', 'platform_uploader']);
const SUB_LANGS = new Set(['zh_orig', 'zh', 'all']);
const BATCH_QUALITIES = new Set(['best', '1080', '720', '480', 'audio']);
const QUEUE_CONCURRENCY = {min: 1, max: 4};
const TASK_CACHE_LIMIT = 200;
const PROXY_SCHEMES = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);
const MAX_PROXY = 500;
const CLOUD_PROVIDERS = new Set(['baidu', 'quark']);
const SHARE_PROVIDERS = new Set(['mega', 'baidu', 'quark']);
const SHARE_CALL_TIMEOUT_MS = 18000;

function linkdownError(message) {
  const text = String(message ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 200) || '操作失败';
  const error = Error(text);
  error.code = 'LINKDOWN_FAILED';
  return error;
}

function normalizeCloudProvider(value) {
  const provider = String(value ?? '').trim().toLowerCase();
  if (!CLOUD_PROVIDERS.has(provider)) throw linkdownError('不支持的网盘');
  return provider;
}

function publicCloudAccount(row) {
  const provider = String(row?.provider || '');
  if (!CLOUD_PROVIDERS.has(provider)) return null;
  return {
    provider,
    providerName: String(row?.providerName || ''),
    loggedIn: row?.loggedIn === true,
    uid: String(row?.uid || ''),
    nickname: String(row?.nickname || ''),
    vip: String(row?.vip || ''),
    isVip: row?.isVip === true,
    canLogin: row?.canLogin === true,
    note: String(row?.note || ''),
  };
}

function cleanShareEntries(entries) {
  if (!Array.isArray(entries) || !entries.length) throw linkdownError('请选择要下载的文件或文件夹');
  if (entries.length > 500) throw linkdownError('一次最多选择 500 项');
  const cleaned = entries.map(entry => {
    if (!entry || typeof entry !== 'object') throw linkdownError('分享条目无效');
    const id = String(entry.id ?? '').trim();
    const name = String(entry.name ?? '').trim();
    if (!id || !name) throw linkdownError('分享条目无效');
    const isDir = entry.isDir === true;
    const size = Number(entry.size);
    return {
      id: id.slice(0, 500),
      name: name.slice(0, 300),
      isDir,
      size: Number.isFinite(size) ? size : (isDir ? -1 : 0),
      path: String(entry.path || name).slice(0, 1000),
      modTime: Number.isFinite(Number(entry.modTime)) ? Number(entry.modTime) : 0,
    };
  });
  const folderPrefixes = cleaned
    .filter(entry => entry.isDir && entry.path)
    .map(entry => `${entry.path.replace(/\/+$/, '')}/`);
  const seen = new Set();
  const result = [];
  for (const entry of cleaned) {
    if (folderPrefixes.some(prefix => entry.path.startsWith(prefix))) continue;
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    result.push(entry);
  }
  if (!result.length) throw linkdownError('请选择要下载的文件或文件夹');
  return result;
}

function emptyCloudLogin(overrides = {}) {
  return {
    provider: '', state: 'idle', qrId: '', image: '', hint: '', status: '', message: '',
    account: null, error: '', startedAt: '', finishedAt: '', ...overrides,
  };
}

export function validateUrl(value) {
  if (typeof value !== 'string') throw Error('链接必须是文本');
  if (/[\u0000-\u001f\u007f]/.test(value)) throw Error('链接包含控制字符');
  const url = value.trim();
  if (!url || url.length > MAX_URL || !VIDEO_URL.test(url)) {
    throw Error('请输入 http/https 视频链接');
  }
  return url;
}

export function defaultDownloadDir() {
  return path.join(os.homedir(), 'Downloads', '链接下载器');
}

/**
 * 校验设置页提交的字段。只接受已知字段，避免把任意 JSON 写进插件数据目录。
 */
export function validateSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('设置必须是对象');
  const allowed = new Set([
    'downloadDir', 'filenameTemplate', 'codecPreference', 'subfolder',
    'saveCover', 'embedCover', 'saveSubs', 'saveDanmaku', 'burnDanmaku', 'subLangs',
    'proxy', 'connections', 'fragmentThreads', 'cookieBrowser', 'batchQuality',
    'queueConcurrency', 'appearance',
  ]);
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) throw Error(`未知设置项：${key}`);
  }
  const next = {};
  if ('downloadDir' in patch) {
    if (typeof patch.downloadDir !== 'string' || !patch.downloadDir.trim()) throw Error('下载目录无效');
    if (/\0/.test(patch.downloadDir)) throw Error('下载目录包含非法字符');
    next.downloadDir = path.resolve(patch.downloadDir.trim());
  }
  if ('filenameTemplate' in patch) {
    if (!FILENAME_TEMPLATES.has(patch.filenameTemplate)) throw Error('不支持的文件名格式');
    next.filenameTemplate = patch.filenameTemplate;
  }
  if ('codecPreference' in patch) {
    if (!CODEC_PREFERENCES.has(patch.codecPreference)) throw Error('不支持的编码偏好');
    next.codecPreference = patch.codecPreference;
  }
  if ('subfolder' in patch) {
    if (!SUBFOLDER_MODES.has(patch.subfolder)) throw Error('不支持的自动分文件夹方式');
    next.subfolder = patch.subfolder;
  }
  for (const key of ['saveCover', 'embedCover', 'saveSubs', 'saveDanmaku', 'burnDanmaku']) {
    if (key in patch) {
      if (typeof patch[key] !== 'boolean') throw Error(`${key} 必须是布尔值`);
      next[key] = patch[key];
    }
  }
  if ('subLangs' in patch) {
    if (!SUB_LANGS.has(patch.subLangs)) throw Error('不支持的字幕语言');
    next.subLangs = patch.subLangs;
  }
  if ('proxy' in patch) {
    if (typeof patch.proxy !== 'string') throw Error('代理必须是文本');
    const proxy = patch.proxy.trim();
    if (proxy.length > MAX_PROXY || /[\u0000-\u001f\u007f]/.test(proxy)) throw Error('代理地址无效');
    if (proxy) {
      let parsed;
      try {
        parsed = new URL(proxy);
      } catch {
        throw Error('代理地址无效');
      }
      if (!PROXY_SCHEMES.has(parsed.protocol) || !parsed.hostname) throw Error('代理只支持 http/https/socks5/socks5h');
    }
    next.proxy = proxy;
  }
  if ('connections' in patch) {
    const value = Number(patch.connections);
    if (!Number.isInteger(value) || value < 1 || value > 32) throw Error('每个文件连接数必须是 1–32');
    next.connections = value;
  }
  if ('fragmentThreads' in patch) {
    const value = Number(patch.fragmentThreads);
    if (!Number.isInteger(value) || value < 1 || value > 16) throw Error('分片线程数必须是 1–16');
    next.fragmentThreads = value;
  }
  if ('cookieBrowser' in patch) {
    if (typeof patch.cookieBrowser !== 'string') throw Error('浏览器 Cookie 来源无效');
    const value = patch.cookieBrowser.trim().toLowerCase();
    if (value && !BROWSER_COOKIE_SOURCES.has(value)) throw Error('不支持的浏览器 Cookie 来源');
    next.cookieBrowser = value;
  }
  if ('batchQuality' in patch) {
    if (!BATCH_QUALITIES.has(patch.batchQuality)) throw Error('不支持的清晰度偏好');
    next.batchQuality = patch.batchQuality;
  }
  if ('queueConcurrency' in patch) {
    const value = patch.queueConcurrency;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < QUEUE_CONCURRENCY.min || value > QUEUE_CONCURRENCY.max) {
      throw Error('队列并发数必须是 1–4');
    }
    next.queueConcurrency = value;
  }
  if ('appearance' in patch) {
    if (!['', 'glass', 'plain'].includes(patch.appearance)) throw Error('不支持的外观模式');
    next.appearance = patch.appearance;
  }
  return next;
}

export function parseJsonLine(text) {
  const line = String(text ?? '').trim().split(/\r?\n/).filter(Boolean).at(-1);
  if (!line) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export function publicTask(task) {
  if (!task) return null;
  return {
    id: task.id,
    kind: task.kind,
    url: task.url,
    title: task.title || '',
    batchId: task.batchId || '',
    state: task.state,
    error: task.error,
    errorKind: task.errorKind || '',
    logs: task.logs.slice(-5),
    result: task.result,
    download: task.download === true,
    optionIndex: Number.isInteger(task.optionIndex) ? task.optionIndex : null,
    preferRes: Number.isInteger(task.preferRes) ? task.preferRes : null,
    preferKind: task.preferKind || '',
    progress: task.progress ? {...task.progress} : null,
    ffmpeg: task.ffmpeg ? {...task.ffmpeg} : null,
    needsFfmpegByOption: Array.isArray(task.needsFfmpegByOption) ? [...task.needsFfmpegByOption] : null,
  };
}

export function publicRuntimeStatus(status, manifest, installation = null) {
  const installBytes = Object.values(manifest?.files ?? {}).reduce((total, row) => total + (Number(row.bytes) || 0), 0);
  return {
    state: status?.state || 'invalid',
    assetId: manifest?.assetId || '',
    version: manifest?.ffmpegVersion || '',
    source: manifest?.url || '',
    compressedBytes: Number(manifest?.bytes) || 0,
    installBytes,
    installedAt: status?.installedAt || '',
    error: status?.error || '',
    installation: {
      state: installation?.state || 'idle',
      phase: installation?.phase || '',
      received: Number(installation?.received) || 0,
      total: Number(installation?.total) || 0,
      percent: Number(installation?.percent) || 0,
      startedAt: installation?.startedAt || '',
      finishedAt: installation?.finishedAt || '',
      error: installation?.error || '',
    },
  };
}

export function buildVideoArgs({
  url,
  download = false,
  optionIndex = null,
  dataRoot,
  outDir,
  ffmpegDir = '',
  ffmpegRequired = false,
  cookiesFromBrowser = '',
  filenameTemplate = 'title_quality',
  codecPreference = 'compat',
  proxy = '',
  connections = 1,
  fragmentThreads = 1,
  subfolder = 'none',
  saveCover = false,
  embedCover = false,
  saveSubs = false,
  saveDanmaku = false,
  burnDanmaku = false,
  subLangs = 'zh_orig',
  preferRes = null,
  preferKind = '',
  listSource = '',
  myFavs = false,
}) {
  const args = [];
  if (!myFavs) args.push('--url', url);
  args.push(
    '--data-dir',
    path.join(dataRoot, 'python-appdata'),
    '--out',
    outDir,
    '--max-seconds',
    '600',
  );
  args.push('--filename-template', filenameTemplate);
  args.push('--codec-preference', codecPreference);
  args.push('--connections', String(connections));
  args.push('--fragment-threads', String(fragmentThreads));
  args.push('--subfolder', subfolder);
  if (saveCover) args.push('--save-cover');
  if (embedCover) args.push('--embed-cover');
  if (saveSubs) {
    args.push('--save-subs');
    args.push('--sub-langs', subLangs);
  }
  if (saveDanmaku || burnDanmaku) args.push('--save-danmaku');
  if (burnDanmaku) args.push('--burn-danmaku');
  if (proxy) args.push('--proxy', proxy);
  if (listSource) args.push('--list-source', listSource);
  if (myFavs) args.push('--my-favs');
  if (preferKind === 'audio') args.push('--prefer-kind', 'audio');
  else if (Number.isInteger(preferRes) && preferRes >= 0) args.push('--prefer-res', String(preferRes));
  if (ffmpegDir) args.push('--ffmpeg-dir', ffmpegDir);
  if (cookiesFromBrowser) args.push('--cookies-from-browser', cookiesFromBrowser);
  // 运行时就绪时 link-core 自行合并；明确标记需要合并却拿不到 ffmpeg 时让 link-core 明确拒绝，
  // 不能让它悄悄下载成「视频一条 + 音频一条」两个文件。
  if (ffmpegRequired && !ffmpegDir) args.push('--no-ffmpeg');
  if (download) args.push('--download');
  if (Number.isInteger(optionIndex) && optionIndex >= 0) args.push('--option-index', String(optionIndex));
  return args;
}

/**
 * 从 link-core 解析结果判断所选清晰度是否必须 ffmpeg。
 * 上游把「视频流 + 分离的音轨」组合成一个选项（streams 两条），下载后要用 ffmpeg 合并；
 * 纯音频转 FLAC/MP3 同样依赖 ffmpeg。Mega/网盘下载走 pan-engine，不受影响。
 */
export function selectionNeedsFfmpeg(result, optionIndex = null) {
  const options = Array.isArray(result?.options) ? result.options : [];
  if (!options.length) return false;
  const pick = Number.isInteger(optionIndex) && optionIndex >= 0
    ? options[optionIndex]
    : (options.find(row => row.kind === 'video') || options.at(-1));
  if (!pick || typeof pick !== 'object') return false;
  return optionNeedsFfmpeg(pick);
}

/** 单个清晰度选项是否必须 ffmpeg。 */
export function optionNeedsFfmpeg(option) {
  if (!option || typeof option !== 'object') return false;
  if (option.convert) return true;
  const format = String(option.format || '');
  const combined = /\+/.test(format) || /bestvideo/.test(format);
  if (option.kind === 'video') {
    return combined || (Array.isArray(option.streams) && option.streams.length > 1);
  }
  if (option.kind === 'audio') {
    // 上游只在需要转编码时给 convert（如 FLAC/MP3）；没有它就不需要 ffmpeg。
    return combined;
  }
  return false;
}

function createPanEngine({exe, dataDirectory, downloadDirectory, spawnImpl = spawn}) {
  let child = null;
  let ready = null;
  let nextId = 0;
  let started = false;
  let eventListener = null;
  const pending = new Map();
  const events = [];

  async function start() {
    if (started && child && child.exitCode === null) return ready;
    started = true;
    fs.mkdirSync(dataDirectory, {recursive: true});
    fs.mkdirSync(downloadDirectory, {recursive: true});
    child = spawnImpl(exe, ['-data', dataDirectory, '-download', downloadDirectory], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('网盘引擎启动超时')), 15000);
      child.__ready = value => {
        clearTimeout(timer);
        resolve(value);
      };
      child.__failed = error => {
        clearTimeout(timer);
        reject(error);
      };
    });
    createInterface({input: child.stdout}).on('line', line => {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        return;
      }
      if (row.event === 'ready') {
        child.__ready?.(row.data);
        return;
      }
      if (row.event) {
        events.push(row);
        if (events.length > 100) events.shift();
        try {
          eventListener?.(row);
        } catch {}
        return;
      }
      if (row.id && pending.has(row.id)) {
        pending.get(row.id).resolve(row);
        pending.delete(row.id);
      }
    });
    child.stderr.on('data', chunk => console.error(`[linkdown pan] ${String(chunk).trim()}`));
    child.on('error', error => {
      child.__failed?.(error);
      for (const row of pending.values()) row.reject(error);
      pending.clear();
    });
    child.on('exit', () => {
      for (const row of pending.values()) row.reject(Error('网盘引擎已退出'));
      pending.clear();
    });
    return ready;
  }

  function call(method, params = {}, timeoutMs = 15000, onId = null) {
    if (!child || child.exitCode !== null) return Promise.reject(Error('网盘引擎未运行'));
    const id = ++nextId;
    if (typeof onId === 'function') onId(id);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error(`网盘引擎调用超时：${method}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: row => {
          clearTimeout(timer);
          if (row.error) reject(Error(row.error));
          else resolve(row.result);
        },
        reject: error => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.stdin.write(`${JSON.stringify({id, method, params})}\n`);
    });
  }

  function cancel(id) {
    if (!id || !child || child.exitCode !== null) return;
    call('cancel', {request: id}, 5000).catch(() => {});
  }

  function onEvent(listener) {
    eventListener = typeof listener === 'function' ? listener : null;
  }

  async function stop() {
    if (!child || child.exitCode !== null) return;
    await call('shutdown', {}, 3000).catch(() => {});
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 1500))]);
    if (child.exitCode === null) {
      child.kill();
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  }

  return {
    start,
    call,
    cancel,
    onEvent,
    stop,
    get pid() {
      return child?.pid ?? null;
    },
    get events() {
      return events;
    },
  };
}

export function createLinkdownService({
  context,
  paths,
  runtimeManifest = null,
  runtimeInstaller = null,
  spawnImpl = spawn,
  initialDownloadDir = null,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  runtimeWaitMs = RUNTIME_WAIT_MS,
  cloudLoginPollMs = 1200,
  openFolderImpl = spawn,
  openFileImpl = spawn,
}) {
  if (!context?.dataDirectory) throw Error('插件数据目录不可用');
  const dataRoot = context.dataDirectory;
  const tmp = path.join(dataRoot, 'tmp');
  fs.mkdirSync(tmp, {recursive: true});
  let runtime = runtimeInstaller;
  let runtimeInitError = '';
  if (!runtime && runtimeManifest) {
    try {
      runtime = createFfmpegRuntimeInstaller({dataDirectory: dataRoot, manifest: runtimeManifest, fetchImpl, now});
    } catch (error) {
      runtimeInitError = error.message || 'ffmpeg runtime 清单无效';
    }
  }
  let availability = null;
  if (runtime) {
    // 自造安装器可能只实现 status()（例如只读状态、无下载能力）：这时按“不可用”处理，
    // 不把它当成缺少 install 的编程错误，页面上的 runtime 状态照常显示。
    if (typeof runtime.install === 'function') {
      try {
        availability = createRuntimeAvailability({installer: runtime, now});
      } catch (error) {
        runtimeInitError = runtimeInitError || error.message || 'ffmpeg runtime 安装器不可用';
      }
    }
  }
  const pan = createPanEngine({
    exe: paths.panEngine,
    dataDirectory: path.join(dataRoot, 'pan'),
    downloadDirectory: path.join(dataRoot, 'pan-downloads'),
    spawnImpl,
  });
  let panAlert = '';
  async function cancelPendingCaptchas() {
    try {
      const pending = await panCall('pendingCaptchas', {}, 5000);
      for (const row of Array.isArray(pending) ? pending : []) {
        if (row?.id) await panCall('cancelCaptcha', {id: row.id}, 5000).catch(() => {});
      }
    } catch {}
  }
  pan.onEvent(event => {
    if (event?.event === 'tasks') {
      for (const task of event.data?.updated || []) recordPanDownload(task);
      return;
    }
    if (event?.event !== 'captcha') return;
    panAlert = '网盘操作需要验证码，当前版本暂不支持在页面内完成验证码；相关任务已取消，请稍后重试或在浏览器中打开链接';
    void cancelPendingCaptchas();
  });
  async function panCall(method, params = {}, timeoutMs = 15000, onId = null) {
    let requestId = 0;
    try {
      return await pan.call(method, params, timeoutMs, id => {
        requestId = id;
        if (typeof onId === 'function') onId(id);
      });
    } catch (error) {
      if (requestId && /调用超时/.test(error?.message || '')) pan.cancel(requestId);
      throw linkdownError(error?.message || '网盘引擎操作失败');
    }
  }
  const tasks = new Map();
  let latestTask = null;
  const runningTasks = new Set();
  let nextTask = 0;
  let videoQueue = [];
  let batchTaskIds = [];
  let nextBatch = 0;
  let queuePaused = false;
  let queueWrite = Promise.resolve();
  let panInfo = null;
  let dialogPending = false;
  let dialogError = '';
  let settingsError = '';
  let settings = {
    downloadDir: initialDownloadDir ? path.resolve(initialDownloadDir) : defaultDownloadDir(),
    filenameTemplate: 'title_quality',
    codecPreference: 'compat',
    subfolder: 'none',
    saveCover: false,
    embedCover: false,
    saveSubs: false,
    saveDanmaku: false,
    burnDanmaku: false,
    subLangs: 'zh_orig',
    proxy: '',
    connections: 1,
    fragmentThreads: 1,
    cookieBrowser: '',
    batchQuality: 'best',
    queueConcurrency: 1,
    appearance: '',
  };
  let runtimeInstallState = {state: 'idle', phase: '', received: 0, total: 0, percent: 0, startedAt: '', finishedAt: '', error: ''};
  let runtimeInstallTask = null;
  let runtimeLastEvent = null;
  let lastParsed = null;
  let downloadHistory = [];
  let historyWrite = Promise.resolve();
  let settingsWrite = Promise.resolve();
  let biliLoginState = {state: 'idle', qr: '', png: '', status: '', message: '', account: null, error: '', startedAt: '', finishedAt: ''};
  let biliLoginChild = null;
  let biliLoginTimer = null;
  let biliAccountCache = {at: 0, loggedIn: false, account: null};
  let cloudLogin = emptyCloudLogin();
  let cloudLoginToken = 0;
  let cloudStartRequestId = 0;
  let cloudPollRequestId = 0;
  let cloudPollPromise = null;

  async function readSettings() {
    try {
      let raw = null;
      if (context.storage?.read) raw = await context.storage.read('config', 'settings.json');
      else {
        const file = path.join(dataRoot, 'settings.json');
        if (fs.existsSync(file)) raw = fs.readFileSync(file, 'utf8');
      }
      if (raw) {
        const row = JSON.parse(raw);
        settings = {...settings, ...validateSettingsPatch(row)};
      }
    } catch {
      settingsError = '设置读取失败，已使用默认值';
    }
    try {
      fs.mkdirSync(settings.downloadDir, {recursive: true});
    } catch {
      settings.downloadDir = defaultDownloadDir();
      settingsError = '下载目录不可用，已回退到默认目录';
      try { fs.mkdirSync(settings.downloadDir, {recursive: true}); } catch {}
    }
  }

  function saveSettings(patch) {
    const task = async () => {
      const next = {...settings, ...validateSettingsPatch(patch)};
      if (typeof next.downloadDir !== 'string' || !next.downloadDir.trim()) throw Error('下载目录无效');
      next.downloadDir = path.resolve(next.downloadDir);
      fs.mkdirSync(next.downloadDir, {recursive: true});
      const text = JSON.stringify({
        downloadDir: next.downloadDir,
        filenameTemplate: next.filenameTemplate,
        codecPreference: next.codecPreference,
        subfolder: next.subfolder,
        saveCover: next.saveCover,
        embedCover: next.embedCover,
        saveSubs: next.saveSubs,
        saveDanmaku: next.saveDanmaku,
        burnDanmaku: next.burnDanmaku,
        subLangs: next.subLangs,
        proxy: next.proxy,
        connections: next.connections,
        fragmentThreads: next.fragmentThreads,
        cookieBrowser: next.cookieBrowser,
        batchQuality: next.batchQuality,
        queueConcurrency: next.queueConcurrency,
        appearance: next.appearance,
      });
      if (context.storage?.write) await context.storage.write('config', 'settings.json', text);
      else fs.writeFileSync(path.join(dataRoot, 'settings.json'), text);
      settings = next;
    };
    const pending = settingsWrite.then(task, task);
    settingsWrite = pending.catch(() => {});
    return pending;
  }

  function cleanHistoryRecord(row) {
    if (!row || typeof row !== 'object') return null;
    const id = String(row.id ?? '').trim();
    const url = typeof row.url === 'string' ? row.url.slice(0, MAX_URL) : '';
    const kind = row.kind === 'pan' ? 'pan' : 'video';
    if (!id || (!url && kind !== 'pan')) return null;
    const preferKind = ['video', 'audio'].includes(row.preferKind) ? row.preferKind : '';
    return {
      id,
      kind,
      taskId: String(row.taskId || '').slice(0, 200),
      url,
      title: String(row.title || '').slice(0, 300),
      platform: String(row.platform || '').slice(0, 80),
      uploader: String(row.uploader || '').slice(0, 200),
      state: row.state === 'done' ? 'done' : 'error',
      error: String(row.error || '').slice(0, 500),
      filepath: String(row.filepath || '').slice(0, 1000),
      bytes: Math.max(0, Number(row.bytes) || 0),
      dir: String(row.dir || '').slice(0, 1000),
      optionIndex: Number.isInteger(row.optionIndex) ? row.optionIndex : null,
      needsFfmpeg: row.needsFfmpeg === true,
      preferRes: Number.isInteger(row.preferRes) ? row.preferRes : null,
      preferKind,
      finishedAt: String(row.finishedAt || ''),
    };
  }

  async function readHistory() {
    try {
      let raw = null;
      if (context.storage?.read) raw = await context.storage.read('config', 'history.json');
      else {
        const file = path.join(dataRoot, 'history.json');
        if (fs.existsSync(file)) raw = fs.readFileSync(file, 'utf8');
      }
      if (!raw) return;
      const rows = JSON.parse(raw);
      if (Array.isArray(rows)) downloadHistory = rows.map(cleanHistoryRecord).filter(Boolean).slice(0, 200);
    } catch {
      downloadHistory = [];
    }
  }

  function persistHistory() {
    const text = JSON.stringify(downloadHistory);
    const write = () => context.storage?.write
      ? context.storage.write('config', 'history.json', text)
      : fs.promises.writeFile(path.join(dataRoot, 'history.json'), text);
    historyWrite = historyWrite.then(write, write).catch(() => {});
  }

  function recordDownload(task) {
    if (!task?.download || task.historyRecorded || !['done', 'error'].includes(task.state)) return;
    task.historyRecorded = true;
    const download = task.result?.download || {};
    const filepath = String(download.filepath || '');
    const row = cleanHistoryRecord({
      id: `${now()}-${task.id}-${Math.random().toString(36).slice(2, 8)}`,
      url: task.url,
      title: task.result?.title || task.title || task.url,
      platform: task.result?.platform || '',
      uploader: task.result?.uploader || '',
      state: task.state,
      error: task.error || download.error || '',
      filepath,
      bytes: download.bytes || download.size || 0,
      dir: filepath ? path.dirname(filepath) : settings.downloadDir,
      optionIndex: task.optionIndex,
      needsFfmpeg: task.ffmpeg?.required === true,
      preferRes: task.preferRes,
      preferKind: task.preferKind,
      finishedAt: new Date(now()).toISOString(),
    });
    if (!row) return;
    downloadHistory = [row, ...downloadHistory].slice(0, 200);
    persistHistory();
  }

  function recordPanDownload(task) {
    if (!task || !task.id || !['completed', 'failed'].includes(task.status)) return;
    if (task.status === 'failed' && Number(task.retryAt) > now()) return;
    const id = `pan-${task.id}`;
    const existingIndex = downloadHistory.findIndex(row => row.id === id);
    if (existingIndex >= 0 && downloadHistory[existingIndex].state === 'done') return;
    const filepath = String(task.filePath || '');
    const existing = existingIndex >= 0 ? downloadHistory[existingIndex] : null;
    const finishedAt = task.finishedAt
      ? new Date(Number(task.finishedAt)).toISOString()
      : (existing?.finishedAt || new Date(now()).toISOString());
    const row = cleanHistoryRecord({
      id,
      kind: 'pan',
      taskId: String(task.id),
      url: '',
      title: task.name || `${task.provider || '网盘'}下载`,
      platform: task.provider || '',
      state: task.status === 'completed' ? 'done' : 'error',
      error: task.error || '',
      filepath,
      bytes: Number(task.size) > 0 ? Number(task.size) : Number(task.downloaded) || 0,
      dir: task.saveDir || '',
      finishedAt,
    });
    if (!row) return;
    if (existingIndex >= 0) {
      const changed = existing.state !== row.state || existing.error !== row.error ||
        existing.bytes !== row.bytes || existing.filepath !== row.filepath || existing.dir !== row.dir;
      if (!changed) return;
      downloadHistory = downloadHistory.map((item, index) => index === existingIndex ? row : item);
    } else {
      downloadHistory = [row, ...downloadHistory].slice(0, 200);
    }
    persistHistory();
  }

  function openHistoryFolder(id) {
    const row = downloadHistory.find(item => item.id === String(id));
    if (!row) throw Error('下载记录不存在');
    const filepath = row.filepath && fs.existsSync(row.filepath) ? row.filepath : '';
    const target = filepath || row.dir || settings.downloadDir;
    if (!target) throw Error('没有可打开的目录');
    const child = openFolderImpl('explorer.exe', filepath ? ['/select,', filepath] : [target], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    child.unref?.();
    return {opened: true, target};
  }

  function openHistoryFile(id) {
    const row = downloadHistory.find(item => item.id === String(id));
    if (!row) throw Error('下载记录不存在');
    if (!row.filepath || !fs.existsSync(row.filepath)) throw Error('下载文件不存在');
    const child = openFileImpl('explorer.exe', [row.filepath], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    child.unref?.();
    return {opened: true, target: row.filepath};
  }

  async function deleteHistory(id) {
    const before = downloadHistory.length;
    downloadHistory = downloadHistory.filter(item => item.id !== String(id));
    if (downloadHistory.length === before) throw Error('下载记录不存在');
    persistHistory();
    await historyWrite;
    return view();
  }

  async function clearHistory() {
    downloadHistory = [];
    persistHistory();
    await historyWrite;
    return view();
  }

  async function deleteHistoryMany(ids) {
    const selected = new Set((Array.isArray(ids) ? ids : []).map(String));
    if (!selected.size) throw Error('请选择要删除的记录');
    const before = downloadHistory.length;
    downloadHistory = downloadHistory.filter(item => !selected.has(item.id));
    if (downloadHistory.length === before) throw Error('没有匹配的下载记录');
    persistHistory();
    await historyWrite;
    return view();
  }

  async function retryDownload(id) {
    const row = downloadHistory.find(item => item.id === String(id));
    if (!row) throw Error('下载记录不存在');
    if (row.kind === 'pan') {
      const rows = await listTasks();
      const task = rows.find(item => String(item.id) === row.taskId);
      if (!task) {
        // 任务已被清空或引擎重启丢失：删掉这条死记录，避免“重试”永远失败。
        downloadHistory = downloadHistory.filter(item => item.id !== row.id);
        persistHistory();
        throw linkdownError('原网盘任务已不存在，已移除这条记录，请重新打开分享下载');
      }
      if (!['failed', 'paused'].includes(task.status)) throw linkdownError('当前网盘任务不能重试');
      await resumePanTask(row.taskId);
      return view();
    }
    if (row.preferKind === 'audio' || Number.isInteger(row.preferRes)) {
      enqueueVideos({
        items: [{url: row.url, title: row.title}],
        preferRes: row.preferKind === 'audio' ? 0 : row.preferRes,
        preferKind: row.preferKind || 'video',
      });
      return view();
    }
    await startVideo({url: row.url, download: true, optionIndex: row.optionIndex, needsFfmpeg: row.needsFfmpeg});
    return view();
  }

  function queuePayload() {
    return batchTaskIds
      .map(id => tasks.get(id))
      .filter(task => task && ['queued', 'paused', 'starting', 'running'].includes(task.state))
      .map(task => ({
        url: task.url,
        title: task.title || '',
        batchId: task.batchId || '',
        state: task.state === 'queued' ? 'queued' : 'paused',
        preferRes: task.preferRes,
        preferKind: task.preferKind || 'video',
        optionIndex: Number.isInteger(task.optionIndex) ? task.optionIndex : null,
      }));
  }

  async function readQueue() {
    try {
      let raw = null;
      if (context.storage?.read) raw = await context.storage.read('config', 'queue.json');
      else {
        const file = path.join(dataRoot, 'queue.json');
        if (fs.existsSync(file)) raw = fs.readFileSync(file, 'utf8');
      }
      if (!raw) return;
      const rows = JSON.parse(raw);
      if (!Array.isArray(rows)) return;
      const restoredBatch = `restored-${++nextBatch}`;
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        let url;
        try {
          url = validateUrl(row.url);
        } catch {
          continue;
        }
        const id = ++nextTask;
        const kind = row.preferKind === 'audio' ? 'audio' : 'video';
        const state = row.state === 'paused' ? 'paused' : 'queued';
        const task = {
          id,
          kind: 'video-download',
          url,
          title: String(row.title || url).slice(0, 300),
          batchId: String(row.batchId || restoredBatch),
          state,
          error: '',
          logs: [],
          result: null,
          download: true,
          optionIndex: Number.isInteger(row.optionIndex) ? row.optionIndex : null,
          preferRes: Number.isInteger(row.preferRes) ? row.preferRes : 0,
          preferKind: kind,
          interrupted: true,
          ffmpeg: {required: kind !== 'audio', state, fallback: false, reason: 'restored', note: ''},
        };
        tasks.set(id, task);
        videoQueue.push(id);
        batchTaskIds.push(id);
        if (!latestTask) latestTask = task;
        if (videoQueue.length >= TASK_CACHE_LIMIT) break;
      }
      if (videoQueue.length) queuePaused = true;
    } catch {
      // 队列文件损坏时按空队列启动，历史记录不受影响。
    }
  }

  function persistQueue() {
    const text = JSON.stringify(queuePayload());
    const write = () => context.storage?.write
      ? context.storage.write('config', 'queue.json', text)
      : fs.promises.writeFile(path.join(dataRoot, 'queue.json'), text);
    queueWrite = queueWrite.then(write, write).catch(() => {});
  }

  function resumeQueue() {
    queuePaused = false;
    const pausedIds = batchTaskIds.filter(id => tasks.get(id)?.state === 'paused');
    for (const id of pausedIds) tasks.get(id).state = 'queued';
    if (pausedIds.length) {
      videoQueue = [...pausedIds, ...videoQueue.filter(id => !pausedIds.includes(id))];
    }
    pumpVideoQueue();
    persistQueue();
    return view();
  }

  async function setCookieBrowser(browser) {
    const value = String(browser ?? '').trim().toLowerCase();
    if (value && !BROWSER_COOKIE_SOURCES.has(value)) throw Error('不支持的浏览器 Cookie 来源');
    await saveSettings({cookieBrowser: value});
    return view();
  }

  async function updateSettings(patch) {
    await saveSettings(patch);
    pumpVideoQueue();
    return view();
  }

  function biliLoginStatus() {
    return {...biliLoginState};
  }

  function cleanupBiliLogin() {
    if (biliLoginTimer) {
      clearTimeout(biliLoginTimer);
      biliLoginTimer = null;
    }
    biliLoginChild = null;
  }

  function runBiliCommand(args, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const child = spawnImpl(paths.linkCore, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {...process.env, PYTHONIOENCODING: 'utf-8', TEMP: tmp, TMP: tmp},
      });
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(Error('B 站登录状态查询超时'));
      }, timeoutMs);
      child.stdout.on('data', chunk => {
        out += chunk;
        if (out.length > 1024 * 1024) out = out.slice(-512 * 1024);
      });
      child.stderr.on('data', chunk => {
        err += chunk;
        if (err.length > 8192) err = err.slice(-4096);
      });
      child.on('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('exit', code => {
        clearTimeout(timer);
        const row = parseJsonLine(out);
        if (row) resolve(row);
        else reject(Error(err.trim() || `link-core 退出 ${code}`));
      });
    });
  }

  async function biliAccountStatus(force = false) {
    if (!force && Date.now() - biliAccountCache.at < 30000) return {...biliAccountCache};
    try {
      const row = await runBiliCommand(['--bili-status', '--data-dir', path.join(dataRoot, 'python-appdata')]);
      biliAccountCache = {
        at: Date.now(),
        loggedIn: row.loggedIn === true,
        account: row.account || null,
      };
    } catch (error) {
      biliAccountCache = {at: Date.now(), loggedIn: false, account: null};
      throw error;
    }
    return {...biliAccountCache};
  }

  function startBiliLogin() {
    if (biliLoginChild) return biliLoginStatus();
    biliLoginState = {
      state: 'starting', qr: '', png: '', status: '', message: '',
      account: biliAccountCache.account, error: '', startedAt: new Date().toISOString(), finishedAt: '',
    };
    const child = spawnImpl(paths.linkCore, ['--bili-login', '--data-dir', path.join(dataRoot, 'python-appdata')], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {...process.env, PYTHONIOENCODING: 'utf-8', TEMP: tmp, TMP: tmp},
    });
    biliLoginChild = child;
    createInterface({input: child.stdout}).on('line', line => {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        return;
      }
      if (row.event === 'qr') {
        biliLoginState = {...biliLoginState, state: 'running', qr: row.url || '', png: row.png || ''};
      } else if (row.event === 'status') {
        biliLoginState = {...biliLoginState, status: row.status || '', message: row.message || ''};
      } else if (row.event === 'success') {
        biliLoginState = {
          ...biliLoginState,
          state: 'success',
          status: 'success',
          account: row.account || null,
          finishedAt: new Date().toISOString(),
        };
        biliAccountCache = {at: Date.now(), loggedIn: true, account: row.account || null};
        cleanupBiliLogin();
      } else if (row.event === 'error') {
        biliLoginState = {
          ...biliLoginState,
          state: 'error',
          status: row.status || 'error',
          message: row.message || '',
          error: row.message || '登录失败',
          finishedAt: new Date().toISOString(),
        };
        cleanupBiliLogin();
      }
    });
    child.stderr.on('data', chunk => {
      const text = String(chunk).trim();
      if (text) biliLoginState = {...biliLoginState, message: text.slice(-300)};
    });
    child.on('exit', code => {
      if (biliLoginState.state === 'starting' || biliLoginState.state === 'running') {
        biliLoginState = {
          ...biliLoginState,
          state: 'error',
          error: `登录进程退出 ${code}`,
          finishedAt: new Date().toISOString(),
        };
      }
      cleanupBiliLogin();
    });
    biliLoginTimer = setTimeout(() => {
      if (!biliLoginChild) return;
      biliLoginChild.kill();
      biliLoginState = {...biliLoginState, state: 'error', error: '登录超时，请重试', finishedAt: new Date().toISOString()};
      cleanupBiliLogin();
    }, 200000);
    biliLoginTimer.unref?.();
    return biliLoginStatus();
  }

  function cancelBiliLogin() {
    if (biliLoginChild) biliLoginChild.kill();
    cleanupBiliLogin();
    biliLoginState = {state: 'idle', qr: '', png: '', status: '', message: '', account: biliAccountCache.account, error: '', startedAt: '', finishedAt: ''};
    return biliLoginStatus();
  }

  async function logoutBili() {
    cancelBiliLogin();
    await runBiliCommand(['--bili-logout', '--data-dir', path.join(dataRoot, 'python-appdata')], 15000).catch(() => null);
    biliAccountCache = {at: Date.now(), loggedIn: false, account: null};
    biliLoginState = {state: 'idle', qr: '', png: '', status: '', message: '', account: null, error: '', startedAt: '', finishedAt: ''};
    return biliLoginStatus();
  }

  async function start() {
    await readSettings();
    await readHistory();
    await readQueue();
    panInfo = await pan.start();
  }

  function view() {
    return {
      state: panInfo ? 'ready' : 'starting',
      panAlert,
      pan: {...panInfo, pid: pan.pid, events: pan.events.slice(-5)},
      settings: {
        downloadDir: settings.downloadDir,
        filenameTemplate: settings.filenameTemplate,
        codecPreference: settings.codecPreference,
        subfolder: settings.subfolder,
        saveCover: settings.saveCover,
        embedCover: settings.embedCover,
        saveSubs: settings.saveSubs,
        saveDanmaku: settings.saveDanmaku,
        burnDanmaku: settings.burnDanmaku,
        subLangs: settings.subLangs,
        proxy: settings.proxy,
        connections: settings.connections,
        fragmentThreads: settings.fragmentThreads,
        cookieBrowser: settings.cookieBrowser,
        batchQuality: settings.batchQuality,
        queueConcurrency: settings.queueConcurrency,
        appearance: settings.appearance,
        error: settingsError,
      },
      task: publicTask(latestTask),
      videoQueue: videoQueueView(),
      queuePaused,
      history: downloadHistory.slice(0, 200).map(row => ({...row})),
      dialog: {pending: dialogPending, error: dialogError},
      runtime: {
        installing: availability ? availability.installing : false,
        lastEvent: runtimeLastEvent ? {...runtimeLastEvent} : null,
      },
    };
  }

  async function runtimeStatus() {
    const installation = {...runtimeInstallState};
    if (runtimeInitError) return publicRuntimeStatus({state: 'invalid', error: runtimeInitError}, runtimeManifest, installation);
    if (!runtime) return publicRuntimeStatus({state: 'unavailable'}, runtimeManifest, installation);
    try {
      return publicRuntimeStatus(await runtime.status(), runtimeManifest, installation);
    } catch (error) {
      return publicRuntimeStatus({state: 'invalid', error: error.message || 'ffmpeg runtime 状态读取失败'}, runtimeManifest, installation);
    }
  }

  async function startRuntimeInstall() {
    if (runtimeInitError) throw Error(runtimeInitError);
    if (!runtime) throw Error('ffmpeg runtime 清单不可用');
    const current = await runtimeStatus();
    if (current.state === 'ready') return {started: false, status: current};
    if (runtimeInstallTask) return {started: false, status: current};
    const startedAt = new Date().toISOString();
    runtimeInstallState = {
      state: 'running',
      phase: 'download',
      received: 0,
      total: Number(runtimeManifest?.bytes) || 0,
      percent: 0,
      startedAt,
      finishedAt: '',
      error: '',
    };
    runtimeInstallTask = (async () => {
      try {
        await runtime.install({
          onProgress: row => {
            runtimeInstallState = {
              ...runtimeInstallState,
              phase: row.phase || runtimeInstallState.phase,
              received: Number(row.received) || 0,
              total: Number(row.total) || runtimeInstallState.total,
              percent: Number(row.percent) || 0,
              error: '',
            };
          },
        });
        const installed = await runtime.status();
        if (installed.state !== 'ready') throw Error(installed.error || 'ffmpeg runtime 安装后校验失败');
        runtimeInstallState = {
          ...runtimeInstallState,
          state: 'complete',
          phase: 'ready',
          percent: 100,
          finishedAt: new Date().toISOString(),
        };
      } catch (error) {
        runtimeInstallState = {
          ...runtimeInstallState,
          state: 'error',
          phase: '',
          error: error.message || 'ffmpeg runtime 安装失败',
          finishedAt: new Date().toISOString(),
        };
      } finally {
        runtimeInstallTask = null;
      }
    })();
    return {started: true, status: await runtimeStatus()};
  }

  async function runtimeDirectory() {
    if (!runtime) return '';
    try {
      const status = await runtime.status();
      return status.state === 'ready' ? status.path : '';
    } catch {
      return '';
    }
  }

  async function detect(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) return Promise.reject(linkdownError('链接文本无效'));
    panAlert = '';
    const result = await panCall('detect', {text});
    const shares = Array.isArray(result?.shares) ? result.shares : [];
    const supported = shares.filter(row => SHARE_PROVIDERS.has(String(row?.provider || '').toLowerCase()));
    const unsupported = shares
      .filter(row => !SHARE_PROVIDERS.has(String(row?.provider || '').toLowerCase()))
      .map(row => String(row?.providerName || row?.provider || '不支持的网盘'));
    return {...result, shares: supported, unsupported};
  }

  async function openShare(link, pwd = '') {
    if (!link || typeof link !== 'object' || !link.provider || !link.url) throw linkdownError('分享链接无效');
    if (!SHARE_PROVIDERS.has(String(link.provider).trim().toLowerCase())) {
      throw linkdownError(`暂不支持该网盘：${link.providerName || link.provider}`);
    }
    panAlert = '';
    return panCall('openShare', {link, pwd: String(pwd ?? '')}, SHARE_CALL_TIMEOUT_MS);
  }

  async function listShareDir(sessionId, dirId = '') {
    const sid = String(sessionId ?? '').trim();
    if (!sid) throw linkdownError('分享会话无效');
    panAlert = '';
    const entries = await panCall('listDir', {sessionId: sid, dirId: String(dirId ?? '')}, SHARE_CALL_TIMEOUT_MS);
    return Array.isArray(entries) ? entries : [];
  }

  async function shareDownloadNote(sessionId) {
    const sid = String(sessionId ?? '').trim();
    if (!sid) throw linkdownError('分享会话无效');
    const note = await panCall('downloadNote', {sessionId: sid}, 15000);
    return {note: String(note ?? '')};
  }

  function closeShare(sessionId) {
    const sid = String(sessionId ?? '').trim();
    if (!sid) return {closed: false};
    pan.call('closeShare', {sessionId: sid}, 5000).catch(() => {});
    return {closed: true};
  }

  async function addShareTasks(sessionId, entries, saveDir = '') {
    const sid = String(sessionId ?? '').trim();
    if (!sid) throw linkdownError('分享会话无效');
    const cleaned = cleanShareEntries(entries);
    panAlert = '';
    const target = path.resolve(String(saveDir || settings.downloadDir));
    fs.mkdirSync(target, {recursive: true});
    const result = await panCall('addShareTasks', {sessionId: sid, entries: cleaned, saveDir: target}, SHARE_CALL_TIMEOUT_MS);
    return {
      added: Array.isArray(result?.added) ? result.added : [],
      errors: Array.isArray(result?.errors) ? result.errors.map(String) : [],
    };
  }

  function cleanPanTaskId(id) {
    const text = String(id ?? '').trim();
    if (!text) throw linkdownError('网盘任务无效');
    return text.slice(0, 200);
  }

  async function listTasks() {
    const rows = await panCall('listTasks');
    for (const task of Array.isArray(rows) ? rows : []) recordPanDownload(task);
    return rows;
  }

  async function pausePanTask(id) {
    panAlert = '';
    await panCall('pause', {id: cleanPanTaskId(id)}, 15000);
    return listTasks();
  }

  async function resumePanTask(id) {
    panAlert = '';
    await panCall('resume', {id: cleanPanTaskId(id)}, 15000);
    return listTasks();
  }

  async function cancelPanTask(id) {
    panAlert = '';
    const taskId = cleanPanTaskId(id);
    await panCall('removeMany', {ids: [taskId], deleteFile: false}, 15000);
    const historyId = `pan-${taskId}`;
    const before = downloadHistory.length;
    downloadHistory = downloadHistory.filter(row => row.id !== historyId);
    if (downloadHistory.length !== before) persistHistory();
    return listTasks();
  }

  async function clearPanCompleted() {
    panAlert = '';
    await panCall('clearCompleted', {}, 30000);
    return listTasks();
  }

  function cloudLoginStatus() {
    const {qrId, ...rest} = cloudLogin;
    return {...rest};
  }

  async function cloudAccounts() {
    const rows = await panCall('accounts');
    return (Array.isArray(rows) ? rows : []).map(publicCloudAccount).filter(Boolean);
  }

  async function cloudTempInfo(provider) {
    const id = normalizeCloudProvider(provider);
    if (id !== 'baidu') return {provider: id, count: 0, bytes: 0, path: ''};
    const row = await panCall('baiduTempInfo', {}, 30000);
    return {
      provider: id,
      count: Math.max(0, Math.floor(Number(row?.count) || 0)),
      bytes: Math.max(0, Math.floor(Number(row?.bytes) || 0)),
      path: String(row?.path || ''),
    };
  }

  async function cleanCloudTemp(provider) {
    const id = normalizeCloudProvider(provider);
    if (id !== 'baidu') return {provider: id, removed: 0};
    const removed = await panCall('baiduCleanTemp', {}, 60000);
    return {provider: id, removed: Math.max(0, Math.floor(Number(removed) || 0))};
  }

  function cancelCloudRequests() {
    const startId = cloudStartRequestId;
    const pollId = cloudPollRequestId;
    cloudStartRequestId = 0;
    cloudPollRequestId = 0;
    if (startId) pan.cancel(startId);
    if (pollId) pan.cancel(pollId);
  }

  async function runCloudLoginStart(provider, token) {
    let requestId = 0;
    try {
      const qr = await panCall('startQR', {provider}, 30000, id => {
        requestId = id;
        cloudStartRequestId = id;
      });
      if (cloudStartRequestId === requestId) cloudStartRequestId = 0;
      if (cloudLoginToken !== token) return;
      const rawImage = String(qr?.image || '');
      if (!qr?.id || !rawImage) throw linkdownError('网盘登录二维码生成失败');
      cloudLogin = {
        ...cloudLogin,
        state: 'running',
        qrId: String(qr.id),
        image: rawImage.startsWith('data:') ? rawImage : `data:image/png;base64,${rawImage}`,
        hint: String(qr.hint || ''),
        status: 'waiting',
        error: '',
      };
      const poll = runCloudLoginPoll(provider, cloudLogin.qrId, token);
      cloudPollPromise = poll;
      void poll.catch(() => {}).finally(() => {
        if (cloudPollPromise === poll) cloudPollPromise = null;
      });
    } catch (error) {
      if (cloudStartRequestId === requestId) {
        cloudStartRequestId = 0;
        if (requestId) pan.cancel(requestId);
      }
      if (cloudLoginToken !== token) return;
      cloudLogin = {...cloudLogin, state: 'error', qrId: '', image: '', hint: '', error: error.message || '生成登录二维码失败', finishedAt: new Date().toISOString()};
    }
  }

  async function runCloudLoginPoll(provider, qrId, token) {
    while (cloudLoginToken === token && cloudLogin.qrId === qrId) {
      let result;
      let requestId = 0;
      try {
        result = await panCall('pollQR', {provider, qrId}, 60000, id => {
          requestId = id;
          cloudPollRequestId = id;
        });
      } catch (error) {
        if (cloudPollRequestId === requestId) {
          cloudPollRequestId = 0;
          if (requestId) pan.cancel(requestId);
        }
        if (cloudLoginToken !== token) return;
        cloudLogin = {...cloudLogin, state: 'error', qrId: '', image: '', hint: '', error: error.message || '登录状态查询失败', finishedAt: new Date().toISOString()};
        return;
      }
      if (cloudPollRequestId === requestId) cloudPollRequestId = 0;
      if (cloudLoginToken !== token || cloudLogin.qrId !== qrId) return;
      const stateValue = String(result?.state || 'waiting');
      if (stateValue === 'waiting' || stateValue === 'scanned') {
        cloudLogin = {...cloudLogin, state: 'running', status: stateValue};
        await new Promise(resolve => setTimeout(resolve, Math.max(0, Number(cloudLoginPollMs) || 0)));
        continue;
      }
      if (stateValue === 'confirmed') {
        const cleanAccount = result?.account?.provider === provider ? publicCloudAccount(result.account) : null;
        cloudLogin = {
          ...cloudLogin,
          state: 'success',
          status: 'confirmed',
          qrId: '',
          image: '',
          hint: '',
          account: cleanAccount,
          error: '',
          finishedAt: new Date().toISOString(),
        };
        return;
      }
      if (stateValue === 'expired') {
        cloudLogin = {...cloudLogin, state: 'expired', status: 'expired', qrId: '', image: '', hint: '', error: '二维码已过期，请重新点击扫码登录', finishedAt: new Date().toISOString()};
        return;
      }
      if (stateValue === 'rejected') {
        cloudLogin = {...cloudLogin, state: 'error', status: 'rejected', qrId: '', image: '', hint: '', error: '已在手机端取消登录', finishedAt: new Date().toISOString()};
        return;
      }
      cloudLogin = {...cloudLogin, state: 'error', status: stateValue, qrId: '', image: '', hint: '', error: `未知的登录状态：${stateValue}`, finishedAt: new Date().toISOString()};
      return;
    }
  }

  function startCloudLogin(provider) {
    const id = normalizeCloudProvider(provider);
    cancelCloudRequests();
    const token = ++cloudLoginToken;
    cloudLogin = emptyCloudLogin({provider: id, state: 'starting', startedAt: new Date().toISOString()});
    void runCloudLoginStart(id, token);
    return cloudLoginStatus();
  }

  function cancelCloudLogin() {
    cancelCloudRequests();
    cloudLoginToken += 1;
    cloudLogin = emptyCloudLogin();
    return cloudLoginStatus();
  }

  async function logoutCloud(provider) {
    const id = normalizeCloudProvider(provider);
    let pendingPoll = null;
    if (cloudLogin.provider === id) {
      cancelCloudRequests();
      cloudLoginToken += 1;
      cloudLogin = emptyCloudLogin({provider: id});
      pendingPoll = cloudPollPromise;
    }
    if (pendingPoll) await pendingPoll.catch(() => {});
    await panCall('logout', {provider: id});
    return cloudAccounts();
  }

  function chooseFolder() {
    if (dialogPending) throw Error('文件夹选择器已打开');
    if (!context.dialogs?.chooseFolder) throw Error('宿主不支持文件夹选择');
    dialogPending = true;
    dialogError = '';
    Promise.resolve()
      .then(() => context.dialogs.chooseFolder({title: '选择下载文件夹', parent: 'main'}))
      .then(async result => {
        if (result?.dir) await saveSettings({downloadDir: result.dir});
      })
      .catch(error => {
        dialogError = error.message || '文件夹选择失败';
      })
      .finally(() => {
        dialogPending = false;
      });
    return {started: true};
  }

  function videoQueueView() {
    return batchTaskIds.slice(-TASK_CACHE_LIMIT).map(id => publicTask(tasks.get(id))).filter(Boolean);
  }

  // 长会话里 tasks/batchTaskIds 只增不删会累积完整解析结果；这里按上限淘汰最旧的已完成任务。
  function pruneTaskCache() {
    if (batchTaskIds.length <= TASK_CACHE_LIMIT) return;
    let drop = batchTaskIds.length - TASK_CACHE_LIMIT;
    for (const id of [...batchTaskIds]) {
      if (drop <= 0) break;
      const task = tasks.get(id);
      if (task && ['done', 'error', 'cancelled'].includes(task.state)) {
        tasks.delete(id);
        batchTaskIds = batchTaskIds.filter(x => x !== id);
        drop -= 1;
      }
    }
  }

  async function resolveVideoRuntime(required) {
    let resolution = {state: 'skipped', reason: required ? 'runtime-unavailable' : 'not-needed', fallback: false};
    if (required && availability) {
      resolution = await availability.ensure({needed: true, waitMs: runtimeWaitMs});
      runtimeLastEvent = {
        at: new Date(now()).toISOString(),
        state: resolution.state,
        reason: resolution.reason,
        fallback: resolution.fallback === true,
        error: resolution.error || '',
      };
    }
    const ffmpegDir = resolution.state === 'ready' && resolution.path
      ? resolution.path
      : await runtimeDirectory();
    return {resolution, ffmpegDir};
  }

  function applyTaskRuntime(task, required, {resolution, ffmpegDir}) {
    task.ffmpeg = {
      required,
      state: ffmpegDir ? 'ready' : 'absent',
      fallback: required && !ffmpegDir,
      reason: resolution.reason,
      note: required && !ffmpegDir ? ffmpegFallbackNote(resolution, task.download) : '',
    };
    if (task.ffmpeg.fallback) task.logs.push(`[runtime] ${task.ffmpeg.note}`);
  }

  function spawnVideoTask(task, {ffmpegDir, required}) {
    let child;
    try {
      const dir = settings.downloadDir;
      fs.mkdirSync(dir, {recursive: true});
      const args = buildVideoArgs({
      url: task.url,
      download: task.download,
      optionIndex: task.optionIndex,
      dataRoot,
      outDir: dir,
      ffmpegDir,
      cookiesFromBrowser: settings.cookieBrowser,
      filenameTemplate: settings.filenameTemplate,
      codecPreference: settings.codecPreference,
      proxy: settings.proxy,
      connections: settings.connections,
      fragmentThreads: settings.fragmentThreads,
      subfolder: settings.subfolder,
      saveCover: settings.saveCover,
      embedCover: settings.embedCover,
      saveSubs: settings.saveSubs,
      saveDanmaku: settings.saveDanmaku,
      burnDanmaku: settings.burnDanmaku,
      subLangs: settings.subLangs,
      preferRes: task.preferRes,
      preferKind: task.preferKind,
      listSource: task.listSource || '',
      myFavs: task.myFavs === true,
      // 明确需要 ffmpeg 却拿不到目录时（含安装器没有下载能力），让 link-core 拒绝合并，
      // 而不是悄悄下成「视频一条 + 音频一条」两个文件。
      ffmpegRequired: required && !ffmpegDir,
      });
      child = spawnImpl(paths.linkCore, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {...process.env, PYTHONIOENCODING: 'utf-8', TEMP: tmp, TMP: tmp},
      });
    } catch (error) {
      task.state = 'error';
      task.error = error.message || '视频核心启动失败';
      recordDownload(task);
      persistQueue();
      task.child = null;
      runningTasks.delete(task.id);
      pumpVideoQueue();
      return;
    }
    task.child = child;
    runningTasks.add(task.id);
    task.state = 'running';
    persistQueue();
    let stdout = '';
    let lastRow = null;
    const handleLine = line => {
      const row = parseJsonLine(line);
      if (!row) return;
      if (row.event === 'progress') {
        const downloaded = Number(row.downloaded) || 0;
        const total = Number(row.total) || 0;
        const rawProgress = Number(row.progress);
        const progress = Number.isFinite(rawProgress)
          ? rawProgress
          : total > 0
            ? downloaded / total
            : 0;
        task.progress = {
          status: row.status || '',
          stage: row.stage || '',
          progress: Math.max(0, Math.min(1, progress)),
          downloaded,
          total,
          speed: Number(row.speed) || 0,
          eta: Number.isFinite(Number(row.eta)) ? Number(row.eta) : null,
          filepath: row.filepath || '',
          updatedAt: new Date(now()).toISOString(),
        };
        return;
      }
      lastRow = row;
    };
    child.stdout.on('data', chunk => {
      stdout += chunk;
      const lines = stdout.split(/\r?\n/);
      stdout = lines.pop();
      for (const line of lines) handleLine(line);
      if (stdout.length > 1024 * 1024) stdout = stdout.slice(-512 * 1024);
    });
    child.stderr.on('data', chunk => {
      const text = String(chunk).trim();
      if (text) task.logs.push(text);
      if (task.logs.length > 20) task.logs.shift();
    });
    child.on('error', error => {
      if (task.state === 'cancelled' || task.child !== child) return;
      task.state = 'error';
      task.error = error.message || '视频核心启动失败';
      recordDownload(task);
      persistQueue();
      task.child = null;
      runningTasks.delete(task.id);
      pumpVideoQueue();
    });
    child.on('exit', code => {
      if (task.state === 'cancelled' || task.child !== child) return;
      const row = lastRow || parseJsonLine(stdout);
      if (!task.download && row?.ok && Array.isArray(row.options)) {
        // 解析完成后提前算出“选哪档要合并”，让页面在点下载前就知道会不会触发 runtime。
        lastParsed = {url: task.url, options: row.options};
        task.needsFfmpegByOption = row.options.map(optionNeedsFfmpeg);
      }
      if (row?.ok && (!task.download || row.download?.ok)) {
        task.state = 'done';
        task.result = row;
      } else {
        task.state = 'error';
        task.error = row?.error || row?.download?.error || row?.message || row?.download?.message || `视频核心退出 ${code}`;
        task.errorKind = row?.errorKind || row?.download?.errorKind || '';
        if (task.ffmpeg?.fallback) task.error = `${task.ffmpeg.note} ${task.error}`.trim();
      }
      task.child = null;
      runningTasks.delete(task.id);
      recordDownload(task);
      pruneTaskCache();
      persistQueue();
      pumpVideoQueue();
    });
  }

  async function startQueuedTask(task) {
    const token = (task.runToken || 0) + 1;
    task.runToken = token;
    task.state = 'starting';
    task.progress = null;
    task.ffmpeg = {...task.ffmpeg, state: 'starting', reason: 'runtime'};
    runningTasks.add(task.id);
    const required = task.preferKind !== 'audio' || settings.burnDanmaku === true;
    let resolved;
    try {
      resolved = await resolveVideoRuntime(required);
    } catch (error) {
      if (task.runToken !== token) return;
      if (task.state === 'cancelled') {
        runningTasks.delete(task.id);
        pumpVideoQueue();
        return;
      }
      task.state = 'error';
      task.error = error.message || '视频合并组件准备失败';
      recordDownload(task);
      persistQueue();
      runningTasks.delete(task.id);
      pumpVideoQueue();
      return;
    }
    if (task.runToken !== token) return;
    if (task.state !== 'starting') {
      runningTasks.delete(task.id);
      pumpVideoQueue();
      return;
    }
    applyTaskRuntime(task, required, resolved);
    spawnVideoTask(task, {...resolved, required});
  }

  function pumpVideoQueue() {
    if (queuePaused) return;
    const cap = Math.max(1, Math.min(QUEUE_CONCURRENCY.max, Number(settings.queueConcurrency) || 1));
    while (runningTasks.size < cap) {
      let started = false;
      while (videoQueue.length) {
        const id = videoQueue.shift();
        const task = tasks.get(id);
        if (!task || task.state !== 'queued') continue;
        void startQueuedTask(task);
        started = true;
        break;
      }
      if (!started) break;
    }
  }

  function enqueueVideos({items, preferRes = 0, preferKind = 'video'} = {}) {
    if (!Array.isArray(items) || !items.length) throw Error('请选择要下载的剧集');
    if (items.length > 200) throw Error('一次最多加入 200 集');
    const kind = preferKind === 'audio' ? 'audio' : 'video';
    const res = kind === 'audio' ? null : Number(preferRes);
    if (kind === 'video' && (!Number.isInteger(res) || res < 0 || res > 4320)) throw Error('清晰度偏好无效');
    const batchId = `batch-${++nextBatch}`;
    const normalized = items.map(item => {
      if (!item || typeof item !== 'object') throw Error('剧集数据无效');
      return {
        url: validateUrl(item.url),
        title: String(item.title ?? '').trim().slice(0, 300),
      };
    });
    const ids = [];
    let firstTask = null;
    for (const item of normalized) {
      const id = ++nextTask;
      const task = {
        id,
        kind: 'video-download',
        url: item.url,
        title: item.title || item.url,
        batchId,
        state: 'queued',
        error: '',
        logs: [],
        result: null,
        download: true,
        optionIndex: null,
        preferRes: res,
        preferKind: kind,
        ffmpeg: {required: kind !== 'audio', state: 'queued', fallback: false, reason: 'queued', note: ''},
      };
      tasks.set(id, task);
      videoQueue.push(id);
      batchTaskIds.push(id);
      ids.push(id);
      if (!firstTask) firstTask = task;
    }
    if (runningTasks.size === 0) latestTask = firstTask;
    pumpVideoQueue();
    persistQueue();
    return {ids, task: publicTask(latestTask), videoQueue: videoQueueView(), queuePaused};
  }

  async function startVideo({url, download = false, optionIndex = null, needsFfmpeg = null, listSource = '', myFavs = false}) {
    if (runningTasks.size > 0) throw Error('已有视频任务正在进行');
    const target = validateUrl(url);
    // 首次需要高质量合并/转码时才下载 runtime。判断依据优先级：
    // 1) 页面传来的 needsFfmpeg（按解析结果算好）；2) 最近一次解析结果的对应选项。
    // 解析本身从不需要 ffmpeg，所以解析任务永远跳过等待。
    const required = needsFfmpeg === true
      || (download === true && (((lastParsed && lastParsed.url === target) ? selectionNeedsFfmpeg(lastParsed, optionIndex) : false) || settings.burnDanmaku === true));
    const id = ++nextTask;
    const task = {
      id,
      kind: download ? 'video-download' : 'video-parse',
      url: target,
      state: 'starting',
      error: '',
      logs: [],
      result: null,
      download,
      optionIndex,
      listSource: String(listSource || ''),
      myFavs: myFavs === true,
      ffmpeg: {required, state: 'starting', fallback: false, reason: '', note: ''},
    };
    tasks.set(id, task);
    latestTask = task;
    runningTasks.add(id);
    let resolved;
    try {
      resolved = await resolveVideoRuntime(required);
    } catch (error) {
      task.state = 'error';
      task.error = error.message || '视频核心准备失败';
      recordDownload(task);
      persistQueue();
      runningTasks.delete(id);
      pumpVideoQueue();
      throw error;
    }
    if (task.state === 'cancelled') {
      runningTasks.delete(id);
      pumpVideoQueue();
      return {id, ffmpeg: {...task.ffmpeg}};
    }
    applyTaskRuntime(task, required, resolved);
    spawnVideoTask(task, {...resolved, required});
    return {id, ffmpeg: {...task.ffmpeg}};
  }

  function ffmpegFallbackNote(resolution, download) {
    const why = resolution.reason === 'timeout'
      ? '视频合并组件还在下载（等待超时），本次先按无 ffmpeg 处理'
      : resolution.reason === 'runtime-unavailable'
        ? '视频合并组件不可用'
        : '视频合并组件下载失败';
    const detail = resolution.error ? `：${resolution.error}` : '';
    return download
      ? `${why}${detail}。需要合并或转码的清晰度已拒绝，解析和 Mega 网盘下载不受影响；可在插件页重试下载组件。`
      : `${why}${detail}。解析继续可用。`;
  }

  function cancel(id) {
    const task = tasks.get(Number(id));
    if (!task) throw Error('未知任务');
    if (task.state === 'paused') {
      task.state = 'cancelled';
      videoQueue = videoQueue.filter(item => item !== task.id);
      persistQueue();
      return view();
    }
    if (task.state === 'queued') {
      task.state = 'cancelled';
      videoQueue = videoQueue.filter(item => item !== task.id);
      persistQueue();
      return view();
    }
    if (task.state === 'starting' || task.state === 'running') {
      task.state = 'cancelled';
      if (task.child) {
        task.child.kill();
        task.child = null;
      }
      runningTasks.delete(task.id);
      persistQueue();
      pumpVideoQueue();
    }
    return view();
  }

  function pauseVideo(id) {
    const task = tasks.get(Number(id));
    if (!task) throw Error('未知任务');
    if (!task.batchId) throw Error('只能暂停队列中的视频任务');
    if (task.state !== 'running' && task.state !== 'starting') {
      throw Error('当前任务不能暂停');
    }
    task.state = 'paused';
    if (task.child) {
      task.child.kill();
      task.child = null;
    }
    runningTasks.delete(task.id);
    queuePaused = true;
    persistQueue();
    return view();
  }

  // 全局暂停：暂停所有正在进行的下载并停止调度；保留 .part 进度，继续时恢复。
  function pauseQueue() {
    queuePaused = true;
    for (const id of [...runningTasks]) {
      const task = tasks.get(id);
      if (!task) { runningTasks.delete(id); continue; }
      // 全局暂停只作用于队列批次；单条交互任务不参与，避免被冻结后无法恢复。
      if (!task.batchId) continue;
      if (task.state === 'running' || task.state === 'starting') {
        task.state = 'paused';
        if (task.child) { try { task.child.kill(); } catch {} task.child = null; }
      }
      runningTasks.delete(id);
    }
    persistQueue();
    return view();
  }

  async function stop() {
    cancelCloudRequests();
    cloudLoginToken += 1;
    cloudLogin = emptyCloudLogin();
    if (biliLoginChild) biliLoginChild.kill();
    cleanupBiliLogin();
    persistQueue();
    await queueWrite.catch(() => {});
    await historyWrite.catch(() => {});
    await settingsWrite.catch(() => {});
    for (const id of videoQueue) {
      const task = tasks.get(id);
      if (task) task.state = 'cancelled';
    }
    videoQueue = [];
    for (const id of [...runningTasks]) {
      const task = tasks.get(id);
      if (task) {
        if (task.child) { try { task.child.kill(); } catch {} task.child = null; }
        task.state = 'cancelled';
      }
    }
    runningTasks.clear();
    await pan.stop();
  }

  function retryVideo(id) {
    const task = tasks.get(Number(id));
    if (!task) throw Error('未知任务');
    if (!['error', 'cancelled'].includes(task.state)) throw Error('当前任务不能重试');
    if (task.kind !== 'video-download') throw Error('只能重试视频下载任务');
    if (!task.batchId) throw Error('只能重试队列中的任务');
    task.state = 'queued';
    task.error = '';
    task.errorKind = '';
    task.historyRecorded = false;
    task.logs = [];
    task.result = null;
    task.progress = null;
    task.ffmpeg = {...task.ffmpeg, state: 'queued', fallback: false, reason: 'queued', note: ''};
    if (!videoQueue.includes(task.id)) videoQueue.push(task.id);
    if (runningTasks.size === 0) latestTask = task;
    persistQueue();
    pumpVideoQueue();
    return view();
  }

  return {
    start,
    stop,
    view,
    runtimeStatus,
    startRuntimeInstall,
    detect,
    openShare,
    listShareDir,
    shareDownloadNote,
    closeShare,
    addShareTasks,
    listTasks,
    pausePanTask,
    resumePanTask,
    cancelPanTask,
    clearPanCompleted,
    cloudAccounts,
    cloudTempInfo,
    cleanCloudTemp,
    cloudLoginStatus,
    startCloudLogin,
    cancelCloudLogin,
    logoutCloud,
    chooseFolder,
    updateSettings,
    setCookieBrowser,
    biliLoginStatus,
    startBiliLogin,
    cancelBiliLogin,
    biliAccountStatus,
    logoutBili,
    startVideo,
    enqueueVideos,
    retryVideo,
    pauseVideo,
    pauseQueue,
    resumeQueue,
    openHistoryFolder,
    openHistoryFile,
    deleteHistory,
    deleteHistoryMany,
    clearHistory,
    retryDownload,
    cancel,
    needsFfmpeg: option => optionNeedsFfmpeg(option),
    runtimeEnsure: (options = {}) => (availability ? availability.ensure(options) : Promise.resolve({state: 'skipped', reason: 'runtime-unavailable', fallback: true})),
  };
}
