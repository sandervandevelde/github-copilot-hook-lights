const fs = require('fs');
const { StringDecoder } = require('string_decoder');

module.exports = function observeSession(filename, publishState, startOffset) {
  let offset = startOffset === undefined ? fs.statSync(filename).size : startOffset;
  let remainder = '';
  let decoder = new StringDecoder('utf8');
  let waitingTimer = null;
  let lastError = null;
  let lastParseError = null;
  const lifecycleEvents = [];
  const permissions = new Set();
  const questions = new Set();

  function scheduleWaiting() {
    if (waitingTimer === null) {
      waitingTimer = setTimeout(() => {
        waitingTimer = null;
        if (permissions.size > 0 || questions.size > 0) publishState('waiting');
      }, 150);
    }
  }

  function resumeIfReady(removed) {
    if (removed && permissions.size === 0 && questions.size === 0) {
      clearTimeout(waitingTimer);
      waitingTimer = null;
      publishState('running');
    }
  }

  function reset(state) {
    clearTimeout(waitingTimer);
    waitingTimer = null;
    permissions.clear();
    questions.clear();
    publishState(state);
  }

  function handle(event) {
    const data = event.data || {};
    if (event.type === 'tool.execution_start' && data.toolName === 'ask_user') {
      questions.add(data.toolCallId);
      scheduleWaiting();
      return;
    }
    if (event.type === 'tool.execution_complete' && questions.has(data.toolCallId)) {
      resumeIfReady(questions.delete(data.toolCallId));
      return;
    }
    if (event.type === 'permission.requested') {
      permissions.add(data.requestId);
      scheduleWaiting();
      return;
    }
    if (event.type === 'permission.completed') {
      const removed = permissions.delete(data.requestId);
      if (!event.agentId && data.result && data.result.kind === 'cancelled') {
        reset('idle');
      } else {
        resumeIfReady(removed);
      }
      return;
    }
    if (event.agentId || (data.input && (data.input.agentId || data.input.parentAgentId))) return;
    if (['session.start', 'session.resume', 'session.shutdown', 'abort'].includes(event.type)) {
      lifecycleEvents.push({ type: event.type, timestamp: event.timestamp });
      if (lifecycleEvents.length > 10) lifecycleEvents.shift();
    }
    if (event.type === 'session.start' || event.type === 'session.resume') {
      reset('completed');
    } else if (event.type === 'abort' || event.type === 'session.shutdown') {
      reset('idle');
    } else if (event.type === 'user.message') {
      reset('running');
    } else if (event.type === 'hook.start' && ['sessionStart', 'agentStop'].includes(data.hookType)) {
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
      if (buffer.length === 0) {
        lastError = null;
        return;
      }
      const count = fs.readSync(fd, buffer, 0, buffer.length, offset);
      offset += count;
      remainder += decoder.write(buffer.subarray(0, count));
      let newline;
      while ((newline = remainder.indexOf('\n')) !== -1) {
        const line = remainder.slice(0, newline);
        remainder = remainder.slice(newline + 1);
        if (line.trim()) {
          try {
            handle(JSON.parse(line));
          } catch (error) {
            lastParseError = error.message;
            console.error(`Could not parse Copilot session event: ${error.message}`);
          }
        }
      }
      lastError = null;
    } catch (error) {
      if (lastError !== error.message) {
        console.error(`Could not observe Copilot session; retrying: ${error.message}`);
      }
      lastError = error.message;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }, 100);

  const stop = () => {
    clearInterval(timer);
    clearTimeout(waitingTimer);
  };
  stop.getOffset = () => offset - Buffer.byteLength(remainder) -
    (decoder.lastNeed ? decoder.lastTotal - decoder.lastNeed : 0);
  stop.getStatus = () => ({
    offset, lastError, lastParseError, pendingPermissions: permissions.size,
    pendingQuestions: questions.size, lifecycleEvents
  });
  publishState('completed');
  return stop;
};
