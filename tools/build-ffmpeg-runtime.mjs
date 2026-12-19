import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {
  RUNTIME_PLATFORM,
  RUNTIME_SCHEMA,
  readRuntimeArchive,
  validateRuntimeManifest,
} from '../plugins/linkdown/ffmpeg-runtime.mjs';

const fixedTime = 1704067200;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL', 'CONIN$', 'CONOUT$',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

function fail(message) {
  throw Error(message);
}

function octal(value, length) {
  const text = value.toString(8);
  if (text.length > length - 1) fail('tar 字段溢出');
  return `${text.padStart(length - 1, '0')}\0`;
}

function tarHeader(name, bytes) {
  if (Buffer.byteLength(name) > 100) fail(`tar 路径过长：${name}`);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write(octal(0o644, 8), 100, 8, 'ascii');
  header.write(octal(0, 8), 108, 8, 'ascii');
  header.write(octal(0, 8), 116, 8, 'ascii');
  header.write(octal(bytes.length, 12), 124, 12, 'ascii');
  header.write(octal(fixedTime, 12), 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

export function makeRuntimeTarGz(files) {
  const parts = [];
  for (const [name, bytes] of [...files.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    parts.push(tarHeader(name, bytes), bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts), {level: 9, mtime: 0});
}

function regularFile(file, label) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    fail(`缺少${label}：${file}`);
  }
  if (!stat.isFile()) fail(`${label}不是普通文件：${file}`);
  return fs.readFileSync(file);
}

function collectRuntime(input, license) {
  const files = new Map();
  for (const name of ['ffmpeg.exe', 'ffprobe.exe']) {
    files.set(name, regularFile(path.join(input, name), name));
  }
  for (const item of fs.readdirSync(input, {withFileTypes: true})) {
    if (!item.isFile() || !/\.dll$/i.test(item.name)) continue;
    if (files.has(item.name)) fail(`重复文件：${item.name}`);
    files.set(item.name, regularFile(path.join(input, item.name), item.name));
  }
  files.set('LICENSE.txt', regularFile(license, 'LICENSE.txt'));
  return files;
}

function sourceUrl(value, fileName) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('源码地址无效：--source-url <https://...>');
  }
  const authority = url.href.slice(url.protocol.length + 2).split(/[/?#]/)[0];
  if (url.protocol !== 'https:' || authority.includes('@') || url.hash) {
    fail('源码地址必须是无身份信息的 HTTPS 地址');
  }
  let pathname = url.pathname;
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    fail('源码地址路径无效');
  }
  if (path.posix.basename(pathname) !== fileName) {
    fail('源码地址的文件名必须与源码包一致');
  }
  return url.href;
}

function validateSourceFileName(name) {
  if (!name || name === '.' || name === '..') fail('源码包文件名无效');
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) fail(`源码包文件名无效：${name}`);
  if (name.endsWith('.') || name.endsWith(' ')) fail(`源码包文件名含尾点或尾空格：${name}`);
  if (RESERVED_NAMES.has(name.split('.')[0].trimEnd().toUpperCase())) fail(`源码包文件名使用了保留名：${name}`);
}

function collectSource(options, assetId) {
  if (!options.source) {
    if (options.requireSource) fail('发布 runtime 必须提供对应源码包：--source <文件>');
    if (options.sourceUrl) fail('提供 --source-url 时必须同时提供 --source <文件>');
    return null;
  }
  if (!options.sourceUrl) fail('提供 --source 时必须同时提供 --source-url <https://...>');
  const file = path.resolve(options.source);
  const body = regularFile(file, '源码包');
  if (!body.length) fail(`源码包为空：${file}`);
  const fileName = path.basename(file);
  validateSourceFileName(fileName);
  const generated = new Set([
    `${assetId}.tar.gz`,
    `${assetId}.tar.gz.sha256`,
    'runtime-manifest.json',
    'ffmpeg-source-info.json',
  ].map(name => name.toLowerCase()));
  const lowerName = fileName.toLowerCase();
  if (generated.has(lowerName) || generated.has(`${lowerName}.sha256`)) {
    fail(`源码包文件名与 runtime 产物冲突：${fileName}`);
  }
  return {
    info: {
      assetId,
      ffmpegVersion: options.version,
      file: fileName,
      bytes: body.length,
      sha256: hash(body),
      url: sourceUrl(options.sourceUrl, fileName),
    },
    body,
  };
}

