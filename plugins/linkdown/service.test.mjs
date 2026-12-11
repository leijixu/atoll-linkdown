import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultDownloadDir, parseJsonLine, publicTask, validateUrl} from './service.mjs';

test('视频链接只接受 http/https，并拒绝控制字符和超长值', () => {
  assert.equal(validateUrl(' https://example.com/a.mp4 '), 'https://example.com/a.mp4');
  assert.equal(validateUrl('http://example.com/a'), 'http://example.com/a');
  assert.throws(() => validateUrl('file:///tmp/a.mp4'), /http\/https/);
  assert.throws(() => validateUrl('javascript:alert(1)'), /http\/https/);
  assert.throws(() => validateUrl('https://example.com/\n'), /控制|http\/https|链接/);
  assert.throws(() => validateUrl(`https://example.com/${'a'.repeat(2100)}`), /链接/);
});

test('默认下载目录在用户下载目录下', () => {
  assert.match(defaultDownloadDir(), /Downloads[\\/]链接下载器$/);
});

test('任务对外只暴露有限日志和结果', () => {
  const task = publicTask({
    id: 1,
    kind: 'video-parse',
    url: 'https://example.com/a',
    state: 'done',
    error: '',
    logs: ['1', '2', '3', '4', '5', '6'],
    result: {ok: true},
  });
  assert.equal(task.logs.length, 5);
  assert.equal(task.logs.at(-1), '6');
  assert.equal(task.result.ok, true);
});

test('sidecar stdout 只解析最后一行 JSON', () => {
  assert.deepEqual(parseJsonLine('log\n{"ok":true}\n'), {ok: true});
  assert.equal(parseJsonLine('not json'), null);
  assert.equal(parseJsonLine(''), null);
});
