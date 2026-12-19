import test from 'node:test';
import assert from 'node:assert/strict';
import {gunzipSync, gzipSync} from 'node:zlib';
import {makeTarGz, readTarGz, makeZip, readZip} from './build-npm-candidate.mjs';
import {hash} from './plugin-package.mjs';
import {verifyArchive} from './verify-release.mjs';

test('readTarGz accepts the deterministic npm tar layout including ustar prefix paths', () => {
  const longName = `plugins/${'a'.repeat(60)}/${'b'.repeat(60)}.mjs`;
  const files = new Map([
    ['README.md', Buffer.from('hello')],
    ['plugins/a.mjs', Buffer.from('export const a = 1;\n')],
    [longName, Buffer.from('long')],
  ]);
  const parsed = readTarGz(makeTarGz(files));
  assert.deepEqual([...parsed.keys()].sort(), [...files.keys()].sort());
  for (const [name, body] of files) assert.deepEqual(parsed.get(name), body);
});

test('readTarGz rejects malformed octal fields, missing trailers and trailing data', () => {
  const tar = makeTarGz(new Map([['README.md', Buffer.from('hello')]]));
  const plain = gunzipSync(tar);
  assert.equal(plain.length, 2048);

  const badOctal = Buffer.from(plain);
  badOctal.write('0000000x010\0', 124, 12, 'ascii');
  assert.throws(() => readTarGz(gzipSync(badOctal)), /八进制/);

  const highByte = Buffer.from(plain);
  highByte[124] = 0xb0;
  highByte.write('0000000001\0', 125, 11, 'ascii');
  assert.throws(() => readTarGz(gzipSync(highByte)), /八进制/);

  const trailingAfterNul = Buffer.from(plain);
  trailingAfterNul.write('0000000001\0X', 124, 12, 'ascii');
  assert.throws(() => readTarGz(gzipSync(trailingAfterNul)), /填充后含非法字节/);

  const noTrailer = plain.subarray(0, plain.length - 1024);
  assert.throws(() => readTarGz(gzipSync(noTrailer)), /缺少结束块/);

  const shortTrailer = plain.subarray(0, plain.length - 512);
  assert.throws(() => readTarGz(gzipSync(shortTrailer)), /结束块不足 1024 字节/);

  const trailing = Buffer.from(plain);
  trailing[trailing.length - 1] = 1;
  assert.throws(() => readTarGz(gzipSync(trailing)), /结束块后含非零数据/);

  const misaligned = Buffer.concat([plain, Buffer.from([0])]);
  assert.throws(() => readTarGz(gzipSync(misaligned)), /512 对齐/);
});

test('readTarGz rejects unsafe Windows paths and case-insensitive duplicates', () => {
  assert.throws(() => readTarGz(makeTarGz(new Map([['CON.txt', Buffer.from('x')]]))), /保留名/);
  assert.throws(() => readTarGz(makeTarGz(new Map([['a:b.txt', Buffer.from('x')]]))), /非法字符/);
  assert.throws(() => readTarGz(makeTarGz(new Map([['a<b.txt', Buffer.from('x')]]))), /非法字符/);
  assert.throws(() => readTarGz(makeTarGz(new Map([['a\u0085b.txt', Buffer.from('x')]]))), /非法字符/);
  assert.throws(() => readTarGz(makeTarGz(new Map([['name.', Buffer.from('x')]]))), /尾点/);
  assert.throws(() => readTarGz(makeTarGz(new Map([['../evil', Buffer.from('x')]]))), /路径无效/);
  const longName = `${'a'.repeat(146)}/${'b'.repeat(95)}`;
  assert.equal(Buffer.byteLength(longName), 242);
  assert.throws(() => readTarGz(makeTarGz(new Map([[longName, Buffer.from('x')]]))), /超过 240 字节/);
  const bomName = '\uFEFFbom.txt';
  assert.deepEqual([...readTarGz(makeTarGz(new Map([[bomName, Buffer.from('x')]]))).keys()], [bomName]);
  const bomLongName = `\uFEFF${'a'.repeat(144)}/${'b'.repeat(93)}`;
  assert.equal(Buffer.byteLength(bomLongName), 241);
  assert.throws(() => readTarGz(makeTarGz(new Map([[bomLongName, Buffer.from('x')]]))), /超过 240 字节/);
  assert.throws(
    () => readTarGz(makeTarGz(new Map([['A.txt', Buffer.from('a')], ['a.txt', Buffer.from('b')]]))),
    /重复或仅大小写不同/,
  );
});

