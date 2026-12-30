import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {
  buildVideoArgs,
  createLinkdownService,
  defaultDownloadDir,
  parseJsonLine,
  publicTask,
  validateSettingsPatch,
  validateUrl,
} from './service.mjs';

test('视频链接只接受 http/https，并拒绝控制字符和超长值', () => {
  assert.equal(validateUrl(' https://example.com/a.mp4 '), 'https://example.com/a.mp4');
  assert.equal(validateUrl('http://example.com/a'), 'http://example.com/a');
  assert.throws(() => validateUrl('file:///tmp/a.mp4'), /http\/https/);
  assert.throws(() => validateUrl('javascript:alert(1)'), /http\/https/);
  assert.throws(() => validateUrl('https://example.com/\n'), /控制|http\/https|链接/);
  assert.throws(() => validateUrl(`https://example.com/${'a'.repeat(2100)}`), /链接/);
});

test('默认下载目录在用户下载目录下', () => {
  assert.match(defaultDownloadDir(), /Downloads[\\/]链接下载器$/);
});

test('设置只接受已知字段和合法范围', () => {
  assert.deepEqual(validateSettingsPatch({
    filenameTemplate: 'title',
    codecPreference: 'best',
    subfolder: 'platform_uploader',
    saveCover: true,
    embedCover: true,
    saveSubs: true,
    saveDanmaku: true,
    burnDanmaku: true,
    subLangs: 'all',
    connections: 4,
    fragmentThreads: 2,
  }), {
    filenameTemplate: 'title',
    codecPreference: 'best',
    subfolder: 'platform_uploader',
    saveCover: true,
    embedCover: true,
    saveSubs: true,
    saveDanmaku: true,
    burnDanmaku: true,
    subLangs: 'all',
    connections: 4,
    fragmentThreads: 2,
  });
  assert.throws(() => validateSettingsPatch({unknown: true}), /未知设置项/);
  assert.throws(() => validateSettingsPatch({filenameTemplate: 'bad'}), /文件名格式/);
  assert.throws(() => validateSettingsPatch({codecPreference: 'bad'}), /编码偏好/);
  assert.throws(() => validateSettingsPatch({subfolder: 'bad'}), /分文件夹/);
  assert.throws(() => validateSettingsPatch({subLangs: 'bad'}), /字幕语言/);
  assert.throws(() => validateSettingsPatch({saveCover: 'true'}), /布尔值/);
  assert.throws(() => validateSettingsPatch({proxy: 'ftp://example.com'}), /代理只支持/);
  assert.throws(() => validateSettingsPatch({connections: 0}), /连接数/);
  assert.throws(() => validateSettingsPatch({fragmentThreads: 17}), /线程数/);
  assert.deepEqual(validateSettingsPatch({batchQuality: '1080'}), {batchQuality: '1080'});
  assert.throws(() => validateSettingsPatch({batchQuality: 'bad'}), /清晰度偏好/);
  assert.deepEqual(validateSettingsPatch({queueConcurrency: 2}), {queueConcurrency: 2});
  assert.throws(() => validateSettingsPatch({queueConcurrency: 0}), /并发/);
  assert.throws(() => validateSettingsPatch({queueConcurrency: 5}), /并发/);
  assert.deepEqual(validateSettingsPatch({appearance: 'glass'}), {appearance: 'glass'});
  assert.deepEqual(validateSettingsPatch({appearance: 'plain'}), {appearance: 'plain'});
  assert.deepEqual(validateSettingsPatch({appearance: ''}), {appearance: ''});
  assert.throws(() => validateSettingsPatch({appearance: 'neon'}), /外观/);
});

