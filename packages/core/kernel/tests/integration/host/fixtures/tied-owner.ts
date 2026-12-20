/** A stand-in daemon: starts `<program> <args…>` tied to itself through the kernel's wrapper, writes the pid to `<file>`, waits to be killed. */
import { writeFileSync } from 'node:fs';
import { bunSpawn } from '../../../../host/adapters/process.ts';
import { restrictSpawn } from '../../../../host/permissions.ts';

const [file, program, ...args] = process.argv.slice(2);
if (file === undefined || program === undefined) throw new Error('usage: tied-owner.ts <file> <program> [args…]');

const child = restrictSpawn('tied-owner', [program], bunSpawn(process.env as Record<string, string>)).start(
  program,
  args,
  { tied: true },
);
writeFileSync(file, String(child.pid));
setInterval(() => undefined, 60_000);
