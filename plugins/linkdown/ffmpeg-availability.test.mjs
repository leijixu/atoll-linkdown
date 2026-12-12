import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {RuntimeInstallError, createFfmpegRuntimeInstaller, createRuntimeAvailability} from './ffmpeg-runtime.mjs';
import {buildFfmpegRuntime} from '../../tools/build-ffmpeg-runtime.mjs';
import {
  buildVideoArgs,
  createLinkdownService,
  optionNeedsFfmpeg,
  selectionNeedsFfmpeg,
} from './service.mjs';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return {promise, resolve, reject};
}

function fakeInstaller({state = 'missing', install}) {
  const calls = {status: 0, install: 0};
  return {
    calls,
    async status() {
      calls.status += 1;
      return typeof state === 'function' ? state() : state;
    },
    async install(options) {
      calls.install += 1;
      return install({calls, ...options});
    },
  };
}

test('availability skips the download when the selection does not need ffmpeg', async () => {
  const installer = fakeInstaller({install: async () => { throw Error('不应下载'); }});
  const availability = createRuntimeAvailability({installer});
  const result = await availability.ensure({needed: false});
  assert.deepEqual(result, {state: 'skipped', reason: 'not-needed', fallback: false});
  assert.equal(installer.calls.install, 0);
  assert.equal(installer.calls.status, 0);
});

test('availability does not download again when the runtime is already ready', async () => {
  const installer = fakeInstaller({
    state: {state: 'ready', path: 'G:\\data\\runtime\\ffmpeg\\packages\\ffmpeg-x', installedAt: '2026-12-12T00:00:00.000Z'},
    install: async () => { throw Error('不应下载'); },
  });
  const availability = createRuntimeAvailability({installer});
  const result = await availability.ensure({needed: true});
  assert.equal(result.state, 'ready');
  assert.equal(result.reason, 'already-ready');
  assert.equal(result.fallback, false);
  assert.equal(result.path, 'G:\\data\\runtime\\ffmpeg\\packages\\ffmpeg-x');
  assert.equal(installer.calls.install, 0);
});

test('availability installs on first need and does not repeat it afterwards', async () => {
  let ready = false;
  const phases = [];
  const installer = fakeInstaller({
    state: () => (ready ? {state: 'ready', path: 'C:\\rt'} : {state: 'missing'}),
    install: async ({onProgress}) => {
      onProgress({phase: 'download', received: 10, total: 10, percent: 100});
      phases.push('download');
      ready = true;
      return {state: 'ready', path: 'C:\\rt', installedAt: '2026-12-12T00:00:00.000Z', alreadyInstalled: false};
    },
  });
  const availability = createRuntimeAvailability({installer});
  const result = await availability.ensure({needed: true});
  assert.equal(result.state, 'ready');
  assert.equal(result.reason, 'installed');
  assert.equal(result.alreadyInstalled, false);
  assert.equal(result.fallback, false);
  assert.deepEqual(phases, ['download']);
  assert.equal(installer.calls.install, 1);
  const again = await availability.ensure({needed: true});
  assert.equal(again.reason, 'already-ready');
  assert.equal(installer.calls.install, 1);
});

test('availability falls back instead of throwing when the download fails', async () => {
  const installer = fakeInstaller({
    install: async () => {
      throw new RuntimeInstallError('RUNTIME_INTEGRITY_FAILED', 'ffmpeg runtime 压缩包 SHA-256 校验失败');
    },
  });
  const availability = createRuntimeAvailability({installer});
  const result = await availability.ensure({needed: true});
  assert.equal(result.state, 'fallback');
  assert.equal(result.reason, 'install-failed');
  assert.equal(result.fallback, true);
  assert.match(result.error, /SHA-256/);
  assert.equal(availability.lastError, 'ffmpeg runtime 压缩包 SHA-256 校验失败');
  assert.equal(availability.installing, false);
});

test('availability falls back when the install completes but verification is not ready', async () => {
  const installer = fakeInstaller({
    install: async () => ({state: 'invalid', error: 'ffmpeg runtime 安装目录缺失'}),
  });
  const availability = createRuntimeAvailability({installer});
  const result = await availability.ensure({needed: true});
  assert.equal(result.fallback, true);
  assert.equal(result.error, 'ffmpeg runtime 安装目录缺失');
});

test('availability gives up waiting after waitMs but leaves the install running', async () => {
  const gate = deferred();
  let finished = false;
  const installer = fakeInstaller({
    install: async () => {
      await gate.promise;
      finished = true;
      return {state: 'ready', path: 'C:\\rt'};
    },
  });
  const availability = createRuntimeAvailability({installer});
  assert.equal(availability.installing, false);
  const result = await availability.ensure({needed: true, waitMs: 20});
  assert.equal(result.state, 'fallback');
  assert.equal(result.reason, 'timeout');
  assert.equal(result.stillInstalling, true);
  assert.equal(availability.installing, true, '超时只放弃等待，后台任务仍在跑');
  assert.equal(finished, false, '超时不应取消后台下载');
  gate.resolve();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(finished, true);
  assert.equal(availability.installing, false);
});

