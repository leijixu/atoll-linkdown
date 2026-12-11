import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {crc32} from './crc32.mjs';

const pluginId = 'leijixu.linkdown';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const check = (condition, message) => {
  if (!condition) throw Error(message);
};

function checkModuleSyntax(name, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atoll-linkdown-verify-'));
  try {
    const file = path.join(dir, path.posix.basename(name));
    fs.writeFileSync(file, source);
    const result = spawnSync(process.execPath, ['--check', file], {stdio: 'ignore', timeout: 30000});
    check(!result.error, `模块语法校验无法执行：${name}（${result.error?.code ?? '未知错误'}）`);
    check(result.status === 0, `模块语法错误：${name}（node --check 退出码 ${result.status}）`);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

function readArchive(bytes) {
  const files = new Map();
  let offset = 0;
  let total = 0;
  while (offset + 4 <= bytes.length && bytes.readUInt32LE(offset) === 0x04034b50) {
    check(offset + 30 <= bytes.length, 'ZIP 文件头截断');
    const flags = bytes.readUInt16LE(offset + 6);
    const method = bytes.readUInt16LE(offset + 8);
    const checksum = bytes.readUInt32LE(offset + 14);
    const packed = bytes.readUInt32LE(offset + 18);
    const size = bytes.readUInt32LE(offset + 22);
    const length = bytes.readUInt16LE(offset + 26);
    const extra = bytes.readUInt16LE(offset + 28);
    const body = offset + 30 + length + extra;
    check(!(flags & 9) && [0, 8].includes(method), 'ZIP 加密、流描述或压缩格式不支持');
    check(body + packed <= bytes.length && size <= 128 * 1024 * 1024, 'ZIP 资源长度无效');
    const name = bytes.subarray(offset + 30, offset + 30 + length).toString('utf8');
    check(name && !name.includes('\\') && !name.includes(':') && !name.split('/').some(part => !part || part === '.' || part === '..'), 'ZIP 资源路径无效');
    check(!files.has(name), 'ZIP 重复资源');
    const content = method === 0
      ? bytes.subarray(body, body + packed)
      : inflateRawSync(bytes.subarray(body, body + packed), {maxOutputLength: 128 * 1024 * 1024});
    check(content.length === size && crc32(content) === checksum, `ZIP CRC 或长度错误：${name}`);
    total += size;
    check(total <= 512 * 1024 * 1024, 'ZIP 展开大小超过限额');
    files.set(name, content);
    offset = body + packed;
  }
  check(files.size > 0 && offset + 4 <= bytes.length && bytes.readUInt32LE(offset) === 0x02014b50, 'ZIP 中央目录缺失');
  check(bytes.length >= 22 && bytes.readUInt32LE(bytes.length - 22) === 0x06054b50, 'ZIP 结尾缺失');
  check(bytes.readUInt16LE(bytes.length - 12) === files.size, 'ZIP 资源数量不一致');
  return files;
}

export function verifyArchive(bytes) {
  const files = readArchive(bytes);
  check(files.has('plugin.json'), '插件清单缺失');
  const manifest = JSON.parse(files.get('plugin.json').toString('utf8'));
  check(manifest.schema === 1 && manifest.hostApi === 1, '插件清单格式无效');
  check(manifest.id === pluginId, '插件 ID 不是 leijixu.linkdown');
  check(manifest.storage?.directory === '.plugin.leijixu.linkdown', '插件数据目录无效');
  check(manifest.files && Object.keys(manifest.files).length === files.size - 1, '清单未完整列出资源');
  for (const [name, digest] of Object.entries(manifest.files)) {
    check(name !== 'plugin.json' && files.has(name), `清单资源缺失：${name}`);
    check(hash(files.get(name)) === digest, `资源摘要错误：${name}`);
  }
  for (const [name, content] of files) {
    if (name.endsWith('.mjs')) checkModuleSyntax(name, content);
  }
  for (const entry of [manifest.backend?.entry, ...(manifest.pages || []).map(page => page.entry)]) {
    check(typeof entry === 'string' && files.has(entry), `插件入口缺失：${entry}`);
  }
  for (const page of manifest.pages || []) {
    const html = files.get(page.entry).toString('utf8');
    for (const [, reference] of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)) {
      check(!/^(?:[a-z]+:|\/)/i.test(reference), '页面引用了非本地资源');
      const clean = reference.split(/[?#]/)[0];
      const relative = path.posix.normalize(path.posix.join(path.posix.dirname(page.entry), clean));
      check(files.has(relative), `页面资源缺失：${relative}`);
    }
  }
  for (const name of [
    'service/link-core.exe',
    'service/pan-engine.exe',
    'service/ffmpeg/ffmpeg.exe',
    'service/ffmpeg/ffprobe.exe',
    'shared/dock.css',
    'bridge.js',
    'plugins/linkdown/sdk.mjs',
  ]) {
    check(files.has(name), `发行资源缺失：${name}`);
  }
  return {
    id: manifest.id,
    version: manifest.version,
    files: files.size,
    bytes: bytes.length,
    sha256: hash(bytes),
  };
}

export function verifyRelease({dist}) {
  const catalog = JSON.parse(fs.readFileSync(path.join(dist, 'stable.json'), 'utf8'));
  check(catalog.schema === 1 && Array.isArray(catalog.plugins) && catalog.plugins.length === 1, '目录格式无效');
  const entry = catalog.plugins[0];
  const name = 'linkdown.atoll-plugin';
  const bytes = fs.readFileSync(path.join(dist, name));
  const result = verifyArchive(bytes);
  check(entry.id === result.id && entry.version === result.version, '包和目录的身份或版本不一致');
  check(entry.sha256 === result.sha256 && entry.bytes === result.bytes, '归档与目录摘要不一致');
  const sums = new Map(fs.readFileSync(path.join(dist, 'SHA256SUMS.txt'), 'utf8').trim().split(/\r?\n/).map(line => {
    const match = /^([a-f0-9]{64})  ([a-z]+\.atoll-plugin)$/.exec(line);
    check(match, '摘要列表格式无效');
    return [match[2], match[1]];
  }));
  check(sums.size === 1 && sums.get(name) === result.sha256, '摘要列表与归档不一致');
  return {scope: 'local-artifacts-only', plugins: [result]};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = {};
  for (let i = 2; i < process.argv.length; i += 2) {
    check(process.argv[i] === '--dist' && process.argv[i + 1], '参数：--dist <目录>');
    options.dist = path.resolve(process.argv[i + 1]);
  }
  check(options.dist, '必须指定 --dist');
  console.log(JSON.stringify(verifyRelease(options), null, 2));
}