test('设置保存后可从 view 读取并持久化', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-settings-'));
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
    });
    const downloadDir = path.join(data, 'downloads');
    const view = await service.updateSettings({
      downloadDir,
      filenameTemplate: 'uploader_title',
      codecPreference: 'quality',
      subfolder: 'platform',
      saveCover: true,
      embedCover: false,
      saveSubs: true,
      saveDanmaku: true,
      burnDanmaku: true,
      subLangs: 'zh',
      proxy: 'http://127.0.0.1:7890',
      connections: 6,
      fragmentThreads: 3,
      cookieBrowser: 'edge',
      batchQuality: '720',
      appearance: 'glass',
    });
    assert.equal(view.settings.downloadDir, downloadDir);
    assert.equal(view.settings.filenameTemplate, 'uploader_title');
    assert.equal(view.settings.codecPreference, 'quality');
    assert.equal(view.settings.subfolder, 'platform');
    assert.equal(view.settings.saveCover, true);
    assert.equal(view.settings.saveSubs, true);
    assert.equal(view.settings.saveDanmaku, true);
    assert.equal(view.settings.burnDanmaku, true);
    assert.equal(view.settings.subLangs, 'zh');
    assert.equal(view.settings.proxy, 'http://127.0.0.1:7890');
    assert.equal(view.settings.connections, 6);
    assert.equal(view.settings.fragmentThreads, 3);
    assert.equal(view.settings.cookieBrowser, 'edge');
    assert.equal(view.settings.batchQuality, '720');
    assert.equal(view.settings.appearance, 'glass');
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8'));
    assert.equal(saved.filenameTemplate, 'uploader_title');
    assert.equal(saved.connections, 6);
    assert.equal(saved.subfolder, 'platform');
    assert.equal(saved.saveCover, true);
    assert.equal(saved.saveSubs, true);
    assert.equal(saved.saveDanmaku, true);
    assert.equal(saved.burnDanmaku, true);
    assert.equal(saved.batchQuality, '720');
    assert.equal(saved.subLangs, 'zh');
    assert.equal(saved.appearance, 'glass');
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('设置写入失败时不提交内存状态且并发保存按顺序合并', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-settings-fail-'));
  try {
    let failWrite = true;
    let stored = null;
    const service = createLinkdownService({
      context: {
        dataDirectory: data,
        storage: {
          read: async () => stored,
          write: async (_category, _name, value) => {
            if (failWrite) throw Error('disk full');
            await new Promise(resolve => setTimeout(resolve, 10));
            stored = value;
          },
        },
      },
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
    });
    assert.equal(service.view().settings.appearance, '');
    await assert.rejects(service.updateSettings({appearance: 'glass'}), /disk full/);
    assert.equal(service.view().settings.appearance, '', '写入失败不应修改内存设置');
    assert.equal(stored, null);

    failWrite = false;
    const [first, second] = await Promise.all([
      service.updateSettings({appearance: 'glass'}),
      service.updateSettings({queueConcurrency: 2}),
    ]);
    assert.equal(first.settings.appearance, 'glass');
    assert.equal(second.settings.queueConcurrency, 2);
    assert.equal(second.settings.appearance, 'glass');
    const saved = JSON.parse(stored);
    assert.equal(saved.appearance, 'glass');
    assert.equal(saved.queueConcurrency, 2);
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('任务对外只暴露有限日志和结果', () => {
  const task = publicTask({
    id: 1,
    kind: 'video-parse',
    url: 'https://example.com/a',
    state: 'done',
    error: '',
    logs: ['1', '2', '3', '4', '5', '6'],
    result: {ok: true},
  });
  assert.equal(task.logs.length, 5);
  assert.equal(task.logs.at(-1), '6');
  assert.equal(task.result.ok, true);
});

test('sidecar stdout 只解析最后一行 JSON', () => {
  assert.deepEqual(parseJsonLine('log\n{"ok":true}\n'), {ok: true});
  assert.equal(parseJsonLine('not json'), null);
  assert.equal(parseJsonLine(''), null);
});

test('runtime status exposes manifest metadata without the installed path', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-status-'));
  const manifest = {
    assetId: 'ffmpeg-test',
    ffmpegVersion: 'N-test',
    url: 'https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/test.tar.gz',
    bytes: 100,
    files: {
      'ffmpeg.exe': {bytes: 60},
      'ffprobe.exe': {bytes: 40},
    },
  };
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      runtimeManifest: manifest,
      runtimeInstaller: {
        status: async () => ({state: 'ready', path: 'C:\\private\\ffmpeg', installedAt: '2026-12-12T00:00:00.000Z'}),
      },
    });
    assert.deepEqual(await service.runtimeStatus(), {
      state: 'ready',
      assetId: 'ffmpeg-test',
      version: 'N-test',
      source: manifest.url,
      compressedBytes: 100,
      installBytes: 100,
      installedAt: '2026-12-12T00:00:00.000Z',
      error: '',
      installation: {
        state: 'idle',
        phase: '',
        received: 0,
        total: 0,
        percent: 0,
        startedAt: '',
        finishedAt: '',
        error: '',
      },
    });
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('runtime status reports an installer failure as invalid', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-status-error-'));
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      runtimeInstaller: {
        status: async () => { throw Error('runtime 损坏'); },
        install: async () => { throw Error('不应下载'); },
      },
    });
    const status = await service.runtimeStatus();
    assert.equal(status.state, 'invalid');
    assert.equal(status.error, 'runtime 损坏');
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('bundled runtime manifest reports missing without downloading', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-status-real-'));
  try {
    const manifest = JSON.parse(fs.readFileSync(new URL('./ffmpeg-runtime.json', import.meta.url), 'utf8'));
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      runtimeManifest: manifest,
    });
    const status = await service.runtimeStatus();
    assert.equal(status.state, 'missing');
    assert.equal(status.assetId, manifest.assetId);
    assert.equal(status.compressedBytes, manifest.bytes);
    assert.equal(status.installBytes, Object.values(manifest.files).reduce((total, row) => total + row.bytes, 0));
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('runtime install starts in the background, exposes progress and completes once', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-install-'));
  const manifest = {
    assetId: 'ffmpeg-test',
    ffmpegVersion: 'N-test',
    url: 'https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/test.tar.gz',
    bytes: 100,
    files: {
      'ffmpeg.exe': {bytes: 60},
      'ffprobe.exe': {bytes: 40},
    },
  };
  let ready = false;
  let finish;
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      runtimeManifest: manifest,
      runtimeInstaller: {
        status: async () => ready
          ? {state: 'ready', path: 'C:\\runtime', installedAt: '2026-12-12T00:00:00.000Z'}
          : {state: 'missing'},
        install: async ({onProgress}) => {
          onProgress({phase: 'download', received: 50, total: 100, percent: 50});
          await new Promise(resolve => { finish = resolve; });
          ready = true;
        },
      },
    });
    const started = await service.startRuntimeInstall();
    assert.equal(started.started, true);
    const running = await service.runtimeStatus();
    assert.equal(running.installation.state, 'running');
    assert.equal(running.installation.phase, 'download');
    assert.equal(running.installation.percent, 50);
    assert.equal(running.installation.received, 50);
    finish();
    await new Promise(resolve => setTimeout(resolve, 20));
    const completed = await service.runtimeStatus();
    assert.equal(completed.state, 'ready');
    assert.equal(completed.installation.state, 'complete');
    assert.equal(completed.installation.percent, 100);
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('video arguments include --ffmpeg-dir only when the runtime is ready', () => {
  const base = {
    url: 'https://example.com/a.mp4',
    dataRoot: 'G:\\data',
    outDir: 'G:\\out',
  };
  const without = buildVideoArgs({...base, download: false, optionIndex: null});
  assert.equal(without.includes('--ffmpeg-dir'), false);
  assert.deepEqual(without.slice(without.indexOf('--filename-template'), without.indexOf('--filename-template') + 2), ['--filename-template', 'title_quality']);
  const withRuntime = buildVideoArgs({
    ...base,
    download: true,
    optionIndex: 2,
    ffmpegDir: 'G:\\data\\runtime\\ffmpeg\\packages\\ffmpeg-test',
    proxy: 'http://127.0.0.1:7890',
    connections: 3,
    fragmentThreads: 2,
  });
  const index = withRuntime.indexOf('--ffmpeg-dir');
  assert.ok(index > 0);
  assert.equal(withRuntime[index + 1], 'G:\\data\\runtime\\ffmpeg\\packages\\ffmpeg-test');
  assert.deepEqual(withRuntime.slice(withRuntime.indexOf('--connections'), withRuntime.indexOf('--connections') + 2), ['--connections', '3']);
  assert.deepEqual(withRuntime.slice(withRuntime.indexOf('--fragment-threads'), withRuntime.indexOf('--fragment-threads') + 2), ['--fragment-threads', '2']);
  assert.deepEqual(withRuntime.slice(withRuntime.indexOf('--proxy'), withRuntime.indexOf('--proxy') + 2), ['--proxy', 'http://127.0.0.1:7890']);
  assert.equal(withRuntime.includes('--download'), true);
  assert.deepEqual(withRuntime.slice(-2), ['--option-index', '2']);
  const batch = buildVideoArgs({...base, preferRes: 1080});
  assert.deepEqual(batch.slice(batch.indexOf('--prefer-res'), batch.indexOf('--prefer-res') + 2), ['--prefer-res', '1080']);
  const saved = buildVideoArgs({
    ...base,
    subfolder: 'platform_uploader',
    saveCover: true,
    embedCover: true,
    saveSubs: true,
    saveDanmaku: true,
    burnDanmaku: true,
    subLangs: 'all',
  });
  assert.deepEqual(saved.slice(saved.indexOf('--subfolder'), saved.indexOf('--subfolder') + 2), ['--subfolder', 'platform_uploader']);
  assert.equal(saved.includes('--save-cover'), true);
  assert.equal(saved.includes('--embed-cover'), true);
  assert.equal(saved.includes('--save-subs'), true);
  assert.equal(saved.includes('--save-danmaku'), true);
  assert.equal(saved.includes('--burn-danmaku'), true);
  assert.deepEqual(saved.slice(saved.indexOf('--sub-langs'), saved.indexOf('--sub-langs') + 2), ['--sub-langs', 'all']);
  const collection = buildVideoArgs({...base, listSource: 'fav:123'});
  assert.deepEqual(collection.slice(collection.indexOf('--list-source'), collection.indexOf('--list-source') + 2), ['--list-source', 'fav:123']);
  const favorites = buildVideoArgs({...base, myFavs: true});
  assert.equal(favorites.includes('--my-favs'), true);
  assert.equal(favorites.includes('--url'), false);
});

test('startVideo passes the verified runtime directory to link-core', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-spawn-'));
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = {write() {}};
  child.exitCode = null;
  child.kill = () => {};
  let spawned = null;
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {status: async () => ({state: 'ready', path: 'C:\\runtime\\ffmpeg'})},
      spawnImpl: (exe, args, options) => {
        spawned = {exe, args, options};
        return child;
      },
    });
    assert.deepEqual(await service.startVideo({url: 'https://example.com/a.mp4', download: true, optionIndex: 1}), {
      id: 1,
      ffmpeg: {required: false, state: 'ready', fallback: false, reason: 'not-needed', note: ''},
    });
    assert.equal(spawned.exe, 'link-core.exe');
    const index = spawned.args.indexOf('--ffmpeg-dir');
    assert.ok(index > 0);
    assert.equal(spawned.args[index + 1], 'C:\\runtime\\ffmpeg');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

function makeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = {write() {}};
  child.exitCode = null;
  child.kill = () => {};
  return child;
}

function finishChild(child, payload, code = 0) {
  child.stdout.emit('data', Buffer.from(JSON.stringify(payload) + '\n'));
  child.emit('exit', code);
}

