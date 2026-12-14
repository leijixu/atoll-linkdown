// 插件包的公共装配：npm 候选包与 GitHub Release 完整包共用同一份资源树规则，
// 避免两条分发路径各自复制文件时悄悄漂移。
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PLUGIN_ID = 'leijixu.linkdown';
export const PLUGIN_NAME = '链接下载';
export const STORAGE_DIRECTORY = '.plugin.leijixu.linkdown';
export const PLUGIN_SOURCE = path.join(root, 'plugins', 'linkdown');
export const SDK_ROOT = path.join(root, 'vendor', 'atoll-sdk');

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function fail(message) {
  throw Error(message);
}

export function copyFile(source, target) {
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) fail(`缺少文件：${source}`);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  fs.copyFileSync(source, target);
}

export function copyDir(source, target, skip = () => false) {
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

/** 按路径排序、排除 plugin.json 的 SHA-256 清单（宿主 plugin.json.files 的格式）。 */
export function inventory(directory, relative = '') {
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
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function walkFiles(directory, relative = '') {
  const rows = [];
  for (const item of fs.readdirSync(path.join(directory, relative), {withFileTypes: true})) {
    const name = relative ? `${relative}/${item.name}` : item.name;
    if (item.isDirectory()) rows.push(...walkFiles(directory, name));
    else if (item.isFile()) rows.push([name, fs.readFileSync(path.join(directory, name))]);
    else fail('包内包含链接');
  }
  return rows;
}

export function assertVersion(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail('版本格式必须是 x.y.z');
}

export function assertOutput(options) {
  if (!options.out || !path.isAbsolute(options.out) || fs.existsSync(options.out)) {
    fail('请使用新的绝对输出目录：--out <目录>');
  }
  if (!options.linkdown || !path.isAbsolute(options.linkdown)) {
    fail('请指定 sidecar 目录：--linkdown <service目录>');
  }
}

/**
 * 装配插件资源树（不含 ffmpeg）。
 * @returns 插件清单（schema 1，与 Atoll 官方包一致）
 */
export function stagePlugin({stageRoot, version, service}) {
  const serviceDir = path.resolve(service);
  for (const name of ['link-core.exe', 'pan-engine.exe']) {
    if (!fs.existsSync(path.join(serviceDir, name))) fail(`sidecar 缺少 ${name}`);
  }
  copyDir(PLUGIN_SOURCE, path.join(stageRoot, 'plugins', 'linkdown'), item =>
    item.name === 'tools' || item.name === '.tools' || item.name.includes('.test.')
  );
  copyFile(path.join(root, 'shared', 'dock.css'), path.join(stageRoot, 'shared', 'dock.css'));
  copyFile(path.join(SDK_ROOT, 'node', 'plugin.mjs'), path.join(stageRoot, 'plugins', 'linkdown', 'sdk.mjs'));
  copyFile(path.join(SDK_ROOT, 'browser', 'bridge.js'), path.join(stageRoot, 'bridge.js'));
  copyDir(path.join(root, 'licenses'), path.join(stageRoot, 'licenses'));
  copyFile(path.join(root, 'LICENSE'), path.join(stageRoot, 'LICENSE'));
  copyFile(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(stageRoot, 'THIRD_PARTY_NOTICES.md'));
  copyFile(path.join(serviceDir, 'link-core.exe'), path.join(stageRoot, 'service', 'link-core.exe'));
  copyFile(path.join(serviceDir, 'pan-engine.exe'), path.join(stageRoot, 'service', 'pan-engine.exe'));
  const manifest = {
    schema: 1,
    id: PLUGIN_ID,
    name: PLUGIN_NAME,
    version,
    hostApi: 1,
    platforms: ['windows-x86_64'],
    storage: {directory: STORAGE_DIRECTORY, dataSchema: 1},
    behaviors: {autostart: false},
    backend: {runtime: 'node', entry: 'plugins/linkdown/backend.mjs'},
    capabilities: ['storage', 'network', 'services', 'dialogs'],
    pages: [
      {id: 'main', title: PLUGIN_NAME, entry: 'plugins/linkdown/page.html'},
      {id: 'settings', title: '设置', entry: 'plugins/linkdown/settings.html'},
    ],
    files: {},
  };
  manifest.files = inventory(stageRoot);
  fs.writeFileSync(path.join(stageRoot, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
