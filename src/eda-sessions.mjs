// Stale EDA render slots.
//
// The JLCEDA pro CLI runs every editor inside a single headless render host. If an
// invoke is abandoned (Ctrl-C, 300 s timeout, script killed), the session can stay
// `alive` with no project path and keep the render slot busy; the next invoke then
// times out too, so the symptom looks like "the project stopped opening".
//
// A session is only treated as stale when it was opened by the CLI, is still alive,
// and has no project path. Sessions opened by the user, or alive sessions that do
// have a path, are never touched.

export function parseSessionEnvelope(stdout) {
  const line = String(stdout || '').split(/\r?\n/).map(item => item.trim())
    .filter(item => item.startsWith('{"ok"')).pop();
  if (!line) throw new Error(`EDA CLI 未返回 JSON 信封：${String(stdout || '').slice(0, 300)}`);
  const envelope = JSON.parse(line);
  if (!envelope.ok) throw new Error(`EDA CLI 返回失败：${JSON.stringify(envelope.error)}`);
  return envelope.value;
}

export function staleSessions(sessions) {
  return (Array.isArray(sessions) ? sessions : [])
    .filter(session => session && session.status === 'alive' && !session.path && session.origin === 'cli');
}

export function describeSessions(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  const stale = staleSessions(list);
  const alive = list.filter(session => session && session.status === 'alive');
  return {
    total: list.length,
    alive: alive.length,
    stale,
    message: stale.length
      ? `发现 ${stale.length} 个僵尸渲染槽（CLI 打开、还活着、没有工程）：${stale.map(session => session.sessionId).join(', ')}`
      : `没有僵尸渲染槽（共 ${list.length} 个会话，其中 ${alive.length} 个还活着）`,
  };
}

// cleanup runs through injected callbacks so the decision logic stays testable
// without the EDA binary.
export function cleanupStaleSessions(sessions, { close }) {
  const { stale, message } = describeSessions(sessions);
  const closed = [];
  for (const session of stale) {
    close(session.sessionId);
    closed.push(session.sessionId);
  }
  return { stale, closed, message };
}