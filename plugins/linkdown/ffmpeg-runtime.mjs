import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {Readable} from 'node:stream';

export const RUNTIME_SCHEMA = 1;
export const RUNTIME_PLATFORM = 'windows-x86_64';
export const RUNTIME_FILE_LIMIT = 128 * 1024 * 1024;
export const RUNTIME_TOTAL_LIMIT = 256 * 1024 * 1024;

const ARCHIVE_UNPACK_LIMIT = RUNTIME_TOTAL_LIMIT + 2 * 1024 * 1024;
const REQUIRED_FILES = ['ffmpeg.exe', 'ffprobe.exe', 'LICENSE.txt'];
const RELEASE_PREFIX = '/leijixu/atoll-linkdown/releases/download/';
const REDIRECT_HOSTS = new Set([
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);
const RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL', 'CONIN$', 'CONOUT$',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);
const LOCK_STALE_MS = 15 * 60 * 1000;
const LOCK_HEARTBEAT_MS = 30 * 1000;
const LOCK_TAKEOVER_STALE_MS = 30 * 1000;
const MIN_FREE_BYTES = 450 * 1024 * 1024;

export class RuntimeInstallError extends Error {
  constructor(code, message, cause) {
    super(message, cause ? {cause} : undefined);
    this.name = 'RuntimeInstallError';
    this.code = code;
  }
}

function fail(code, message, cause) {
  throw new RuntimeInstallError(code, message, cause);
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function isHash(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
}

function safeFileName(name) {
  if (typeof name !== 'string' || !name || name.length > 120) return false;
  if (name === '.' || name === '..' || /[/\\]/.test(name)) return false;
  if (/[<>:"|?*\u0000-\u001f]/.test(name) || name.endsWith('.') || name.endsWith(' ')) return false;
  const stem = name.split('.')[0].toUpperCase();
  return !RESERVED_NAMES.has(stem);
}

function validateDownloadUrl(value, redirect = false) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('RUNTIME_URL_INVALID', 'ffmpeg runtime 下载地址无效');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    fail('RUNTIME_URL_INVALID', 'ffmpeg runtime 下载必须使用无身份信息的 HTTPS 地址');
  }
  if (url.hostname === 'github.com' && url.pathname.startsWith(RELEASE_PREFIX)) return url;
  if (redirect && REDIRECT_HOSTS.has(url.hostname)) return url;
  fail('RUNTIME_URL_INVALID', `ffmpeg runtime 下载地址不在允许的发行源：${url.hostname}`);
}

export function validateRuntimeManifest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('RUNTIME_MANIFEST_INVALID', 'ffmpeg runtime 清单无效');
  }
  if (input.schema !== RUNTIME_SCHEMA || input.platform !== RUNTIME_PLATFORM) {
    fail('RUNTIME_MANIFEST_INVALID', 'ffmpeg runtime 清单 schema 或平台不兼容');
  }
  if (typeof input.assetId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(input.assetId)) {
    fail('RUNTIME_MANIFEST_INVALID', 'ffmpeg runtime assetId 无效');
  }
  if (typeof input.ffmpegVersion !== 'string' || !input.ffmpegVersion.trim() || input.ffmpegVersion.length > 200 || /[\u0000-\u001f]/.test(input.ffmpegVersion)) {
    fail('RUNTIME_MANIFEST_INVALID', 'ffmpeg runtime 版本无效');
  }
  if (!Number.isSafeInteger(input.bytes) || input.bytes <= 0 || input.bytes > RUNTIME_TOTAL_LIMIT) {
    fail('RUNTIME_MANIFEST_INVALID', 'ffmpeg runtime 压缩包大小无效');
  }
  if (!isHash(input.sha256)) {
    fail('RUNTIME_MANIFEST_INVALID', 'ffmpeg runtime 压缩包 SHA-256 无效');
  }
  validateDownloadUrl(input.url);
  if (!input.files || typeof input.files !== 'object' || Array.isArray(input.files)) {
    fail('RUNTIME_MANIFEST_INVALID', 'ffmpeg runtime 文件清单无效');
  }
  const names = Object.keys(input.files);
  if (!names.length || names.length > 64) {
    fail('RUNTIME_MANIFEST_INVALID', 'ffmpeg runtime 文件数量无效');
  }
  const seen = new Set();
  let total = 0;
  for (const name of names) {
    if (!safeFileName(name) || !/\.(?:exe|dll|txt)$/i.test(name) || seen.has(name.toLowerCase())) {
      fail('RUNTIME_MANIFEST_INVALID', `ffmpeg runtime 文件名无效：${name}`);
    }
    seen.add(name.toLowerCase());
    const row = input.files[name];
    if (!row || typeof row !== 'object' || !Number.isSafeInteger(row.bytes) || row.bytes <= 0 || row.bytes > RUNTIME_FILE_LIMIT || !isHash(row.sha256)) {
      fail('RUNTIME_MANIFEST_INVALID', `ffmpeg runtime 文件记录无效：${name}`);
    }
    total += row.bytes;
    if (total > RUNTIME_TOTAL_LIMIT) {
      fail('RUNTIME_MANIFEST_INVALID', 'ffmpeg runtime 解压后总大小超过限制');
    }
  }
  for (const name of REQUIRED_FILES) {
    if (!input.files[name]) fail('RUNTIME_MANIFEST_INVALID', `ffmpeg runtime 缺少 ${name}`);
  }
  return input;
}