test('readZip validates central directory and local headers', () => {
  const files = new Map([
    ['plugin.json', Buffer.from('{}')],
    ['plugins/a.mjs', Buffer.from('export const a = 1;\n'.repeat(20))],
  ]);
  const zip = makeZip(files);
  const parsed = readZip(zip);
  assert.deepEqual([...parsed.keys()].sort(), [...files.keys()].sort());
  assert.equal(parsed.get('plugins/a.mjs').toString(), files.get('plugins/a.mjs').toString());

  const eocd = zip.length - 22;
  const centralOffset = zip.readUInt32LE(eocd + 16);
  const renamed = Buffer.from(zip);
  renamed.write('q', centralOffset + 46, 1, 'ascii');
  assert.throws(() => readZip(renamed), /中央目录与本地文件头不一致/);

  const badCount = Buffer.from(zip);
  badCount.writeUInt16LE(9, eocd + 8);
  assert.throws(() => readZip(badCount), /资源数量不一致/);

  const badFlags = Buffer.from(zip);
  badFlags.writeUInt16LE(0x801, centralOffset + 8);
  assert.throws(() => readZip(badFlags), /不支持的压缩方式/);

  const symlink = Buffer.from(zip);
  symlink.writeUInt32LE((0o120777 << 16) >>> 0, centralOffset + 38);
  assert.throws(() => readZip(symlink), /符号链接、目录或非普通文件/);

  const dirKind = Buffer.from(zip);
  dirKind.writeUInt32LE((0o040000 << 16) >>> 0, centralOffset + 38);
  assert.throws(() => readZip(dirKind), /符号链接、目录或非普通文件/);

  const dosDir = Buffer.from(zip);
  dosDir.writeUInt32LE(0x10, centralOffset + 38);
  assert.throws(() => readZip(dosDir), /符号链接、目录或非普通文件/);

  const badUtf8 = Buffer.from(zip);
  badUtf8[centralOffset + 46] = 0xff;
  assert.throws(() => readZip(badUtf8), /不是有效 UTF-8/);

  const badSize = Buffer.from(zip);
  badSize.writeUInt32LE(zip.readUInt32LE(eocd + 12) + 1, eocd + 12);
  assert.throws(() => readZip(badSize), /中央目录偏移或长度无效/);

  const missingEnd = zip.subarray(0, zip.length - 4);
  assert.throws(() => readZip(missingEnd), /结尾缺失/);
});

test('readZip rejects unsafe Windows paths and case-insensitive duplicates', () => {
  assert.throws(() => readZip(makeZip(new Map([['CON', Buffer.from('x')]]))), /保留名/);
  assert.throws(() => readZip(makeZip(new Map([['a:b.txt', Buffer.from('x')]]))), /非法字符/);
  assert.throws(() => readZip(makeZip(new Map([['a*b.txt', Buffer.from('x')]]))), /非法字符/);
  assert.throws(() => readZip(makeZip(new Map([['a\u0085b.txt', Buffer.from('x')]]))), /非法字符/);
  assert.throws(() => readZip(makeZip(new Map([['dir /a.txt', Buffer.from('x')]]))), /尾空格/);
  assert.throws(() => readZip(makeZip(new Map([['../evil', Buffer.from('x')]]))), /路径无效/);
  assert.throws(() => readZip(makeZip(new Map([['a'.repeat(241), Buffer.from('x')]]))), /超过 240 字节/);
  const bomName = '\uFEFFbom.txt';
  assert.deepEqual([...readZip(makeZip(new Map([[bomName, Buffer.from('x')]]))).keys()], [bomName]);
  const bomLongName = `\uFEFF${'a'.repeat(238)}`;
  assert.equal(Buffer.byteLength(bomLongName), 241);
  assert.throws(() => readZip(makeZip(new Map([[bomLongName, Buffer.from('x')]]))), /超过 240 字节/);
  assert.throws(
    () => readZip(makeZip(new Map([['A.txt', Buffer.from('a')], ['a.txt', Buffer.from('b')]]))),
    /重复或仅大小写不同/,
  );
});

