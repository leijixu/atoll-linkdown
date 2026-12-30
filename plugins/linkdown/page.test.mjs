// page.js 页面回归测试：用 jsdom 加载真实 page.html + page.js，mock window.Atoll，断言渲染与交互。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, 'page.html'), 'utf8');
const pageSource = fs.readFileSync(path.join(here, 'page.js'), 'utf8');

const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

function baseView(overrides = {}) {
  return {
    settings: {downloadDir: 'C:\\Downloads', appearance: '', error: ''},
    task: null,
    videoQueue: [],
    queuePaused: false,
    history: [],
    dialog: {pending: false, error: ''},
    runtime: {installing: false, lastEvent: null},
    panAlert: '',
    ...overrides,
  };
}

function boot({view = baseView(), tasks = [], onCall} = {}) {
  const dom = new JSDOM(html, {url: 'http://localhost/', pretendToBeVisual: true, runScripts: 'outside-only'});
  const {window} = dom;
  const calls = [];
  window.confirm = () => true;
  window.prompt = () => '';
  window.scrollTo = () => {};
  window.Atoll = {
    theme: {current: () => ({}), follow() {}, onChange() {}},
    call: async (method, params) => {
      calls.push({method, params});
      if (typeof onCall === 'function') {
        const custom = onCall(method, params);
        if (custom !== undefined) return custom;
      }
      switch (method) {
        case 'linkdown.view': return view;
        case 'linkdown.tasks': return tasks;
        case 'linkdown.runtimeStatus': return {state: 'ready', version: 'test'};
        case 'linkdown.biliLoginStatus': return {state: 'idle'};
        case 'linkdown.biliStatus': return {loggedIn: false};
        case 'linkdown.cloudAccounts': return [];
        case 'linkdown.cloudLoginStatus': return {state: 'idle'};
        default: return null;
      }
    },
  };
  window.eval(pageSource);
  return {dom, window, calls};
}

function panActions(window) {
  return [...window.document.querySelectorAll('#pan-tasks button[data-pan-action]')]
    .map(el => `${el.dataset.panAction}:${el.dataset.id}`);
}

test('网盘任务：运行中显示暂停/取消，已完成显示无操作，失败显示重试/取消', async () => {
  const tasks = [
    {id: 'r1', name: 'running.bin', status: 'running', size: 100, downloaded: 40, speed: 1024},
    {id: 'c1', name: 'done.bin', status: 'completed', size: 10, downloaded: 10},
    {id: 'f1', name: 'failed.bin', status: 'failed', size: 100, downloaded: 0, error: 'boom'},
  ];
  const {dom, window} = boot({tasks});
  try {
    await settle();
    assert.equal(window.document.getElementById('pan-card').classList.contains('hidden'), false);
    const actions = panActions(window);
    assert.ok(actions.includes('pause:r1'), '运行中应有暂停');
    assert.ok(actions.includes('cancel:r1'), '运行中应有取消');
    assert.ok(!actions.some(a => a.endsWith(':c1')), '已完成不应有操作按钮');
    assert.ok(actions.includes('resume:f1'), '失败应有重试');
    assert.ok(actions.includes('cancel:f1'), '失败应有取消');
    assert.equal(window.document.getElementById('pan-clear-completed').classList.contains('hidden'), false);
  } finally {
    dom.window.close();
  }
});

test('清空已完成：仅有运行中任务时按钮隐藏', async () => {
  const tasks = [{id: 'r1', name: 'running.bin', status: 'running', size: 100, downloaded: 10}];
  const {dom, window} = boot({tasks});
  try {
    await settle();
    assert.equal(window.document.getElementById('pan-clear-completed').classList.contains('hidden'), true);
  } finally {
    dom.window.close();
  }
});

test('清空已完成：点击后调用 panClearCompleted 并清空列表', async () => {
  const tasks = [{id: 'c1', name: 'done.bin', status: 'completed', size: 10, downloaded: 10}];
  const {dom, window, calls} = boot({
    tasks,
    onCall: method => (method === 'linkdown.panClearCompleted' ? [] : undefined),
  });
  try {
    await settle();
    window.document.getElementById('pan-clear-completed').click();
    await settle();
    assert.ok(calls.some(c => c.method === 'linkdown.panClearCompleted'));
    assert.equal(window.document.getElementById('pan-card').classList.contains('hidden'), true);
    assert.equal(window.document.getElementById('pan-tasks').innerHTML.trim(), '');
  } finally {
    dom.window.close();
  }
});

test('网盘任务：点击暂停调用 panPause', async () => {
  const tasks = [{id: 'r1', name: 'running.bin', status: 'running', size: 100, downloaded: 10}];
  const {dom, window, calls} = boot({
    tasks,
    onCall: method => (method === 'linkdown.panPause' ? tasks.map(t => ({...t, status: 'paused'})) : undefined),
  });
  try {
    await settle();
    const btn = window.document.querySelector('#pan-tasks button[data-pan-action="pause"]');
    assert.ok(btn, '应有暂停按钮');
    btn.dispatchEvent(new window.Event('click', {bubbles: true}));
    await settle();
    assert.ok(calls.some(c => c.method === 'linkdown.panPause' && c.params?.id === 'r1'));
    assert.equal(window.document.querySelector('#pan-tasks button[data-pan-action="resume"]')?.dataset.id, 'r1');
  } finally {
    dom.window.close();
  }
});

test('下载记录：网盘已完成记录只显示打开目录/打开文件/删除', async () => {
  const history = [{
    id: 'pan-x', kind: 'pan', taskId: 'x', url: '', title: 'movie.bin', state: 'done',
    filepath: 'C:\\Downloads\\movie.bin', dir: 'C:\\Downloads', bytes: 100, finishedAt: '2026-12-29T00:00:00.000Z',
  }];
  const {dom, window} = boot({view: baseView({history})});
  try {
    await settle();
    const entry = window.document.querySelector('#history-entries .history-entry');
    assert.ok(entry, '应有历史条目');
    const actions = [...entry.querySelectorAll('button[data-history-action]')].map(b => b.dataset.historyAction);
    assert.ok(actions.includes('folder'));
    assert.ok(actions.includes('file'));
    assert.ok(actions.includes('delete'));
    assert.ok(!actions.includes('copy'), '网盘记录无链接，不应出现复制');
    assert.ok(!actions.includes('retry'), '网盘已完成记录不应出现重试');
  } finally {
    dom.window.close();
  }
});
