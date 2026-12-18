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

export function verifyArchive(bytes, {requireFfmpeg = true} = {}) {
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
  const required = [
    'service/link-core.exe',
    'service/pan-engine.exe',
    'shared/dock.css',
    'bridge.js',
    'plugins/linkdown/sdk.mjs',
    'plugins/linkdown/ffmpeg-runtime.mjs',
    'plugins/linkdown/ffmpeg-runtime.json',
  ];
  for (const name of required) {
    check(files.has(name), `发行资源缺失：${name}`);
  }
  const ffmpegFiles = [...files.keys()].filter(name => name.startsWith('service/ffmpeg/'));
  if (requireFfmpeg) {
    const manifestBytes = files.get('plugins/linkdown/ffmpeg-runtime.json');
    check(manifestBytes, '完整包缺少 ffmpeg runtime 清单');
    let runtimeManifest;
    try {
      runtimeManifest = JSON.parse(manifestBytes.toString('utf8'));
    } catch {
      check(false, 'ffmpeg runtime 清单格式无效');
    }
    const expected = Object.keys(runtimeManifest.files || {}).sort();
    check(expected.length > 0, 'ffmpeg runtime 清单未声明文件');
    const actual = ffmpegFiles.map(name => name.slice('service/ffmpeg/'.length)).sort();
    const missing = expected.filter(name => !actual.includes(name));
    const extra = actual.filter(name => !expected.includes(name));
    check(missing.length === 0, `完整包 ffmpeg 缺少文件：${missing.join(', ')}`);
    check(extra.length === 0, `完整包 ffmpeg 含未声明文件：${extra.join(', ')}`);
    for (const name of expected) {
      const row = runtimeManifest.files[name] || {};
      const body = files.get(`service/ffmpeg/${name}`);
      check(body, `完整包 ffmpeg 缺少文件：${name}`);
      check(body.length === Number(row.bytes), `完整包 ffmpeg 大小不符：${name}`);
      check(hash(body) === String(row.sha256).toLowerCase(), `完整包 ffmpeg SHA-256 不符：${name}`);
    }
  } else {
    check(ffmpegFiles.length === 0, 'npm 候选包不应包含 service/ffmpeg/');
  }
  return {
    id: manifest.id,
    version: manifest.version,
    files: files.size,
    bytes: bytes.length,
    sha256: hash(bytes),
    ffmpeg: ffmpegFiles.length > 0 ? 'bundled' : 'runtime-on-demand',
  };
}

