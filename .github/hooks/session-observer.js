const fs = require('fs');
const { StringDecoder } = require('string_decoder');

module.exports = function observeSession(filename, publishState) {
  let offset = fs.statSync(filename).size;
  let remainder = '';
  let decoder = new StringDecoder('utf8');
  let waitingTimer = null;
  const permissions = new Set();

  function reset(state) {
    clearTimeout(waitingTimer);
    waitingTimer = null;
    permissions.clear();
    publishState(state);
  }

  function handle(event) {
    if (event.agentId) return;
    const data = event.data || {};
    if (event.type === 'permission.requested') {
      permissions.add(data.requestId);
      if (waitingTimer === null) {
        waitingTimer = setTimeout(() => {
          waitingTimer = null;
          if (permissions.size > 0) publishState('waiting');
        }, 150);
      }
    } else if (event.type === 'permission.completed') {
      const removed = permissions.delete(data.requestId);
      if (data.result && data.result.kind === 'cancelled') {
        reset('idle');
      } else if (removed && permissions.size === 0) {
        clearTimeout(waitingTimer);
        waitingTimer = null;
        publishState('running');
      }
    } else if (event.type === 'abort' || event.type === 'session.shutdown') {
      reset('idle');
    } else if (event.type === 'user.message') {
      reset('running');
    } else if (event.type === 'hook.start' && data.hookType === 'agentStop') {
      reset('completed');
    } else if (event.type === 'hook.start' && data.hookType === 'sessionEnd') {
      reset('idle');
    }
  }

  const timer = setInterval(() => {
    let fd;
    try {
      fd = fs.openSync(filename, 'r');
      const size = fs.fstatSync(fd).size;
      if (size < offset) {
        offset = 0;
        remainder = '';
        decoder = new StringDecoder('utf8');
        reset('idle');
      }
      const buffer = Buffer.alloc(Math.min(65536, size - offset));
      if (buffer.length === 0) return;
      const count = fs.readSync(fd, buffer, 0, buffer.length, offset);
      offset += count;
      remainder += decoder.write(buffer.subarray(0, count));
      let newline;
      while ((newline = remainder.indexOf('\n')) !== -1) {
        const line = remainder.slice(0, newline);
        remainder = remainder.slice(newline + 1);
        if (line.trim()) handle(JSON.parse(line));
      }
    } catch (error) {
      console.error(`Could not observe Copilot session: ${error.message}`);
      clearInterval(timer);
      reset('idle');
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }, 100);

  return () => {
    clearInterval(timer);
    clearTimeout(waitingTimer);
  };
};
