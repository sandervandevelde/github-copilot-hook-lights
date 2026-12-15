const http = require('http');
const mqtt = require('mqtt'); // Run: npm install mqtt in ~/.github/hooks

const MQTT_URL = 'mqtt://192.168.5.101:31883';
const TOPIC = 'vscode/github/copilot/state';
const PORT = 45678;
const WAITING_DEBOUNCE_MS = 1500;

const client = mqtt.connect(MQTT_URL);
let waitingTimer = null;

function publishState(state) {
  if (client.connected) {
    client.publish(TOPIC, state, { retain: true });
  }
}

const server = http.createServer((req, res) => {
  const state = req.url.replace('/', '');
  
  clearTimeout(waitingTimer);

  if (state === 'waiting') {
    // Delay 'waiting' so auto-approved tools don't flash the yellow light
    waitingTimer = setTimeout(() => {
      publishState('waiting');
    }, WAITING_DEBOUNCE_MS);
  } else if (['running', 'completed', 'idle'].includes(state)) {
    publishState(state);
  }

  res.writeHead(200);
  res.end('ok');
});

server.listen(PORT, '127.0.0.1');

client.publish(TOPIC, 'connected', { retain: true });
