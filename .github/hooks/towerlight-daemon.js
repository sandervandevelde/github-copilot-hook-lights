const http = require('http');
const fs = require('fs');
const mqtt = require('mqtt');
const observeSession = require('./session-observer');

const MQTT_URL = 'mqtt://192.168.5.101:31883';
const TOPIC = 'egns/ais-demo/command';
const PORT = 45678;
const WAITING_DEBOUNCE_MS = 1500;
const ACTIVE_BY_STATE = { waiting: 8, running: 4, completed: 2, idle: 1 };

const client = mqtt.connect(MQTT_URL);
let waitingTimer = null;
let currentState = null;
let pendingTools = 0;
let observedLog = null;
let stopObserving = null;

function publishState(state) {
  if (!Object.hasOwn(ACTIVE_BY_STATE, state)) {
    console.error(`Unknown towerlight state: ${state}`);
    return;
  }
  currentState = state;
  if (client.connected) {
    const payload = JSON.stringify({ active: ACTIVE_BY_STATE[state] });
    client.publish(TOPIC, payload, { retain: true }, (error) => {
      if (error) {
        console.error(`Could not publish towerlight state: ${error.message}`);
      }
    });
  }
}

client.on('connect', () => {
  if (currentState !== null) {
    publishState(currentState);
  }
});
client.on('error', (error) => console.error(`MQTT connection error: ${error.message}`));

const server = http.createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 16384) req.destroy(new Error('Hook request is too large'));
  });
  req.on('error', (error) => console.error(`Towerlight request error: ${error.message}`));
  req.on('end', () => {
    try {
      const { sessionLog } = body ? JSON.parse(body) : {};
      if (sessionLog && sessionLog !== observedLog) {
        const stop = observeSession(sessionLog, publishState);
        if (stopObserving) stopObserving();
        stopObserving = stop;
        observedLog = sessionLog;
        clearTimeout(waitingTimer);
        waitingTimer = null;
        pendingTools = 0;
      }
    } catch (error) {
      console.error(`Could not attach Copilot session observer: ${error.message}`);
      res.writeHead(400);
      res.end('Could not attach session observer');
      return;
    }
    handleState(req, res);
  });
});

function handleState(req, res) {
  const state = req.url.replace('/', '');

  if (observedLog && ['tool-start', 'tool-end', 'waiting'].includes(state)) {
    // Permission events, not tool duration, determine waiting in SDK sessions.
  } else if (state === 'tool-start') {
    pendingTools++;
    if (pendingTools === 1) {
      waitingTimer = setTimeout(() => {
        waitingTimer = null;
        publishState('waiting');
      }, WAITING_DEBOUNCE_MS);
    }
  } else if (state === 'tool-end') {
    if (pendingTools > 0 && --pendingTools === 0) {
      clearTimeout(waitingTimer);
      waitingTimer = null;
      publishState('running');
    }
  } else if (state === 'waiting') {
    clearTimeout(waitingTimer);
    waitingTimer = setTimeout(() => {
      waitingTimer = null;
      publishState('waiting');
    }, WAITING_DEBOUNCE_MS);
  } else if (['running', 'completed', 'idle'].includes(state)) {
    clearTimeout(waitingTimer);
    waitingTimer = null;
    pendingTools = 0;
    publishState(state);
  }

  res.writeHead(client.connected ? 200 : 503);
  res.end('ok');
}

server.on('error', (error) => {
  console.error(`Towerlight server error: ${error.message}`);
  client.end(true);
  if (stopObserving) stopObserving();
});
server.listen(PORT, '127.0.0.1');

fs.watchFile(__filename, { interval: 1000 }, (current, previous) => {
  if (current.mtimeMs !== previous.mtimeMs || current.size !== previous.size) {
    console.error('Towerlight daemon code changed; the next hook will restart it.');
    if (stopObserving) stopObserving();
    client.end(true);
    process.exit(0);
  }
});
