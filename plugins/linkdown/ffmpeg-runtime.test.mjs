import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {
  RUNTIME_SCHEMA,
  RuntimeInstallError,
  createFfmpegRuntimeInstaller,
  readRuntimeArchive,
  validateRuntimeManifest,
} from './ffmpeg-runtime.mjs';
import {buildFfmpegRuntime, makeRuntimeTarGz} from '../../tools/build-ffmpeg-runtime.mjs';
import {checkFfmpegNotices} from '../../tools/verify-release.mjs';

const archiveUrl = 'https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/ffmpeg-N-129784-test-win64-gpl-shared.tar.gz';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(prefix = 'atoll-ffmpeg-runtime-') {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  const input = path.join(root, 'input');
  await fsp.mkdir(input);
  await fsp.writeFile(path.join(input, 'ffmpeg.exe'), 'ffmpeg-test');
  await fsp.writeFile(path.join(input, 'ffprobe.exe'), 'ffprobe-test');
  await fsp.writeFile(path.join(input, 'avcodec-1.dll'), 'codec-test');
  await fsp.writeFile(path.join(input, 'LICENSE.txt'), 'GPL test');
  await fsp.writeFile(path.join(input, 'ffplay.exe'), 'must not ship');
  const built = buildFfmpegRuntime({
    input,
    out: path.join(root, 'out'),
    version: 'N-129784-test',
    url: archiveUrl,
  });
  const manifest = JSON.parse(await fsp.readFile(built.manifest, 'utf8'));
  const archive = await fsp.readFile(path.join(built.dist, built.file));
  return {root, input, built, manifest, archive};
}

test('runtime builder is deterministic, verifies its archive and excludes ffplay', async t => {
  const one = await fixture('atoll-ffmpeg-builder-a-');
  const two = await fixture('atoll-ffmpeg-builder-b-');
  t.after(async () => {
    await fsp.rm(one.root, {recursive: true, force: true});
    await fsp.rm(two.root, {recursive: true, force: true});
  });
  assert.equal(one.built.sha256, two.built.sha256);
  assert.equal(one.built.bytes, two.built.bytes);
  assert.equal(one.manifest.schema, RUNTIME_SCHEMA);
  assert.equal(one.manifest.ffmpegVersion, 'N-129784-test');
  assert.equal(one.manifest.files['ffmpeg.exe'].bytes, Buffer.byteLength('ffmpeg-test'));
  assert.deepEqual(Object.keys(one.manifest.files).sort(), ['LICENSE.txt', 'avcodec-1.dll', 'ffmpeg.exe', 'ffprobe.exe']);
  assert.equal(readRuntimeArchive(one.archive, one.manifest).get('ffmpeg.exe').toString(), 'ffmpeg-test');
});

test('runtime builder bundles and records the corresponding FFmpeg source archive', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-source-'));
  t.after(() => fsp.rm(root, {recursive: true, force: true}));
  const input = path.join(root, 'input');
  await fsp.mkdir(input);
  await fsp.writeFile(path.join(input, 'ffmpeg.exe'), 'ffmpeg-test');
  await fsp.writeFile(path.join(input, 'ffprobe.exe'), 'ffprobe-test');
  await fsp.writeFile(path.join(input, 'LICENSE.txt'), 'GPL test');
  const sourceName = 'linkdown-ffmpeg-source-N-129784-test.tar.gz';
  const sourceFile = path.join(root, sourceName);
  const sourceBody = Buffer.from('ffmpeg-source-archive');
  await fsp.writeFile(sourceFile, sourceBody);
  const sourceUrl = `https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/${sourceName}`;
  const built = buildFfmpegRuntime({
    input,
    out: path.join(root, 'out'),
    version: 'N-129784-test',
    url: archiveUrl,
    source: sourceFile,
    sourceUrl,
    requireSource: true,
  });
  assert.equal(built.source.file, sourceName);
  assert.equal(built.source.bytes, sourceBody.length);
  assert.equal(built.source.sha256, hash(sourceBody));
  assert.equal(built.source.url, sourceUrl);
  assert.deepEqual(await fsp.readFile(path.join(built.dist, sourceName)), sourceBody);
  assert.equal(await fsp.readFile(path.join(built.dist, `${sourceName}.sha256`), 'utf8'), `${hash(sourceBody)}  ${sourceName}\n`);
  const info = JSON.parse(await fsp.readFile(path.join(built.dist, 'ffmpeg-source-info.json'), 'utf8'));
  assert.deepEqual(info, built.source);
  const record = JSON.parse(await fsp.readFile(path.join(root, 'out', 'runtime-build.json'), 'utf8'));
  assert.deepEqual(record.source, built.source);
});

