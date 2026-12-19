// 插件包的公共装配：npm 候选包与 GitHub Release 完整包共用同一份资源树规则，
// 避免两条分发路径各自复制文件时悄悄漂移。
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {crc32} from './crc32.mjs';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PLUGIN_ID = 'leijixu.linkdown';
export const PLUGIN_NAME = '链接下载';
export const STORAGE_DIRECTORY = '.plugin.leijixu.linkdown';
export const PLUGIN_SOURCE = path.join(root, 'plugins', 'linkdown');
export const SDK_ROOT = path.join(root, 'vendor', 'atoll-sdk');

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');

const RESERVED_WINDOWS_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL', 'CONIN$', 'CONOUT$',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);
const utf8Decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

export function fail(message) {
  throw Error(message);
}

export function decodeArchiveText(bytes, label = '归档') {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    fail(`${label}文本不是有效 UTF-8`);
  }
}

/** 校验归档内路径：POSIX 相对路径，拒绝 Windows 保留名、ADS、控制字符、尾点尾空格。 */
export function assertArchivePath(name, label = '归档') {
  if (typeof name !== 'string' || !name) fail(`${label}路径为空`);
  if (Buffer.byteLength(name, 'utf8') > 240) fail(`${label}路径超过 240 字节：${name}`);
  if (name.includes('\\')) fail(`${label}路径含反斜杠：${name}`);
  if (/[\u0000-\u001f\u007f-\u009f<>:"|?*]/.test(name)) fail(`${label}路径含非法字符：${name}`);
  for (const part of name.split('/')) {
    if (!part || part === '.' || part === '..') fail(`${label}路径无效：${name}`);
    if (part.endsWith('.') || part.endsWith(' ')) fail(`${label}路径含尾点或尾空格：${name}`);
    if (RESERVED_WINDOWS_NAMES.has(part.split('.')[0].trimEnd().toUpperCase())) {
      fail(`${label}路径使用 Windows 保留名：${name}`);
    }
  }
  return name;
}

export function assertUniqueArchivePath(seen, name, label = '归档') {
  const key = name.toLowerCase();
  if (seen.has(key)) fail(`${label}含重复或仅大小写不同的路径：${name}`);
  seen.add(key);
}

export function assertNoArchivePathCollisions(files, label = '归档') {
  const names = new Set([...files.keys()].map(name => name.toLowerCase()));
  for (const name of files.keys()) {
    const parts = name.split('/');
    for (let index = 1; index < parts.length; index += 1) {
      const prefix = parts.slice(0, index).join('/').toLowerCase();
      if (names.has(prefix)) fail(`${label}路径冲突（文件与目录同名）：${name}`);
    }
  }
}

/** 严格解析 ZIP（仅普通文件、无加密/注释/分卷），并校验中央目录与本地文件头一致。 */
export function readStrictZip(bytes, label = 'ZIP') {
  if (!Buffer.isBuffer(bytes) || bytes.length < 22) fail(`${label} 结尾缺失`);
  const eocd = bytes.length - 22;
  if (bytes.readUInt32LE(eocd) !== 0x06054b50) fail(`${label} 结尾缺失`);
  const disk = bytes.readUInt16LE(eocd + 4);
  const centralDisk = bytes.readUInt16LE(eocd + 6);
  const onDisk = bytes.readUInt16LE(eocd + 8);
  const totalEntries = bytes.readUInt16LE(eocd + 10);
  const centralSize = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  const commentLength = bytes.readUInt16LE(eocd + 20);
  if (disk !== 0 || centralDisk !== 0) fail(`${label} 不支持分卷`);
  if (onDisk !== totalEntries) fail(`${label} 资源数量不一致`);
  if (commentLength !== 0) fail(`${label} 不允许 ZIP 注释`);
  if (totalEntries === 0) fail(`${label} 为空`);
  if (centralOffset === 0 || centralOffset + centralSize !== eocd) fail(`${label} 中央目录偏移或长度无效`);

  const central = new Map();
  const seen = new Set();
  let cursor = centralOffset;
  let totalSize = 0;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > eocd || bytes.readUInt32LE(cursor) !== 0x02014b50) fail(`${label} 中央目录条目损坏`);
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const checksum = bytes.readUInt32LE(cursor + 16);
    const packed = bytes.readUInt32LE(cursor + 20);
    const size = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const comment = bytes.readUInt16LE(cursor + 32);
    const startDisk = bytes.readUInt16LE(cursor + 34);
    const external = bytes.readUInt32LE(cursor + 38);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    if ((flags & ~0x808) !== 0 || (flags & 0x08) !== 0 || ![0, 8].includes(method)) {
      fail(`${label} 含加密、流描述或不支持的压缩方式`);
    }
    if (startDisk !== 0) fail(`${label} 不支持分卷`);
    if (!nameLength || cursor + 46 + nameLength + extraLength + comment > eocd) fail(`${label} 中央目录条目截断`);
    const rawName = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = decodeArchiveText(rawName, label);
    assertArchivePath(name, label);
    assertUniqueArchivePath(seen, name, label);
    const kind = (external >>> 16) & 0o170000;
    if (![0, 0o100000].includes(kind) || (external & 0x10) !== 0) {
      fail(`${label} 含符号链接、目录或非普通文件条目：${name}`);
    }
    if (localOffset + 30 > centralOffset || bytes.readUInt32LE(localOffset) !== 0x04034b50) {
      fail(`${label} 本地文件头缺失：${name}`);
    }
    if (packed > 128 * 1024 * 1024 || size > 128 * 1024 * 1024) fail(`${label} 资源长度无效：${name}`);
    totalSize += size;
    if (totalSize > 512 * 1024 * 1024) fail(`${label} 展开大小超过限额`);
    central.set(name, {name, rawName, flags, method, checksum, packed, size, localOffset});
    cursor += 46 + nameLength + extraLength + comment;
  }
  if (cursor !== eocd) fail(`${label} 中央目录长度与条目不符`);

  const byOffset = new Map([...central.values()].map(row => [row.localOffset, row]));
  const files = new Map();
  let offset = 0;
  while (offset < centralOffset) {
    if (offset + 30 > centralOffset || bytes.readUInt32LE(offset) !== 0x04034b50) fail(`${label} 本地文件头损坏`);
    const flags = bytes.readUInt16LE(offset + 6);
    const method = bytes.readUInt16LE(offset + 8);
    const checksum = bytes.readUInt32LE(offset + 14);
    const packed = bytes.readUInt32LE(offset + 18);
    const size = bytes.readUInt32LE(offset + 22);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    if ((flags & ~0x808) !== 0 || (flags & 0x08) !== 0 || ![0, 8].includes(method)) {
      fail(`${label} 含加密、流描述或不支持的压缩方式`);
    }
    if (!nameLength || offset + 30 + nameLength + extraLength > centralOffset) fail(`${label} 本地文件头截断`);
    const localName = bytes.subarray(offset + 30, offset + 30 + nameLength);
    const name = decodeArchiveText(localName, label);
    const row = byOffset.get(offset);
    if (!row || row.name !== name || !row.rawName.equals(localName) || row.flags !== flags || row.method !== method
      || row.checksum !== checksum || row.packed !== packed || row.size !== size) {
      fail(`${label} 中央目录与本地文件头不一致：${name}`);
    }
    const body = offset + 30 + nameLength + extraLength;
    if (body + packed > centralOffset) fail(`${label} 资源长度无效：${name}`);
    let content;
    try {
      content = method === 0
        ? Buffer.from(bytes.subarray(body, body + packed))
        : inflateRawSync(bytes.subarray(body, body + packed), {maxOutputLength: 128 * 1024 * 1024});
    } catch {
      fail(`${label} 解压失败：${name}`);
    }
    if (content.length !== size || crc32(content) !== checksum) fail(`${label} CRC 或长度错误：${name}`);
    files.set(name, content);
    offset = body + packed;
  }
  if (offset !== centralOffset) fail(`${label} 本地文件区与中央目录偏移不一致`);
  if (files.size !== totalEntries) fail(`${label} 资源数量不一致`);
  assertNoArchivePathCollisions(files, label);
  return files;
}

