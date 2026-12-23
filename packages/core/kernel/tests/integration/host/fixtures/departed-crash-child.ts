/**
 * One look of the private-file ledger in a process of its own, ended by SIGKILL at the disk step it is told
 * (`departed-crash-child.ts <home> <step> <file>...`). A whole-file write counts four steps, so a kill also lands on a
 * half-written temp file, on a whole one, and between the rename and what follows it.
 */
import { writeSync } from 'node:fs';
import { nodeFs, type HostFs } from '../../../../host/adapters/node-fs.ts';
import { departedStore } from '../../../../host/fence-departed.ts';
import { identityKey, type IndexedPlace } from '../../../../host/fence-index.ts';

const [home, stepText, ...files] = process.argv.slice(2) as [string, string, ...string[]];
const last = Number(stepText);
const disk = nodeFs(() => crypto.randomUUID());
let step = 0;
const tick = (): void => {
  if (step === last) process.kill(process.pid, 'SIGKILL');
  step += 1;
};
const dying: HostFs = {
  ...disk,
  mkdirp: async (path, mode) => {
    tick();
    await disk.mkdirp(path, mode);
  },
  unlink: async path => {
    tick();
    await disk.unlink(path);
    tick();
  },
  writeAtomic: async (path, data, mode = 0o600) => {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    const temp = `${path}.${crypto.randomUUID()}.tmp`;
    tick();
    await disk.writeNew(temp, bytes.slice(0, Math.floor(bytes.length / 2)), mode);
    tick();
    await disk.unlink(temp);
    await disk.writeNew(temp, bytes, mode);
    tick();
    await disk.rename(temp, path);
    tick();
  },
  openDirectory: async path => {
    const folder = await disk.openDirectory(path);
    return {
      ...folder,
      sync: async () => {
        tick();
        await folder.sync();
      },
    };
  },
};
const rows: IndexedPlace[] = [];
for (const path of files) {
  const id = await disk.identity(path);
  if (id === undefined) throw new Error('missing fixture');
  rows.push({ ...id, key: identityKey(id), path });
}
const store = departedStore(dying, home, sentence => void writeSync(1, `told: ${sentence}\n`));
await store.hold(rows, ['state/holder/*']);
writeSync(1, `answered ${step}\n`);