function makePanChild(handler) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.stdin = {
    write(line) {
      const message = JSON.parse(line);
      if (message.method === 'shutdown') {
        child.stdout.write(JSON.stringify({id: message.id, result: {}}) + '\n');
        setTimeout(() => {
          if (child.exitCode === null) {
            child.exitCode = 0;
            child.emit('exit', 0);
          }
        }, 5);
        return;
      }
      Promise.resolve()
        .then(() => handler(message))
        .then(result => {
          if (child.exitCode === null) child.stdout.write(JSON.stringify({id: message.id, result: result ?? null}) + '\n');
        })
        .catch(error => {
          if (child.exitCode === null) child.stdout.write(JSON.stringify({id: message.id, error: error?.message || String(error)}) + '\n');
        });
    },
  };
  child.kill = () => {
    if (child.exitCode === null) {
      child.exitCode = 0;
      child.emit('exit', 0);
    }
  };
  setImmediate(() => child.stdout.write(JSON.stringify({event: 'ready', data: {version: 'test'}}) + '\n'));
  return child;
}

async function waitFor(check, message = '等待条件超时', timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw Error(message);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test('enqueueVideos downloads selected episodes sequentially', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-queue-'));
  const spawns = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {status: async () => ({state: 'ready', path: 'C:\\runtime\\ffmpeg'})},
      spawnImpl: (exe, args) => {
        const child = makeChild();
        spawns.push({exe, args, child});
        return child;
      },
    });
    const queued = service.enqueueVideos({
      items: [
        {url: 'https://example.com/a.mp4', title: 'P1'},
        {url: 'https://example.com/b.mp4', title: 'P2'},
      ],
      preferRes: 1080,
      preferKind: 'video',
    });
    assert.equal(queued.ids.length, 2);
    assert.deepEqual(service.view().videoQueue.map(task => task.state), ['starting', 'queued']);
    await waitFor(() => spawns.length === 1, '第一集未启动');
    assert.equal(spawns[0].args.includes('--download'), true);
    assert.equal(spawns[0].args[spawns[0].args.indexOf('--prefer-res') + 1], '1080');
    assert.equal(spawns[0].args[spawns[0].args.indexOf('--ffmpeg-dir') + 1], 'C:\\runtime\\ffmpeg');

    finishChild(spawns[0].child, {ok: true, options: [], download: {ok: true, filepath: 'a.mp4'}});
    await waitFor(() => spawns.length === 2, '第二集未启动');
    assert.equal(spawns[1].args[spawns[1].args.indexOf('--url') + 1], 'https://example.com/b.mp4');
    finishChild(spawns[1].child, {ok: true, options: [], download: {ok: true, filepath: 'b.mp4'}});
    await waitFor(() => service.view().videoQueue.every(task => task.state === 'done'), '队列未完成');
    assert.deepEqual(service.view().videoQueue.map(task => task.title), ['P1', 'P2']);
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('queue cancel skips a queued episode and retry requeues it', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-queue-cancel-'));
  const spawns = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: (exe, args) => {
        const child = makeChild();
        spawns.push({exe, args, child});
        return child;
      },
    });
    const queued = service.enqueueVideos({
      items: [
        {url: 'https://example.com/a.mp4', title: 'P1'},
        {url: 'https://example.com/b.mp4', title: 'P2'},
      ],
      preferKind: 'audio',
    });
    await waitFor(() => spawns.length === 1, '第一集未启动');
    const cancelled = service.cancel(queued.ids[1]);
    assert.equal(cancelled.videoQueue[1].state, 'cancelled');
    finishChild(spawns[0].child, {ok: true, options: [], download: {ok: true}});
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(spawns.length, 1);
    const retried = service.retryVideo(queued.ids[1]);
    assert.ok(['queued', 'starting'].includes(retried.videoQueue[1].state));
    await waitFor(() => spawns.length === 2, '重试任务未启动');
    finishChild(spawns[1].child, {ok: true, options: [], download: {ok: true}});
    await waitFor(() => service.view().videoQueue[1].state === 'done', '重试任务未完成');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('queue pause stops the active child and resume restarts the same episode', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-queue-pause-'));
  const spawns = [];
  let killed = 0;
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: (exe, args) => {
        const child = makeChild();
        child.kill = () => { killed += 1; };
        spawns.push({exe, args, child});
        return child;
      },
    });
    const queued = service.enqueueVideos({
      items: [
        {url: 'https://example.com/a.mp4', title: 'P1'},
        {url: 'https://example.com/b.mp4', title: 'P2'},
      ],
      preferKind: 'audio',
    });
    await waitFor(() => spawns.length === 1, '第一集未启动');
    const paused = service.pauseVideo(queued.ids[0]);
    assert.equal(paused.queuePaused, true);
    assert.equal(paused.videoQueue[0].state, 'paused');
    assert.equal(killed, 1);
    assert.equal(spawns.length, 1);
    await new Promise(resolve => setTimeout(resolve, 20));
    const disk = JSON.parse(fs.readFileSync(path.join(data, 'queue.json'), 'utf8'));
    assert.equal(disk[0].state, 'paused');

    const resumed = service.resumeQueue();
    assert.equal(resumed.queuePaused, false);
    await waitFor(() => spawns.length === 2, '暂停任务未恢复');
    assert.equal(spawns[1].args[spawns[1].args.indexOf('--url') + 1], 'https://example.com/a.mp4');
    finishChild(spawns[1].child, {ok: true, options: [], download: {ok: true}});
    await waitFor(() => spawns.length === 3, '第二集未启动');
    assert.equal(spawns[2].args[spawns[2].args.indexOf('--url') + 1], 'https://example.com/b.mp4');
    finishChild(spawns[2].child, {ok: true, options: [], download: {ok: true}});
    await waitFor(() => service.view().videoQueue.every(task => task.state === 'done'), '恢复队列未完成');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('enqueueVideos rejects empty or invalid items without partial queue entries', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-queue-invalid-'));
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
    });
    assert.throws(() => service.enqueueVideos({items: []}), /选择要下载的剧集/);
    assert.throws(() => service.enqueueVideos({items: [{url: 'https://example.com/a'}, {url: 'file:///bad'}]}), /http\/https/);
    assert.equal(service.view().videoQueue.length, 0);
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('download history records completed downloads and retry starts a new task', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-history-'));
  const spawns = [];
  const opened = [];
  const openedFiles = [];
  const filepath = path.join(data, 'downloads', 'History Video.mp4');
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {status: async () => ({state: 'ready', path: 'C:\\runtime\\ffmpeg'})},
      openFolderImpl: (exe, args) => {
        opened.push({exe, args});
        return {unref() {}};
      },
      openFileImpl: (exe, args) => {
        openedFiles.push({exe, args});
        return {unref() {}};
      },
      spawnImpl: (exe, args) => {
        const child = makeChild();
        spawns.push({exe, args, child});
        return child;
      },
    });
    await service.startVideo({url: 'https://example.com/history.mp4', download: true, optionIndex: 0});
    await waitFor(() => spawns.length === 1, '历史任务未启动');
    fs.mkdirSync(path.dirname(filepath), {recursive: true});
    fs.writeFileSync(filepath, 'video');
    finishChild(spawns[0].child, {
      ok: true,
      options: [],
      title: 'History Video',
      platform: 'B站',
      uploader: 'UP',
      download: {ok: true, filepath, bytes: 1234},
    });
    await waitFor(() => service.view().history.length === 1, '历史记录未写入');
    const record = service.view().history[0];
    assert.equal(record.title, 'History Video');
    assert.equal(record.platform, 'B站');
    assert.equal(record.state, 'done');
    assert.equal(record.bytes, 1234);
    assert.equal(record.filepath, filepath);
    assert.deepEqual(service.openHistoryFolder(record.id), {opened: true, target: filepath});
    assert.deepEqual(opened[0], {exe: 'explorer.exe', args: ['/select,', filepath]});
    assert.deepEqual(service.openHistoryFile(record.id), {opened: true, target: filepath});
    assert.deepEqual(openedFiles[0], {exe: 'explorer.exe', args: [filepath]});
    await new Promise(resolve => setTimeout(resolve, 20));
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'history.json'), 'utf8'));
    assert.equal(saved[0].title, 'History Video');

    const retried = await service.retryDownload(record.id);
    assert.ok(['starting', 'running'].includes(retried.task.state));
    await waitFor(() => spawns.length === 2, '重试任务未启动');
    finishChild(spawns[1].child, {
      ok: true,
      options: [],
      title: 'History Video',
      download: {ok: true, filepath, bytes: 1234},
    });
    await waitFor(() => service.view().history.length === 2, '重试历史未写入');
    const deleted = await service.deleteHistory(record.id);
    assert.equal(deleted.history.length, 1);
    assert.equal(fs.existsSync(filepath), true);
    const cleared = await service.clearHistory();
    assert.equal(cleared.history.length, 0);
    assert.equal(fs.existsSync(filepath), true);
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('queue file restores as paused and resume starts the restored task', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-queue-restore-'));
  const spawns = [];
  const panChildren = [];
  try {
    fs.writeFileSync(path.join(data, 'queue.json'), JSON.stringify([
      {
        url: 'https://example.com/restored.mp4',
        title: 'Restored P1',
        batchId: 'batch-old',
        preferKind: 'audio',
        preferRes: null,
      },
    ]));
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {status: async () => ({state: 'ready', path: 'C:\\runtime\\ffmpeg'})},
      spawnImpl: (exe, args) => {
        if (exe === 'pan-engine.exe') {
          const child = new EventEmitter();
          child.stdout = new PassThrough();
          child.stderr = new PassThrough();
          child.stdin = {
            write(line) {
              const message = JSON.parse(line);
              if (message.method === 'shutdown') {
                child.stdout.write(JSON.stringify({id: message.id, result: {}}) + '\n');
                setTimeout(() => {
                  child.exitCode = 0;
                  child.emit('exit', 0);
                }, 30);
              }
            },
          };
          child.exitCode = null;
          child.kill = () => {
            child.exitCode = 0;
            child.emit('exit', 0);
          };
          panChildren.push(child);
          setImmediate(() => child.stdout.write(JSON.stringify({event: 'ready', data: {version: 'test'}}) + '\n'));
          return child;
        }
        const child = makeChild();
        spawns.push({exe, args, child});
        return child;
      },
    });
    await service.start();
    const restored = service.view();
    assert.equal(restored.videoQueue.length, 1);
    assert.equal(restored.videoQueue[0].state, 'queued');
    assert.equal(restored.queuePaused, true);
    assert.equal(spawns.length, 0);

    const resumed = service.resumeQueue();
    assert.equal(resumed.queuePaused, false);
    await waitFor(() => spawns.length === 1, '恢复任务未启动');
    finishChild(spawns[0].child, {ok: true, options: [], download: {ok: true}});
    await waitFor(() => service.view().videoQueue[0].state === 'done', '恢复任务未完成');
    await service.stop();
    assert.equal(panChildren.length, 1);
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('link-core progress lines update the public task progress', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-progress-'));
  const spawns = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {status: async () => ({state: 'ready', path: 'C:\\runtime\\ffmpeg'})},
      spawnImpl: (exe, args) => {
        const child = makeChild();
        spawns.push({exe, args, child});
        return child;
      },
    });
    await service.startVideo({url: 'https://example.com/progress.mp4', download: true, optionIndex: 0});
    await waitFor(() => spawns.length === 1, '进度任务未启动');
    spawns[0].child.stdout.emit('data', Buffer.from(JSON.stringify({
      event: 'progress',
      status: 'running',
      stage: '',
      progress: 0.42,
      downloaded: 420,
      total: 1000,
      speed: 100,
      eta: 6,
      filepath: '',
    }) + '\n'));
    await new Promise(resolve => setImmediate(resolve));
    const progress = service.view().task.progress;
    assert.equal(progress.progress, 0.42);
    assert.equal(progress.downloaded, 420);
    assert.equal(progress.total, 1000);
    assert.equal(progress.speed, 100);
    assert.equal(progress.eta, 6);
    finishChild(spawns[0].child, {ok: true, options: [], download: {ok: true, filepath: 'x', bytes: 1000}});
    await new Promise(resolve => setImmediate(resolve));
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('burnDanmaku forces ffmpeg runtime requirement for downloads', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-burn-required-'));
  const spawns = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {status: async () => ({state: 'missing'})},
      spawnImpl: (exe, args) => {
        const child = makeChild();
        spawns.push({exe, args, child});
        return child;
      },
    });
    await service.updateSettings({burnDanmaku: true});
    const started = await service.startVideo({url: 'https://example.com/burn.mp4', download: true, optionIndex: 0});
    assert.equal(started.ffmpeg.required, true);
    assert.equal(started.ffmpeg.fallback, true);
    assert.equal(spawns[0].args.includes('--burn-danmaku'), true);
    assert.equal(spawns[0].args.includes('--no-ffmpeg'), true);
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('link-core 解析失败只带 message 时把真实原因透传给任务', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-error-message-'));
  const child = makeChild();
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: () => child,
    });
    await service.startVideo({url: 'https://example.com/broken.mp4', download: false});
    await waitFor(() => service.view().task?.state === 'running', '解析任务未启动');
    // link_core 的解析失败只写 message（无 error 字段），退出码非 0。
    finishChild(child, {ok: false, message: '该视频是私享视频', errorKind: 'unavailable', raw: 'ERROR: private'}, 1);
    await waitFor(() => service.view().task?.state === 'error', '任务未进入错误态');
    assert.equal(service.view().task.error, '该视频是私享视频');
    assert.equal(service.view().task.errorKind, 'unavailable');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('link-core 下载失败时从 download.errorKind 透传归类', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-dl-errorkind-'));
  const child = makeChild();
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: () => child,
    });
    await service.startVideo({url: 'https://example.com/a.mp4', download: true, optionIndex: 0});
    await waitFor(() => service.view().task?.state === 'running', '下载任务未启动');
    finishChild(child, {
      ok: true,
      options: [],
      download: {ok: false, error: '网络连接失败：请检查网络或代理设置', errorKind: 'network'},
    }, 1);
    await waitFor(() => service.view().task?.state === 'error', '任务未进入错误态');
    assert.equal(service.view().task.error, '网络连接失败：请检查网络或代理设置');
    assert.equal(service.view().task.errorKind, 'network');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('deleteHistoryMany removes only selected records and keeps files', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-hist-many-'));
  const file = path.join(data, 'downloads', 'keep.mp4');
  try {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, 'video');
    fs.writeFileSync(path.join(data, 'history.json'), JSON.stringify([
      {id: 'a', url: 'https://example.com/a.mp4', title: 'A', state: 'done', filepath: file},
      {id: 'b', url: 'https://example.com/b.mp4', title: 'B', state: 'error'},
      {id: 'c', url: 'https://example.com/c.mp4', title: 'C', state: 'done'},
    ]));
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: () => {
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.stdin = {
          write(line) {
            const message = JSON.parse(line);
            if (message.method === 'shutdown') {
              child.stdout.write(JSON.stringify({id: message.id, result: {}}) + '\n');
              setTimeout(() => { child.exitCode = 0; child.emit('exit', 0); }, 20);
            }
          },
        };
        child.exitCode = null;
        child.kill = () => { child.exitCode = 0; child.emit('exit', 0); };
        setImmediate(() => child.stdout.write(JSON.stringify({event: 'ready', data: {version: 'test'}}) + '\n'));
        return child;
      },
    });
    await service.start();
    assert.equal(service.view().history.length, 3);
    const view = await service.deleteHistoryMany(['a', 'c']);
    assert.equal(view.history.length, 1);
    assert.equal(view.history[0].id, 'b');
    await new Promise(resolve => setTimeout(resolve, 20));
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'history.json'), 'utf8'));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, 'b');
    assert.equal(fs.existsSync(file), true);
    await assert.rejects(() => service.deleteHistoryMany([]), /请选择/);
    await assert.rejects(() => service.deleteHistoryMany(['zzz']), /没有匹配/);
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('队列并发上限：并发 2 时两集同时下载', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-concurrency-'));
  const spawns = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {status: async () => ({state: 'ready', path: 'C:\\runtime\\ffmpeg'})},
      spawnImpl: (exe, args) => {
        const child = makeChild();
        spawns.push({exe, args, child});
        return child;
      },
    });
    await service.updateSettings({queueConcurrency: 2});
    service.enqueueVideos({
      items: [
        {url: 'https://example.com/a.mp4', title: 'P1'},
        {url: 'https://example.com/b.mp4', title: 'P2'},
        {url: 'https://example.com/c.mp4', title: 'P3'},
      ],
      preferKind: 'video',
      preferRes: 1080,
    });
    await waitFor(() => spawns.length === 2, '并发 2 应同时启动两集');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(spawns.length, 2, '第三集不应在有空位前启动');
    finishChild(spawns[0].child, {ok: true, options: [], download: {ok: true, filepath: 'a.mp4'}});
    await waitFor(() => spawns.length === 3, '完成一集后应启动第三集');
    finishChild(spawns[1].child, {ok: true, options: [], download: {ok: true, filepath: 'b.mp4'}});
    finishChild(spawns[2].child, {ok: true, options: [], download: {ok: true, filepath: 'c.mp4'}});
    await waitFor(() => service.view().videoQueue.every(task => task.state === 'done'), '并发行列未全部完成');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('全局暂停暂停所有进行中的下载，继续后重新启动', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-pause-all-'));
  const spawns = [];
  const kills = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {status: async () => ({state: 'ready', path: 'C:\\runtime\\ffmpeg'})},
      spawnImpl: (exe, args) => {
        const child = makeChild();
        child.kill = () => { kills.push(child); };
        spawns.push({exe, args, child});
        return child;
      },
    });
    await service.updateSettings({queueConcurrency: 2});
    service.enqueueVideos({
      items: [
        {url: 'https://example.com/a.mp4', title: 'P1'},
        {url: 'https://example.com/b.mp4', title: 'P2'},
      ],
      preferKind: 'video',
      preferRes: 720,
    });
    await waitFor(() => spawns.length === 2, '并发 2 应同时启动');
    const paused = service.pauseQueue();
    assert.equal(paused.queuePaused, true);
    assert.equal(paused.videoQueue.filter(task => task.state === 'paused').length, 2);
    assert.equal(kills.length, 2, '全局暂停应杀掉两路子进程');
    const resumed = service.resumeQueue();
    assert.equal(resumed.queuePaused, false);
    await waitFor(() => spawns.length === 4, '继续后应重新启动两集');
    finishChild(spawns[2].child, {ok: true, options: [], download: {ok: true}});
    finishChild(spawns[3].child, {ok: true, options: [], download: {ok: true}});
    await waitFor(() => service.view().videoQueue.every(task => task.state === 'done'), '继续后未完成');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('全局暂停期间入队与重试保持暂停，继续后再调度', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-pause-enqueue-'));
  const spawns = [];
  const kills = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: (exe, args) => {
        const child = makeChild();
        child.kill = () => { kills.push(child); };
        spawns.push({exe, args, child});
        return child;
      },
    });
    const queued = service.enqueueVideos({
      items: [
        {url: 'https://example.com/a.mp4', title: 'P1'},
        {url: 'https://example.com/b.mp4', title: 'P2'},
      ],
      preferKind: 'audio',
    });
    await waitFor(() => spawns.length === 1, '第一集未启动');
    service.cancel(queued.ids[1]);
    const paused = service.pauseQueue();
    assert.equal(paused.queuePaused, true);
    assert.equal(kills.length, 1);

    const added = service.enqueueVideos({
      items: [{url: 'https://example.com/c.mp4', title: 'P3'}],
      preferKind: 'audio',
    });
    assert.equal(added.queuePaused, true, '暂停期间入队不应自动恢复');
    const retried = service.retryVideo(queued.ids[1]);
    assert.equal(retried.queuePaused, true, '暂停期间重试不应自动恢复');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(spawns.length, 1, '暂停期间不应启动新任务');
    const states = Object.fromEntries(service.view().videoQueue.map(task => [task.title, task.state]));
    assert.equal(states.P1, 'paused');
    assert.equal(states.P2, 'queued');
    assert.equal(states.P3, 'queued');

    const resumed = service.resumeQueue();
    assert.equal(resumed.queuePaused, false);
    for (let expected = 2; expected <= 4; expected += 1) {
      await waitFor(() => spawns.length === expected, `恢复后第 ${expected - 1} 个任务未启动`);
      finishChild(spawns[expected - 1].child, {ok: true, options: [], download: {ok: true}});
    }
    await waitFor(() => service.view().videoQueue.every(task => task.state === 'done'), '恢复队列未完成');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('下载目录不可写时任务报错但不卡死队列', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-baddir-'));
  const badDir = path.join(data, 'not-a-dir');
  const spawns = [];
  try {
    fs.writeFileSync(badDir, 'x');
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: badDir,
      runtimeInstaller: {status: async () => ({state: 'ready', path: 'C:\\runtime\\ffmpeg'})},
      spawnImpl: (exe, args) => {
        const child = makeChild();
        spawns.push({exe, args, child});
        return child;
      },
    });
    await service.startVideo({url: 'https://example.com/a.mp4', download: true, optionIndex: 0});
    await waitFor(() => service.view().task?.state === 'error', '不可写目录应让任务报错');
    await service.updateSettings({downloadDir: path.join(data, 'downloads')});
    service.enqueueVideos({items: [{url: 'https://example.com/b.mp4', title: 'B'}], preferKind: 'video', preferRes: 720});
    await waitFor(() => spawns.length === 1, '修复目录后应能继续调度（runningTasks 未泄漏）');
    finishChild(spawns[0].child, {ok: true, options: [], download: {ok: true}});
    await waitFor(() => service.view().videoQueue.every(task => task.state === 'done'), '后续任务未完成');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('全局暂停不影响单条交互下载任务', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-pause-single-'));
  const spawns = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {status: async () => ({state: 'ready', path: 'C:\\runtime\\ffmpeg'})},
      spawnImpl: (exe, args) => {
        const child = makeChild();
        spawns.push({exe, args, child});
        return child;
      },
    });
    await service.startVideo({url: 'https://example.com/standalone.mp4', download: true, optionIndex: 0});
    await waitFor(() => spawns.length === 1, '单条任务未启动');
    await service.updateSettings({queueConcurrency: 2});
    service.enqueueVideos({items: [{url: 'https://example.com/queued.mp4', title: 'Q'}], preferKind: 'video', preferRes: 720});
    await waitFor(() => spawns.length === 2, '队列任务未启动');
    const paused = service.pauseQueue();
    assert.equal(paused.queuePaused, true);
    assert.equal(service.view().task?.state, 'running', '单条交互任务不应被全局暂停冻结');
    assert.equal(paused.videoQueue.filter(task => task.state === 'paused').length, 1);
    finishChild(spawns[0].child, {ok: true, options: [], download: {ok: true}});
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('link-core 同时带 error 与 message 时优先用 error 字段', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-error-field-'));
  const child = makeChild();
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: () => child,
    });
    await service.startVideo({url: 'https://example.com/broken.mp4', download: false});
    await waitFor(() => service.view().task?.state === 'running', '解析任务未启动');
    finishChild(child, {ok: false, error: '顶层错误', message: '底层消息'}, 1);
    await waitFor(() => service.view().task?.state === 'error', '任务未进入错误态');
    assert.equal(service.view().task.error, '顶层错误');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('百度/夸克网盘账号与扫码登录轮询', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-cloud-'));
  let baiduLoggedIn = false;
  let loginPolls = 0;
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      cloudLoginPollMs: 5,
      spawnImpl: () => makePanChild(message => {
        if (message.method === 'accounts') {
          return [
            {provider: 'pan123', providerName: '123云盘', loggedIn: false},
            {provider: 'baidu', providerName: '百度网盘', loggedIn: baiduLoggedIn, nickname: baiduLoggedIn ? '百度测试用户' : '', vip: '', note: '用百度网盘 App 扫码登录'},
            {provider: 'quark', providerName: '夸克网盘', loggedIn: false, note: '用夸克 App 扫码登录'},
            {provider: 'mega', providerName: 'Mega', loggedIn: false},
          ];
        }
        if (message.method === 'baiduTempInfo') {
          return {count: 2, bytes: 12345, path: '/PanDL临时转存（可删除）'};
        }
        if (message.method === 'baiduCleanTemp') {
          return 1;
        }
        if (message.method === 'startQR') {
          return {id: `${message.params.provider}-qr`, image: 'data:image/png;base64,QQ==', hint: `请用 ${message.params.provider} 扫码`};
        }
        if (message.method === 'pollQR') {
          loginPolls += 1;
          if (loginPolls === 1) return {state: 'waiting'};
          if (loginPolls === 2) return {state: 'scanned'};
          baiduLoggedIn = true;
          return {state: 'confirmed', account: {provider: 'baidu', providerName: '百度网盘', loggedIn: true, nickname: '百度测试用户', cookies: {BDUSS: 'secret'}, token: 'secret'}};
        }
        if (message.method === 'logout') {
          baiduLoggedIn = false;
          return null;
        }
        return null;
      }),
    });
    await service.start();
    const accounts = await service.cloudAccounts();
    assert.deepEqual(accounts.map(row => row.provider), ['baidu', 'quark']);
    assert.equal(accounts[0].loggedIn, false);

    const started = service.startCloudLogin('baidu');
    assert.equal(started.state, 'starting');
    await waitFor(() => service.cloudLoginStatus().state === 'running', '二维码未生成');
    assert.equal(service.cloudLoginStatus().image, 'data:image/png;base64,QQ==');
    await waitFor(() => service.cloudLoginStatus().state === 'success', '扫码登录未完成');
    assert.equal(service.cloudLoginStatus().account.nickname, '百度测试用户');
    assert.equal('cookies' in service.cloudLoginStatus().account, false);
    assert.equal('token' in service.cloudLoginStatus().account, false);
    assert.equal((await service.cloudAccounts())[0].loggedIn, true);
    assert.deepEqual(await service.cloudTempInfo('baidu'), {
      provider: 'baidu', count: 2, bytes: 12345, path: '/PanDL临时转存（可删除）',
    });
    assert.deepEqual(await service.cloudTempInfo('quark'), {provider: 'quark', count: 0, bytes: 0, path: ''});
    assert.deepEqual(await service.cleanCloudTemp('baidu'), {provider: 'baidu', removed: 1});
    assert.deepEqual(await service.cleanCloudTemp('quark'), {provider: 'quark', removed: 0});
    assert.throws(() => service.startCloudLogin('mega'), /不支持的网盘/);

    const loggedOut = await service.logoutCloud('baidu');
    assert.equal(loggedOut[0].loggedIn, false);
    assert.equal(service.cloudLoginStatus().state, 'idle');
    await service.stop();
    assert.deepEqual(service.cloudLoginStatus(), {
      provider: '', state: 'idle', image: '', hint: '', status: '', message: '', account: null,
      error: '', startedAt: '', finishedAt: '',
    });
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('网盘任务支持暂停继续取消并写入下载记录', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-pan-tasks-'));
  const calls = [];
  const downloadDir = path.join(data, 'downloads');
  let tasks = [{
    id: 'pan-1', provider: 'baidu', name: 'sample.bin', saveDir: downloadDir,
    filePath: path.join(downloadDir, 'sample.bin'), size: 10, downloaded: 10,
    status: 'failed', phase: '', error: 'boom', speed: 0, eta: -1,
    createdAt: Date.now(), finishedAt: Date.now(), verified: 'MD5',
  }];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: downloadDir,
      spawnImpl: () => makePanChild(message => {
        calls.push(message.method);
        if (message.method === 'listTasks') return tasks;
        if (message.method === 'pause') {
          tasks[0].status = 'paused';
          return null;
        }
        if (message.method === 'resume') {
          tasks[0].status = 'queued';
          return null;
        }
        if (message.method === 'removeMany') {
          tasks = [];
          return null;
        }
        if (message.method === 'clearCompleted') {
          tasks = tasks.filter(task => task.status !== 'completed');
          return null;
        }
        return null;
      }),
    });
    await service.start();
    const rows = await service.listTasks();
    assert.equal(rows.length, 1);
    const history = service.view().history;
    assert.equal(history[0].kind, 'pan');
    assert.equal(history[0].taskId, 'pan-1');
    assert.equal(history[0].state, 'error');
    assert.equal(history[0].filepath, path.join(downloadDir, 'sample.bin'));

    await service.retryDownload(history[0].id);
    assert.equal(tasks[0].status, 'queued');
    tasks[0].status = 'completed';
    tasks[0].error = '';
    await service.listTasks();
    assert.equal(service.view().history[0].state, 'done');
    await service.listTasks();
    assert.equal(service.view().history.length, 1);
    tasks[0].status = 'failed';
    tasks[0].error = 'spurious';
    await service.listTasks();
    assert.equal(service.view().history[0].state, 'done');

    await service.pausePanTask('pan-1');
    assert.equal(tasks[0].status, 'paused');
    await service.resumePanTask('pan-1');
    assert.equal(tasks[0].status, 'queued');
    await service.cancelPanTask('pan-1');
    assert.equal(tasks.length, 0);
    tasks = [{id: 'pan-2', name: 'done.bin', status: 'completed', size: 5, downloaded: 5, saveDir: downloadDir, filePath: path.join(downloadDir, 'done.bin')}];
    const afterClear = await service.clearPanCompleted();
    assert.equal(afterClear.length, 0);
    assert.ok(calls.includes('pause'));
    assert.ok(calls.includes('resume'));
    assert.ok(calls.includes('removeMany'));
    assert.ok(calls.includes('clearCompleted'));
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('网盘任务失败路径：暂停报错透传、清空空任务报错、未来重试失败不记历史', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-pan-fail-'));
  let tasks = [{id: 'x', provider: 'baidu', name: 'a.bin', status: 'failed', size: 5, downloaded: 0, retryAt: Date.now() + 60000, saveDir: data, filePath: path.join(data, 'a.bin')}];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: data,
      spawnImpl: () => makePanChild(message => {
        if (message.method === 'listTasks') return tasks;
        if (message.method === 'pause') throw Error('磁盘忙，稍后再试');
        if (message.method === 'clearCompleted') throw Error('引擎拒绝清理');
        return null;
      }),
    });
    await service.start();
    await service.listTasks();
    // 等待自动重试的失败任务不写入历史
    assert.equal(service.view().history.some(row => row.id === 'pan-x'), false);
    await assert.rejects(service.pausePanTask('x'), error => /磁盘忙/.test(error.message) && error.code === 'LINKDOWN_FAILED');
    await assert.rejects(service.clearPanCompleted(), /引擎拒绝清理/);
    await assert.rejects(service.pausePanTask('  '), /网盘任务无效/);
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('网盘任务重试：任务不存在时移除死记录；非失败/暂停不可重试', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-pan-retry-'));
  let tasks = [{id: 't1', provider: 'baidu', name: 'gone.bin', status: 'failed', size: 5, downloaded: 0, saveDir: data, filePath: path.join(data, 'gone.bin')}];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: data,
      spawnImpl: () => makePanChild(message => {
        if (message.method === 'listTasks') return tasks;
        if (message.method === 'resume') return null;
        return null;
      }),
    });
    await service.start();
    await service.listTasks();
    assert.ok(service.view().history.some(row => row.id === 'pan-t1'), '失败任务应先写入历史');

    // 任务仍在运行：不可重试
    tasks = [{id: 't1', provider: 'baidu', name: 'gone.bin', status: 'running', size: 5, downloaded: 2}];
    await service.listTasks();
    await assert.rejects(service.retryDownload('pan-t1'), /不能重试/);

    // 任务被清空：重试应移除死记录并报错
    tasks = [];
    await assert.rejects(service.retryDownload('pan-t1'), /已不存在|重新打开分享/);
    assert.equal(service.view().history.some(row => row.id === 'pan-t1'), false);
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('网盘扫码登录可取消并停止后台轮询', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-cloud-cancel-'));
  let polls = 0;
  let pollDeferred = null;
  let pollRequest = 0;
  const cancelRequests = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      cloudLoginPollMs: 5,
      spawnImpl: () => makePanChild(message => {
        if (message.method === 'startQR') return {id: 'qr-cancel', image: 'raw-base64', hint: '请扫码'};
        if (message.method === 'pollQR') {
          polls += 1;
          return new Promise((resolve, reject) => {
            pollRequest = message.id;
            pollDeferred = {resolve, reject};
          });
        }
        if (message.method === 'cancel') {
          cancelRequests.push(message.params.request);
          if (message.params.request === pollRequest && pollDeferred) {
            const deferred = pollDeferred;
            pollDeferred = null;
            deferred.reject(Error('已取消'));
          }
          return null;
        }
        return null;
      }),
    });
    await service.start();
    const started = service.startCloudLogin('quark');
    assert.equal(started.state, 'starting');
    await waitFor(() => service.cloudLoginStatus().state === 'running', '二维码未生成');
    assert.equal(service.cloudLoginStatus().image, 'data:image/png;base64,raw-base64');
    await waitFor(() => polls >= 1, '未开始轮询');
    const canceled = service.cancelCloudLogin();
    assert.equal(canceled.state, 'idle');
    await waitFor(() => cancelRequests.includes(pollRequest), '取消应通知 pan-engine cancel');
    const seen = polls;
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(polls, seen, '取消后不应继续轮询');
    assert.equal(service.cloudLoginStatus().state, 'idle');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('网盘二维码生成期间取消不会启动轮询', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-cloud-delay-'));
  let startRequest = 0;
  let rejectStart = null;
  let polls = 0;
  const cancelRequests = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      cloudLoginPollMs: 5,
      spawnImpl: () => makePanChild(message => {
        if (message.method === 'startQR') {
          return new Promise((resolve, reject) => {
            startRequest = message.id;
            rejectStart = reject;
          });
        }
        if (message.method === 'cancel') {
          cancelRequests.push(message.params.request);
          if (rejectStart) {
            const reject = rejectStart;
            rejectStart = null;
            reject(Error('已取消'));
          }
          return null;
        }
        if (message.method === 'pollQR') {
          polls += 1;
          return {state: 'waiting'};
        }
        return null;
      }),
    });
    await service.start();
    const started = service.startCloudLogin('baidu');
    assert.equal(started.state, 'starting');
    await waitFor(() => startRequest > 0, 'startQR 未发出');
    const canceled = service.cancelCloudLogin();
    assert.equal(canceled.state, 'idle');
    await waitFor(() => cancelRequests.includes(startRequest), '取消应通知 pan-engine cancel');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(polls, 0, '取消后不应开始轮询');
    assert.equal(service.cloudLoginStatus().state, 'idle');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('退出登录等待旧长轮询结束且旧结果不覆盖状态', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-cloud-race-'));
  let loggedIn = false;
  const order = [];
  let pollDeferred = null;
  let pollRequest = 0;
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      cloudLoginPollMs: 5,
      spawnImpl: () => makePanChild(message => {
        if (message.method === 'accounts') {
          return [{provider: 'baidu', providerName: '百度网盘', loggedIn, nickname: loggedIn ? '迟到账号' : '', note: ''}];
        }
        if (message.method === 'startQR') return {id: 'qr-race', image: 'AA', hint: '请扫码'};
        if (message.method === 'pollQR') {
          return new Promise((resolve, reject) => {
            pollDeferred = {resolve, reject};
            pollRequest = message.id;
          });
        }
        if (message.method === 'cancel') {
          order.push(`cancel:${message.params.request}`);
          return null;
        }
        if (message.method === 'logout') {
          order.push('logout');
          loggedIn = false;
          return null;
        }
        return null;
      }),
    });
    await service.start();
    service.startCloudLogin('baidu');
    await waitFor(() => service.cloudLoginStatus().state === 'running', '二维码未生成');
    await waitFor(() => pollDeferred !== null, '未发起轮询');
    const logoutPromise = service.logoutCloud('baidu');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(order, [`cancel:${pollRequest}`], '应先取消旧轮询');
    loggedIn = true;
    const deferred = pollDeferred;
    pollDeferred = null;
    deferred.resolve({state: 'confirmed', account: {provider: 'baidu', loggedIn: true, nickname: '迟到账号'}});
    const accounts = await logoutPromise;
    assert.equal(order.at(-1), 'logout', '退出登录应在旧轮询结束后执行');
    assert.equal(accounts.find(row => row.provider === 'baidu').loggedIn, false);
    assert.equal(service.cloudLoginStatus().state, 'idle');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('扫码登录处理过期、拒绝、轮询错误和错误 provider', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-cloud-states-'));
  let mode = 'expired';
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      cloudLoginPollMs: 5,
      spawnImpl: () => makePanChild(message => {
        if (message.method === 'startQR') return {id: `qr-${mode}`, image: 'AA', hint: '请扫码'};
        if (message.method === 'pollQR') {
          if (mode === 'expired') return {state: 'expired'};
          if (mode === 'rejected') return {state: 'rejected'};
          if (mode === 'wrong-provider') return {state: 'confirmed', account: {provider: 'baidu', loggedIn: true, nickname: '错误账号'}};
          throw Error('poll failed');
        }
        return null;
      }),
    });
    await service.start();
    service.startCloudLogin('baidu');
    await waitFor(() => service.cloudLoginStatus().state === 'expired', '未进入过期状态');
    assert.match(service.cloudLoginStatus().error, /过期/);
    mode = 'rejected';
    service.startCloudLogin('quark');
    await waitFor(() => service.cloudLoginStatus().state === 'error' && service.cloudLoginStatus().status === 'rejected', '未进入拒绝状态');
    assert.match(service.cloudLoginStatus().error, /取消登录/);
    mode = 'error';
    service.startCloudLogin('baidu');
    await waitFor(() => service.cloudLoginStatus().state === 'error' && /poll failed/.test(service.cloudLoginStatus().error), '轮询错误未显示');
    mode = 'wrong-provider';
    service.startCloudLogin('quark');
    await waitFor(() => service.cloudLoginStatus().provider === 'quark' && service.cloudLoginStatus().state === 'success', '未进入成功状态');
    assert.equal(service.cloudLoginStatus().account, null, '错误 provider 的账号不应透传');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('网盘分享目录浏览、下载提示与文件夹任务', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-share-'));
  const calls = [];
  let note = '百度网盘需要登录后才能下载，请先扫码登录';
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: () => makePanChild(message => {
        calls.push(message);
        if (message.method === 'openShare') {
          assert.equal(message.params.pwd, 'abcd');
          return {
            sessionId: 'sid-1',
            provider: 'baidu',
            providerName: '百度网盘',
            title: '测试分享',
            entries: [
              {id: 'd1', name: '资料', isDir: true, size: -1, path: '资料', extra: 'ignored'},
              {id: 'f1', name: 'readme.txt', isDir: false, size: 12, path: 'readme.txt'},
            ],
            downloadNote: note,
          };
        }
        if (message.method === 'listDir') {
          assert.equal(message.params.sessionId, 'sid-1');
          assert.equal(message.params.dirId, 'd1');
          return [
            {id: 'f2', name: 'inside.mp4', isDir: false, size: 100, path: '资料/inside.mp4'},
            {id: 'd2', name: '子目录', isDir: true, size: -1, path: '资料/子目录'},
          ];
        }
        if (message.method === 'downloadNote') return note;
        if (message.method === 'addShareTasks') return {added: [{id: 't1', name: 'inside.mp4'}], errors: []};
        if (message.method === 'closeShare') return null;
        return null;
      }),
    });
    await service.start();
    const opened = await service.openShare({provider: 'baidu', url: 'https://pan.baidu.com/s/1test', id: '1test'}, 'abcd');
    assert.equal(opened.sessionId, 'sid-1');
    assert.equal(opened.downloadNote, note);
    const sub = await service.listShareDir('sid-1', 'd1');
    assert.equal(sub.length, 2);
    assert.equal(sub[0].path, '资料/inside.mp4');
    assert.deepEqual(await service.shareDownloadNote('sid-1'), {note});
    note = '';
    assert.deepEqual(await service.shareDownloadNote('sid-1'), {note: ''});

    const target = path.join(data, 'downloads');
    const added = await service.addShareTasks('sid-1', [opened.entries[0], opened.entries[1], sub[0]], target);
    assert.equal(added.added.length, 1);
    const addCall = calls.find(row => row.method === 'addShareTasks');
    assert.equal(addCall.params.entries.length, 2);
    assert.deepEqual(addCall.params.entries.map(entry => entry.id), ['d1', 'f1']);
    assert.equal(addCall.params.entries[0].isDir, true);
    assert.equal('extra' in addCall.params.entries[0], false);
    assert.equal(addCall.params.saveDir, target);
    await assert.rejects(service.addShareTasks('sid-1', []), /请选择要下载的文件或文件夹/);
    assert.deepEqual(service.closeShare('sid-1'), {closed: true});
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('网盘引擎错误保留可读原因和错误码', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-share-error-'));
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: () => makePanChild(message => {
        if (message.method === 'openShare') throw Error('分享不存在、已取消或已过期（百度错误码 105）');
        if (message.method === 'listDir') throw Error('目录不存在');
        if (message.method === 'addShareTasks') throw Error('夸克网盘需要登录后才能下载');
        return null;
      }),
    });
    await service.start();
    await assert.rejects(
      service.openShare({provider: 'baidu', url: 'https://pan.baidu.com/s/1x', id: '1x'}),
      error => error.code === 'LINKDOWN_FAILED' && /百度错误码 105/.test(error.message),
    );
    await assert.rejects(
      service.listShareDir('sid-1', 'bad'),
      error => error.code === 'LINKDOWN_FAILED' && /目录不存在/.test(error.message),
    );
    await assert.rejects(
      service.addShareTasks('sid-1', [{id: 'f1', name: 'a.txt', isDir: false, size: 1, path: 'a.txt'}]),
      error => error.code === 'LINKDOWN_FAILED' && /需要登录/.test(error.message),
    );
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('网盘识别只保留 Mega/百度/夸克并拒绝其他 provider', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-provider-'));
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: () => makePanChild(message => {
        if (message.method === 'detect') {
          return {
            shares: [
              {provider: 'pan123', providerName: '123云盘', url: 'https://www.123pan.com/s/x', id: 'x'},
              {provider: 'torrent', providerName: 'BT 种子', url: 'magnet:?xt=urn:btih:x', id: 'm'},
              {provider: 'baidu', providerName: '百度网盘', url: 'https://pan.baidu.com/s/1x', id: '1x'},
              {provider: 'quark', providerName: '夸克网盘', url: 'https://pan.quark.cn/s/x', id: 'x'},
              {provider: 'mega', providerName: 'Mega', url: 'https://mega.nz/file/abcdefgh', id: 'abcdefgh'},
            ],
            direct: [],
            unknown: [],
          };
        }
        return null;
      }),
    });
    await service.start();
    const result = await service.detect('链接文本');
    assert.deepEqual(result.shares.map(row => row.provider), ['baidu', 'quark', 'mega']);
    assert.deepEqual(result.unsupported, ['123云盘', 'BT 种子']);
    await assert.rejects(
      service.openShare({provider: 'pan123', providerName: '123云盘', url: 'https://www.123pan.com/s/x'}),
      error => error.code === 'LINKDOWN_FAILED' && /暂不支持该网盘/.test(error.message),
    );
    await assert.rejects(
      service.openShare({provider: 'torrent', url: 'magnet:?xt=urn:btih:x'}),
      error => error.code === 'LINKDOWN_FAILED' && /暂不支持该网盘/.test(error.message),
    );
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('分享触发验证码事件时立即取消请求并返回清晰提示', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-captcha-'));
  let panChild = null;
  let listDeferred = null;
  let listRequest = 0;
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: () => {
        panChild = makePanChild(message => {
          if (message.method === 'listDir') {
            return new Promise((resolve, reject) => {
              listDeferred = {resolve, reject};
              listRequest = message.id;
            });
          }
          if (message.method === 'pendingCaptchas') return [{id: 'cap-1'}];
          if (message.method === 'cancelCaptcha') {
            if (listDeferred) {
              const deferred = listDeferred;
              listDeferred = null;
              deferred.reject(Error('已取消验证码，请重新解析或重试任务'));
            }
            return null;
          }
          return null;
        });
        return panChild;
      },
    });
    await service.start();
    const pending = service.listShareDir('sid-1', 'd1');
    await waitFor(() => listDeferred !== null, 'listDir 未发出');
    panChild.stdout.write(`${JSON.stringify({event: 'captcha'})}\n`);
    await assert.rejects(
      pending,
      error => error.code === 'LINKDOWN_FAILED' && /验证码/.test(error.message),
    );
    assert.match(service.view().panAlert, /验证码/);
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('YouTube 频道来源切换把 yt:<tab> 传给 link-core', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-yt-source-'));
  const spawns = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      spawnImpl: (exe, args) => {
        const child = makeChild();
        spawns.push({exe, args, child});
        return child;
      },
    });
    await service.startVideo({
      url: 'https://www.youtube.com/@YouTube',
      download: false,
      listSource: 'yt:shorts',
    });
    await waitFor(() => spawns.length === 1, '频道来源切换任务未启动');
    const index = spawns[0].args.indexOf('--list-source');
    assert.ok(index > 0);
    assert.equal(spawns[0].args[index + 1], 'yt:shorts');
    assert.equal(spawns[0].args[spawns[0].args.indexOf('--url') + 1], 'https://www.youtube.com/@YouTube');
    finishChild(spawns[0].child, {
      ok: true,
      expand: {kind: '频道视频', platform: 'YouTube', source: 'yt:shorts', sources: [], entries: []},
    });
    await waitFor(() => service.view().task?.state === 'done', '频道切换任务未完成');
    assert.equal(service.view().task.result.expand.source, 'yt:shorts');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});
