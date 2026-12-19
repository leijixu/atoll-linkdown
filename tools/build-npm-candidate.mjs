// 生成 npm 候选包（本地打包，不执行 npm publish）。
//
// 结构对照 npm 官方样例 @fish-under-sea/atoll-plugin-feishu@3.0.1：
//   package.json      name/version/bin/files 声明，type=module，engines node>=24
//   linkdown.atoll-plugin   整棵插件树打成一个 ZIP（根目录直接是 plugin.json 与资源）
//   bin/install.mjs   只把校验过的 .atoll-plugin 复制到 --out，不运行任何安装脚本
//   README / LICENSE / THIRD_PARTY_NOTICES / licenses/
//
// 与样例的差别：不携带 ffmpeg（ffmpeg 由 runtime 首次需要时按固定 SHA-256 下载）。
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {deflateRawSync, gunzipSync, gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {crc32} from './crc32.mjs';
import {
  PLUGIN_ID as pluginId,
  PLUGIN_SOURCE,
  STORAGE_DIRECTORY as storageDirectory,
  assertArchivePath,
  assertOutput,
  assertNoArchivePathCollisions,
  assertUniqueArchivePath,
  assertVersion,
  copyDir,
  copyFile,
  decodeArchiveText,
  fail,
  hash,
  inventory,
  readStrictZip,
  root,
  stagePlugin,
  walkFiles,
} from './plugin-package.mjs';

const DEFAULT_PACKAGE_NAME = 'atoll-plugin-linkdown';
const archiveName = 'linkdown.atoll-plugin';
const fixedTime = 1704067200;
const NPM_BYTE_LIMIT = 100 * 1024 * 1024;

function packageShape(name) {
  if (typeof name !== 'string' || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?atoll-plugin-[a-z0-9][a-z0-9._-]*$/.test(name)) {
    fail('package name 必须是 atoll-plugin-<名字> 或 @scope/atoll-plugin-<名字>');
  }
  return {
    name,
    binName: name.split('/').pop(),
    fileStem: name.replace(/^@/, '').replace(/\//g, '-'),
  };
}

// ---------------------------------------------------------------- ZIP
export function makeZip(rows) {
  const parts = [];
  const central = [];
  const sorted = [...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  let offset = 0;
  for (const [name, bytes] of sorted) {
    const encodedName = Buffer.from(name);
    const body = bytes.length >= 160 ? deflateRawSync(bytes, {level: 9}) : bytes;
    const method = body.length < bytes.length ? 8 : 0;
    const checksum = crc32(bytes);
    const local = Buffer.alloc(30);
    const header = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(encodedName.length, 26);
    header.writeUInt32LE(0x02014b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x800, 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt16LE(0x0021, 14);
    header.writeUInt32LE(checksum, 16);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(bytes.length, 24);
    header.writeUInt16LE(encodedName.length, 28);
    header.writeUInt32LE(offset, 42);
    parts.push(local, encodedName, body);
    central.push(header, encodedName);
    offset += local.length + encodedName.length + body.length;
  }
  const directory = Buffer.concat(central);
  const tail = Buffer.alloc(22);
  tail.writeUInt32LE(0x06054b50);
  tail.writeUInt16LE(sorted.length, 8);
  tail.writeUInt16LE(sorted.length, 10);
  tail.writeUInt32LE(directory.length, 12);
  tail.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, tail]);
}

export function readZip(bytes) {
  return readStrictZip(bytes, '插件 ZIP');
}

// ---------------------------------------------------------------- npm tarball
function octal(value, length) {
  const text = value.toString(8);
  if (text.length > length - 1) fail('npm tar 字段溢出');
  return `${text.padStart(length - 1, '0')}\0`;
}

function splitTarPath(name) {
  const bytes = Buffer.from(name);
  if (bytes.length <= 100) return {name, prefix: ''};
  // ustar 的 prefix 最多 155 字节，按 '/' 切分取最长可放的尾部
  for (let i = name.length - 1; i > 0; i -= 1) {
    if (name[i] !== '/') continue;
    const prefix = name.slice(0, i);
    const rest = name.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100) return {name: rest, prefix};
  }
  fail(`npm 包路径过长：${name}`);
}

function tarHeader(name, bytes) {
  const {name: short, prefix} = splitTarPath(name);
  const header = Buffer.alloc(512);
  header.write(short, 0, 100, 'utf8');
  header.write(octal(0o644, 8), 100, 8, 'ascii');
  header.write(octal(0, 8), 108, 8, 'ascii');
  header.write(octal(0, 8), 116, 8, 'ascii');
  header.write(octal(bytes.length, 12), 124, 12, 'ascii');
  header.write(octal(fixedTime, 12), 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.write(prefix, 345, 155, 'utf8');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

export function makeTarGz(rows) {
  const parts = [];
  for (const [name, bytes] of [...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    parts.push(tarHeader(`package/${name}`, bytes), bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts), {level: 9, mtime: 0});
}

function tarString(header, start, length, label) {
  const raw = header.subarray(start, start + length);
  const end = raw.indexOf(0);
  if (end === -1) return decodeArchiveText(raw, `tar ${label} `);
  for (let index = end + 1; index < raw.length; index += 1) {
    if (raw[index] !== 0) fail(`tar 字符串字段含尾随非零字节：${label}`);
  }
  return decodeArchiveText(raw.subarray(0, end), `tar ${label} `);
}

function tarOctal(header, start, length, label) {
  const raw = header.subarray(start, start + length);
  let phase = 0;
  let digits = 0;
  let value = 0;
  for (const byte of raw) {
    if (phase === 2) {
      if (byte !== 0x00 && byte !== 0x20) fail(`tar 八进制字段填充后含非法字节：${label}`);
      continue;
    }
    if (phase === 0 && byte === 0x20) continue;
    if (byte >= 0x30 && byte <= 0x37) {
      phase = 1;
      value = value * 8 + (byte - 0x30);
      digits += 1;
      if (!Number.isSafeInteger(value)) fail(`tar 字段溢出：${label}`);
      continue;
    }
    if (byte === 0x00 || byte === 0x20) {
      phase = 2;
      continue;
    }
    fail(`tar 字段不是合法八进制：${label}`);
  }
  if (!digits) fail(`tar 字段为空：${label}`);
  return value;
}

export function readTarGz(bytes) {
  const plain = gunzipSync(bytes, {maxOutputLength: 256 * 1024 * 1024});
  if (plain.length % 512 !== 0) fail('npm tar 长度不是 512 对齐');
  const files = new Map();
  const seen = new Set();
  let offset = 0;
  let total = 0;
  let ended = false;
  while (offset + 512 <= plain.length) {
    const header = plain.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) {
      ended = true;
      break;
    }
    if (header.subarray(257, 263).toString('ascii') !== 'ustar\0') fail('tar 头缺少 ustar 标识');
    const name = tarString(header, 0, 100, 'name');
    const prefix = tarString(header, 345, 155, 'prefix');
    const full = prefix ? `${prefix}/${name}` : name;
    tarOctal(header, 100, 8, 'mode');
    tarOctal(header, 108, 8, 'uid');
    tarOctal(header, 116, 8, 'gid');
    const size = tarOctal(header, 124, 12, 'size');
    tarOctal(header, 136, 12, 'mtime');
    const stored = tarOctal(header, 148, 8, 'checksum');
    const kind = header[156];
    const copy = Buffer.from(header);
    copy.fill(0x20, 148, 156);
    if (!Number.isSafeInteger(size) || size < 0 || copy.reduce((t, b) => t + b, 0) !== stored) fail(`tar 头校验失败：${full}`);
    const body = offset + 512;
    if (size > 128 * 1024 * 1024 || body + size > plain.length) fail(`tar 内容截断或过大：${full}`);
    if (kind !== 0x30 && kind !== 0x00) fail(`tar 含非普通文件：${full}`);
    if (!full.startsWith('package/')) fail(`npm 包路径不在 package/ 下：${full}`);
    const relative = full.slice('package/'.length);
    assertArchivePath(relative, 'npm 包');
    assertUniqueArchivePath(seen, relative, 'npm 包');
    files.set(relative, plain.subarray(body, body + size));
    total += size;
    if (total > 256 * 1024 * 1024) fail('npm 包展开大小超过限额');
    offset = body + Math.ceil(size / 512) * 512;
  }
  if (!files.size) fail('npm 包为空');
  if (!ended) fail('npm 包缺少结束块');
  if (plain.length - offset < 1024) fail('npm 包结束块不足 1024 字节');
  for (let index = offset; index < plain.length; index += 1) {
    if (plain[index] !== 0) fail('npm 包结束块后含非零数据');
  }
  assertNoArchivePathCollisions(files, 'npm 包');
  return files;
}

// ---------------------------------------------------------------- 规范校验
function assertPluginArchive(pluginBytes, version) {
  const files = readZip(pluginBytes);
  if (!files.has('plugin.json')) fail('插件 ZIP 缺少 plugin.json');
  const manifest = JSON.parse(files.get('plugin.json').toString('utf8'));
  if (manifest.schema !== 1 || manifest.hostApi !== 1) fail('插件模块清单格式无效');
  if (manifest.id !== pluginId || manifest.version !== version) fail('插件模块身份或版本无效');
  if (manifest.storage?.directory !== storageDirectory) fail('插件模块数据目录无效');
  for (const [name, digest] of Object.entries(manifest.files || {})) {
    if (!files.has(name)) fail(`插件模块缺少声明资源：${name}`);
    if (hash(files.get(name)) !== digest) fail(`插件模块资源摘要错误：${name}`);
  }
  if (files.size !== Object.keys(manifest.files || {}).length + 1) fail('插件模块含未声明文件或缺少文件');
  if ([...files.keys()].some(name => name.startsWith('service/ffmpeg/'))) fail('npm 候选包不应包含 ffmpeg');
  return {manifest, files};
}

// Atoll 3.0.1 第三方页的 obtain() 会解 npm tarball 的 package/，直接要求 
// package/plugin.json + package/README.md，且 tarball 里除 plugin.json 外的每个文件
// 都必须列入 plugin.json.files。这里按同一契约自检，避免发布后才发现结构不符。
function assertNpmTree(tarballBytes, {version, packageName}) {
  const files = readTarGz(tarballBytes);
  if (!files.has('package.json')) fail('npm 包缺少 package.json');
  if (!files.has('plugin.json')) fail('npm 包缺少 plugin.json（第三方页要求裸插件树）');
  if (!files.has('README.md')) fail('npm 包缺少 README.md（第三方页要求）');
  if (files.has(archiveName)) fail(`第三方 npm 包不应包含嵌套 ${archiveName}`);
  if ([...files.keys()].some(name => name.startsWith('bin/'))) fail('第三方 npm 包不应包含 bin/install.mjs');
  const npm = JSON.parse(files.get('package.json').toString('utf8'));
  if (npm.name !== packageName) fail('package.json 包名与请求不一致');
  if (npm.version !== version) fail('package.json 版本与请求不一致');
  if (npm.type !== 'module') fail('package.json 必须声明 type=module');
  if (npm.publishConfig?.access !== 'public') fail('package.json 缺少 publishConfig.access=public');
  if (npm.engines?.node !== '>=24.0.0') fail('package.json engines.node 应为 >=24.0.0');
  const manifest = JSON.parse(files.get('plugin.json').toString('utf8'));
  if (manifest.schema !== 1 || manifest.hostApi !== 1) fail('plugin.json 清单格式无效');
  if (manifest.id !== pluginId || manifest.version !== version) fail('plugin.json 身份或版本无效');
  if (manifest.storage?.directory !== storageDirectory) fail('plugin.json 数据目录无效');
  const declared = manifest.files || {};
  if (files.size !== Object.keys(declared).length + 1) fail('npm 包文件数与 plugin.json.files 不一致');
  for (const [name, digest] of Object.entries(declared)) {
    if (!files.has(name)) fail(`plugin.json.files 声明的文件缺失：${name}`);
    if (hash(files.get(name)) !== digest) fail(`plugin.json.files 哈希不匹配：${name}`);
  }
  if ([...files.keys()].some(name => name.startsWith('service/ffmpeg/'))) fail('npm 候选包不应包含 ffmpeg');
  if ([...files.keys()].some(name => name === 'package-lock.json' || name.startsWith('node_modules/'))) {
    fail('npm 包不应包含 node_modules 或 lockfile');
  }
  return {files: files.size, names: [...files.keys()].sort(), npm, manifest};
}

function installerSource({sha256, pluginVersion}) {
  return `#!/usr/bin/env node
// 由 tools/build-npm-candidate.mjs 生成；只做 SHA-256 校验与复制，不运行插件、不访问网络。
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const expected = '${sha256}';
const pluginVersion = '${pluginVersion}';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, '${archiveName}');
const args = process.argv.slice(2);
const index = args.indexOf('--out');
const output = path.resolve(index >= 0 && args[index + 1] ? args[index + 1] : process.cwd());
const bytes = await fs.readFile(source);
const digest = createHash('sha256').update(bytes).digest('hex');
if (digest !== expected) throw Error('插件包 SHA-256 校验失败');
await fs.mkdir(output, {recursive: true});
const target = path.join(output, '${archiveName}');
await fs.writeFile(target, bytes, {flag: 'wx'});
console.log(\`已安装：\${target}\\nSHA-256：\${digest}\\n版本：\${pluginVersion}\\n在 Atoll 的「插件」页选择该文件导入。\`);
`;
}

function readmeSource(version, packageName) {
  return `# ${packageName}

Atoll 第三方「链接下载」插件 npm 包，版本 ${version}。适用于 Atoll 3.0.0+、Windows x64 和宿主 API 1。

此包只包含一个插件文件 \`${archiveName}\`，不会安装其他插件，不运行安装后脚本，也不修改系统设置。
不含 ffmpeg：第一次下载需要音视频合并的清晰度时，插件会按写死的 SHA-256 把 ffmpeg runtime 下载到插件数据目录
(约 76 MB)；下载失败会自动回退，解析与 Mega 网盘下载不受影响。

## 使用

在 Atoll 的「插件 → 第三方插件」中搜索 \`${packageName}\` 并安装。

也可以用命令行取出文件再导入：

    npm install ${packageName}@${version}
    npx ${packageName} --out C:/work/plugins

命令只把已校验的 \`${archiveName}\` 复制到指定目录；目标已存在时停止，避免覆盖已有版本。
然后在 Atoll 的「插件」页选择该文件导入。

数据目录为 \`${storageDirectory}\`；不随包分发账号、Cookie 或密钥。
仓库：https://github.com/leijixu/atoll-linkdown
`;
}

function npmignoreSource() {
  // 本包由 build-npm-candidate.mjs 直接构造 tarball，不走 npm pack；.npmignore 只是
  // 后来有人手动 `npm publish ./package` 时的兜底白名单，避免把开发残留带上去。
  return `*
!package.json
!bin/
!bin/install.mjs
!${archiveName}
!README.md
!LICENSE
!THIRD_PARTY_NOTICES.md
!licenses/
!licenses/**
`;
}

export function buildNpmCandidate(options) {
  const version = options.version || '';
  assertVersion(version);
  assertOutput(options);
  const {name: packageName, fileStem} = packageShape(options.packageName || DEFAULT_PACKAGE_NAME);
  const service = path.resolve(options.linkdown);
  const out = path.resolve(options.out);
  const stageRoot = path.join(out, 'package');
  const dist = path.join(out, 'dist');
  fs.mkdirSync(stageRoot, {recursive: true});
  fs.mkdirSync(dist, {recursive: true});

  // Atoll 第三方页要求 npm tarball 的 package/ 根就是插件树：
  // plugin.json + README.md + 所有资源，且除 plugin.json 外每个文件都列入 manifest.files。
  const manifest = stagePlugin({stageRoot, version, service});
  copyFile(path.join(PLUGIN_SOURCE, 'README.md'), path.join(stageRoot, 'README.md'));
  const npmJson = {
    name: packageName,
    version,
    description: 'Atoll 第三方链接下载插件（按需单包；ffmpeg 首次需要时按 SHA-256 下载）',
    type: 'module',
    files: ['plugin.json', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'bridge.js', 'licenses', 'plugins', 'service', 'shared'],
    os: ['win32'],
    cpu: ['x64'],
    engines: {node: '>=24.0.0'},
    keywords: ['atoll', 'atoll-plugin', 'download', 'video', 'mega', 'ffmpeg'],
    license: 'GPL-3.0-only',
    repository: {type: 'git', url: 'git+https://github.com/leijixu/atoll-linkdown.git'},
    homepage: 'https://github.com/leijixu/atoll-linkdown',
    bugs: {url: 'https://github.com/leijixu/atoll-linkdown/issues'},
    publishConfig: {access: 'public'},
  };
  fs.writeFileSync(path.join(stageRoot, 'package.json'), JSON.stringify(npmJson, null, 2) + '\n');
  manifest.files = inventory(stageRoot);
  fs.writeFileSync(path.join(stageRoot, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');

  // 打包并自校验
  const rows = [...walkFiles(stageRoot)];
  const tarball = makeTarGz(rows);
  const checked = assertNpmTree(tarball, {version, packageName});
  if (tarball.length >= NPM_BYTE_LIMIT) fail(`npm 包 ${tarball.length} B 超过 ${NPM_BYTE_LIMIT} B 上限`);

  const file = `${fileStem}-${version}.tgz`;
  fs.writeFileSync(path.join(dist, file), tarball);
  fs.writeFileSync(path.join(dist, 'SHA256SUMS.txt'), `${hash(tarball)}  ${file}\n`);
  const result = {
    package: packageName,
    version,
    dist,
    file,
    bytes: tarball.length,
    sha256: hash(tarball),
    npmFiles: checked.files,
    includesFfmpeg: false,
    structure: 'atoll-plugin-tree-v1',
    manifestFiles: Object.keys(manifest.files).length,
  };
  fs.writeFileSync(path.join(out, 'candidate.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = {};
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = process.argv[i];
    const value = process.argv[i + 1];
    if (!['--out', '--version', '--linkdown', '--package-name'].includes(key) || !value) {
    fail('参数：--out <目录> --linkdown <sidecar目录> --version x.y.z [--package-name <名>]');
    }
    if (key === '--version') options.version = value;
    else if (key === '--package-name') options.packageName = value;
    else if (key === '--out') options.out = path.resolve(value);
    else options.linkdown = path.resolve(value);
  }
  console.log(JSON.stringify(buildNpmCandidate(options), null, 2));
}
