const http = require('http');
const mqtt = require('mqtt');

const MQTT_URL = 'mqtt://192.168.5.101:31883';
const TOPIC = 'vscode/github/copilot/state';
const PORT = 45678;
const WAITING_DEBOUNCE_MS = 1500;

const client = mqtt.connect(MQTT_URL);
let waitingTimer = null;
let currentState = null;
let pendingTools = 0;

function publishState(state) {
  currentState = state;
  if (client.connected) {
    client.publish(TOPIC, state, { retain: true }, (error) => {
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
  const state = req.url.replace('/', '');

  if (state === 'tool-start') {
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
});

server.listen(PORT, '127.0.0.1');
