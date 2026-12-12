import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createFfmpegRuntimeInstaller} from './ffmpeg-runtime.mjs';

const VIDEO_URL = /^https?:\/\//i;
const MAX_TEXT = 4096;
const MAX_URL = 2048;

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

export function buildVideoArgs({url, download = false, optionIndex = null, dataRoot, outDir, ffmpegDir = ''}) {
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
  if (ffmpegDir) args.push('--ffmpeg-dir', ffmpegDir);
  if (download) args.push('--download');
  if (Number.isInteger(optionIndex) && optionIndex >= 0) args.push('--option-index', String(optionIndex));
  return args;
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
}) {
  if (!context?.dataDirectory) throw Error('插件数据目录不可用');
  const dataRoot = context.dataDirectory;
  const tmp = path.join(dataRoot, 'tmp');
  fs.mkdirSync(tmp, {recursive: true});
  let runtime = runtimeInstaller;
  let runtimeInitError = '';
  if (!runtime && runtimeManifest) {
    try {
      runtime = createFfmpegRuntimeInstaller({dataDirectory: dataRoot, manifest: runtimeManifest});
    } catch (error) {
      runtimeInitError = error.message || 'ffmpeg runtime 清单无效';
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
  let settings = {downloadDir: initialDownloadDir ? path.resolve(initialDownloadDir) : defaultDownloadDir()};
  let runtimeInstallState = {state: 'idle', phase: '', received: 0, total: 0, percent: 0, startedAt: '', finishedAt: '', error: ''};
  let runtimeInstallTask = null;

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
        if (typeof row.downloadDir === 'string' && row.downloadDir.trim()) {
          settings.downloadDir = path.resolve(row.downloadDir);
        }
      }
    } catch {
      settingsError = '设置读取失败，已使用默认下载目录';
    }
    fs.mkdirSync(settings.downloadDir, {recursive: true});
  }

  async function saveSettings(patch) {
    settings = {...settings, ...patch};
    if (typeof settings.downloadDir !== 'string' || !settings.downloadDir.trim()) throw Error('下载目录无效');
    settings.downloadDir = path.resolve(settings.downloadDir);
    fs.mkdirSync(settings.downloadDir, {recursive: true});
    const text = JSON.stringify({downloadDir: settings.downloadDir});
    if (context.storage?.write) await context.storage.write('config', 'settings.json', text);
    else fs.writeFileSync(path.join(dataRoot, 'settings.json'), text);
  }

  async function start() {
    await readSettings();
    panInfo = await pan.start();
  }

  function view() {
    return {
      state: panInfo ? 'ready' : 'starting',
      pan: {...panInfo, pid: pan.pid, events: pan.events.slice(-5)},
      settings: {downloadDir: settings.downloadDir, error: settingsError},
      task: publicTask(latestTask),
      dialog: {pending: dialogPending, error: dialogError},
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

  async function startVideo({url, download = false, optionIndex = null}) {
    if (activeTask?.state === 'running') throw Error('已有视频任务正在进行');
    const target = validateUrl(url);
    const ffmpegDir = await runtimeDirectory();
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
    };
    tasks.set(id, task);
    latestTask = task;
    activeTask = task;
    const args = buildVideoArgs({url: target, download, optionIndex, dataRoot, outDir: dir, ffmpegDir});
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
      if (row?.ok && (!download || row.download?.ok)) {
        task.state = 'done';
        task.result = row;
      } else {
        task.state = 'error';
        task.error = row?.error || row?.download?.error || `视频核心退出 ${code}`;
      }
      activeChild = null;
      activeTask = null;
    });
    return {id};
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
    if (activeChild) {
      activeChild.kill();
      activeChild = null;
      activeTask = null;
    }
    await pan.stop();
  }

  return {start, stop, view, runtimeStatus, startRuntimeInstall, detect, openShare, addShareTasks, listTasks, chooseFolder, startVideo, cancel};
}
