import { join, resolve } from 'node:path';
import { fenced } from '@ferretry/core-ferrets/contract/testing';
import { defineState, type FerretId } from '@ferretry/kernel/contract';
import { createStatePort } from '../../../../../../core/kernel/host/state/state-port.ts';
import { createNodeHostFs } from '../../../../../../core/kernel/host/state/host-fs.ts';
import { HeldFiles } from '../../../../daemon/adapters/held-pipes/files.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import { TmuxServerLauncher } from '../../../../daemon/adapters/tmux/server-launch.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
import { envSpawn, heldEnv, hostProof, realClock } from '../support/held-fixture.ts';
const [root, socket, ferret] = process.argv.slice(2) as [string, string, FerretId];
const tree = defineState({ name: 'held-pipes', path: 'held-pipes/*', store: 'opaque', format: 1 });
const state = createStatePort({
  home: resolve(root, '../..'),
  pluginId: 'terminals',
  files: [tree],
  fs: createNodeHostFs(),
});
const tmux = new BunTmuxProcess('tmux', socket);
const real = new TmuxServerLauncher({
  tmux,
  spawn: envSpawn,
  socketPath: socket,
  locate: async name => Bun.which(name) ?? undefined,
});
// Hold the launch reply after tmux accepted it: the caller never received a handle or its generation.
const service = new HeldPipes({
  clock: realClock,
  tmux,
  launcher: {
    launch: async request => {
      const result = await real.launch(request);
      if (result.ok) {
        console.log('pane-started');
        await new Promise<void>(() => undefined);
      }
      return result;
    },
  },
  files: new HeldFiles(state, tree, envSpawn),
  proof: hostProof,
  supported: true,
  which: async name => Bun.which(name) ?? undefined,
});
setInterval(() => undefined, 1_000);
await service.launch({
  ferret,
  cwd: fenced(root),
  command: [process.execPath, join(import.meta.dir, 'echo-child.ts')],
  env: heldEnv(),
});
