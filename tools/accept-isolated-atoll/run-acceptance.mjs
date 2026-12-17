// 隔离 Atoll 宿主验收：启动独立 ATOLL_HOME 的 Atoll，等待 /health，CDP 截图所有页面，再 /quit。
// 前置：不能有其它 Atoll 在运行（Atoll 3.0.1 任务栏/岛只能一个 owner，第二个实例不会起独立 UI）。
// 用法: node tools/accept-isolated-atoll/run-acceptance.mjs <home> <port> <debugPort> <outDir> [atollExe]
import {spawn, execSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [home, portArg, debugPortArg, outDir, atollExe = 'G:\\Atoll\\Atoll.exe'] = process.argv.slice(2);
const port = Number(portArg), debugPort = Number(debugPortArg);
if (!home || !port || !debugPort || !outDir) {
  console.error('用法: node run-acceptance.mjs <home> <port> <debugPort> <outDir> [atollExe]');
  process.exit(2);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function atollRunning() {
  try {
    const out = execSync('tasklist /FI "IMAGENAME eq Atoll.exe" /NH', {encoding: 'utf8'});
    return /Atoll\.exe/i.test(out);
  } catch { return false; }
}
if (atollRunning()) {
  console.error('检测到 Atoll 正在运行。请先关闭主 Atoll（任务栏/岛只能一个 owner），再跑隔离验收。');
  process.exit(3);
}

fs.mkdirSync(outDir, {recursive: true});
const child = spawn(atollExe, [], {
  env: {
    ...process.env,
    ATOLL_HOME: home,
    ATOLL_PORT: String(port),
    ATOLL_DEBUG: '1',
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort} --remote-allow-origins=*`,
  },
  detached: false,
  windowsHide: true,
});
child.on('error', e => console.error('启动 Atoll 失败:', e.message));

let health = null;
for (let i = 0; i < 60; i++) {
  await sleep(500);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, {signal: AbortSignal.timeout(1500)});
    health = await r.json();
    break;
  } catch {}
}
if (!health) {
  console.error('等待 /health 超时，隔离 Atoll 未就绪');
  try { child.kill(); } catch {}
  process.exit(4);
}
fs.writeFileSync(path.join(outDir, 'health.json'), JSON.stringify(health, null, 2));
console.log('HEALTH', JSON.stringify({ok: health.ok, ready: health.ready, waiting: health.waiting}));

async function captureTargets() {
  let targets = [];
  try {
    targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`, {signal: AbortSignal.timeout(2000)})).json();
  } catch (e) { console.error('CDP /json 失败:', e.message); return []; }
  const saved = [];
  let n = 0;
  for (const t of targets) {
    if (t.type !== 'page' && t.type !== 'webview') continue;
    if (!t.webSocketDebuggerUrl) continue;
    try {
      const png = await new Promise((resolve, reject) => {
        const ws = new WebSocket(t.webSocketDebuggerUrl);
        const timer = setTimeout(() => { try { ws.close(); } catch {} reject(Error('cdp timeout')); }, 8000);
        ws.onopen = () => ws.send(JSON.stringify({id: 2, method: 'Page.captureScreenshot', params: {format: 'png'}}));
        ws.onmessage = ev => {
          const msg = JSON.parse(ev.data);
          if (msg.id === 2) { clearTimeout(timer); try { ws.close(); } catch {}; resolve(msg.result?.data || ''); }
        };
        ws.onerror = () => { clearTimeout(timer); reject(Error('ws error')); };
      });
      if (png) {
        n += 1;
        const file = path.join(outDir, `page-${n}.png`);
        fs.writeFileSync(file, Buffer.from(png, 'base64'));
        saved.push({url: t.url, file});
      }
    } catch (e) { console.error('截图失败:', t.url, e.message); }
  }
  fs.writeFileSync(path.join(outDir, 'targets.json'), JSON.stringify(targets.map(t => ({type: t.type, url: t.url})), null, 2));
  return saved;
}
const shots = await captureTargets();
console.log('SHOTS', JSON.stringify(shots));

try { await fetch(`http://127.0.0.1:${port}/quit`, {method: 'POST', signal: AbortSignal.timeout(2000)}); } catch {}
await sleep(1500);
try { child.kill(); } catch {}
console.log('DONE');