function assetIdFor(version) {
  const safe = version.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!safe) fail('ffmpeg 版本无法生成 assetId');
  return `ffmpeg-${safe}-win64-gpl-shared`;
}

export function buildFfmpegRuntime(options) {
  if (!options.input || !path.isAbsolute(options.input)) fail('请指定 ffmpeg 文件目录：--input <目录>');
  if (!options.out || !path.isAbsolute(options.out) || fs.existsSync(options.out)) {
    fail('请使用新的绝对输出目录：--out <目录>');
  }
  if (!options.version || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/.test(options.version)) {
    fail('ffmpeg 版本格式无效：--version <版本>');
  }
  if (!options.url) fail('必须指定最终发行地址：--url <https://github.com/...>');
  const input = path.resolve(options.input);
  const license = path.resolve(options.license || path.join(input, 'LICENSE.txt'));
  const files = collectRuntime(input, license);
  const archiveName = `${options.assetId || assetIdFor(options.version)}.tar.gz`;
  const bytes = makeRuntimeTarGz(files);
  const manifest = {
    schema: RUNTIME_SCHEMA,
    assetId: archiveName.slice(0, -'.tar.gz'.length),
    ffmpegVersion: options.version,
    platform: RUNTIME_PLATFORM,
    url: options.url,
    bytes: bytes.length,
    sha256: hash(bytes),
    files: Object.fromEntries([...files.entries()]
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([name, body]) => [name, {bytes: body.length, sha256: hash(body)}])),
  };
  validateRuntimeManifest(manifest);
  if (!new URL(manifest.url).pathname.endsWith(`/${archiveName}`)) {
    fail('发行地址的文件名必须与 runtime 资产名一致');
  }
  readRuntimeArchive(bytes, manifest);
  const source = collectSource(options, manifest.assetId);

  const out = path.resolve(options.out);
  const dist = path.join(out, 'dist');
  fs.mkdirSync(dist, {recursive: true});
  fs.writeFileSync(path.join(dist, archiveName), bytes);
  fs.writeFileSync(path.join(dist, `${archiveName}.sha256`), `${manifest.sha256}  ${archiveName}\n`);
  fs.writeFileSync(path.join(dist, 'runtime-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  if (source) {
    fs.writeFileSync(path.join(dist, source.info.file), source.body);
    fs.writeFileSync(path.join(dist, `${source.info.file}.sha256`), `${source.info.sha256}  ${source.info.file}\n`);
    fs.writeFileSync(path.join(dist, 'ffmpeg-source-info.json'), JSON.stringify(source.info, null, 2) + '\n');
  }
  const result = {
    assetId: manifest.assetId,
    version: manifest.ffmpegVersion,
    dist,
    file: archiveName,
    bytes: manifest.bytes,
    sha256: manifest.sha256,
    files: Object.keys(manifest.files).length,
    manifest: path.join(dist, 'runtime-manifest.json'),
    source: source ? source.info : null,
  };
  fs.writeFileSync(path.join(out, 'runtime-build.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = {};
  for (let i = 2; i < process.argv.length; i += 1) {
    const key = process.argv[i];
    if (key === '--allow-no-source') {
      options.allowNoSource = true;
      continue;
    }
    const value = process.argv[i + 1];
    if (!['--input', '--out', '--version', '--url', '--license', '--asset-id', '--source', '--source-url'].includes(key) || !value) {
      fail('参数：--input <目录> --out <目录> --version <版本> --url <发行地址> [--license <文件>] [--asset-id <ID>] --source <源码包> --source-url <地址> [--allow-no-source]');
    }
    options[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    i += 1;
  }
  if (!options.allowNoSource) options.requireSource = true;
  for (const key of ['input', 'out', 'license', 'source']) {
    if (options[key]) options[key] = path.resolve(options[key]);
  }
  console.log(JSON.stringify(buildFfmpegRuntime(options), null, 2));
}
