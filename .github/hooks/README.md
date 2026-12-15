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

## How it works

Both commands create or update the `node_modules` directory under
`.github/hooks`. The hook commands are relative to the repository root.
Commands use Copilot's shell-free `exec` and `args` configuration so event
JSON on stdin is passed directly to Node.js rather than through a shell.
Restart the Copilot session after changing the configuration.

The first hook starts a local daemon on `127.0.0.1:45678`. The daemon publishes
retained states to the MQTT broker and topic configured in
`towerlight-daemon.js`. When the broker is disconnected, it keeps the latest
state and publishes it after reconnecting. Hook failures are reported on
standard error without blocking Copilot.
Connecting does not publish a separate `connected` state.

The configured events publish `running` on prompt submission, `completed`
when the agent stops its turn, and `idle` when the session ends.
For SDK sessions, the daemon observes the current local session log:
pending permission requests show `waiting` after 150 milliseconds, approval
returns to `running`, and cancelling chat sets `idle`. Log contents are not
published or sent anywhere. Only the most recently attached session is tracked.
The SDK log format is not a stable public API; changes can require updating
`session-observer.js`. Observer errors are reported on standard error.

Without a session log in the hook input, outstanding tools show `waiting`
after 1.5 seconds as a fallback. That fallback cannot distinguish approval
prompts from long-running tools or detect chat cancellation.

Restart any existing tower light daemon after changing its code or hook
configuration so the new event handling takes effect.
The detached daemon survives restarting VS Code.
