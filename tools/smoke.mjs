import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  if (!['--root', '--data'].includes(process.argv[i]) || !process.argv[i + 1]) {
    throw Error('参数：--root <staged目录> [--data <插件数据目录>]');
  }
  args[process.argv[i].slice(2)] = path.resolve(process.argv[i + 1]);
}
if (!args.root) throw Error('必须指定 --root');
const data = args.data || path.join(root, '.work', 'smoke-data');
fs.mkdirSync(data, {recursive: true});

const child = spawn(process.execPath, [path.join(args.root, 'plugins', 'linkdown', 'backend.mjs')], {
  cwd: args.root,
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'pipe'],
});
let sequence = 0;
const pending = new Map();
createInterface({input: child.stdout}).on('line', line => {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    return;
  }
  if (row.id && row.method === 'host.storage.read') {
    child.stdin.write(`${JSON.stringify({id: row.id, result: {value: null}})}\n`);
    return;
  }
  if (row.id && row.method === 'host.storage.write') {
    child.stdin.write(`${JSON.stringify({id: row.id, result: {ok: true}})}\n`);
    return;
  }
  if (row.id && pending.has(row.id)) {
    pending.get(row.id)(row);
    pending.delete(row.id);
  }
});
child.stderr.on('data', chunk => process.stderr.write(`[linkdown] ${chunk}`));

function call(method, params = {}, timeoutMs = 30000) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error(`超时：${method}`));
    }, timeoutMs);
    pending.set(id, row => {
      clearTimeout(timer);
      if (row.error) reject(Error(`${method}：${row.error.message || row.error}`));
      else resolve(row.result);
    });
    child.stdin.write(`${JSON.stringify({id, method, params})}\n`);
  });
}

try {
  await call('host.hello', {
    protocol: 1,
    pluginId: 'leijixu.linkdown',
    capabilities: ['storage', 'network', 'services', 'dialogs'],
    dataDirectory: data,
    hostCallTimeoutMs: 20000,
  });
  await call('plugin.activate');
  const view = await call('linkdown.view');
  const detected = await call('linkdown.detect', {text: 'https://mega.nz/file/abc12345'});
  console.log(JSON.stringify({
    id: 'leijixu.linkdown',
    state: view.state,
    panPid: view.pan?.pid || null,
    provider: detected.shares?.[0]?.provider || null,
  }, null, 2));
  await call('plugin.deactivate');
} finally {
  child.stdin.end();
  await new Promise(resolve => child.once('exit', resolve));
}