test('availability reuses one in-flight install for concurrent requests', async () => {
  const gate = deferred();
  const installer = fakeInstaller({
    install: async () => {
      await gate.promise;
      return {state: 'ready', path: 'C:\\rt'};
    },
  });
  const availability = createRuntimeAvailability({installer});
  const first = availability.ensure({needed: true, waitMs: 5000});
  const second = availability.ensure({needed: true, waitMs: 5});
  assert.equal(availability.installing, true);
  await new Promise(resolve => setTimeout(resolve, 10));
  gate.resolve();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.state, 'ready');
  // 复用在跑的下载时不叠加自己的短超时，否则第二个调用者会误报 timeout。
  assert.equal(b.state, 'ready');
  assert.equal(b.reason, 'installed');
  assert.equal(installer.calls.install, 1, '并发请求只下载一次');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(availability.installing, false);
});

test('availability reports fallback when the runtime is unavailable', async () => {
  const installer = fakeInstaller({state: {state: 'unavailable', error: '平台不支持'}, install: async () => { throw Error('不应下载'); }});
  const availability = createRuntimeAvailability({installer});
  const result = await availability.ensure({needed: true});
  assert.equal(result.state, 'fallback');
  assert.equal(result.reason, 'runtime-unavailable');
  assert.equal(installer.calls.install, 0);
});

test('optionNeedsFfmpeg only flags merged or converted options', () => {
  assert.equal(optionNeedsFfmpeg({kind: 'video', format: '137', streams: [['137', 1]]}), false);
  assert.equal(optionNeedsFfmpeg({kind: 'video', format: '137+140', streams: [['137', 1], ['140', 1]]}), true);
  assert.equal(optionNeedsFfmpeg({kind: 'video', format: 'bestvideo+bestaudio', streams: []}), true);
  assert.equal(optionNeedsFfmpeg({kind: 'audio', format: 'mp3'}), false);
  assert.equal(optionNeedsFfmpeg({kind: 'audio', format: '251', convert: 'mp3'}), true);
  assert.equal(optionNeedsFfmpeg({kind: 'audio', format: '140', streams: [['140', 1]]}), false);
  assert.equal(optionNeedsFfmpeg({kind: 'gallery', format: 'gallery'}), false);
  assert.equal(optionNeedsFfmpeg(null), false);
  const parsed = {options: [
    {kind: 'video', format: '137', streams: [['137', 1]]},
    {kind: 'video', format: '137+140', streams: [['137', 1], ['140', 1]]},
  ]};
  assert.equal(selectionNeedsFfmpeg(parsed, 0), false);
  assert.equal(selectionNeedsFfmpeg(parsed, 1), true);
  assert.equal(selectionNeedsFfmpeg({}), false);
});

test('buildVideoArgs adds --no-ffmpeg only when merging is known to need ffmpeg', () => {
  const base = {url: 'https://example.com/a.mp4', dataRoot: 'G:\\d', outDir: 'G:\\o'};
  assert.equal(buildVideoArgs(base).includes('--no-ffmpeg'), false);
  const refused = buildVideoArgs({...base, download: true, ffmpegRequired: true});
  assert.equal(refused.includes('--no-ffmpeg'), true);
  const withDir = buildVideoArgs({...base, download: true, ffmpegRequired: true, ffmpegDir: 'G:\\rt'});
  assert.equal(withDir.includes('--no-ffmpeg'), false);
  assert.equal(withDir[withDir.indexOf('--ffmpeg-dir') + 1], 'G:\\rt');
});