function makeFullPluginArchive(overrides = {}) {
  const ffmpegFiles = new Map([
    ['ffmpeg.exe', Buffer.from('ffmpeg')],
    ['ffprobe.exe', Buffer.from('ffprobe')],
    ['LICENSE.txt', Buffer.from('license')],
  ]);
  const runtimeManifest = {
    schema: 1,
    assetId: 'ffmpeg-test',
    ffmpegVersion: 'N-129784-test',
    platform: 'windows-x86_64',
    url: 'https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/ffmpeg-test.tar.gz',
    bytes: 123,
    sha256: 'a'.repeat(64),
    files: Object.fromEntries([...ffmpegFiles].map(([name, body]) => [name, {bytes: body.length, sha256: hash(body)}])),
  };
  const notices = [
    '# 第三方组件',
    '',
    'FFmpeg `N-129784-test`',
    '',
    '- [源码 Release](https://github.com/leijixu/atoll-linkdown/releases/tag/v0.2.1)',
    '- [源码索引](https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/ffmpeg-source-info.json)',
    '- [GPL](licenses/linkdown-gpl.txt)',
    '',
  ].join('\n');
  const files = new Map([
    ['LICENSE', Buffer.from('MIT')],
    ['THIRD_PARTY_NOTICES.md', Buffer.from(notices)],
    ['licenses/linkdown-gpl.txt', Buffer.from('GPL')],
    ['licenses/ffmpeg-gpl.txt', Buffer.from('GPL')],
    ['licenses/atoll-sdk.txt', Buffer.from('MIT')],
    ['licenses/yt-dlp.txt', Buffer.from('Unlicense')],
    ['service/link-core.exe', Buffer.from('link-core')],
    ['service/pan-engine.exe', Buffer.from('pan-engine')],
    ['service/ffmpeg/ffmpeg.exe', ffmpegFiles.get('ffmpeg.exe')],
    ['service/ffmpeg/ffprobe.exe', ffmpegFiles.get('ffprobe.exe')],
    ['service/ffmpeg/LICENSE.txt', ffmpegFiles.get('LICENSE.txt')],
    ['shared/dock.css', Buffer.from('body{}')],
    ['bridge.js', Buffer.from('export {};')],
    ['plugins/linkdown/sdk.mjs', Buffer.from('export {};')],
    ['plugins/linkdown/ffmpeg-runtime.mjs', Buffer.from('export {};')],
    ['plugins/linkdown/ffmpeg-runtime.json', Buffer.from(JSON.stringify(runtimeManifest, null, 2))],
    ['plugins/linkdown/backend.mjs', Buffer.from('export {};')],
  ]);
  for (const [name, value] of Object.entries(overrides.files || {})) {
    if (value === null) files.delete(name);
    else files.set(name, value);
  }
  const manifest = {
    schema: 1,
    id: 'leijixu.linkdown',
    version: '0.4.8',
    hostApi: 1,
    storage: {directory: '.plugin.leijixu.linkdown'},
    backend: {entry: 'plugins/linkdown/backend.mjs'},
    pages: [],
    files: Object.fromEntries([...files].map(([name, body]) => [name, hash(body)])),
  };
  files.set('plugin.json', Buffer.from(JSON.stringify(manifest)));
  return makeZip(files);
}

test('verifyArchive checks bundled ffmpeg, licenses and release notices', () => {
  const valid = makeFullPluginArchive();
  assert.equal(verifyArchive(valid).ffmpeg, 'bundled');

  assert.throws(
    () => verifyArchive(makeFullPluginArchive({files: {'licenses/ffmpeg-gpl.txt': null}})),
    /licenses\/ffmpeg-gpl\.txt/,
  );
  const badNotices = Buffer.from('# 第三方组件\n\nFFmpeg `N-129784-test`\n');
  assert.throws(
    () => verifyArchive(makeFullPluginArchive({files: {'THIRD_PARTY_NOTICES.md': badNotices}})),
    /缺少当前 FFmpeg 源码 Release 入口/,
  );
  assert.throws(
    () => verifyArchive(makeFullPluginArchive({files: {'service/ffmpeg/ffmpeg.exe': Buffer.from('FFMPEG')}})),
    /完整包 ffmpeg SHA-256 不符：ffmpeg\.exe/,
  );
  assert.throws(
    () => verifyArchive(makeFullPluginArchive({files: {'service/ffmpeg/extra.dll': Buffer.from('x')}})),
    /完整包 ffmpeg 含未声明文件：extra\.dll/,
  );
  assert.throws(
    () => verifyArchive(makeFullPluginArchive({files: {'plugins/linkdown/backend.mjs': Buffer.from('export const = ;')}})),
    /模块语法错误：plugins\/linkdown\/backend\.mjs/,
  );
});
