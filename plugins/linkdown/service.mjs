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
const PROXY_SCHEMES = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);
const MAX_PROXY = 500;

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
  const allowed = new Set(['downloadDir', 'filenameTemplate', 'codecPreference', 'proxy', 'connections', 'fragmentThreads', 'cookieBrowser']);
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
    state: task.state,
    error: task.error,
    logs: task.logs.slice(-5),
    result: task.result,
    download: task.download === true,
    optionIndex: Number.isInteger(task.optionIndex) ? task.optionIndex : null,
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
}) {
  const args = [
    '--url',
    url,
    '--data-dir',
    path.join(dataRoot, 'python-appdata'),
    '--out',
    outDir,
    '--max-seconds',
    '600',
  ];
  args.push('--filename-template', filenameTemplate);
  args.push('--codec-preference', codecPreference);
  args.push('--connections', String(connections));
  args.push('--fragment-threads', String(fragmentThreads));
  if (proxy) args.push('--proxy', proxy);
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

  function call(method, params = {}, timeoutMs = 15000) {
    if (!child || child.exitCode !== null) return Promise.reject(Error('网盘引擎未运行'));
    const id = ++nextId;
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
  const tasks = new Map();
  let latestTask = null;
  let activeTask = null;
  let activeChild = null;
  let nextTask = 0;
  let panInfo = null;
  let dialogPending = false;
  let dialogError = '';
  let settingsError = '';
  let settings = {
    downloadDir: initialDownloadDir ? path.resolve(initialDownloadDir) : defaultDownloadDir(),
    filenameTemplate: 'title_quality',
    codecPreference: 'compat',
    proxy: '',
    connections: 1,
    fragmentThreads: 1,
    cookieBrowser: '',
  };
  let runtimeInstallState = {state: 'idle', phase: '', received: 0, total: 0, percent: 0, startedAt: '', finishedAt: '', error: ''};
  let runtimeInstallTask = null;
  let runtimeLastEvent = null;
  let lastParsed = null;
  let biliLoginState = {state: 'idle', qr: '', png: '', status: '', message: '', account: null, error: '', startedAt: '', finishedAt: ''};
  let biliLoginChild = null;
  let biliLoginTimer = null;
  let biliAccountCache = {at: 0, loggedIn: false, account: null};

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
    fs.mkdirSync(settings.downloadDir, {recursive: true});
  }

  async function saveSettings(patch) {
    settings = {...settings, ...validateSettingsPatch(patch)};
    if (typeof settings.downloadDir !== 'string' || !settings.downloadDir.trim()) throw Error('下载目录无效');
    settings.downloadDir = path.resolve(settings.downloadDir);
    fs.mkdirSync(settings.downloadDir, {recursive: true});
    const text = JSON.stringify({
      downloadDir: settings.downloadDir,
      filenameTemplate: settings.filenameTemplate,
      codecPreference: settings.codecPreference,
      proxy: settings.proxy,
      connections: settings.connections,
      fragmentThreads: settings.fragmentThreads,
      cookieBrowser: settings.cookieBrowser,
    });
    if (context.storage?.write) await context.storage.write('config', 'settings.json', text);
    else fs.writeFileSync(path.join(dataRoot, 'settings.json'), text);
  }

  async function setCookieBrowser(browser) {
    const value = String(browser ?? '').trim().toLowerCase();
    if (value && !BROWSER_COOKIE_SOURCES.has(value)) throw Error('不支持的浏览器 Cookie 来源');
    await saveSettings({cookieBrowser: value});
    return view();
  }

  async function updateSettings(patch) {
    await saveSettings(patch);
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
    panInfo = await pan.start();
  }

  function view() {
    return {
      state: panInfo ? 'ready' : 'starting',
      pan: {...panInfo, pid: pan.pid, events: pan.events.slice(-5)},
      settings: {
        downloadDir: settings.downloadDir,
        filenameTemplate: settings.filenameTemplate,
        codecPreference: settings.codecPreference,
        proxy: settings.proxy,
        connections: settings.connections,
        fragmentThreads: settings.fragmentThreads,
        cookieBrowser: settings.cookieBrowser,
        error: settingsError,
      },
      task: publicTask(latestTask),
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

  function detect(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) return Promise.reject(Error('链接文本无效'));
    return pan.call('detect', {text});
  }

  function openShare(link, pwd = '') {
    if (!link || typeof link !== 'object' || !link.provider || !link.url) return Promise.reject(Error('分享链接无效'));
    return pan.call('openShare', {link, pwd: String(pwd ?? '')}, 15000);
  }

  function addShareTasks(sessionId, entries, saveDir = '') {
    if (typeof sessionId !== 'string' || !sessionId || !Array.isArray(entries) || !entries.length) {
      return Promise.reject(Error('请选择要下载的文件'));
    }
    const target = path.resolve(String(saveDir || settings.downloadDir));
    fs.mkdirSync(target, {recursive: true});
    return pan.call('addShareTasks', {sessionId, entries, saveDir: target}, 30000);
  }

  function listTasks() {
    return pan.call('listTasks');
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

  async function startVideo({url, download = false, optionIndex = null, needsFfmpeg = null}) {
    if (activeTask?.state === 'running') throw Error('已有视频任务正在进行');
    const target = validateUrl(url);
    // 首次需要高质量合并/转码时才下载 runtime。判断依据优先级：
    // 1) 页面传来的 needsFfmpeg（按解析结果算好）；2) 最近一次解析结果的对应选项。
    // 解析本身从不需要 ffmpeg，所以解析任务永远跳过等待。
    const required = needsFfmpeg === true || (download === true && selectionNeedsFfmpeg(lastParsed, optionIndex));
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
    if (activeTask?.state === 'running') throw Error('已有视频任务正在进行');
    const dir = settings.downloadDir;
    fs.mkdirSync(dir, {recursive: true});
    const id = ++nextTask;
    const task = {
      id,
      kind: download ? 'video-download' : 'video-parse',
      url: target,
      state: 'running',
      error: '',
      logs: [],
      result: null,
      download,
      optionIndex,
      ffmpeg: {
        required,
        state: ffmpegDir ? 'ready' : 'absent',
        fallback: required && !ffmpegDir,
        reason: resolution.reason,
        note: required && !ffmpegDir ? ffmpegFallbackNote(resolution, download) : '',
      },
    };
    if (task.ffmpeg.fallback) task.logs.push(`[runtime] ${task.ffmpeg.note}`);
    tasks.set(id, task);
    latestTask = task;
    activeTask = task;
    const args = buildVideoArgs({
      url: target,
      download,
      optionIndex,
      dataRoot,
      outDir: dir,
      ffmpegDir,
      cookiesFromBrowser: settings.cookieBrowser,
      filenameTemplate: settings.filenameTemplate,
      codecPreference: settings.codecPreference,
      proxy: settings.proxy,
      connections: settings.connections,
      fragmentThreads: settings.fragmentThreads,
      // 明确需要 ffmpeg 却拿不到目录时（含安装器没有下载能力），让 link-core 拒绝合并，
      // 而不是悄悄下成「视频一条 + 音频一条」两个文件。
      ffmpegRequired: required && !ffmpegDir,
    });
    const child = spawnImpl(paths.linkCore, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {...process.env, PYTHONIOENCODING: 'utf-8', TEMP: tmp, TMP: tmp},
    });
    activeChild = child;
    let stdout = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.length > 2 * 1024 * 1024) stdout = stdout.slice(-1024 * 1024);
    });
    child.stderr.on('data', chunk => {
      const text = String(chunk).trim();
      if (text) task.logs.push(text);
      if (task.logs.length > 20) task.logs.shift();
    });
    child.on('error', error => {
      task.state = 'error';
      task.error = error.message || '视频核心启动失败';
      activeChild = null;
      activeTask = null;
    });
    child.on('exit', code => {
      if (task.state === 'cancelled') return;
      const row = parseJsonLine(stdout);
      if (!download && row?.ok && Array.isArray(row.options)) {
        // 解析完成后提前算出“选哪档要合并”，让页面在点下载前就知道会不会触发 runtime。
        lastParsed = {url: target, options: row.options};
        task.needsFfmpegByOption = row.options.map(optionNeedsFfmpeg);
      }
      if (row?.ok && (!download || row.download?.ok)) {
        task.state = 'done';
        task.result = row;
      } else {
        task.state = 'error';
        task.error = row?.error || row?.download?.error || `视频核心退出 ${code}`;
        if (task.ffmpeg.fallback) task.error = `${task.ffmpeg.note} ${task.error}`.trim();
      }
      activeChild = null;
      activeTask = null;
    });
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
    if (task.state === 'running' && activeChild) {
      task.state = 'cancelled';
      activeChild.kill();
      activeChild = null;
      activeTask = null;
    }
    return view();
  }

  async function stop() {
    if (biliLoginChild) biliLoginChild.kill();
    cleanupBiliLogin();
    if (activeChild) {
      activeChild.kill();
      activeChild = null;
      activeTask = null;
    }
    await pan.stop();
  }

  return {
    start,
    stop,
    view,
    runtimeStatus,
    startRuntimeInstall,
    detect,
    openShare,
    addShareTasks,
    listTasks,
    chooseFolder,
    updateSettings,
    setCookieBrowser,
    biliLoginStatus,
    startBiliLogin,
    cancelBiliLogin,
    biliAccountStatus,
    logoutBili,
    startVideo,
    cancel,
    needsFfmpeg: option => optionNeedsFfmpeg(option),
    runtimeEnsure: (options = {}) => (availability ? availability.ensure(options) : Promise.resolve({state: 'skipped', reason: 'runtime-unavailable', fallback: true})),
  };
}