export function copyFile(source, target) {
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) fail(`缺少文件：${source}`);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  fs.copyFileSync(source, target);
}

export function copyDir(source, target, skip = () => false) {
  for (const item of fs.readdirSync(source, {withFileTypes: true})) {
    if (skip(item)) continue;
    const from = path.join(source, item.name);
    const to = path.join(target, item.name);
    if (item.isDirectory()) {
      fs.mkdirSync(to, {recursive: true});
      copyDir(from, to, skip);
    } else if (item.isFile()) {
      copyFile(from, to);
    } else {
      fail(`资源树包含链接：${from}`);
    }
  }
}

/** 按路径排序、排除 plugin.json 的 SHA-256 清单（宿主 plugin.json.files 的格式）。 */
export function inventory(directory, relative = '') {
  const files = {};
  for (const item of fs.readdirSync(path.join(directory, relative), {withFileTypes: true})) {
    const name = relative ? `${relative}/${item.name}` : item.name;
    if (item.isDirectory()) Object.assign(files, inventory(directory, name));
    else if (item.isFile() && name !== 'plugin.json') {
      files[name] = hash(fs.readFileSync(path.join(directory, name)));
    } else if (!item.isFile()) {
      fail(`资源树包含链接：${name}`);
    }
  }
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function walkFiles(directory, relative = '') {
  const rows = [];
  for (const item of fs.readdirSync(path.join(directory, relative), {withFileTypes: true})) {
    const name = relative ? `${relative}/${item.name}` : item.name;
    if (item.isDirectory()) rows.push(...walkFiles(directory, name));
    else if (item.isFile()) rows.push([name, fs.readFileSync(path.join(directory, name))]);
    else fail('包内包含链接');
  }
  return rows;
}

export function assertVersion(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail('版本格式必须是 x.y.z');
}

export function assertOutput(options) {
  if (!options.out || !path.isAbsolute(options.out) || fs.existsSync(options.out)) {
    fail('请使用新的绝对输出目录：--out <目录>');
  }
  if (!options.linkdown || !path.isAbsolute(options.linkdown)) {
    fail('请指定 sidecar 目录：--linkdown <service目录>');
  }
}

/**
 * 装配插件资源树（不含 ffmpeg）。
 * @returns 插件清单（schema 1，与 Atoll 官方包一致）
 */
export function stagePlugin({stageRoot, version, service}) {
  const serviceDir = path.resolve(service);
  for (const name of ['link-core.exe', 'pan-engine.exe']) {
    if (!fs.existsSync(path.join(serviceDir, name))) fail(`sidecar 缺少 ${name}`);
  }
  copyDir(PLUGIN_SOURCE, path.join(stageRoot, 'plugins', 'linkdown'), item =>
    item.name === 'tools' || item.name === '.tools' || item.name === 'service'
      || item.name === '__pycache__' || item.name.includes('.test.')
  );
  copyFile(path.join(root, 'shared', 'dock.css'), path.join(stageRoot, 'shared', 'dock.css'));
  copyFile(path.join(SDK_ROOT, 'node', 'plugin.mjs'), path.join(stageRoot, 'plugins', 'linkdown', 'sdk.mjs'));
  copyFile(path.join(SDK_ROOT, 'browser', 'bridge.js'), path.join(stageRoot, 'bridge.js'));
  copyDir(path.join(root, 'licenses'), path.join(stageRoot, 'licenses'));
  copyFile(path.join(root, 'LICENSE'), path.join(stageRoot, 'LICENSE'));
  copyFile(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(stageRoot, 'THIRD_PARTY_NOTICES.md'));
  copyFile(path.join(serviceDir, 'link-core.exe'), path.join(stageRoot, 'service', 'link-core.exe'));
  copyFile(path.join(serviceDir, 'pan-engine.exe'), path.join(stageRoot, 'service', 'pan-engine.exe'));
  const manifest = {
    schema: 1,
    id: PLUGIN_ID,
    name: PLUGIN_NAME,
    version,
    hostApi: 1,
    platforms: ['windows-x86_64'],
    storage: {directory: STORAGE_DIRECTORY, dataSchema: 1},
    behaviors: {autostart: false},
    backend: {runtime: 'node', entry: 'plugins/linkdown/backend.mjs'},
    capabilities: ['storage', 'network', 'services', 'dialogs'],
    pages: [{id: 'main', title: PLUGIN_NAME, entry: 'plugins/linkdown/page.html'}],
    files: {},
  };
  manifest.files = inventory(stageRoot);
  fs.writeFileSync(path.join(stageRoot, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
