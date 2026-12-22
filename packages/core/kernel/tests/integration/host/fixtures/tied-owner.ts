/** A stand-in daemon: starts `<program> <args…>` tied to itself through the kernel's wrapper, writes the pid to `<file>`, waits to be killed. */
import { writeFileSync } from 'node:fs';
import { bunSpawn } from '../../../../host/adapters/process.ts';
import { restrictSpawn } from '../../../../host/permissions.ts';

const [file, program, ...args] = process.argv.slice(2);
if (file === undefined || program === undefined) throw new Error('usage: tied-owner.ts <file> <program> [args…]');

// What the plugin asks the child's environment to be, over the daemon's own.
const childEnv = process.env.TIED_CHILD_ENV;
const child = restrictSpawn('tied-owner', [program], bunSpawn(process.env as Record<string, string>)).start(
  program,
  args,
  { tied: true, ...(childEnv === undefined ? {} : { env: JSON.parse(childEnv) as Record<string, string> }) },
);
writeFileSync(file, String(child.pid));
setInterval(() => undefined, 60_000);