function field(header, start, length) {
  return header.subarray(start, start + length).toString('ascii').replace(/\0.*$/, '').trim();
}

function octal(text, label) {
  const clean = text.replace(/\0.*$/, '').trim();
  if (!clean || !/^[0-7]+$/.test(clean)) {
    fail('RUNTIME_ARCHIVE_INVALID', `ffmpeg runtime tar ${label} 无效`);
  }
  const value = Number.parseInt(clean, 8);
  if (!Number.isSafeInteger(value) || value < 0) {
    fail('RUNTIME_ARCHIVE_INVALID', `ffmpeg runtime tar ${label} 溢出`);
  }
  return value;
}

export function readRuntimeArchive(archive, inputManifest) {
  const manifest = validateRuntimeManifest(inputManifest);
  if (!Buffer.isBuffer(archive) || archive.length !== manifest.bytes) {
    fail('RUNTIME_ARCHIVE_INVALID', 'ffmpeg runtime 压缩包大小与清单不一致');
  }
  if (digest(archive) !== manifest.sha256.toLowerCase()) {
    fail('RUNTIME_INTEGRITY_FAILED', 'ffmpeg runtime 压缩包 SHA-256 校验失败');
  }
  let plain;
  try {
    plain = gunzipSync(archive, {maxOutputLength: ARCHIVE_UNPACK_LIMIT});
  } catch (error) {
    fail('RUNTIME_ARCHIVE_INVALID', 'ffmpeg runtime 解压失败或超过大小限制', error);
  }
  const files = new Map();
  let offset = 0;
  while (offset + 512 <= plain.length) {
    const header = plain.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const name = field(header, 0, 100);
    const prefix = field(header, 345, 155);
    const full = prefix ? `${prefix}/${name}` : name;
    const size = octal(field(header, 124, 12), 'size');
    const storedChecksum = octal(field(header, 148, 8), 'checksum');
    const kind = String.fromCharCode(header[156] || 0x30);
    const copy = Buffer.from(header);
    copy.fill(0x20, 148, 156);
    const actualChecksum = copy.reduce((total, byte) => total + byte, 0);
    if (actualChecksum !== storedChecksum) {
      fail('RUNTIME_ARCHIVE_INVALID', `ffmpeg runtime tar 头校验失败：${full}`);
    }
    if (kind !== '0' && kind !== '\0') {
      fail('RUNTIME_ARCHIVE_INVALID', `ffmpeg runtime 包含非普通文件：${full}`);
    }
    const expected = manifest.files[full];
    if (!expected) {
      fail('RUNTIME_ARCHIVE_INVALID', `ffmpeg runtime 包含未声明文件：${full}`);
    }
    if (files.has(full)) {
      fail('RUNTIME_ARCHIVE_INVALID', `ffmpeg runtime 包含重复文件：${full}`);
    }
    if (size !== expected.bytes) {
      fail('RUNTIME_ARCHIVE_INVALID', `ffmpeg runtime 文件大小不符：${full}`);
    }
    const body = offset + 512;
    if (body + size > plain.length) {
      fail('RUNTIME_ARCHIVE_INVALID', `ffmpeg runtime 文件截断：${full}`);
    }
    const bytes = plain.subarray(body, body + size);
    if (digest(bytes) !== expected.sha256.toLowerCase()) {
      fail('RUNTIME_INTEGRITY_FAILED', `ffmpeg runtime 文件 SHA-256 校验失败：${full}`);
    }
    files.set(full, bytes);
    offset = body + Math.ceil(size / 512) * 512;
  }
  for (const name of Object.keys(manifest.files)) {
    if (!files.has(name)) fail('RUNTIME_ARCHIVE_INVALID', `ffmpeg runtime 缺少文件：${name}`);
  }
  return files;
}

