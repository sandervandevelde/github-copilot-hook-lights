const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const state = process.argv[2] || 'idle';
const PORT = 45678;
const MAX_ATTEMPTS = 20;

function notifyDaemon(attempt = 0) {
  const req = http.get(`http://127.0.0.1:${PORT}/${state}`, (res) => {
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
}

function finish(error) {
  if (error) {
    console.error(error);
  }
  // GitHub Copilot hooks require valid JSON on stdout and exit code 0
  console.log('{}');
  process.exit(0);
}

notifyDaemon();