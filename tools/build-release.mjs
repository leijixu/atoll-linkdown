import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {deflateRawSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {crc32} from './crc32.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginId = 'leijixu.linkdown';
const pluginName = '链接下载';
const pluginVersionDefault = '0.1.0';
const storageDirectory = '.plugin.leijixu.linkdown';
const pluginSource = path.join(root, 'plugins', 'linkdown');
const sdkRoot = path.join(root, 'vendor', 'atoll-sdk');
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

function archive(directory) {
  const rows = [];
  function walk(relative = '') {
    for (const item of fs.readdirSync(path.join(directory, relative), {withFileTypes: true}).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const name = relative ? `${relative}/${item.name}` : item.name;
      if (item.isDirectory()) walk(name);
      else if (item.isFile()) rows.push([name, fs.readFileSync(path.join(directory, name))]);
      else fail('包内包含链接');
    }
  }
  walk();

  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, bytes] of rows) {
    const encodedName = Buffer.from(name);
    const body = deflateRawSync(bytes, {level: 9});
    const checksum = crc32(bytes);
    const local = Buffer.alloc(30);
    const header = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(encodedName.length, 26);
    header.writeUInt32LE(0x02014b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x800, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt16LE(33, 14);
    header.writeUInt32LE(checksum, 16);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(bytes.length, 24);
    header.writeUInt16LE(encodedName.length, 28);
    header.writeUInt32LE(offset, 42);
    parts.push(local, encodedName, body);
    central.push(header, encodedName);
    offset += local.length + encodedName.length + body.length;
  }
  const tail = Buffer.alloc(22);
  const directoryBytes = Buffer.concat(central);
  tail.writeUInt32LE(0x06054b50);
  tail.writeUInt16LE(rows.length, 8);
  tail.writeUInt16LE(rows.length, 10);
  tail.writeUInt32LE(directoryBytes.length, 12);
  tail.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directoryBytes, tail]);
}

function build(options) {
  const version = options.version || pluginVersionDefault;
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
  for (const name of ['ffmpeg.exe', 'ffprobe.exe']) {
    if (!fs.existsSync(path.join(service, 'ffmpeg', name))) fail(`sidecar 缺少 ffmpeg/${name}`);
  }

  const out = path.resolve(options.out);
  const staged = path.join(out, 'staged');
  const dist = path.join(out, 'dist');
  const stageRoot = path.join(staged, 'linkdown');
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
  copyDir(path.join(service, 'ffmpeg'), path.join(stageRoot, 'service', 'ffmpeg'));

  const manifest = {
    schema: 1,
    id: pluginId,
    name: pluginName,
    version,
    hostApi: 1,
    platforms: ['windows-x86_64'],
    storage: {directory: storageDirectory, dataSchema: 1},
    behaviors: {autostart: false},
    backend: {runtime: 'node', entry: 'plugins/linkdown/backend.mjs'},
    capabilities: ['storage', 'network', 'services', 'dialogs'],
    pages: [{id: 'main', title: pluginName, entry: 'plugins/linkdown/page.html'}],
    files: {},
  };
  fs.writeFileSync(path.join(stageRoot, 'README.md'), [
    `# ${pluginName}`,
    '',
    `版本 ${version}；Atoll 3.0.0+；宿主 API 1；Windows x64。`,
    '',
    '在 Atoll 的「插件」页导入 `.atoll-plugin` 后启用。首版只接入视频与 Mega 公开分享。',
    '',
    '数据根由宿主解析，目录为 `.plugin.leijixu.linkdown`；不随包分发账号、Cookie 或密钥。',
    '',
  ].join('\n'));
  manifest.files = inventory(stageRoot);
  fs.writeFileSync(path.join(stageRoot, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');

  const file = 'linkdown.atoll-plugin';
  const bytes = archive(stageRoot);
  fs.writeFileSync(path.join(dist, file), bytes);
  const catalog = {
    schema: 1,
    plugins: [{
      id: pluginId,
      name: pluginName,
      description: '视频与 Mega 网盘分享下载',
      authors: ['leijixu'],
      version,
      hostApi: 1,
      platform: 'windows-x86_64',
      url: `https://github.com/leijixu/atoll-linkdown/releases/download/v${version}/${file}`,
      sha256: hash(bytes),
      bytes: bytes.length,
      dependencies: ['Atoll >= 3.0.0', 'Node.js 24（宿主提供）'],
    }],
  };
  fs.writeFileSync(path.join(dist, 'stable.json'), JSON.stringify(catalog, null, 2) + '\n');
  fs.writeFileSync(path.join(dist, 'SHA256SUMS.txt'), `${hash(bytes)}  ${file}\n`);
  return {dist, plugins: catalog.plugins};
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
