const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

function createDaemon(timers = { setTimeout, clearTimeout }) {
  const client = new EventEmitter();
  const publications = [];
  client.connected = false;
  client.publish = (topic, state, options, callback) => {
    publications.push({ topic, state, options });
    callback();
  };

  let handleRequest;
  const server = { listen: () => {} };
  const context = {
    require: (name) => {
      if (name === 'http') {
        return { createServer: (handler) => { handleRequest = handler; return server; } };
      }
      if (name === 'mqtt') {
        return { connect: () => client };
      }
      throw new Error(`Unexpected dependency: ${name}`);
    },
    console,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'towerlight-daemon.js'), 'utf8');
  vm.runInNewContext(source, context);

  function request(state) {
    let status;
    handleRequest({ url: `/${state}` }, {
      writeHead: (code) => { status = code; },
      end: () => {}
    });
    return status;
  }

  return { client, publications, request };
}

test('publishes the latest state after connecting and reconnecting', () => {
  const { client, publications, request } = createDaemon();

  assert.equal(request('running'), 503);
  assert.equal(request('completed'), 503);
  assert.equal(publications.length, 0);

  client.connected = true;
  client.emit('connect');
  assert.equal(publications.at(-1).state, 'completed');
  assert.equal(publications.at(-1).options.retain, true);

  assert.equal(request('running'), 200);
  assert.equal(publications.at(-1).state, 'running');

  client.connected = false;
  assert.equal(request('idle'), 503);
  client.connected = true;
  client.emit('connect');
  assert.equal(publications.at(-1).state, 'idle');
});

test('does not publish a connection state on startup or reconnect', () => {
  const { client, publications, request } = createDaemon();

  client.connected = true;
  client.emit('connect');
  assert.equal(publications.length, 0);

  request('running');
  client.connected = false;
  client.connected = true;
  client.emit('connect');

  assert.deepEqual(publications.map(({ state }) => state), ['running', 'running']);
});

test('keeps waiting for a parallel tool after another finishes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, publications, request } = createDaemon();
  client.connected = true;

  request('running');
  request('tool-start');
  request('tool-start');
  request('tool-end');
  t.mock.timers.tick(1500);
  assert.deepEqual(publications.map(({ state }) => state), ['running', 'waiting']);

  request('tool-end');
  assert.deepEqual(publications.map(({ state }) => state), ['running', 'waiting', 'running']);
});

test('cancels the waiting timer when all tools finish or the turn stops', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, publications, request } = createDaemon();
  client.connected = true;

  request('tool-start');
  request('tool-end');
  t.mock.timers.tick(1500);
  assert.deepEqual(publications.map(({ state }) => state), ['running']);

  request('tool-start');
  request('completed');
  request('tool-end');
  t.mock.timers.tick(1500);
  assert.deepEqual(publications.map(({ state }) => state), ['running', 'completed']);
});

test('tracks both successful and failed tool completions', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'towerlight.json'), 'utf8'));
  assert.equal(config.hooks.preToolUse[0].args.at(-1), 'tool-start');
  assert.equal(config.hooks.postToolUse[0].args.at(-1), 'tool-end');
  assert.equal(config.hooks.postToolUseFailure[0].args.at(-1), 'tool-end');
});
