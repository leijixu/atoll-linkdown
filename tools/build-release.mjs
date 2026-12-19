import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {deflateRawSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {crc32} from './crc32.mjs';
import {
  assertArchivePath,
  assertNoArchivePathCollisions,
  assertUniqueArchivePath,
  copyDir,
  fail,
  hash,
  inventory,
  PLUGIN_ID as pluginId,
  PLUGIN_NAME as pluginName,
  root,
  stagePlugin,
  walkFiles,
} from './plugin-package.mjs';

const pluginVersionDefault = '0.1.0';

function validateFfmpegDir(ffmpegDir) {
  const manifestPath = path.join(root, 'plugins', 'linkdown', 'ffmpeg-runtime.json');
  if (!fs.existsSync(manifestPath)) fail(`缺少 ffmpeg runtime 清单：${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const expected = Object.keys(manifest.files || {}).sort();
  if (!expected.length) fail('ffmpeg runtime 清单未声明文件');
  const entries = fs.readdirSync(ffmpegDir, {withFileTypes: true});
  if (entries.some(item => !item.isFile())) fail('sidecar ffmpeg 目录包含子目录或链接');
  const actual = entries.map(item => item.name).sort();
  const missing = expected.filter(name => !actual.includes(name));
  const extra = actual.filter(name => !expected.includes(name));
  if (missing.length) fail(`sidecar ffmpeg 缺少文件：${missing.join(', ')}`);
  if (extra.length) fail(`sidecar ffmpeg 含未声明文件：${extra.join(', ')}`);
  for (const name of expected) {
    const row = manifest.files[name] || {};
    const bytes = fs.readFileSync(path.join(ffmpegDir, name));
    if (bytes.length !== Number(row.bytes)) fail(`sidecar ffmpeg 大小不符：${name}`);
    if (createHash('sha256').update(bytes).digest('hex') !== String(row.sha256).toLowerCase()) {
      fail(`sidecar ffmpeg SHA-256 不符：${name}`);
    }
  }
  return manifest;
}

function archive(directory) {
  const rows = [];
  const seen = new Set();
  function walk(relative = '') {
    for (const item of fs.readdirSync(path.join(directory, relative), {withFileTypes: true}).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const name = relative ? `${relative}/${item.name}` : item.name;
      if (item.isDirectory()) walk(name);
      else if (item.isFile()) {
        assertArchivePath(name, '插件包');
        assertUniqueArchivePath(seen, name, '插件包');
        rows.push([name, fs.readFileSync(path.join(directory, name))]);
      }
      else fail('包内包含链接');
    }
  }
  walk();
  assertNoArchivePathCollisions(new Map(rows), '插件包');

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
  const ffmpegDir = path.join(service, 'ffmpeg');
  // 完整离线包必须与内置 ffmpeg-runtime.json 的文件集/大小/SHA 完全一致，避免旧 DLL/额外文件混入。
  validateFfmpegDir(ffmpegDir);

  const out = path.resolve(options.out);
  const staged = path.join(out, 'staged');
  const dist = path.join(out, 'dist');
  const stageRoot = path.join(staged, 'linkdown');
  fs.mkdirSync(stageRoot, {recursive: true});
  fs.mkdirSync(dist, {recursive: true});

  // 与 npm 候选包共用同一份装配规则，只有 ffmpeg 这一层不同。
  const manifest = stagePlugin({stageRoot, version, service});
  copyDir(ffmpegDir, path.join(stageRoot, 'service', 'ffmpeg'));
  fs.writeFileSync(path.join(stageRoot, 'README.md'), [
    `# ${pluginName}`,
    '',
    `版本 ${version}；Atoll 3.0.0+；宿主 API 1；Windows x64。`,
    '',
    '在 Atoll 的「插件」页导入 `.atoll-plugin` 后启用。首版只接入视频与 Mega 公开分享。',
    '',
    '完整离线包自带 ffmpeg（`service/ffmpeg/`），视频合并、转码开箱可用，不需要联网下载 runtime。',
    'npm 候选包不含 ffmpeg，首次需要合并时按固定 SHA-256 下载 runtime 到插件数据目录。',
    '',
    '数据根由宿主解析，目录为 `.plugin.leijixu.linkdown`；不随包分发账号、Cookie 或密钥。',
    '',
  ].join('\n'));
  manifest.files = inventory(stageRoot);
  fs.writeFileSync(path.join(stageRoot, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');
  const file = 'linkdown.atoll-plugin';
  // 目录下载地址必须指向与包版本一致的 release tag（v${version}）。
  const releaseUrl = options.releaseUrl || `https://github.com/leijixu/atoll-linkdown/releases/download/v${version}/${file}`;
  const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp(`^https://github\\.com/leijixu/atoll-linkdown/releases/download/v${escapedVersion}/linkdown\\.atoll-plugin$`).test(releaseUrl)) {
    fail(`--release-url 必须是本仓库 Release 的 linkdown.atoll-plugin 直链（tag 为 v${version}）`);
  }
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
      url: releaseUrl,
      sha256: hash(bytes),
      bytes: bytes.length,
      dependencies: ['Atoll >= 3.0.0', 'Node.js 24（宿主提供）'],
    }],
  };
  fs.writeFileSync(path.join(dist, 'stable.json'), JSON.stringify(catalog, null, 2) + '\n');
  fs.writeFileSync(path.join(dist, 'SHA256SUMS.txt'), `${hash(bytes)}  ${file}\n`);
  const ffmpegFiles = walkFiles(stageRoot).filter(([name]) => name.startsWith('service/ffmpeg/'));
  const result = {
    dist,
    file,
    version,
    bytes: bytes.length,
    sha256: hash(bytes),
    ffmpegBytes: ffmpegFiles.reduce((total, [, body]) => total + body.length, 0),
    releaseUrl,
    plugins: catalog.plugins,
  };
  fs.writeFileSync(path.join(out, 'release-build.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = {};
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = process.argv[i];
    const value = process.argv[i + 1];
    if (!['--out', '--version', '--linkdown', '--release-url'].includes(key) || !value) {
      fail('参数：--out <目录> --linkdown <sidecar目录> [--version x.y.z] [--release-url <Release直链>]');
    }
    if (key === '--version' || key === '--release-url') {
      options[key === '--version' ? 'version' : 'releaseUrl'] = value;
    } else {
      options[key === '--out' ? 'out' : 'linkdown'] = path.resolve(value);
    }
  }
  console.log(JSON.stringify(build(options), null, 2));
}