async function fileHash(file) {
  return new Promise((resolve, reject) => {
    const stream = fs.createReadStream(file);
    const hash = createHash('sha256');
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function fileSize(file) {
  try {
    const stat = await fsp.stat(file);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

async function writeAtomic(file, bytes) {
  await fsp.mkdir(path.dirname(file), {recursive: true});
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const handle = await fsp.open(temp, 'wx', 0o600);
  let wrote = false;
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    wrote = true;
  } finally {
    await handle.close().catch(() => {});
    if (!wrote) await fsp.rm(temp, {force: true}).catch(() => {});
  }
  try {
    await fsp.rename(temp, file);
  } catch (error) {
    if (!['EEXIST', 'EPERM'].includes(error.code)) {
      await fsp.rm(temp, {force: true}).catch(() => {});
      throw error;
    }
    await fsp.rm(file, {force: true});
    await fsp.rename(temp, file);
  }
}

async function acquireLock(lockPath, now) {
  await fsp.mkdir(path.dirname(lockPath), {recursive: true});
  const token = randomUUID();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    let handle;
    try {
      handle = await fsp.open(lockPath, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        const stat = await fsp.stat(lockPath);
        stale = now() - stat.mtimeMs > LOCK_STALE_MS;
      } catch {
        stale = true;
      }
      if (!stale) fail('RUNTIME_LOCKED', '另一个 ffmpeg runtime 安装正在进行');
      await breakStaleLock(lockPath, now);
      continue;
    }
    try {
      await handle.writeFile(JSON.stringify({pid: process.pid, token, startedAt: new Date(now()).toISOString()}));
    } catch (error) {
      await handle.close().catch(() => {});
      await fsp.rm(lockPath, {force: true}).catch(() => {});
      throw error;
    }
    return {
      refresh: async () => {
        const stamp = new Date(now());
        await handle.utimes(stamp, stamp).catch(() => {});
      },
      release: async () => {
        await handle.close().catch(() => {});
        try {
          const row = JSON.parse(await fsp.readFile(lockPath, 'utf8'));
          if (row?.token === token) await fsp.rm(lockPath, {force: true}).catch(() => {});
        } catch {}
      },
    };
  }
  fail('RUNTIME_LOCKED', '无法取得 ffmpeg runtime 安装锁');
}

// 用独立 takeover 互斥文件串行化「确认过期 → 清理 → 重新建锁」：
// 持锁期间重新 stat 主锁，避免两个安装器同时把对方刚建的新锁当过期清掉。
async function breakStaleLock(lockPath, now) {
  const takeover = `${lockPath}.takeover`;
  let guard;
  try {
    guard = await fsp.open(takeover, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    try {
      const stat = await fsp.stat(takeover);
      if (now() - stat.mtimeMs > LOCK_TAKEOVER_STALE_MS) await fsp.rm(takeover, {force: true}).catch(() => {});
    } catch {}
    return;
  }
  try {
    let stale = false;
    try {
      const stat = await fsp.stat(lockPath);
      stale = now() - stat.mtimeMs > LOCK_STALE_MS;
    } catch {
      stale = true;
    }
    if (!stale) return;
    const stalePath = `${lockPath}.stale-${randomUUID()}`;
    try {
      await fsp.rename(lockPath, stalePath);
      await fsp.rm(stalePath, {force: true}).catch(() => {});
    } catch {}
  } finally {
    await guard.close().catch(() => {});
    await fsp.rm(takeover, {force: true}).catch(() => {});
  }
}

async function fetchFollowing(url, init, fetchImpl) {
  let current = validateDownloadUrl(url).href;
  for (let hop = 0; hop <= 5; hop += 1) {
    const response = await fetchImpl(current, {...init, redirect: 'manual'});
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) fail('RUNTIME_DOWNLOAD_FAILED', 'ffmpeg runtime 下载跳转缺少地址');
    current = validateDownloadUrl(new URL(location, current).href, true).href;
  }
  fail('RUNTIME_DOWNLOAD_FAILED', 'ffmpeg runtime 下载跳转次数超过限制');
}

export function createFfmpegRuntimeInstaller({dataDirectory, manifest: inputManifest, fetchImpl = globalThis.fetch, now = Date.now}) {
  if (!path.isAbsolute(String(dataDirectory || ''))) {
    fail('RUNTIME_CONFIG_INVALID', '插件数据目录必须是绝对路径');
  }
  const manifest = validateRuntimeManifest(inputManifest);
  const dataRoot = path.resolve(dataDirectory);
  const runtimeRoot = path.join(dataRoot, 'runtime', 'ffmpeg');
  const packagesRoot = path.join(runtimeRoot, 'packages');
  const downloadsRoot = path.join(runtimeRoot, 'downloads');
  const currentFile = path.join(runtimeRoot, 'current.json');
  const packageRoot = path.join(packagesRoot, manifest.assetId);
  const partFile = path.join(downloadsRoot, `${manifest.assetId}.tar.gz.part`);
  const lockFile = path.join(runtimeRoot, 'install.lock');

  async function verifyPackage() {
    let current;
    try {
      current = JSON.parse(await fsp.readFile(currentFile, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return {state: 'missing'};
      return {state: 'invalid', error: 'ffmpeg runtime 当前指针损坏'};
    }
    if (current.schema !== RUNTIME_SCHEMA || current.assetId !== manifest.assetId || current.directory !== `packages/${manifest.assetId}`) {
      return {state: 'invalid', error: 'ffmpeg runtime 当前指针与清单不匹配'};
    }
    const names = new Set(Object.keys(manifest.files));
    names.add('install.json');
    let entries;
    try {
      entries = await fsp.readdir(packageRoot, {withFileTypes: true});
    } catch {
      return {state: 'invalid', error: 'ffmpeg runtime 安装目录缺失'};
    }
    if (entries.length !== names.size || entries.some(entry => !entry.isFile() || !names.has(entry.name))) {
      return {state: 'invalid', error: 'ffmpeg runtime 安装目录包含缺失或未声明文件'};
    }
    for (const [name, row] of Object.entries(manifest.files)) {
      const file = path.join(packageRoot, name);
      if (await fileSize(file) !== row.bytes) {
        return {state: 'invalid', error: `ffmpeg runtime 文件大小不符：${name}`};
      }
      if (await fileHash(file) !== row.sha256.toLowerCase()) {
        return {state: 'invalid', error: `ffmpeg runtime 文件 SHA-256 不符：${name}`};
      }
    }
    return {state: 'ready', assetId: manifest.assetId, path: packageRoot, installedAt: current.installedAt || ''};
  }

  function cancelBody(response) {
    try {
      const result = response?.body?.cancel?.();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {}
  }

  async function downloadAttempt(onProgress, signal) {
    await fsp.mkdir(downloadsRoot, {recursive: true});
    let start = await fileSize(partFile);
    if (start > manifest.bytes) {
      await fsp.rm(partFile, {force: true});
      start = 0;
    }
    const headers = {'User-Agent': 'Atoll-Linkdown-Runtime'};
    if (start > 0) headers.Range = `bytes=${start}-`;
    let response = await fetchFollowing(manifest.url, {headers, signal}, fetchImpl);
    if (start > 0 && response.status === 416) {
      cancelBody(response);
      await fsp.rm(partFile, {force: true});
      start = 0;
      delete headers.Range;
      response = await fetchFollowing(manifest.url, {headers, signal}, fetchImpl);
    }
    let append = start > 0 && response.status === 206;
    if (response.status === 200) append = false;
    if (![200, 206].includes(response.status) || !response.body) {
      cancelBody(response);
      const error = new RuntimeInstallError('RUNTIME_DOWNLOAD_FAILED', `ffmpeg runtime 下载失败：HTTP ${response.status}`);
      error.nonRetryable = response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status);
      throw error;
    }
    if (response.status === 206) {
      const expectedStart = append ? start : 0;
      const range = String(response.headers.get('content-range') || '').trim();
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      const valid = match
        && Number(match[1]) === expectedStart
        && Number(match[2]) >= Number(match[1])
        && Number(match[2]) < manifest.bytes
        && Number(match[3]) === manifest.bytes;
      if (!valid) {
        cancelBody(response);
        if (!append) {
          const error = new RuntimeInstallError('RUNTIME_DOWNLOAD_FAILED', 'ffmpeg runtime 206 响应缺少或包含无效 Content-Range');
          error.nonRetryable = true;
          throw error;
        }
        // 206 的 Content-Range 与本地偏移/清单总长不符：删掉 .part，本次从头重下。
        await fsp.rm(partFile, {force: true});
        start = 0;
        append = false;
        delete headers.Range;
        response = await fetchFollowing(manifest.url, {headers, signal}, fetchImpl);
        if (response.status !== 200 || !response.body) {
          cancelBody(response);
          const error = new RuntimeInstallError('RUNTIME_DOWNLOAD_FAILED', `ffmpeg runtime 断点续传范围不匹配，重新下载失败：HTTP ${response.status}`);
          error.nonRetryable = response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status);
          throw error;
        }
      }
    }
    if (!append) start = 0;
    const handle = await fsp.open(partFile, append ? 'a' : 'w', 0o600);
    let received = start;
    let tooLarge = false;
    try {
      for await (const chunk of Readable.fromWeb(response.body)) {
        if (received + chunk.length > manifest.bytes) {
          tooLarge = true;
          break;
        }
        await handle.write(chunk);
        received += chunk.length;
        onProgress?.({
          phase: 'download',
          received,
          total: manifest.bytes,
          percent: Math.min(100, Math.floor(received * 100 / manifest.bytes)),
        });
      }
      await handle.sync();
    } finally {
      await handle.close().catch(() => {});
    }
    if (tooLarge) {
      await fsp.rm(partFile, {force: true});
      const error = new RuntimeInstallError('RUNTIME_DOWNLOAD_FAILED', 'ffmpeg runtime 下载超过清单大小');
      error.nonRetryable = true;
      throw error;
    }
    if (received !== manifest.bytes || await fileSize(partFile) !== manifest.bytes) {
      fail('RUNTIME_DOWNLOAD_FAILED', 'ffmpeg runtime 下载大小与清单不一致');
    }
  }

  async function download(onProgress, signal) {
    const attempts = 3;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await downloadAttempt(onProgress, signal);
      } catch (error) {
        if (signal?.aborted || error?.nonRetryable) throw error;
        if (error instanceof RuntimeInstallError && error.code !== 'RUNTIME_DOWNLOAD_FAILED') throw error;
        if (attempt === attempts) throw error;
        await new Promise(resolve => setTimeout(resolve, 300 * attempt * attempt));
      }
    }
  }

  async function extract(onProgress) {
    onProgress?.({phase: 'verify', received: manifest.bytes, total: manifest.bytes, percent: 100});
    let archive;
    try {
      archive = await fsp.readFile(partFile);
    } catch (error) {
      fail('RUNTIME_DOWNLOAD_FAILED', 'ffmpeg runtime 临时文件读取失败', error);
    }
    let files;
    try {
      files = readRuntimeArchive(archive, manifest);
    } catch (error) {
      if (error.code === 'RUNTIME_INTEGRITY_FAILED' || error.code === 'RUNTIME_ARCHIVE_INVALID') {
        await fsp.rm(partFile, {force: true});
      }
      throw error;
    }
    onProgress?.({phase: 'extract', received: manifest.bytes, total: manifest.bytes, percent: 100});
    await fsp.mkdir(packagesRoot, {recursive: true});
    const staging = path.join(packagesRoot, `.install-${manifest.assetId}-${process.pid}-${Date.now()}`);
    await fsp.mkdir(staging, {recursive: false});
    try {
      for (const [name, bytes] of files) {
        await fsp.writeFile(path.join(staging, name), bytes, {flag: 'wx', mode: 0o644});
      }
      await fsp.writeFile(path.join(staging, 'install.json'), JSON.stringify({
        schema: RUNTIME_SCHEMA,
        assetId: manifest.assetId,
        ffmpegVersion: manifest.ffmpegVersion,
        sha256: manifest.sha256,
        bytes: manifest.bytes,
        installedAt: new Date(now()).toISOString(),
      }, null, 2) + '\n', {flag: 'wx', mode: 0o644});
      return staging;
    } catch (error) {
      await fsp.rm(staging, {recursive: true, force: true});
      fail('RUNTIME_INSTALL_FAILED', 'ffmpeg runtime 写入暂存目录失败', error);
    }
  }

  async function commit(staging) {
    const backup = path.join(packagesRoot, `.previous-${manifest.assetId}-${process.pid}-${Date.now()}`);
    let moved = false;
    try {
      let exists = true;
      try {
        await fsp.stat(packageRoot);
      } catch (error) {
        if (error.code === 'ENOENT') exists = false;
        else throw error;
      }
      if (exists) {
        await fsp.rename(packageRoot, backup);
        moved = true;
      }
      await fsp.rename(staging, packageRoot);
      await writeAtomic(currentFile, Buffer.from(JSON.stringify({
        schema: RUNTIME_SCHEMA,
        assetId: manifest.assetId,
        directory: `packages/${manifest.assetId}`,
        installedAt: new Date(now()).toISOString(),
      }, null, 2) + '\n'));
    } catch (error) {
      await fsp.rm(packageRoot, {recursive: true, force: true}).catch(() => {});
      if (moved) await fsp.rename(backup, packageRoot).catch(() => {});
      fail('RUNTIME_INSTALL_FAILED', 'ffmpeg runtime 原子安装失败', error);
    }
    await fsp.rm(backup, {recursive: true, force: true}).catch(() => {});
  }

  async function install({signal, onProgress} = {}) {
    const before = await verifyPackage();
    if (before.state === 'ready') return {...before, alreadyInstalled: true};
    if (typeof fetchImpl !== 'function') fail('RUNTIME_CONFIG_INVALID', '当前环境没有可用的 fetch');
    await fsp.mkdir(runtimeRoot, {recursive: true});
    const lock = await acquireLock(lockFile, now);
    let staging = '';
    let heartbeat = null;
    try {
      // 慢网下载超过 LOCK_STALE_MS 时也要保住锁；后台定时刷新 mtime。
      heartbeat = setInterval(() => {
        lock.refresh();
      }, LOCK_HEARTBEAT_MS);
      heartbeat.unref?.();
      try {
        const stats = await fsp.statfs(dataRoot);
        const totalFiles = Object.values(manifest.files).reduce((total, row) => total + row.bytes, 0);
        const available = Number(stats.bavail) * Number(stats.bsize);
        // 峰值：.part(~bytes) + 解包 staging(~files) + 旧 runtime 备份(~files)；同时不低于 450MB 设计预算。
        const required = Math.max(MIN_FREE_BYTES, manifest.bytes + 2 * totalFiles);
        if (Number.isFinite(available) && available < required) {
          fail('RUNTIME_NO_SPACE', '磁盘可用空间不足，无法安装 ffmpeg runtime');
        }
      } catch (error) {
        if (error instanceof RuntimeInstallError) throw error;
      }
      await download(onProgress, signal);
      staging = await extract(onProgress);
      onProgress?.({phase: 'install', received: manifest.bytes, total: manifest.bytes, percent: 100});
      await commit(staging);
      staging = '';
      await fsp.rm(partFile, {force: true});
      const installed = await verifyPackage();
      if (installed.state !== 'ready') {
        fail('RUNTIME_INSTALL_FAILED', installed.error || 'ffmpeg runtime 安装后校验失败');
      }
      return {...installed, alreadyInstalled: false};
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      if (staging) await fsp.rm(staging, {recursive: true, force: true}).catch(() => {});
      await lock.release();
    }
  }

  return {
    manifest,
    runtimeRoot,
    status: verifyPackage,
    install,
  };
}

/**
 * 首次需要高质量视频合并时的按需安装。
 *
 * 触发条件：`needed === true` 且当前 state 不是 `ready`。
 * - 单飞：同一时刻只跑一个下载任务，重复调用复用同一个 Promise，不会重复下载。
 * - 超时：超过 `waitMs` 只放弃等待，安装任务仍在后台继续；调用方拿到 reason=`timeout`。
 * - 失败回退：下载/SHA/磁盘/锁任何一步失败，返回 `state=fallback` 和 `reason=install-failed`，
 *   不抛异常、不改动已通过校验的旧 runtime；调用方据此继续走无 ffmpeg 的降级路径。
 * - `missing`/`invalid` 是预期内的“还没下载”，不写错误；只有真实安装失败才记录错误。
 */
export function createRuntimeAvailability({installer, now = Date.now, defaultWaitMs = 90 * 1000}) {
  if (!installer || typeof installer.status !== 'function' || typeof installer.install !== 'function') {
    throw new TypeError('runtime availability 需要 status/install 的安装器');
  }
  // 后台下载任务的 Promise（生命周期 = 真正下载完成），与“某个调用者的等待”分开。
  let task = null;
  let lastError = '';

  function installTask() {
    if (task) return task;
    const startedAt = now();
    const pending = (async () => {
      const status = await installer.status().catch(error => ({state: 'invalid', error: messageOf(error)}));
      if (status.state === 'ready') {
        return {state: 'ready', path: status.path, installedAt: status.installedAt || '', reason: 'already-ready', fallback: false};
      }
      if (status.state === 'unavailable' || status.state === 'disabled') {
        return {state: 'fallback', reason: 'runtime-unavailable', fallback: true, error: status.error || ''};
      }
      try {
        const installed = await installer.install({onProgress: () => {}});
        if (installed.state !== 'ready') {
          lastError = installed.error || 'ffmpeg runtime 安装后校验失败';
          return {state: 'fallback', reason: 'install-failed', fallback: true, error: lastError};
        }
        lastError = '';
        return {state: 'ready', path: installed.path, installedAt: installed.installedAt || '', reason: 'installed', fallback: false, alreadyInstalled: installed.alreadyInstalled === true};
      } catch (error) {
        lastError = messageOf(error);
        return {state: 'fallback', reason: 'install-failed', fallback: true, error: lastError};
      }
    })().then(result => ({...result, elapsedMs: now() - startedAt}));
    const tracked = pending.finally(() => {
      if (task === tracked) task = null;
    });
    // 没有调用者再等它时也不能成为 unhandled rejection。
    tracked.catch(() => {});
    task = tracked;
    return task;
  }

  return {
    get lastError() {
      return lastError;
    },
    get installing() {
      return task !== null;
    },
    /**
     * 按需安装（单飞）。
     * - 已有下载在跑：直接复用该任务的完整结果，不叠加自己的超时。
     * - 需要新开：`waitMs` 只约束本次调用的等待；超时后后台下载继续，`installing` 仍为 true。
     * @param {{needed: boolean, waitMs?: number}} options
     * @returns {Promise<{state: string, reason: string, fallback: boolean, path?: string}>}
     */
    async ensure(options = {}) {
      if (options?.needed !== true) return {state: 'skipped', reason: 'not-needed', fallback: false};
      const reuse = task !== null;
      const pending = installTask();
      if (reuse) return pending;
      const waitMs = Number.isFinite(options.waitMs) && options.waitMs >= 0 ? options.waitMs : defaultWaitMs;
      const outcome = await withTimeout(pending, waitMs);
      if (outcome === TIMEOUT) {
        return {
          state: 'fallback',
          reason: 'timeout',
          fallback: true,
          error: `等待 ffmpeg runtime 下载超过 ${Math.round(waitMs / 1000)} 秒`,
          stillInstalling: true,
        };
      }
      return outcome;
    },
  };
}

function withTimeout(promise, ms) {
  if (!Number.isFinite(ms)) return promise;
  let timer;
  return Promise.race([
    promise,
    new Promise(resolve => {
      timer = setTimeout(() => resolve(TIMEOUT), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

function messageOf(error) {
  return (error && (error.message || String(error))) || '未知错误';
}

const TIMEOUT = Symbol('runtime-timeout');