test('runtime builder rejects a missing or invalid FFmpeg source declaration', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-source-bad-'));
  t.after(() => fsp.rm(root, {recursive: true, force: true}));
  const input = path.join(root, 'input');
  await fsp.mkdir(input);
  await fsp.writeFile(path.join(input, 'ffmpeg.exe'), 'ffmpeg-test');
  await fsp.writeFile(path.join(input, 'ffprobe.exe'), 'ffprobe-test');
  await fsp.writeFile(path.join(input, 'LICENSE.txt'), 'GPL test');
  const sourceName = 'ffmpeg-source-N-129784-test.tar.gz';
  const sourceFile = path.join(root, sourceName);
  await fsp.writeFile(sourceFile, 'ffmpeg-source-archive');
  const base = {input, out: path.join(root, 'out'), version: 'N-129784-test', url: archiveUrl};
  assert.throws(() => buildFfmpegRuntime({...base, requireSource: true}), /对应源码包/);
  assert.throws(() => buildFfmpegRuntime({...base, source: sourceFile}), /--source-url/);
  assert.throws(
    () => buildFfmpegRuntime({...base, sourceUrl: `https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/${sourceName}`}),
    /必须同时提供 --source/,
  );
  assert.throws(
    () => buildFfmpegRuntime({...base, source: sourceFile, sourceUrl: `http://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/${sourceName}`}),
    /HTTPS/,
  );
  assert.throws(
    () => buildFfmpegRuntime({...base, source: sourceFile, sourceUrl: 'https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/other.tar.gz'}),
    /文件名必须与源码包一致/,
  );
  assert.throws(
    () => buildFfmpegRuntime({
      ...base,
      source: path.join(root, 'missing.tar.gz'),
      sourceUrl: `https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/${sourceName}`,
    }),
    /缺少源码包/,
  );
  const badDir = path.join(root, 'bad-sources');
  await fsp.mkdir(badDir);
  for (const badName of [
    'ffmpeg-N-129784-test-win64-gpl-shared.tar.gz',
    'RUNTIME-MANIFEST.JSON',
    'ffmpeg-source-info.json',
    'FFMPEG-SOURCE-INFO.JSON',
  ]) {
    const badPath = path.join(badDir, badName);
    await fsp.writeFile(badPath, 'bad');
    assert.throws(
      () => buildFfmpegRuntime({
        ...base,
        source: badPath,
        sourceUrl: `https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/${badName}`,
      }),
      /文件名与 runtime 产物冲突/,
    );
  }
});

test('runtime builder CLI requires a source archive unless --allow-no-source is set', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-cli-'));
  t.after(() => fsp.rm(root, {recursive: true, force: true}));
  const input = path.join(root, 'input');
  await fsp.mkdir(input);
  await fsp.writeFile(path.join(input, 'ffmpeg.exe'), 'ffmpeg-test');
  await fsp.writeFile(path.join(input, 'ffprobe.exe'), 'ffprobe-test');
  await fsp.writeFile(path.join(input, 'LICENSE.txt'), 'GPL test');
  const script = fileURLToPath(new URL('../../tools/build-ffmpeg-runtime.mjs', import.meta.url));
  const base = [script, '--input', input, '--version', 'N-129784-test', '--url', archiveUrl];
  const run = (out, extra = []) => spawnSync(process.execPath, [...base, '--out', path.join(root, out), ...extra], {encoding: 'utf8'});

  const missing = run('out-missing');
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /对应源码包/);

  const orphan = run('out-orphan', [
    '--allow-no-source',
    '--source-url',
    'https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/ffmpeg-source-N-129784-test.tar.gz',
  ]);
  assert.notEqual(orphan.status, 0);
  assert.match(orphan.stderr, /必须同时提供 --source/);

  const allowed = run('out-allowed', ['--allow-no-source']);
  assert.equal(allowed.status, 0, allowed.stderr);
  const record = JSON.parse(await fsp.readFile(path.join(root, 'out-allowed', 'runtime-build.json'), 'utf8'));
  assert.equal(record.source, null);
});

