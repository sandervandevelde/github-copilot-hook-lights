# Copilot tower light hooks

The repository hooks require Node.js and npm.

## Install npm packages

Run this command from the repository root when installing dependencies for the
first time or when `package.json` or `package-lock.json` has changed:

```powershell
npm --prefix .github/hooks install
```

To install exactly the dependency versions recorded in `package-lock.json`,
use:

```powershell
npm --prefix .github/hooks ci
```

Both commands create or update the `node_modules` directory under
`.github/hooks`. The hook commands are relative to the repository root.
Commands use Copilot's shell-free `exec` and `args` configuration so event
JSON on stdin is passed directly to Node.js rather than through a shell.
Restart the Copilot session after changing the configuration.

## How it works


The first hook starts a local daemon on `127.0.0.1:45678`. The daemon publishes
retained states to the MQTT broker and topic configured in
`towerlight-daemon.js`. When the broker is disconnected, it keeps the latest
state and publishes it after reconnecting. Hook failures are reported on
standard error; an offline broker makes the hook report HTTP 503 without
waiting for reconnection. If the local daemon cannot be reached, the hook
stops retrying after at most five seconds and lets Copilot continue.
Connecting does not publish a separate `connected` state.

MQTT messages are JSON: `waiting` publishes `{"active":8}`, `running`
publishes `{"active":4}`, `completed` publishes `{"active":2}`, and `idle`
publishes `{"active":1}`.

### State diagram

```mermaid
stateDiagram-v2
    [*] --> idle

    idle --> completed: session start / session.resume
    idle --> running: user prompt submitted
    idle --> waiting: unresolved question or permission

    completed --> running: user prompt submitted
    completed --> idle: session shutdown / session end
    completed --> waiting: unresolved question or permission

    running --> waiting: ask_user or permission requested
    running --> completed: agent stop / agentStop
    running --> idle: session shutdown / session end / chat cancelled

    waiting --> running: all questions and permissions resolved
    waiting --> idle: chat cancelled / session shutdown / session end
    waiting --> completed: agent stop / agentStop
```

The `completed` state means the agent turn has stopped and the session is
ready. The `running` state means a prompt or agent turn is active. The
`waiting` state means an `ask_user` question or permission is outstanding.
Subagent lifecycle events do not change the main-agent state or attach a
different session log.

### Event flow

```mermaid
sequenceDiagram
    participant Hook as Copilot hook
    participant Trigger as trigger.js
    participant Daemon as Tower light daemon
    participant Observer as Session observer
    participant Broker as MQTT broker

    Hook->>Trigger: hook event and optional session log
    alt Subagent hook
        Trigger-->>Hook: {}
    else Main-agent hook
        Trigger->>Daemon: POST /<state> with sessionLog
        Daemon->>Daemon: attach session log when it changes
        Daemon->>Observer: start or continue observing
        Observer-->>Daemon: completed, running, waiting, or idle
        Daemon->>Broker: publish retained {active: n}
        Broker-->>Daemon: publish acknowledgement
        Daemon-->>Trigger: 200 OK
        Trigger-->>Hook: {}
    end
```

When session-log observation is active, session events take precedence over
fallback hook timers. Fallback tool hooks are used only while no session log
is attached:

```mermaid
flowchart LR
    A[Hook receives event] --> B{Session log attached?}
    B -- Yes --> C[Observe session log]
    C --> D{Session event}
    D --> E[ask_user or permission: waiting after 150 ms]
    D --> F[resolved question or permission: running]
    D --> G[user prompt: running]
    D --> H[session/agent stop: completed]
    D --> I[session end/abort/cancellation: idle]
    B -- No --> J{Fallback hook}
    J --> K[tool-start: waiting after 1.5 s]
    J --> L[tool-end: running]
    J --> M[running/completed/idle: publish state]
```

The configured events publish `completed` when a session starts or the agent
stops its turn, `running` on prompt submission, and `idle` when the session
ends. A session can start only when its first prompt is submitted, so
`completed` may be followed immediately by `running`.
For SDK sessions, the daemon observes the current local session log:
starting an observer sets `completed`; a daemon code reload then restores
the previously saved state. The observer starts when a hook first attaches
a session log, not automatically when the workspace opens.
loading or resuming the observed session sets `completed` before a prompt;
pending permission requests show `waiting` after 150 milliseconds, approval
returns to `running`, and cancelling chat sets `idle`. Unanswered `ask_user`
questions also show `waiting`, including questions and permission requests
from subagents. The light returns to `running` only when all outstanding
questions and permissions are resolved. Subagent lifecycle hooks are ignored:
a subagent finishing must not mark the main agent as `completed` or attach
a different session log. Log contents are not published or sent anywhere.
Only the most recently attached session is tracked.
The SDK log format is not a stable public API; changes can require updating
`session-observer.js`. Observer errors are reported on standard error.
Temporary log-read errors are retried without detaching the observer.
Inspect `http://127.0.0.1:45678/status` for the attached session, read position,
recent lifecycle events, and MQTT publication status.

Without a session log in the hook input, outstanding tools show `waiting`
after 1.5 seconds as a fallback. That fallback cannot distinguish approval
prompts from long-running tools or detect chat cancellation.

Restart any existing tower light daemon after changing its code or hook
configuration so the new event handling takes effect.
The detached daemon survives restarting VS Code.
The daemon detects changes to `towerlight-daemon.js` or `session-observer.js`
and restarts immediately, preserving the observed session, log position, and
current state. It continues watching for session resumes without needing a
new prompt. Older daemons that exit and wait for a hook must be restarted
manually once to load this behavior.
Changing the topic does not remove retained messages already stored on the
previous MQTT topic.
