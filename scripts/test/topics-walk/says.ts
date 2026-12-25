/** What the daemon itself says about chosen plugins (on or off or absent), per build, on a copy of a home. bun says.ts --builds <root>,<root> --home <fy-home> --out <dir> --ids loops,board,agenda,topics */
import { cp, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { boot, call, rigOf } from './lib.ts';
const arg = (n: string): string => process.argv[process.argv.indexOf(`--${n}`) + 1] ?? '';
const out = resolve(arg('out'));
await mkdir(join(out, 'user-home'), { recursive: true });
await cp(resolve(arg('home')), join(out, 'fy-home'), { recursive: true });
const rig = rigOf(out);
for (const tree of arg('builds')
  .split(',')
  .map(t => resolve(t))) {
  const d = await boot(rig, tree);
  const r = await call(d, 'GET', '/v1/plugins');
  const entries = (r.json?.plugins ?? []) as { id: string; on?: boolean }[];
  const says = arg('ids')
    .split(',')
    .map(id => `${id}=${String(entries.find(e => e.id === id)?.on ?? 'absent')}`);
  console.log(
    `SAYS ${tree.split('/').pop()}: ${says.join(' ')} (of ${String(entries.length)} plugins listed, ${String(entries.filter(e => e.on === true).length)} on)`,
  );
  await d.stop();
}
