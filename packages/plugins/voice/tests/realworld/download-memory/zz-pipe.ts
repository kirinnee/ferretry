// Throwaway: a child that does not read is killed while bytes wait for it. Does this program live on?
import { bunSpawn } from '@ferretry/kernel/host';
const spawn = bunSpawn({}, undefined, {}, { PATH: process.env.PATH ?? '' });
const child = spawn.start('sleep', ['100'], { stdin: 'pipe' } as never);
process.on('exit', code => console.log(`PIPE|exit ${String(code)}`));
await Bun.sleep(100);
for (let at = 0; at < 32; at += 1) child.write(new Uint8Array(65_536));
await Bun.sleep(100);
process.kill(child.pid, 'SIGKILL');
await Bun.sleep(1_000);
console.log('PIPE|alive one second after');
try { child.write(new Uint8Array(65_536)); console.log('PIPE|write after the end: nothing thrown'); } catch (error) { console.log(`PIPE|write after the end threw ${String(error)}`); }
await Bun.sleep(1_000);
console.log('PIPE|alive at the end');
