# Added daemon hooks

An added plugin's approved daemon version owns its commands, tools and recurring jobs together.
Saving a folder changes none of them. The owner approves the exact source hash; the built child must
say ready before its hooks replace the old version. A failed candidate keeps the old hooks. Stopping,
removing or parking a plugin removes its hooks and cancels its job timers.

An added command starts with `x-<plugin-id>`. An added tool starts with the plugin id, with hyphens
changed to underscores, followed by `_`. These names cannot replace built-in commands or tools.
Tool names that collide with another running added plugin are refused before the old version changes.

Declare hooks as data in `manifest.ts`:

```ts
import { definePlugin, tool, verb } from '@ferretry/kernel/manifest';
import { cap } from '@ferretry/core-gate/contract';

export default definePlugin({
  id: 'standup',
  title: 'Standup',
  version: '1.0.0',
  api: 5,
  core: false,
  kinds: ['command', 'tool'],
  author: 'you',
  describe: 'A daily standup helper.',
  whatChanged: 'First version.',
  actions: {
    cli: [verb('x-standup today', { summary: 'Read today', args: [], options: [] })],
    agentTools: [
      tool('standup_read', {
        minimum: 'authenticated',
        caller: 'any',
        capability: cap('fleet', 'use'),
        audit: { skip: 'example declaration; Plugin Host audits the actual bridge' },
        guard: 'secrets',
        op: 'read',
        summary: 'Read the standup',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      }),
    ],
  },
  jobs: [{ id: 'refresh', everyMs: 60_000 }],
});
```

The daemon half implements these names in its default export:

```ts
export default {
  commands: {
    'x-standup today': ({ args, options }) => ({ code: 0, out: 'Ready for standup\n', err: '' }),
  },
  tools: { standup_read: input => ({ text: 'Ready for standup' }) },
  jobs: {
    refresh: async () => {
      /* refresh this plugin's own data */
    },
  },
};
```

Commands receive parsed positional arguments and options and return `{ code, out, err }`.
Tools receive JSON input and return `{ text, isError?, data? }`. The published JSON Schema describes
the input; the plugin validates it inside its own process. Jobs take no arguments; the next interval starts after the
previous run settles, so a slow job never overlaps itself. Intervals are between one second and one day.

The MCP provider discovers tools through `plugin_tools_list` and invokes them through
`plugin_tool_call`. Both fixed bridges use the normal kernel tool door, its grants, audit and output
masking. Listing gives no lasting authority: every invocation checks the current live declaration
again. Calls carry arguments, without the caller's credential or daemon environment.

## Optional Linux OS limits

Limits are off by default. To require them for one approved version, add this to its manifest:

```ts
osLimits: true,
limits: {
  memoryMiB: 256,
  folders: [{ path: '/srv/standup', write: false }],
},
```

`osLimits: true` without `limits` means 512 MiB and no extra folders. Linux's cgroup-v2 memory
controller and a user systemd manager enforce the memory ceiling, with swap disabled. Bubblewrap
creates mount and PID namespaces. The host runner is embedded code and the approved entry arrives as a checked in-memory
snapshot. The empty host working folder and installed runtime directories are read-only; `/proc`, a minimal `/dev` and a private `/tmp` support the runtime.
Extra folders are read-only unless `write: true`. The namespace retains ordinary network access.

A missing runtime, controller, manager, namespace facility or declared folder fails startup; requested
limits never fall back to an unrestricted launch. The previous version remains available. Canonical
folder sources are checked before launch; path replacement in the interval before the OS mounts them
is a residual limitation. Limits do not change how much the owner must trust a plugin's author.
