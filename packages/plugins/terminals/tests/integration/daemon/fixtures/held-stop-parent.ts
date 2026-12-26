import { resolve } from 'node:path';
import { defineState, type FerretId } from '@ferretry/kernel/contract';
import { createStatePort } from '../../../../../../core/kernel/host/state/state-port.ts';
import { createNodeHostFs } from '../../../../../../core/kernel/host/state/host-fs.ts';
import { HeldFiles } from '../../../../daemon/adapters/held-pipes/files.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import { TmuxServerLauncher } from '../../../../daemon/adapters/tmux/server-launch.ts';
import { HELD_PIPE_LIMITS, type HeldPipe } from '../../../../contract/held-pipes.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
import { envSpawn, hostProof, realClock } from '../support/held-fixture.ts';
const [root, socket, ferret, generation] = process.argv.slice(2) as [string, string, FerretId, string];
const tree = defineState({ name: 'held-pipes', path: 'held-pipes/*', store: 'opaque', format: 1 });
const state = createStatePort({
  home: resolve(root, '../..'),
  pluginId: 'terminals',
  files: [tree],
  fs: createNodeHostFs(),
});
const tmux = new BunTmuxProcess('tmux', socket);
const service = new HeldPipes({
  clock: realClock,
  tmux,
  launcher: new TmuxServerLauncher({ tmux, spawn: envSpawn, socketPath: socket }),
  files: new HeldFiles(state, tree, envSpawn),
  proof: hostProof,
  supported: true,
  limits: { ...HELD_PIPE_LIMITS, stopGraceMs: 1_000, watchEveryMs: 20 },
});
let pipe: HeldPipe | undefined;
for (;;) {
  const result = await service.reattach(ferret, { generation, offset: 0 });
  if (result.ok && result.value?.kind === 'held') {
    pipe = result.value;
    break;
  }
  await Bun.sleep(5);
}
console.log('ready');
await Bun.stdin.stream().getReader().read();
await pipe.stop();
