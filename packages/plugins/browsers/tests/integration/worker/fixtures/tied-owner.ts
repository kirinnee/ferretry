/**
 * A stand-in daemon: starts `<program> <args…>` through the KERNEL's own spawn wrapper (`restrictSpawn` over the real
 * adapter, with `tied: true`), writes the program's pid to `<file>`, and waits to be killed.
 */
import { writeFileSync } from 'node:fs';
import { bunSpawn, restrictSpawn } from '@ferretry/kernel/host';

const [file, program, ...args] = process.argv.slice(2);
if (file === undefined || program === undefined) throw new Error('usage: tied-owner.ts <file> <program> [args…]');

const spawn = restrictSpawn('browsers', [program], bunSpawn(process.env as Record<string, string>));
const child = spawn.start(program, args, { tied: true });
writeFileSync(file, String(child.pid));
setInterval(() => undefined, 60_000);
