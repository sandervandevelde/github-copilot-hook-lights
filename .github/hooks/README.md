# Copilot tower light hooks

The repository hooks require Node.js and the `mqtt` package. If dependencies
are missing, run `npm install` in this directory. The hook commands are
relative to the repository root.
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
when the agent stops its turn, and `idle` when the session ends. While tools
are outstanding, `waiting` is published after a 1.5-second delay; the light
returns to `running` when all tools have finished or failed. This is an
approximation: the hooks cannot distinguish a pending confirmation from a
tool that is already running. A long-running tool can therefore also show
`waiting`.

Restart any existing tower light daemon after changing its code or hook
configuration so the new event handling takes effect.

Run the focused tests with `npm test` in this directory.
