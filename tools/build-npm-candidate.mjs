import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync, gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginId = 'leijixu.linkdown';
const packageName = 'atoll-plugin-linkdown';
const storageDirectory = '.plugin.leijixu.linkdown';
const pluginSource = path.join(root, 'plugins', 'linkdown');
const sdkRoot = path.join(root, 'vendor', 'atoll-sdk');
const fixedTime = 1704067200;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function fail(message) {
  throw Error(message);
}

function copyFile(source, target) {
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) fail(`缺少文件：${source}`);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  fs.copyFileSync(source, target);
}

function copyDir(source, target, skip = () => false) {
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

function inventory(directory, relative = '') {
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
  return files;
}

function walkFiles(directory, relative = '') {
  const rows = [];
  for (const item of fs.readdirSync(path.join(directory, relative), {withFileTypes: true})) {
    const name = relative ? `${relative}/${item.name}` : item.name;
    if (item.isDirectory()) rows.push(...walkFiles(directory, name));
    else if (item.isFile()) rows.push([name, fs.readFileSync(path.join(directory, name))]);
    else fail('包内包含链接');
  }
  return rows;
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

function makeTarGz(files) {
  const parts = [];
  for (const [name, bytes] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const entry = `package/${name}`;
    parts.push(tarHeader(entry, bytes), bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts), {level: 9, mtime: 0});
}

function field(header, start, length) {
  return header.subarray(start, start + length).toString('ascii').replace(/\0.*$/, '').trim();
}

function readTarGz(bytes) {
  const plain = gunzipSync(bytes);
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
    const actual = copy.reduce((total, byte) => total + byte, 0);
    if (!Number.isSafeInteger(size) || size < 0 || actual !== stored) fail(`tar 头校验失败：${full}`);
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

function verify(bytes, expectedVersion) {
  const files = readTarGz(bytes);
  const manifestBytes = files.get('plugin.json');
  if (!manifestBytes) fail('npm 包缺少 plugin.json');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.id !== pluginId || manifest.version !== expectedVersion) fail('npm 包身份或版本无效');
  if (manifest.storage?.directory !== storageDirectory) fail('npm 包数据目录无效');
  if (files.size !== Object.keys(manifest.files || {}).length + 1) fail('npm 包含未声明文件或缺少文件');
  for (const [name, digest] of Object.entries(manifest.files || {})) {
    const body = files.get(name);
    if (!body) fail(`npm 包缺少声明资源：${name}`);
    if (hash(body) !== digest) fail(`npm 包资源摘要错误：${name}`);
  }
  if (!files.has('README.md') || !files.has('package.json')) fail('npm 包缺少 README.md 或 package.json');
  if (!files.has('service/link-core.exe') || !files.has('service/pan-engine.exe')) fail('npm 包缺少 sidecar');
  if ([...files.keys()].some(name => name.startsWith('service/ffmpeg/'))) fail('npm 候选包不应包含 ffmpeg');
  const npm = JSON.parse(files.get('package.json').toString('utf8'));
  if (npm.name !== packageName || npm.version !== expectedVersion) fail('package.json 身份或版本无效');
  return {files: files.size, names: [...files.keys()].sort()};
}

function build(options) {
  const version = options.version || '0.2.0';
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail('版本格式必须是 x.y.z');
  if (!options.out || !path.isAbsolute(options.out) || fs.existsSync(options.out)) {
    fail('请使用新的绝对输出目录：--out <目录>');
  }
  if (!options.linkdown || !path.isAbsolute(options.linkdown)) {
    fail('请指定 sidecar 目录：--linkdown <service目录>');
  }
  const service = path.resolve(options.linkdown);
  for (const name of ['link-core.exe', 'pan-engine.exe']) {
    if (!fs.existsSync(path.join(service, name))) fail(`sidecar 缺少 ${name}`);
  }

  const out = path.resolve(options.out);
  const stageRoot = path.join(out, 'package');
  const dist = path.join(out, 'dist');
  fs.mkdirSync(stageRoot, {recursive: true});
  fs.mkdirSync(dist, {recursive: true});

  copyDir(pluginSource, path.join(stageRoot, 'plugins', 'linkdown'), item =>
    item.name === 'tools' || item.name.includes('.test.')
  );
  copyFile(path.join(root, 'shared', 'dock.css'), path.join(stageRoot, 'shared', 'dock.css'));
  copyFile(path.join(sdkRoot, 'node', 'plugin.mjs'), path.join(stageRoot, 'plugins', 'linkdown', 'sdk.mjs'));
  copyFile(path.join(sdkRoot, 'browser', 'bridge.js'), path.join(stageRoot, 'bridge.js'));
  copyDir(path.join(root, 'licenses'), path.join(stageRoot, 'licenses'));
  copyFile(path.join(root, 'LICENSE'), path.join(stageRoot, 'LICENSE'));
  copyFile(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(stageRoot, 'THIRD_PARTY_NOTICES.md'));
  copyFile(path.join(service, 'link-core.exe'), path.join(stageRoot, 'service', 'link-core.exe'));
  copyFile(path.join(service, 'pan-engine.exe'), path.join(stageRoot, 'service', 'pan-engine.exe'));

  const npm = {
    name: packageName,
    version,
    description: 'Atoll 第三方链接下载插件；npm 候选包不含 ffmpeg runtime',
    license: 'GPL-3.0-only',
    os: ['win32'],
    cpu: ['x64'],
    engines: {node: '>=24.0.0'},
    keywords: ['atoll', 'atoll-plugin', 'download', 'video', 'mega'],
    repository: {type: 'git', url: 'git+https://github.com/leijixu/atoll-linkdown.git'},
    homepage: 'https://github.com/leijixu/atoll-linkdown',
    bugs: {url: 'https://github.com/leijixu/atoll-linkdown/issues'},
    files: [
      'plugin.json',
      'README.md',
      'LICENSE',
      'THIRD_PARTY_NOTICES.md',
      'bridge.js',
      'licenses/',
      'plugins/',
      'service/',
      'shared/',
    ],
  };
  fs.writeFileSync(path.join(stageRoot, 'package.json'), JSON.stringify(npm, null, 2) + '\n');
  fs.writeFileSync(path.join(stageRoot, 'README.md'), [
    '# 链接下载',
    '',
    `Atoll 第三方插件 npm 候选包 ${version}；Atoll 3.0.0+；宿主 API 1；Windows x64。`,
    '',
    `在 Atoll 的「插件 → 第三方插件」中搜索 \`${packageName}\` 安装。`,
    '',
    '本候选包不包含 ffmpeg，只用于验证 npm 搜索与安装链路；它不是完整发布包，',
    '也不承诺需要音视频合并、剪辑或转码的视频下载可用。',
    '',
    `数据目录为 \`${storageDirectory}\`；不随包分发账号、Cookie 或密钥。`,
    '',
    '适配层为 MIT；随包 sidecar 为 GPL-3.0，许可证与来源见 `THIRD_PARTY_NOTICES.md`。',
    '',
  ].join('\n'));

  const manifest = {
    schema: 1,
    id: pluginId,
    name: '链接下载',
    version,
    hostApi: 1,
    platforms: ['windows-x86_64'],
    storage: {directory: storageDirectory, dataSchema: 1},
    behaviors: {autostart: false},
    backend: {runtime: 'node', entry: 'plugins/linkdown/backend.mjs'},
    capabilities: ['storage', 'network', 'services', 'dialogs'],
    pages: [{id: 'main', title: '链接下载', entry: 'plugins/linkdown/page.html'}],
    files: {},
  };
  manifest.files = inventory(stageRoot);
  fs.writeFileSync(path.join(stageRoot, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');

  const file = `${packageName}-${version}.tgz`;
  const bytes = makeTarGz(new Map(walkFiles(stageRoot)));
  const checked = verify(bytes, version);
  fs.writeFileSync(path.join(dist, file), bytes);
  fs.writeFileSync(path.join(dist, 'SHA256SUMS.txt'), `${hash(bytes)}  ${file}\n`);
  const result = {
    package: packageName,
    version,
    dist,
    file,
    bytes: bytes.length,
    sha256: hash(bytes),
    files: checked.files,
    includesFfmpeg: false,
  };
  fs.writeFileSync(path.join(out, 'candidate.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = {};
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = process.argv[i];
    if (!['--out', '--version', '--linkdown'].includes(key) || !process.argv[i + 1]) {
      fail('参数：--out <目录> --linkdown <sidecar目录> [--version x.y.z]');
    }
    options[key.slice(2)] = ['--version'].includes(key) ? process.argv[i + 1] : path.resolve(process.argv[i + 1]);
  }
  console.log(JSON.stringify(build(options), null, 2));
}
