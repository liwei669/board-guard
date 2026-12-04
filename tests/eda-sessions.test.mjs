import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSessionEnvelope, staleSessions, describeSessions, cleanupStaleSessions } from '../src/eda-sessions.mjs';

const envelope = value => JSON.stringify({ ok: true, value, logs: [], durationMs: 0 });

test('the CLI envelope is read from the last ok line, ignoring chatty stdout before it', () => {
  const stdout = `正在加载…\n${envelope([{ sessionId: 'a', status: 'alive', path: null, origin: 'cli' }])}\n`;
  assert.deepEqual(parseSessionEnvelope(stdout), [{ sessionId: 'a', status: 'alive', path: null, origin: 'cli' }]);
});

test('a failing envelope is reported instead of being treated as an empty session list', () => {
  const stdout = JSON.stringify({ ok: false, error: { code: 'NO_RENDER', message: '渲染宿主未就绪' } });
  assert.throws(() => parseSessionEnvelope(stdout), /NO_RENDER/);
});

test('only CLI-opened, alive, pathless sessions are stale', () => {
  const sessions = [
    { sessionId: 'cli-zombie', status: 'alive', path: null, origin: 'cli' },
    { sessionId: 'cli-with-project', status: 'alive', path: 'D:/x/y.eprj3', origin: 'cli' },
    { sessionId: 'user-no-project', status: 'alive', path: null, origin: 'user' },
    { sessionId: 'closed', status: 'closed', path: null, origin: 'cli' },
  ];
  assert.deepEqual(staleSessions(sessions).map(item => item.sessionId), ['cli-zombie']);
  assert.equal(describeSessions(sessions).message.includes('cli-zombie'), true);
});

test('cleanup aborts exactly the stale sessions and reports them', () => {
  const sessions = [
    { sessionId: 'cli-zombie', status: 'alive', path: null, origin: 'cli' },
    { sessionId: 'user-no-project', status: 'alive', path: null, origin: 'user' },
  ];
  const aborted = [];
  const result = cleanupStaleSessions(sessions, { close: id => aborted.push(id) });
  assert.deepEqual(aborted, ['cli-zombie']);
  assert.deepEqual(result.closed, ['cli-zombie']);
});

test('an empty or malformed session list is harmless', () => {
  assert.deepEqual(staleSessions(undefined), []);
  assert.deepEqual(staleSessions([null, {}]), []);
  assert.match(describeSessions([]).message, /没有僵尸渲染槽/);
});