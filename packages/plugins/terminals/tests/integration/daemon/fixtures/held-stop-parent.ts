import { resolve } from 'node:path';
import { defineState, type FerretId } from '@ferretry/kernel/contract';
import { createStatePort } from '../../../../../../core/kernel/host/state/state-port.ts';
import { createNodeHostFs } from '../../../../../../core/kernel/host/state/host-fs.ts';
import { HeldFiles } from '../../../../daemon/adapters/held-pipes/files.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import { HELD_PIPE_LIMITS, type HeldPipe } from '../../../../contract/held-pipes.ts';
import { hostSpawn, BunTmuxProcess } from '../support/host-spawn.ts';
import { hostProof, realClock } from '../support/held-fixture.ts';
const [root, socket, ferret, generation] = process.argv.slice(2) as [string, string, FerretId, string];
const tree = defineState({ name: 'held-pipes', path: 'held-pipes/*', store: 'opaque', format: 1 });
const state = createStatePort({
  home: resolve(root, '../..'),
  pluginId: 'terminals',
  files: [tree],
  fs: createNodeHostFs(),
});
const service = new HeldPipes(
  hostSpawn,
  realClock,
  new BunTmuxProcess('tmux', socket),
  new HeldFiles(state, tree, hostSpawn),
  hostProof,
  true,
  { ...HELD_PIPE_LIMITS, stopGraceMs: 1_000, watchEveryMs: 20 },
  process.execPath,
);
let pipe: HeldPipe | undefined;
for (;;) {
  const result = await service.reattach(ferret, { generation, offset: 0 });
  if (result.ok) {
    pipe = result.value;
    break;
  }
  await Bun.sleep(5);
}
if (pipe === undefined) throw new Error('generation not found');
console.log('ready');
await Bun.stdin.stream().getReader().read();
await pipe.stop();
