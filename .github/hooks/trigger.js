const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const state = process.argv[2] || 'idle';
const PORT = 45678;
const MAX_ATTEMPTS = 20;
const NOTIFICATION_TIMEOUT_MS = 5000;
let sessionLog;
try {
  const input = process.stdin.isTTY ? '' : fs.readFileSync(0, 'utf8').trim();
  if (input) {
    const event = JSON.parse(input);
    if (event.agentId || event.parentAgentId) {
      finish();
      return;
    }
    const sessionId = event.sessionId || event.session_id;
    sessionLog = event.transcriptPath || event.transcript_path;
    if (!sessionLog && typeof sessionId === 'string' && /^[a-zA-Z0-9-]+$/.test(sessionId)) {
      sessionLog = path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'),
        'session-state', sessionId, 'events.jsonl');
    }
  }
} catch (error) {
  console.error(`Could not read Copilot hook input: ${error.message}`);
}

function notifyDaemon(attempt = 0) {
  const req = http.request(`http://127.0.0.1:${PORT}/${state}`, { method: 'POST' }, (res) => {
    res.resume();
    if (res.statusCode !== 200) {
      finish(`Towerlight daemon returned HTTP ${res.statusCode}; state may not be published yet.`);
    } else {
      finish();
    }
  });

  req.setTimeout(1000, () => req.destroy(new Error('Daemon request timed out')));
  req.on('error', (error) => {
    if (attempt === 0) {
      const daemon = spawn(process.execPath, [path.join(__dirname, 'towerlight-daemon.js')], {
        detached: true,
        stdio: 'ignore'
      });
      daemon.on('error', (spawnError) => finish(`Could not start towerlight daemon: ${spawnError.message}`));
      daemon.unref();
    }

    if (attempt < MAX_ATTEMPTS) {
      setTimeout(() => notifyDaemon(attempt + 1), 100);
    } else {
      finish(`Could not reach towerlight daemon: ${error.message}`);
    }
  });
  req.end(JSON.stringify({ sessionLog }));
}

function finish(error) {
  if (error) {
    console.error(error);
  }
  // GitHub Copilot hooks require valid JSON on stdout and exit code 0
  console.log('{}');
  process.exit(0);
}

setTimeout(() => finish('Timed out notifying towerlight daemon; state may not be published yet.'),
  NOTIFICATION_TIMEOUT_MS);
notifyDaemon();