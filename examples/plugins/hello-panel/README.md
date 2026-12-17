# Hello Panel

A sample **added plugin**, both halves: a daemon route `GET /v1/hello-panel/time` that answers `{ now }`, and a panel on
`ferret.side` that asks it every 5 seconds and has a Refresh button.

Add it: copy this folder to `$FY_HOME/plugins/hello-panel`, then approve it (the daemon raises an ask with the full diff;
the yes needs your passkey). Nothing runs before that. The contract is [docs/plugin-loading.md](../../../docs/plugin-loading.md).

Show it: a layout that names a slot shows exactly what it lists, and the built-in layouts name every `ferret.side` panel,
so add this one by its qualified name: `fy layout set panels.ferret.side <the list>,hello-panel.time`.

`app/index.ts` has no imports on purpose: the client build is sealed and installs nothing. The folder has no `tsconfig.json`
on purpose too (Plugin Host refuses one that points elsewhere); the repo's own type-check settings for samples are
[`../tsconfig.json`](../tsconfig.json).
