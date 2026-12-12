// 本地 npm 兼容 registry（仅用于隔离验收，不访问公网）。
//
//   GET  /-/v1/search?text=..&size=..&from=..   搜索结果（atoll-plugin-* 命名过滤由宿主完成）
//   GET  /:name                                 packument
//   GET  /@scope/:name                         作用域包 packument
//   GET  /-/pkg.tgz?file=<文件名>               tarball
//
// 用法：node tools/test-registry.mjs --root <目录> --port 48731 [--log <文件>]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {createHash} from 'node:crypto';

const options = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i];
  if (!['--root', '--port', '--log', '--host'].includes(key) || !process.argv[i + 1]) {
    throw Error('参数：--root <目录> --port <端口> [--log <文件>]');
  }
  options[key.slice(2)] = process.argv[i + 1];
}
const root = path.resolve(options.root || '.');
const port = Number(options.port || 48731);
const host = options.host || '127.0.0.1';
const logFile = options.log ? path.resolve(options.log) : '';
const base = `http://${host}:${port}`;

function log(line) {
  const row = `${new Date().toISOString()} ${line}`;
  console.log(row);
  if (logFile) fs.appendFileSync(logFile, row + '\n');
}

/** 从 `<scope>/<name>-<version>.tgz` 或 `<name>-<version>.tgz` 推断包名与版本。 */
function parseFile(file) {
  const relative = path.relative(root, file).split(path.sep).join('/');
  const match = /^(?:(@[^/]+)\/)?(.+)-(\d+\.\d+\.\d+)\.tgz$/.exec(relative);
  if (!match) return null;
  const bytes = fs.readFileSync(file);
  return {
    name: match[1] ? `${match[1]}/${match[2]}` : match[2],
    version: match[3],
    file,
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
  };
}

function loadPackages() {
  const rows = [];
  for (const item of fs.readdirSync(root, {withFileTypes: true})) {
    if (!item.isFile() || !item.name.endsWith('.tgz')) continue;
    const row = parseFile(path.join(root, item.name));
    if (row) rows.push(row);
    else log(`warn 无法解析文件名：${item.name}`);
  }
  return rows;
}

function packument(rows) {
  const versions = {};
  const time = {};
  for (const row of rows) {
    versions[row.version] = {
      name: row.name,
      version: row.version,
      description: 'Atoll 第三方插件本地验收包',
      license: 'GPL-3.0-only',
      dist: {
        tarball: `${base}/-/pkg.tgz?file=${encodeURIComponent(path.basename(row.file))}`,
        shasum: row.sha256.slice(0, 40),
        integrity: row.integrity,
        unpackedSize: row.bytes,
      },
    };
    time[row.version] = '2026-12-12T00:00:00.000Z';
  }
  const latest = [...rows].sort((a, b) => (a.version < b.version ? 1 : -1))[0];
  return {
    name: rows[0].name,
    description: 'Atoll 第三方插件本地验收包',
    'dist-tags': {latest: latest.version},
    versions,
    time,
    modified: '2026-12-12T00:00:00.000Z',
  };
}

const all = loadPackages();
log(`loaded ${all.length} package(s): ${all.map(row => `${row.name}@${row.version}`).join(', ') || '(none)'}`);

function json(response, status, body) {
  const bytes = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {'content-type': 'application/json', 'content-length': bytes.length});
  response.end(bytes);
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, base);
  log(`${request.method} ${url.pathname}${url.search}`);
  if (request.method !== 'GET') return json(response, 405, {error: 'method not allowed'});
  if (url.pathname === '/-/v1/search' || url.pathname === '/search') {
    const text = String(url.searchParams.get('text') || '').toLowerCase();
    const size = Math.max(1, Number(url.searchParams.get('size')) || 20);
    const from = Math.max(0, Number(url.searchParams.get('from')) || 0);
    const byName = new Map();
    for (const row of all) {
      const cur = byName.get(row.name);
      if (!cur || cur.version < row.version) byName.set(row.name, row);
    }
    const matched = [...byName.values()].filter(row => text === '' || row.name.toLowerCase().includes(text));
    const page = matched.slice(from, from + size).map(row => ({
      package: {name: row.name, version: row.version, date: '2026-12-12T00:00:00.000Z', description: 'Atoll 第三方插件本地验收包', publisher: {username: 'leijixu'}},
      score: {final: 1, detail: {quality: 1, popularity: 1, maintenance: 1}},
    }));
    return json(response, 200, {objects: page, total: matched.length, time: '2026-12-12T00:00:00.000Z'});
  }
  if (url.pathname === '/-/pkg.tgz') {
    const name = path.basename(String(url.searchParams.get('file') || ''));
    const file = path.join(root, name);
    if (!name || !fs.existsSync(file)) return json(response, 404, {error: 'tarball not found'});
    const bytes = fs.readFileSync(file);
    response.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': bytes.length,
      'accept-ranges': 'bytes',
    });
    return response.end(bytes);
  }
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  const rows = all.filter(row => row.name === name);
  if (!rows.length) return json(response, 404, {error: 'not found'});
  return json(response, 200, packument(rows));
});

server.listen(port, host, () => log(`listening on ${base}`));