/** A stand-in daemon: starts `sh -c <program>` tied to itself, writes the program's pid to `<file>`, and waits to be killed. */
import { writeFileSync } from 'node:fs';
import type { ChildHandle } from '@ferretry/kernel/contract';
import { tiedSpawn } from '../../../../daemon/worker/tied-command.ts';

const [file, program] = process.argv.slice(2);
if (file === undefined || program === undefined) throw new Error('usage: tied-owner.ts <file> <program>');

const child = tiedSpawn(
  {
    run: async () => {
      throw new Error('not used');
    },
    start: (command, args) =>
      Bun.spawn([command, ...args], { stdout: 'ignore', stderr: 'ignore' }) as unknown as ChildHandle,
  },
  process.pid,
).start('sh', ['-c', program]);
writeFileSync(file, String(child.pid));
setInterval(() => undefined, 60_000);