test('buildVideoArgs passes the selected browser cookie source', () => {
  const base = {url: 'https://example.com/a.mp4', dataRoot: 'G:\\d', outDir: 'G:\\o'};
  assert.equal(buildVideoArgs(base).includes('--cookies-from-browser'), false);
  const args = buildVideoArgs({...base, cookiesFromBrowser: 'edge'});
  assert.equal(args[args.indexOf('--cookies-from-browser') + 1], 'edge');
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = {write() {}};
  child.exitCode = null;
  child.kill = () => {};
  return child;
}

function emitResult(child, payload, code = 0) {
  child.stdout.emit('data', Buffer.from(JSON.stringify(payload) + '\n'));
  child.emit('exit', code);
}

test('startVideo triggers the first-need install only for merged downloads and then passes ffmpeg dir', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-first-need-'));
  const spawns = [];
  let ready = false;
  let installs = 0;
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {
        status: async () => (ready ? {state: 'ready', path: 'C:\\rt\\ffmpeg'} : {state: 'missing'}),
        install: async () => {
          installs += 1;
          ready = true;
          return {state: 'ready', path: 'C:\\rt\\ffmpeg', installedAt: '2026-12-12T00:00:00.000Z', alreadyInstalled: false};
        },
      },
      spawnImpl: (exe, args, options) => {
        const child = fakeChild();
        spawns.push({exe, args, options, child});
        return child;
      },
    });
    // 解析不需要 ffmpeg，也不该排队等 runtime。
    const parsing = await service.startVideo({url: 'https://example.com/a.mp4', download: false});
    assert.equal(parsing.ffmpeg.required, false);
    assert.equal(spawns[0].args.includes('--ffmpeg-dir'), false);
    assert.equal(spawns[0].args.includes('--no-ffmpeg'), false);
    emitResult(spawns[0].child, {ok: true, options: [{kind: 'video', format: '137', streams: [['137', 1]]}]});
    await new Promise(resolve => setImmediate(resolve));

    // 首次需要合并：required=true，触发安装；安装成功后带上 --ffmpeg-dir。
    const started = await service.startVideo({url: 'https://example.com/b.mp4', download: true, optionIndex: 0, needsFfmpeg: true});
    assert.equal(installs, 1);
    assert.equal(started.ffmpeg.required, true);
    assert.equal(started.ffmpeg.state, 'ready');
    assert.equal(started.ffmpeg.fallback, false);
    assert.equal(spawns[1].args[spawns[1].args.indexOf('--ffmpeg-dir') + 1], 'C:\\rt\\ffmpeg');
    assert.equal(spawns[1].args.includes('--no-ffmpeg'), false);
    const view = service.view();
    assert.equal(view.runtime.lastEvent.reason, 'installed');
    assert.equal(view.runtime.lastEvent.fallback, false);
    assert.equal(view.task.ffmpeg.state, 'ready');
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('startVideo falls back to a plain run when the first-need install fails', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-fallback-'));
  const spawns = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {
        status: async () => ({state: 'missing'}),
        install: async () => {
          throw new RuntimeInstallError('RUNTIME_DOWNLOAD_FAILED', 'ffmpeg runtime 下载失败：HTTP 404');
        },
      },
      spawnImpl: (exe, args, options) => {
        const child = fakeChild();
        spawns.push({exe, args, options, child});
        return child;
      },
    });
    const started = await service.startVideo({url: 'https://example.com/c.mp4', download: true, optionIndex: 0, needsFfmpeg: true});
    assert.equal(started.ffmpeg.required, true);
    assert.equal(started.ffmpeg.state, 'absent');
    assert.equal(started.ffmpeg.fallback, true);
    assert.match(started.ffmpeg.note, /下载失败/);
    assert.match(started.ffmpeg.note, /HTTP 404/);
    // 回退路径仍然启动 link-core，但让它明确拒绝合并，不发 --ffmpeg-dir。
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].args.includes('--ffmpeg-dir'), false);
    assert.equal(spawns[0].args.includes('--no-ffmpeg'), true);
    const view = service.view();
    assert.equal(view.runtime.lastEvent.fallback, true);
    assert.equal(view.runtime.lastEvent.reason, 'install-failed');
    assert.match(view.task.ffmpeg.note, /Mega 网盘下载不受影响/);
    // 失败后的错误叠加回退说明，用户看到的是可操作的提示。
    emitResult(spawns[0].child, {ok: true, options: [], download: {ok: false, error: '该清晰度需要视频合并组件'}}, 1);
    await new Promise(resolve => setImmediate(resolve));
    const done = service.view().task;
    assert.equal(done.state, 'error');
    assert.match(done.error, /视频合并组件下载失败/);
    assert.match(done.error, /需要视频合并组件/);
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('startVideo rejects merged downloads when the runtime installer cannot download', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-unavailable-'));
  const spawns = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      // 只读安装器：能报告状态，但没有 install()，例如平台不支持或清单无效。
      runtimeInstaller: {status: async () => ({state: 'missing'})},
      spawnImpl: (exe, args, options) => {
        const child = fakeChild();
        spawns.push({exe, args, options, child});
        return child;
      },
    });
    const started = await service.startVideo({url: 'https://example.com/u.mp4', download: true, optionIndex: 0, needsFfmpeg: true});
    assert.equal(started.ffmpeg.required, true);
    assert.equal(started.ffmpeg.fallback, true);
    assert.match(started.ffmpeg.note, /不可用/);
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].args.includes('--ffmpeg-dir'), false);
    assert.equal(spawns[0].args.includes('--no-ffmpeg'), true);
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('startVideo remembers parsed options so a later download needs no page hint', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-remember-'));
  const spawns = [];
  let installs = 0;
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(data, 'downloads'),
      runtimeInstaller: {
        status: async () => ({state: 'missing'}),
        install: async () => {
          installs += 1;
          throw Error('离线，无法下载');
        },
      },
      spawnImpl: (exe, args, options) => {
        const child = fakeChild();
        spawns.push({exe, args, options, child});
        return child;
      },
    });
    await service.startVideo({url: 'https://example.com/d.mp4', download: false});
    emitResult(spawns[0].child, {
      ok: true,
      options: [
        {kind: 'video', format: '137', streams: [['137', 1]]},
        {kind: 'video', format: '137+140', streams: [['137', 1], ['140', 1]]},
      ],
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(service.view().task.needsFfmpegByOption, [false, true]);

    // 单流清晰度：不触发下载
    const single = await service.startVideo({url: 'https://example.com/d.mp4', download: true, optionIndex: 0});
    assert.equal(single.ffmpeg.required, false);
    assert.equal(installs, 0);
    emitResult(spawns[1].child, {ok: true, options: [], download: {ok: true}});
    await new Promise(resolve => setImmediate(resolve));
    // 合并清晰度：触发一次（失败后回退）
    const merged = await service.startVideo({url: 'https://example.com/d.mp4', download: true, optionIndex: 1});
    assert.equal(merged.ffmpeg.required, true);
    assert.equal(merged.ffmpeg.fallback, true);
    assert.equal(installs, 1);
    await service.stop();
  } finally {
    fs.rmSync(data, {recursive: true, force: true});
  }
});
test('end-to-end: a real installer downloads, verifies and installs on the first merged request', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-e2e-'));
  const input = path.join(root, 'input');
  const data = path.join(root, 'data');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'ffmpeg.exe'), 'ffmpeg-e2e');
  fs.writeFileSync(path.join(input, 'ffprobe.exe'), 'ffprobe-e2e');
  fs.writeFileSync(path.join(input, 'avcodec-1.dll'), Buffer.alloc(4096, 7));
  fs.writeFileSync(path.join(input, 'LICENSE.txt'), 'GPL');
  const assetName = 'ffmpeg-N-e2e-win64-gpl-shared.tar.gz';
  const built = buildFfmpegRuntime({
    input,
    out: path.join(root, 'out'),
    version: 'N-e2e',
    url: `https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/${assetName}`,
  });
  assert.equal(built.file, assetName);
  const manifest = JSON.parse(fs.readFileSync(built.manifest, 'utf8'));
  const archive = fs.readFileSync(path.join(built.dist, built.file));
  fs.mkdirSync(data, {recursive: true});
  const spawns = [];
  const fetchCalls = [];
  try {
    const service = createLinkdownService({
      context: {dataDirectory: data},
      paths: {linkCore: 'link-core.exe', panEngine: 'pan-engine.exe'},
      initialDownloadDir: path.join(root, 'downloads'),
      runtimeManifest: manifest,
      fetchImpl: async (url, init) => {
        fetchCalls.push({url, init});
        return new Response(archive, {status: 200});
      },
      spawnImpl: (exe, args, options) => {
        const child = fakeChild();
        spawns.push({exe, args, options, child});
        return child;
      },
    });
    // 首次：没有任何 runtime，选了一个要合并的清晰度
    const started = await service.startVideo({url: 'https://example.com/x.mp4', download: true, optionIndex: 0, needsFfmpeg: true});
    assert.equal(started.ffmpeg.state, 'ready');
    assert.equal(started.ffmpeg.fallback, false);
    assert.equal(fetchCalls.length, 1);
    const dir = spawns[0].args[spawns[0].args.indexOf('--ffmpeg-dir') + 1];
    assert.ok(dir.endsWith(path.join('runtime', 'ffmpeg', 'packages', manifest.assetId)));
    assert.equal(fs.readFileSync(path.join(dir, 'ffmpeg.exe'), 'utf8'), 'ffmpeg-e2e');
    assert.ok(fs.existsSync(path.join(data, 'runtime', 'ffmpeg', 'current.json')));
    const status = await service.runtimeStatus();
    assert.equal(status.state, 'ready');
    // 第二次：已就绪，不再发请求
    emitResult(spawns[0].child, {ok: true, options: [], download: {ok: true}});
    await new Promise(resolve => setImmediate(resolve));
    await service.startVideo({url: 'https://example.com/y.mp4', download: true, optionIndex: 0, needsFfmpeg: true});
    assert.equal(fetchCalls.length, 1, '第二次不再下载');
    await service.stop();
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});