test('release notices must match the runtime FFmpeg version and source release', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./ffmpeg-runtime.json', import.meta.url), 'utf8'));
  const notices = fs.readFileSync(new URL('../../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8');
  assert.doesNotThrow(() => checkFfmpegNotices(notices, manifest));
  assert.throws(() => checkFfmpegNotices(notices.replace(manifest.ffmpegVersion, 'N-other'), manifest), /未写明当前 FFmpeg 版本/);
  assert.throws(() => checkFfmpegNotices(notices.replace(manifest.ffmpegVersion, `${manifest.ffmpegVersion}-OLD`), manifest), /未写明当前 FFmpeg 版本/);
  const tagLink = '[`v0.2.1` Release](https://github.com/leijixu/atoll-linkdown/releases/tag/v0.2.1)';
  assert.ok(notices.includes(tagLink), 'notices 应包含 Release tag 链接');
  assert.throws(() => checkFfmpegNotices(notices.replace(tagLink, '`v0.2.1` Release'), manifest), /缺少当前 FFmpeg 源码 Release 入口/);
  assert.throws(
    () => checkFfmpegNotices(notices.replace('releases/download/v0.2.1/ffmpeg-source-info.json', 'releases/download/v9.9.9/ffmpeg-source-info.json'), manifest),
    /未链接当前 FFmpeg 源码索引/,
  );
  const infoLink = '[`ffmpeg-source-info.json`](https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/ffmpeg-source-info.json)';
  assert.ok(notices.includes(infoLink), 'notices 应包含 source-info 链接');
  assert.throws(() => checkFfmpegNotices(notices.replace(infoLink, '`ffmpeg-source-info.json`'), manifest), /未链接当前 FFmpeg 源码索引/);
  assert.throws(() => checkFfmpegNotices(notices, {...manifest, ffmpegVersion: ' '}), /清单无效/);
  assert.throws(() => checkFfmpegNotices(notices, {...manifest, url: manifest.url.replace('https://github.com', 'http://github.com')}), /清单无效/);
  assert.throws(() => checkFfmpegNotices(notices, {...manifest, url: manifest.url.replace('github.com', 'evil.example')}), /清单无效/);
});

test('installer downloads, checks SHA-256, installs atomically and avoids a second download', async t => {
  const data = await fixture('atoll-ffmpeg-install-');
  const target = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-data-'));
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
    await fsp.rm(target, {recursive: true, force: true});
  });
  let calls = 0;
  const phases = [];
  const installer = createFfmpegRuntimeInstaller({
    dataDirectory: target,
    manifest: data.manifest,
    fetchImpl: async (url, init) => {
      calls += 1;
      assert.equal(url, archiveUrl);
      assert.equal(init.redirect, 'manual');
      return new Response(data.archive, {status: 200, headers: {'content-length': String(data.archive.length)}});
    },
  });
  assert.equal((await installer.status()).state, 'missing');
  const installed = await installer.install({onProgress: row => phases.push(row.phase)});
  assert.equal(installed.state, 'ready');
  assert.equal(installed.alreadyInstalled, false);
  assert.equal(await fsp.readFile(path.join(installed.path, 'ffmpeg.exe'), 'utf8'), 'ffmpeg-test');
  assert.equal((await installer.install()).alreadyInstalled, true);
  assert.equal(calls, 1);
  assert.ok(phases.includes('download'));
  assert.ok(phases.includes('verify'));
  assert.ok(phases.includes('extract'));
  assert.ok(phases.includes('install'));
});

test('installer resumes a partial archive with Range and verifies the final hash', async t => {
  const data = await fixture('atoll-ffmpeg-range-');
  const target = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-range-data-'));
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
    await fsp.rm(target, {recursive: true, force: true});
  });
  const installer = createFfmpegRuntimeInstaller({
    dataDirectory: target,
    manifest: data.manifest,
    fetchImpl: async (_url, init) => {
      assert.match(init.headers.Range, /^bytes=\d+-$/);
      const start = Number(init.headers.Range.slice(6, -1));
      return new Response(data.archive.subarray(start), {
        status: 206,
        headers: {'content-range': `bytes ${start}-${data.archive.length - 1}/${data.archive.length}`},
      });
    },
  });
  const partDir = path.join(installer.runtimeRoot, 'downloads');
  await fsp.mkdir(partDir, {recursive: true});
  const split = Math.floor(data.archive.length / 2);
  await fsp.writeFile(path.join(partDir, `${data.manifest.assetId}.tar.gz.part`), data.archive.subarray(0, split));
  const installed = await installer.install();
  assert.equal(installed.state, 'ready');
  assert.equal(await fsp.readFile(path.join(installed.path, 'avcodec-1.dll'), 'utf8'), 'codec-test');
});

