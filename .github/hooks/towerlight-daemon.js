const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');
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
let lastPublication = null;

function publishState(state) {
  if (!Object.hasOwn(ACTIVE_BY_STATE, state)) {
    console.error(`Unknown towerlight state: ${state}`);
    return;
  }
  currentState = state;
  if (client.connected) {
    const payload = JSON.stringify({ active: ACTIVE_BY_STATE[state] });
    const publication = { state, timestamp: new Date().toISOString(), error: null, acknowledged: false };
    lastPublication = publication;
    client.publish(TOPIC, payload, { retain: true }, (error) => {
      if (error) {
        publication.error = error.message;
        console.error(`Could not publish towerlight state: ${error.message}`);
      } else {
        publication.acknowledged = true;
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

if (process.argv[2]) {
  observedLog = process.argv[2];
  const offset = Number(process.argv[4]);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('Invalid session observer restart offset');
  }
  stopObserving = observeSession(observedLog, publishState, offset);
}
if (process.argv[3]) publishState(process.argv[3]);

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      state: currentState,
      mqttConnected: client.connected,
      lastPublication,
      sessionLog: observedLog,
      observer: stopObserving ? stopObserving.getStatus() : null
    }));
    return;
  }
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

const watchedFiles = [__filename, require.resolve('./session-observer')];
let restarting = false;
for (const filename of watchedFiles) {
  fs.watchFile(filename, { interval: 1000 }, (current, previous) => {
    if (!restarting && (current.mtimeMs !== previous.mtimeMs || current.size !== previous.size)) {
      restarting = true;
      console.error('Towerlight code changed; restarting with the current session observer.');
      const offset = stopObserving ? stopObserving.getOffset() : 0;
      if (stopObserving) stopObserving();
      for (const watched of watchedFiles) fs.unwatchFile(watched);
      clearTimeout(waitingTimer);
      client.end(true);
      server.close(() => {
        const daemon = spawn(process.execPath,
          [__filename, observedLog || '', currentState || '', String(offset)],
          { detached: true, stdio: 'ignore' });
        daemon.on('error', (error) => {
          console.error(`Could not restart towerlight daemon: ${error.message}`);
          process.exit(1);
        });
        daemon.on('spawn', () => {
          daemon.unref();
          process.exit(0);
        });
      });
    }
  });
}
