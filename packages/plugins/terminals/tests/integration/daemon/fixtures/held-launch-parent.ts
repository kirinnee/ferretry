import { join, resolve } from 'node:path';
import { defineState, type FerretId } from '@ferretry/kernel/contract';
import { createStatePort } from '../../../../../../core/kernel/host/state/state-port.ts';
import { createNodeHostFs } from '../../../../../../core/kernel/host/state/host-fs.ts';
import { HeldFiles } from '../../../../daemon/adapters/held-pipes/files.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import { hostSpawn, BunTmuxProcess } from '../support/host-spawn.ts';
import { hostProof, realClock } from '../support/held-fixture.ts';
const [root, socket, ferret] = process.argv.slice(2) as [string, string, FerretId];
const tree = defineState({ name: 'held-pipes', path: 'held-pipes/*', store: 'opaque', format: 1 });
const state = createStatePort({
  home: resolve(root, '../..'),
  pluginId: 'terminals',
  files: [tree],
  fs: createNodeHostFs(),
});
const tmux = new BunTmuxProcess('tmux', socket);
// Hold the launch reply after tmux accepted it: the caller never received a handle or its generation.
const service = new HeldPipes(
  hostSpawn,
  realClock,
  {
    execute: async args => {
      const result = await tmux.execute(args);
      if (args[0] === 'new-session' && result.code === 0) {
        console.log('pane-started');
        await new Promise<void>(() => undefined);
      }
      return result;
    },
  },
  new HeldFiles(state, tree, hostSpawn),
  hostProof,
  true,
  undefined,
  process.execPath,
);
setInterval(() => undefined, 1_000);
await service.launch({ ferret, cwd: root, command: [process.execPath, join(import.meta.dir, 'echo-child.ts')] });