test('installer restarts from zero when a 206 Content-Range does not match the local part', async t => {
  const data = await fixture('atoll-ffmpeg-bad-range-');
  const target = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-bad-range-data-'));
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
    await fsp.rm(target, {recursive: true, force: true});
  });
  let rangeCalls = 0;
  let fullCalls = 0;
  const installer = createFfmpegRuntimeInstaller({
    dataDirectory: target,
    manifest: data.manifest,
    fetchImpl: async (_url, init) => {
      if (init.headers.Range) {
        rangeCalls += 1;
        return new Response(data.archive, {
          status: 206,
          headers: {'content-range': `bytes 0-${data.archive.length - 1}/${data.archive.length}`},
        });
      }
      fullCalls += 1;
      return new Response(data.archive, {status: 200});
    },
  });
  const partDir = path.join(installer.runtimeRoot, 'downloads');
  await fsp.mkdir(partDir, {recursive: true});
  await fsp.writeFile(path.join(partDir, `${data.manifest.assetId}.tar.gz.part`), data.archive.subarray(0, 16));
  const installed = await installer.install();
  assert.equal(installed.state, 'ready');
  assert.equal(rangeCalls, 1);
  assert.equal(fullCalls, 1);
});

test('installer refuses a fresh lock and clears a stale one', async t => {
  const data = await fixture('atoll-ffmpeg-lock-');
  const target = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-lock-data-'));
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
    await fsp.rm(target, {recursive: true, force: true});
  });
  const installer = createFfmpegRuntimeInstaller({
    dataDirectory: target,
    manifest: data.manifest,
    fetchImpl: async () => new Response(data.archive, {status: 200}),
  });
  const lock = path.join(installer.runtimeRoot, 'install.lock');
  await fsp.mkdir(installer.runtimeRoot, {recursive: true});
  await fsp.writeFile(lock, JSON.stringify({pid: 999, token: 'other'}));
  await assert.rejects(installer.install(), error => error instanceof RuntimeInstallError && error.code === 'RUNTIME_LOCKED');
  const old = new Date(Date.now() - 60 * 60 * 1000);
  await fsp.utimes(lock, old, old);
  const installed = await installer.install();
  assert.equal(installed.state, 'ready');
  await assert.rejects(fsp.stat(lock), {code: 'ENOENT'});
});

test('installer retries a transient network failure', async t => {
  const data = await fixture('atoll-ffmpeg-retry-');
  const target = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-retry-data-'));
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
    await fsp.rm(target, {recursive: true, force: true});
  });
  let calls = 0;
  const installer = createFfmpegRuntimeInstaller({
    dataDirectory: target,
    manifest: data.manifest,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('network down');
      return new Response(data.archive, {status: 200});
    },
  });
  const installed = await installer.install();
  assert.equal(installed.state, 'ready');
  assert.equal(calls, 2);
});

test('installer rejects a 206 without Content-Range even when downloading from zero', async t => {
  const data = await fixture('atoll-ffmpeg-206-nohdr-');
  const target = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-206-nohdr-data-'));
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
    await fsp.rm(target, {recursive: true, force: true});
  });
  let calls = 0;
  const installer = createFfmpegRuntimeInstaller({
    dataDirectory: target,
    manifest: data.manifest,
    fetchImpl: async () => {
      calls += 1;
      return new Response(data.archive, {status: 206});
    },
  });
  await assert.rejects(installer.install(), error => error instanceof RuntimeInstallError && error.code === 'RUNTIME_DOWNLOAD_FAILED');
  assert.equal(calls, 1);
});

test('two installers racing on a stale lock never install twice', async t => {
  const data = await fixture('atoll-ffmpeg-lock-race-');
  const target = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-lock-race-data-'));
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
    await fsp.rm(target, {recursive: true, force: true});
  });
  let fetches = 0;
  const fetchImpl = async () => {
    fetches += 1;
    await new Promise(resolve => setTimeout(resolve, 50));
    return new Response(data.archive, {status: 200});
  };
  const one = createFfmpegRuntimeInstaller({dataDirectory: target, manifest: data.manifest, fetchImpl});
  const two = createFfmpegRuntimeInstaller({dataDirectory: target, manifest: data.manifest, fetchImpl});
  const lock = path.join(one.runtimeRoot, 'install.lock');
  await fsp.mkdir(one.runtimeRoot, {recursive: true});
  await fsp.writeFile(lock, '{}');
  const old = new Date(Date.now() - 60 * 60 * 1000);
  await fsp.utimes(lock, old, old);
  const results = await Promise.allSettled([one.install(), two.install()]);
  assert.equal(fetches, 1);
  assert.ok(results.some(result => result.status === 'fulfilled'));
  const bad = results.find(result => result.status === 'rejected'
    && !(result.reason instanceof RuntimeInstallError && result.reason.code === 'RUNTIME_LOCKED'));
  assert.equal(bad, undefined);
});

