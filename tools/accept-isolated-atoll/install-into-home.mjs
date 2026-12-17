// 把构建好的 npm 候选包（stage package/ 树）安装进一个隔离 Atoll home 的第三方插件布局，
// 并按宿主 plugin_install::verify 的规则自检：manifest 与 plugin.json 一致、每个文件 sha256 匹配。
// 用法: node tools/accept-isolated-atoll/install-into-home.mjs <home> <packageDir> <version> <digest>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const [home, packageDir, version, digest] = process.argv.slice(2);
if (!home || !packageDir || !version || !/^[a-f0-9]{64}$/.test(digest || '')) {
  console.error('用法: node install-into-home.mjs <home> <packageDir> <version> <digest>');
  process.exit(2);
}
const id = 'leijixu.linkdown';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const manifestRaw = fs.readFileSync(path.join(packageDir, 'plugin.json'));
const manifest = JSON.parse(manifestRaw.toString('utf8'));
if (manifest.id !== id || manifest.version !== version) throw Error('plugin.json 身份/版本不符');

const dest = path.join(home, 'host', 'packages', id, version, digest);
fs.rmSync(dest, {recursive: true, force: true});
fs.mkdirSync(dest, {recursive: true});
const copyDir = (from, to) => {
  for (const item of fs.readdirSync(from, {withFileTypes: true})) {
    const f = path.join(from, item.name), t = path.join(to, item.name);
    if (item.isDirectory()) { fs.mkdirSync(t, {recursive: true}); copyDir(f, t); }
    else if (item.isFile()) fs.copyFileSync(f, t);
  }
};
copyDir(packageDir, dest);

// 自检：每个声明文件存在且哈希匹配
const mismatches = [];
let count = 0;
for (const [name, want] of Object.entries(manifest.files || {})) {
  const p = path.join(dest, name);
  if (!fs.existsSync(p)) { mismatches.push(`缺失 ${name}`); continue; }
  const got = sha(fs.readFileSync(p));
  if (got.toLowerCase() !== String(want).toLowerCase()) mismatches.push(`哈希不符 ${name}`);
  count++;
}

// 写 installed-plugins.json（先备份）
const cfgPath = path.join(home, 'host', 'config', 'installed-plugins.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
fs.writeFileSync(cfgPath + '.bak-' + Date.now(), fs.readFileSync(cfgPath));
cfg.schema = cfg.schema || 1;
cfg.entries = cfg.entries || {};
cfg.entries[id] = {manifest, digest, official: false, enabled: true, autostart: false};
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

console.log(JSON.stringify({id, version, digest, dest, filesChecked: count, mismatches}, null, 2));
if (mismatches.length) process.exit(1);
