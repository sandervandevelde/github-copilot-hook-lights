const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const state = process.argv[2] || 'idle';
const PORT = 45678;

function notifyDaemon(retry = true) {
  const req = http.get(`http://127.0.0.1:${PORT}/${state}`, () => {
    finish();
  });

  req.on('error', () => {
    if (retry) {
      const daemon = spawn(process.execPath, [path.join(__dirname, 'towerlight-daemon.js')], {
        detached: true,
        stdio: 'ignore'
      });
      daemon.unref();
      setTimeout(() => notifyDaemon(false), 300);
    } else {
      finish();
    }
  });
}

function finish() {
  // GitHub Copilot hooks require valid JSON on stdout and exit code 0
  console.log('{}');
  process.exit(0);
}

notifyDaemon();