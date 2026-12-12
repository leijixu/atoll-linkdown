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
import {deflateRawSync, gunzipSync, gzipSync, inflateRawSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {crc32} from './crc32.mjs';
import {
  PLUGIN_ID as pluginId,
  STORAGE_DIRECTORY as storageDirectory,
  assertOutput,
  assertVersion,
  copyDir,
  copyFile,
  fail,
  hash,
  inventory,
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
  let offset = 0;
  for (const [name, bytes] of [...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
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
  tail.writeUInt16LE(rows.length, 8);
  tail.writeUInt16LE(rows.length, 10);
  tail.writeUInt32LE(directory.length, 12);
  tail.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, tail]);
}

export function readZip(bytes) {
  const files = new Map();
  let offset = 0;
  while (offset + 4 <= bytes.length && bytes.readUInt32LE(offset) === 0x04034b50) {
    if (offset + 30 > bytes.length) fail('插件 ZIP 文件头截断');
    const flags = bytes.readUInt16LE(offset + 6);
    const method = bytes.readUInt16LE(offset + 8);
    const checksum = bytes.readUInt32LE(offset + 14);
    const packed = bytes.readUInt32LE(offset + 18);
    const size = bytes.readUInt32LE(offset + 22);
    const length = bytes.readUInt16LE(offset + 26);
    const extra = bytes.readUInt16LE(offset + 28);
    if (flags & 0x09 || ![0, 8].includes(method)) fail('插件 ZIP 含加密、流描述或不支持的压缩方式');
    const body = offset + 30 + length + extra;
    if (body + packed > bytes.length || size > 128 * 1024 * 1024) fail('插件 ZIP 资源长度无效');
    const name = bytes.subarray(offset + 30, offset + 30 + length).toString('utf8');
    if (!name || name.includes('\\') || name.split('/').some(part => !part || part === '.' || part === '..')) {
      fail(`插件 ZIP 资源路径无效：${name}`);
    }
    if (files.has(name)) fail(`插件 ZIP 重复资源：${name}`);
    const content = method === 0
      ? Buffer.from(bytes.subarray(body, body + packed))
      : inflateRawSync(bytes.subarray(body, body + packed), {maxOutputLength: 128 * 1024 * 1024});
    if (content.length !== size || crc32(content) !== checksum) fail(`插件 ZIP CRC 或长度错误：${name}`);
    files.set(name, content);
    offset = body + packed;
  }
  if (!files.size || offset + 4 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) fail('插件 ZIP 中央目录缺失');
  if (bytes.readUInt32LE(bytes.length - 22) !== 0x06054b50) fail('插件 ZIP 结尾缺失');
  if (bytes.readUInt16LE(bytes.length - 12) !== files.size) fail('插件 ZIP 资源数量不一致');
  return files;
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

function field(header, start, length) {
  return header.subarray(start, start + length).toString('utf8').replace(/\0.*$/, '');
}

export function readTarGz(bytes) {
  const plain = gunzipSync(bytes, {maxOutputLength: 256 * 1024 * 1024});
  const files = new Map();
  let offset = 0;
  while (offset + 512 <= plain.length) {
    const header = plain.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const name = field(header, 0, 100);
    const prefix = field(header, 345, 155);
    const full = prefix ? `${prefix}/${name}` : name;
    const size = Number.parseInt(field(header, 124, 12), 8);
    const kind = String.fromCharCode(header[156] || 0x30);
    const stored = Number.parseInt(field(header, 148, 8), 8);
    const copy = Buffer.from(header);
    copy.fill(0x20, 148, 156);
    if (!Number.isSafeInteger(size) || size < 0 || copy.reduce((t, b) => t + b, 0) !== stored) fail(`tar 头校验失败：${full}`);
    const body = offset + 512;
    if (body + size > plain.length) fail(`tar 内容截断：${full}`);
    if (kind !== '0' && kind !== '\0') fail(`tar 含非普通文件：${full}`);
    if (!full.startsWith('package/')) fail(`npm 包路径不在 package/ 下：${full}`);
    const relative = full.slice('package/'.length);
    if (!relative || relative.split('/').some(part => !part || part === '.' || part === '..' || part.includes('\\'))) {
      fail(`npm 包路径无效：${full}`);
    }
    if (files.has(relative)) fail(`npm 包重复文件：${relative}`);
    files.set(relative, plain.subarray(body, body + size));
    offset = body + Math.ceil(size / 512) * 512;
  }
  if (!files.size) fail('npm 包为空');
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

function assertNpmPackage(tarballBytes, {version, pluginSha, pluginBytes, packageName, binName}) {
  const files = readTarGz(tarballBytes);
  const npm = JSON.parse(files.get('package.json').toString('utf8'));
  if (npm.name !== packageName) fail('package.json 包名与请求不一致');
  if (npm.version !== version) fail('package.json 版本与请求不一致');
  if (npm.type !== 'module') fail('package.json 必须声明 type=module（bin/install.mjs 为 ESM）');
  if (npm.bin?.[binName] !== 'bin/install.mjs') fail(`package.json 必须以 ${binName} 暴露 bin/install.mjs`);
  if (npm.publishConfig?.access !== 'public') fail('package.json 缺少 publishConfig.access=public');
  if (npm.engines?.node !== '>=24.0.0') fail('package.json engines.node 应为 >=24.0.0');
  if (!files.has(archiveName)) fail(`npm 包根目录缺少 ${archiveName}`);
  if (hash(files.get(archiveName)) !== pluginSha) fail('npm 包内插件摘要与插件 ZIP 不一致');
  if (files.get(archiveName).length !== pluginBytes.length) fail('npm 包内插件 ZIP 长度不一致');
  // npm 总会带上这些文件，不能出现在 files 白名单里（npm 会报错），所以校验时特判放行。
  const always = new Set(['package.json', 'README.md', 'LICENSE', '.npmignore']);
  const declared = new Set(npm.files || []);
  for (const name of files.keys()) {
    if (always.has(name)) continue;
    const top = name.split('/')[0];
    const parts = name.split('/');
    // npm 的 files 条目可以是文件、目录名（样例写 "licenses"）或 "dir/" 前缀。
    const covered = declared.has(name)
      || (parts.length > 1 && (declared.has(top) || declared.has(`${top}/`)));
    if (!covered) fail(`package.json files 未声明：${name}`);
  }
  for (const entry of declared) {
    if (always.has(entry)) continue; // 样例同样把 README/LICENSE 列进 files，允许但不必校验
    if (entry.endsWith('/')) {
      if (![...files.keys()].some(name => name.startsWith(entry))) fail(`files 声明的目录不存在：${entry}`);
    } else if (!files.has(entry) && ![...files.keys()].some(name => name.startsWith(`${entry}/`))) {
      fail(`files 声明的文件或目录不存在：${entry}`);
    }
  }
  const ignore = files.get('.npmignore');
  if (!ignore) fail('npm 包缺少 .npmignore');
  // 样例用 sha256 恒定值校验再复制；这里同样把 SHA 写死进 bin/install.mjs。
  const installer = files.get('bin/install.mjs').toString('utf8');
  if (!installer.includes(pluginSha)) fail('bin/install.mjs 未写死插件 ZIP 的 SHA-256');
  if (!/flag:\s*'wx'/.test(installer)) fail('bin/install.mjs 必须用 wx 打开目标文件，避免覆盖已有版本');
  if ([...files.keys()].some(name => name === 'package-lock.json' || name.startsWith('node_modules/'))) {
    fail('npm 包不应包含 node_modules 或 lockfile');
  }
  return {files: files.size, names: [...files.keys()].sort(), npm};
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
  const version = options.version || '0.2.0';
  assertVersion(version);
  assertOutput(options);
  const {name: packageName, binName, fileStem} = packageShape(options.packageName || DEFAULT_PACKAGE_NAME);
  const service = path.resolve(options.linkdown);
  const out = path.resolve(options.out);
  const stageRoot = path.join(out, 'package');
  const dist = path.join(out, 'dist');
  const work = path.join(out, 'work');
  fs.mkdirSync(stageRoot, {recursive: true});
  fs.mkdirSync(dist, {recursive: true});
  fs.mkdirSync(work, {recursive: true});

  // 1) 装配插件树 → 2) 打成 linkdown.atoll-plugin（ZIP，根目录即 plugin.json）
  const pluginRoot = path.join(work, 'plugin');
  fs.mkdirSync(pluginRoot, {recursive: true});
  const manifest = stagePlugin({stageRoot: pluginRoot, version, service});
  const pluginBytes = makeZip(walkFiles(pluginRoot));
  const pluginSha = hash(pluginBytes);
  const checkedPlugin = assertPluginArchive(pluginBytes, version);

  // 3) 组装 npm 包根目录
  fs.writeFileSync(path.join(stageRoot, archiveName), pluginBytes);
  copyFile(path.join(root, 'LICENSE'), path.join(stageRoot, 'LICENSE'));
  copyFile(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(stageRoot, 'THIRD_PARTY_NOTICES.md'));
  copyDir(path.join(root, 'licenses'), path.join(stageRoot, 'licenses'));
  fs.mkdirSync(path.join(stageRoot, 'bin'), {recursive: true});
  fs.writeFileSync(path.join(stageRoot, 'bin', 'install.mjs'), installerSource({sha256: pluginSha, pluginVersion: version}), {mode: 0o755});
  fs.writeFileSync(path.join(stageRoot, 'README.md'), readmeSource(version, packageName));
  fs.writeFileSync(path.join(stageRoot, '.npmignore'), npmignoreSource());
  const npmJson = {
    name: packageName,
    version,
    description: 'Atoll 第三方链接下载插件（按需单包；ffmpeg 首次需要时按 SHA-256 下载）',
    type: 'module',
    bin: {[binName]: 'bin/install.mjs'},
    files: [archiveName, 'bin/install.mjs', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'licenses'],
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

  // 4) 打包并自校验
  const rows = [...walkFiles(stageRoot)].filter(([name]) => {
    const top = name.split('/')[0];
    return [archiveName, 'package.json', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', '.npmignore', 'bin/install.mjs'].includes(name)
      || top === 'licenses' || top === 'bin';
  });
  const tarball = makeTarGz(rows);
  const checked = assertNpmPackage(tarball, {version, pluginSha, pluginBytes: pluginBytes, packageName, binName});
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
    pluginArchive: {file: archiveName, bytes: pluginBytes.length, sha256: pluginSha, files: checkedPlugin.files.size},
    npmFiles: checked.files,
    includesFfmpeg: false,
    structure: 'atoll-plugin-single-file-v1',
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
      fail('参数：--out <目录> --linkdown <sidecar目录> [--version x.y.z] [--package-name <名>]');
    }
    if (key === '--version') options.version = value;
    else if (key === '--package-name') options.packageName = value;
    else if (key === '--out') options.out = path.resolve(value);
    else options.linkdown = path.resolve(value);
  }
  console.log(JSON.stringify(buildNpmCandidate(options), null, 2));
}
