const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const observeSession = require('./session-observer');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'towerlight-test-'));
  const filename = path.join(directory, 'events.jsonl');
  fs.writeFileSync(filename, '');
  const states = [];
  const stop = observeSession(filename, (state) => states.push(state), 0);
  t.after(() => {
    stop();
    fs.rmSync(directory, { recursive: true });
  });
  async function send(...events) {
    const text = events.map((event) => JSON.stringify(event) + '\n').join('');
    const target = fs.statSync(filename).size + Buffer.byteLength(text);
    fs.appendFileSync(filename, text);
    for (let attempt = 0; stop.getOffset() < target && attempt < 100; attempt++) {
      await delay(20);
    }
    assert.equal(stop.getOffset(), target, 'observer consumed all events');
  }
  return { states, stop, send };
}

test('subagent lifecycle hooks do not complete or reset the main session', async (t) => {
  const { states, send } = fixture(t);
  await send({ type: 'user.message' });
  for (const hookType of ['sessionStart', 'agentStop', 'sessionEnd']) {
    await send(
      { type: 'hook.start', agentId: 'child', data: { hookType } },
      { type: 'hook.start', data: { hookType, input: { agentId: 'child' } } }
    );
  }
  assert.deepEqual(states, ['completed', 'running']);
  await send({ type: 'hook.start', data: { hookType: 'agentStop' } });
  assert.equal(states.at(-1), 'completed');
});

test('main and subagent questions wait until every question and permission resolves', async (t) => {
  const { states, stop, send } = fixture(t);
  await send(
    { type: 'user.message' },
    { type: 'tool.execution_start', data: { toolName: 'ask_user', toolCallId: 'main-question' } },
    { type: 'tool.execution_start', agentId: 'child',
      data: { toolName: 'ask_user', toolCallId: 'child-question' } },
    { type: 'permission.requested', agentId: 'child', data: { requestId: 'approval' } }
  );
  await delay(200);
  assert.equal(states.at(-1), 'waiting');
  assert.equal(stop.getStatus().pendingQuestions, 2);
  await send(
    { type: 'tool.execution_complete', data: { toolCallId: 'main-question', success: true } },
    { type: 'permission.completed', agentId: 'child',
      data: { requestId: 'approval', result: { kind: 'approved' } } },
    { type: 'tool.execution_complete', data: { toolCallId: 'unrelated', success: true } }
  );
  assert.equal(states.at(-1), 'waiting');
  await send({ type: 'tool.execution_complete', agentId: 'child',
    data: { toolCallId: 'child-question', success: false } });
  assert.equal(states.at(-1), 'running');
  assert.equal(stop.getStatus().pendingQuestions, 0);
});

test('ordinary tools do not wait and abort clears outstanding questions', async (t) => {
  const { states, stop, send } = fixture(t);
  await send(
    { type: 'user.message' },
    { type: 'tool.execution_start', data: { toolName: 'powershell', toolCallId: 'tool' } }
  );
  await delay(200);
  assert.equal(states.at(-1), 'running');
  await send(
    { type: 'tool.execution_start', data: { toolName: 'ask_user', toolCallId: 'question' } },
    { type: 'abort' }
  );
  await delay(200);
  assert.equal(states.at(-1), 'idle');
  assert.equal(stop.getStatus().pendingQuestions, 0);
  await send({ type: 'tool.execution_complete', data: { toolCallId: 'question' } });
  assert.equal(states.at(-1), 'idle');
});

test('permission approval resumes work and cancellation keeps the session idle', async (t) => {
  const { states, send } = fixture(t);
  await send(
    { type: 'user.message' },
    { type: 'permission.requested', data: { requestId: 'approval' } }
  );
  await delay(200);
  assert.equal(states.at(-1), 'waiting');
  await send({ type: 'permission.completed',
    data: { requestId: 'approval', result: { kind: 'approved' } } });
  assert.equal(states.at(-1), 'running');
  await send(
    { type: 'permission.requested', data: { requestId: 'cancel' } },
    { type: 'tool.execution_start', data: { toolName: 'ask_user', toolCallId: 'question' } },
    { type: 'permission.completed',
      data: { requestId: 'cancel', result: { kind: 'cancelled' } } }
  );
  await delay(200);
  assert.equal(states.at(-1), 'idle');
});
