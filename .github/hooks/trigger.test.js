const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

test('subagent hooks acknowledge without notifying or starting the daemon', () => {
  for (const state of ['completed', 'running', 'idle', 'tool-start', 'tool-end']) {
    for (const input of [{ agentId: 'child' }, { parentAgentId: 'main' }]) {
      const output = [];
      const filename = path.join(__dirname, 'trigger.js');
      const script = '(function () {\n' + fs.readFileSync(filename, 'utf8') + '\n})()';
      vm.runInNewContext(script, {
        require(name) {
          if (name === 'fs') return { readFileSync: () => JSON.stringify(input) };
          if (name === 'http') return { request() { assert.fail('child hook notified daemon'); } };
          if (name === 'child_process') return { spawn() { assert.fail('child hook started daemon'); } };
          return require(name);
        },
        process: { argv: ['node', filename, state], stdin: { isTTY: false },
          exit: (code) => assert.equal(code, 0) },
        console: { log: (line) => output.push(line), error: (error) => assert.fail(error) }
      });
      assert.deepEqual(output, ['{}']);
    }
  }
});

test('main-agent completion still notifies the daemon with its session log', () => {
  const filename = path.join(__dirname, 'trigger.js');
  const sessionLog = path.join(os.tmpdir(), 'events.jsonl');
  const output = [];
  let notified = false;
  vm.runInNewContext('(function () {\n' + fs.readFileSync(filename, 'utf8') + '\n})()', {
    require(name) {
      if (name === 'fs') return { readFileSync: () => JSON.stringify({ transcriptPath: sessionLog }) };
      if (name === 'http') return {
        request(url, options, callback) {
          assert.equal(url, 'http://127.0.0.1:45678/completed');
          assert.equal(options.method, 'POST');
          return {
            setTimeout() {},
            on() {},
            end(body) {
              assert.equal(JSON.parse(body).sessionLog, sessionLog);
              notified = true;
              callback({ statusCode: 200, resume() {} });
            }
          };
        }
      };
      if (name === 'child_process') return { spawn() { assert.fail('daemon already reachable'); } };
      return require(name);
    },
    process: { argv: ['node', filename, 'completed'], stdin: { isTTY: false },
      exit: (code) => assert.equal(code, 0) },
    console: { log: (line) => output.push(line), error: (error) => assert.fail(error) }
  });
  assert.equal(notified, true);
  assert.deepEqual(output, ['{}']);
});
