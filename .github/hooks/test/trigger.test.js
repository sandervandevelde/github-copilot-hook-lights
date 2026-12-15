const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

function runTrigger(responses) {
  return new Promise((resolve) => {
    let attempts = 0;
    let spawns = 0;
    const output = [];
    const errors = [];
    const context = {
      __dirname: path.join(__dirname, '..'),
      process: {
        argv: ['node', 'trigger.js', 'running'],
        execPath: 'node',
        exit: (code) => resolve({ code, attempts, spawns, output, errors })
      },
      console: {
        log: (message) => output.push(message),
        error: (message) => errors.push(message)
      },
      setTimeout: (callback) => process.nextTick(callback),
      require: (name) => {
        if (name === 'path') return path;
        if (name === 'child_process') {
          return {
            spawn: () => {
              spawns++;
              const child = new EventEmitter();
              child.unref = () => {};
              return child;
            }
          };
        }
        if (name === 'http') {
          return {
            get: (url, callback) => {
              const req = new EventEmitter();
              req.setTimeout = () => {};
              const response = responses[attempts++];
              process.nextTick(() => {
                if (response instanceof Error) req.emit('error', response);
                else callback({ statusCode: response, resume: () => {} });
              });
              return req;
            }
          };
        }
        throw new Error(`Unexpected dependency: ${name}`);
      }
    };
    const source = fs.readFileSync(path.join(__dirname, '..', 'trigger.js'), 'utf8');
    vm.runInNewContext(source, context);
  });
}

test('starts the daemon once and retries while it is starting', async () => {
  const result = await runTrigger([new Error('connection refused'), new Error('connection refused'), 200]);
  assert.equal(result.spawns, 1);
  assert.equal(result.attempts, 3);
  assert.equal(result.code, 0);
  assert.deepEqual(result.output, ['{}']);
  assert.deepEqual(result.errors, []);
});

test('reports broker disconnection without blocking the hook', async () => {
  const result = await runTrigger([503]);
  assert.equal(result.spawns, 0);
  assert.equal(result.code, 0);
  assert.deepEqual(result.output, ['{}']);
  assert.match(result.errors[0], /HTTP 503/);
});
