import { HeldWriter } from '../../../../daemon/adapters/held-pipes/writer.ts';
import { hostSpawn } from '../support/host-spawn.ts';
let writerPid = 0;
const spawn = {
  ...hostSpawn,
  start: (...args: Parameters<typeof hostSpawn.start>) => {
    const child = hostSpawn.start(...args);
    writerPid = child.pid;
    return child;
  },
};
const writer = new HeldWriter(
  spawn,
  process.argv[2] as string,
  process.argv[3] as string,
  { maxBytes: 2_000_000, maxMessages: 2, maxMessageBytes: 1_000_000 },
  process.execPath,
);
if (!(await writer.ready)) throw new Error('writer did not acquire the lock');
writer.send('x'.repeat(1_000_000));
process.stdout.write(`${writerPid}\n`);
setInterval(() => undefined, 1_000);