/** 校验 npm 候选包：tarball 的 package/ 根就是裸插件树（Atoll 第三方页契约）。 */
export async function verifyNpmCandidate({dist}) {
  const {readTarGz} = await import('./build-npm-candidate.mjs');
  const sums = fs.readFileSync(path.join(dist, 'SHA256SUMS.txt'), 'utf8').trim();
  const match = /^([a-f0-9]{64})  ([A-Za-z0-9._-]+\.tgz)$/.exec(sums);
  check(match, 'npm 候选包摘要列表格式无效');
  const tarballPath = path.resolve(dist, match[2]);
  check(path.dirname(tarballPath) === path.resolve(dist), 'npm 候选包文件名不能包含路径');
  const tarball = fs.readFileSync(tarballPath);
  check(hash(tarball) === match[1], 'npm 候选包摘要与文件不一致');
  check(tarball.length < 100 * 1024 * 1024, 'npm 候选包超过 100MB 上限');
  const files = readTarGz(tarball);
  const npm = JSON.parse(files.get('package.json').toString('utf8'));
  check(/^(?:@[a-z0-9][a-z0-9._-]*\/)?atoll-plugin-[a-z0-9][a-z0-9._-]*$/.test(npm.name), 'npm 包名不是 atoll-plugin-<名字> 或 @scope/atoll-plugin-<名字>');
  check(files.has('plugin.json'), 'npm 包不是裸插件树：缺少 plugin.json');
  check(files.has('README.md'), 'npm 包缺少第三方页要求的 README.md');
  check(!files.has('linkdown.atoll-plugin'), '第三方 npm 包不应包含嵌套 .atoll-plugin');
  check(![...files.keys()].some(name => name.startsWith('bin/')), '第三方 npm 包不应包含 bin/install.mjs');
  const manifest = JSON.parse(files.get('plugin.json').toString('utf8'));
  check(manifest.id === 'leijixu.linkdown' && manifest.version === npm.version, 'plugin.json 身份或版本与 package.json 不一致');
  check(manifest.schema === 1 && manifest.hostApi === 1, 'plugin.json 清单格式无效');
  check(manifest.storage?.directory === '.plugin.leijixu.linkdown', 'plugin.json 数据目录无效');
  check(/^\d+\.\d+\.\d+$/.test(npm.version), 'npm 包版本不是 x.y.z');
  check(files.size === Object.keys(manifest.files || {}).length + 1, 'npm 包文件数与 plugin.json.files 不一致');
  for (const [name, digest] of Object.entries(manifest.files || {})) {
    check(files.has(name), `plugin.json.files 声明的文件缺失：${name}`);
    check(hash(files.get(name)) === digest, `plugin.json.files 哈希不匹配：${name}`);
  }
  check(![...files.keys()].some(name => name.startsWith('service/ffmpeg/')), 'npm 候选包不应包含 service/ffmpeg/');
  const required = [
    'LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', 'bridge.js', 'plugin.json', 'package.json',
    'service/link-core.exe', 'service/pan-engine.exe', 'shared/dock.css',
    'plugins/linkdown/sdk.mjs', 'plugins/linkdown/backend.mjs', 'plugins/linkdown/page.html',
    'plugins/linkdown/page.js', 'plugins/linkdown/page.css', 'plugins/linkdown/settings.js',
    'plugins/linkdown/service.mjs', 'plugins/linkdown/ffmpeg-runtime.mjs', 'plugins/linkdown/ffmpeg-runtime.json',
    'licenses/linkdown-gpl.txt', 'licenses/ffmpeg-gpl.txt', 'licenses/atoll-sdk.txt', 'licenses/yt-dlp.txt',
  ];
  for (const name of required) check(files.has(name), `npm 包缺少必需文件：${name}`);
  const fileStem = npm.name.replace(/^@/, '').replace(/\//g, '-');
  check(match[2] === `${fileStem}-${manifest.version}.tgz`, 'npm 包文件名/版本与插件版本不一致');
  return {
    scope: 'local-artifacts-only',
    structure: 'atoll-plugin-tree-v1',
    npm: {name: npm.name, version: npm.version, bytes: tarball.length, sha256: hash(tarball)},
    plugins: [{id: manifest.id, version: manifest.version, files: files.size, bytes: tarball.length, sha256: hash(tarball), ffmpeg: 'runtime-on-demand'}],
  };
}

export function verifyRelease({dist}) {
  const catalog = JSON.parse(fs.readFileSync(path.join(dist, 'stable.json'), 'utf8'));
  check(catalog.schema === 1 && Array.isArray(catalog.plugins) && catalog.plugins.length === 1, '目录格式无效');
  const entry = catalog.plugins[0];
  const escapedVersion = String(entry.version || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  check(typeof entry.url === 'string'
    && new RegExp(`^https://github\\.com/leijixu/atoll-linkdown/releases/download/v${escapedVersion}/linkdown\\.atoll-plugin$`).test(entry.url),
  '目录下载地址不是本仓库 Release 直链');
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
    check(['--dist', '--npm-dist'].includes(process.argv[i]) && process.argv[i + 1], '参数：--dist <完整包目录> | --npm-dist <npm候选目录>');
    options[process.argv[i].slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = path.resolve(process.argv[i + 1]);
  }
  check(options.dist || options.npmDist, '必须指定 --dist 或 --npm-dist');
  if (options.npmDist) {
    const result = await verifyNpmCandidate({dist: options.npmDist});
    process.exitCode = 0;
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(JSON.stringify(verifyRelease(options), null, 2));
  }
}