test('installer rejects a SHA mismatch and leaves no current runtime', async t => {
  const data = await fixture('atoll-ffmpeg-integrity-');
  const target = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-integrity-data-'));
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
    await fsp.rm(target, {recursive: true, force: true});
  });
  const manifest = {...data.manifest, sha256: '0'.repeat(64)};
  const installer = createFfmpegRuntimeInstaller({
    dataDirectory: target,
    manifest,
    fetchImpl: async () => new Response(data.archive, {status: 200}),
  });
  await assert.rejects(installer.install(), error => error instanceof RuntimeInstallError && error.code === 'RUNTIME_INTEGRITY_FAILED');
  assert.equal((await installer.status()).state, 'missing');
  await assert.rejects(fsp.stat(path.join(installer.runtimeRoot, 'downloads', `${manifest.assetId}.tar.gz.part`)), {code: 'ENOENT'});
});

test('installer rejects redirects outside the release hosts', async t => {
  const data = await fixture('atoll-ffmpeg-redirect-');
  const target = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-redirect-data-'));
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
    await fsp.rm(target, {recursive: true, force: true});
  });
  const installer = createFfmpegRuntimeInstaller({
    dataDirectory: target,
    manifest: data.manifest,
    fetchImpl: async () => new Response(null, {status: 302, headers: {location: 'https://evil.example/runtime.tar.gz'}}),
  });
  await assert.rejects(installer.install(), error => error instanceof RuntimeInstallError && error.code === 'RUNTIME_URL_INVALID');
  assert.equal((await installer.status()).state, 'missing');
});

test('manifest and archive reject unsafe or undeclared paths', async t => {
  const data = await fixture('atoll-ffmpeg-paths-');
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
  });
  assert.throws(
    () => validateRuntimeManifest({...data.manifest, url: 'http://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/x.tar.gz'}),
    error => error instanceof RuntimeInstallError && error.code === 'RUNTIME_URL_INVALID',
  );
  assert.throws(
    () => validateRuntimeManifest({
      ...data.manifest,
      files: {...data.manifest.files, '../evil.dll': {bytes: 1, sha256: hash(Buffer.from('x'))}},
    }),
    error => error instanceof RuntimeInstallError && error.code === 'RUNTIME_MANIFEST_INVALID',
  );
  const source = new Map([
    ['ffmpeg.exe', Buffer.from('ffmpeg')],
    ['ffprobe.exe', Buffer.from('ffprobe')],
    ['LICENSE.txt', Buffer.from('license')],
    ['../evil.dll', Buffer.from('evil')],
  ]);
  const archive = makeRuntimeTarGz(source);
  const manifest = {
    schema: 1,
    assetId: 'ffmpeg-path-test',
    ffmpegVersion: 'test',
    platform: 'windows-x86_64',
    url: archiveUrl,
    bytes: archive.length,
    sha256: hash(archive),
    files: Object.fromEntries(['ffmpeg.exe', 'ffprobe.exe', 'LICENSE.txt'].map(name => [name, {
      bytes: source.get(name).length,
      sha256: hash(source.get(name)),
    }])),
  };
  assert.throws(
    () => readRuntimeArchive(archive, manifest),
    error => error instanceof RuntimeInstallError && error.code === 'RUNTIME_ARCHIVE_INVALID',
  );
});

test('status detects a tampered installed runtime', async t => {
  const data = await fixture('atoll-ffmpeg-tamper-');
  const target = await fsp.mkdtemp(path.join(os.tmpdir(), 'atoll-ffmpeg-tamper-data-'));
  t.after(async () => {
    await fsp.rm(data.root, {recursive: true, force: true});
    await fsp.rm(target, {recursive: true, force: true});
  });
  const installer = createFfmpegRuntimeInstaller({
    dataDirectory: target,
    manifest: data.manifest,
    fetchImpl: async () => new Response(data.archive, {status: 200}),
  });
  const installed = await installer.install();
  await fsp.writeFile(path.join(installed.path, 'ffmpeg.exe'), 'x'.repeat(Buffer.byteLength('ffmpeg-test')));
  const status = await installer.status();
  assert.equal(status.state, 'invalid');
  assert.match(status.error, /SHA-256/);
});
