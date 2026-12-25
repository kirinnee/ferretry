/**
 * DATA WALK OF ROUND S1, row 3 (geary): plugins.yaml written by the NEW switch, read by the OLD build.
 *   3a  the filled home (work on = Board, Agenda, Topics): in NEW, Agenda off by the switch route, restart, stop; OLD starts and says what it runs; Agenda on again by the
 *       switch; OLD again. Printed: plugins.yaml after each step and what each daemon SAYS about board, agenda, topics, loops.
 *   3b  a fresh home with work OFF: in NEW Board on by the switch route (withNeeds off first); OLD must say Board on, Agenda and Topics off.
 *   bun scripts/test/topics-walk/s1rows.ts --old <root> --new <root> --home <filled fy-home> --out <dir>
 */
import { cp, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { boot, call, makeRig, rigOf, seedFerret, type Rig } from './lib.ts';
import { countHome } from './counts.ts';

const arg = (n: string): string => process.argv[process.argv.indexOf(`--${n}`) + 1] ?? '';
const OLD = resolve(arg('old'));
const NEW = resolve(arg('new'));
const FROM = resolve(arg('home'));
const OUT = resolve(arg('out'));
await mkdir(OUT, { recursive: true });
const say = (t: string): void => console.log(t);
const ids = ['board', 'agenda', 'topics', 'loops'];
const says = async (
  rig: Rig,
  tree: string,
  tag: string,
  then?: (d: Awaited<ReturnType<typeof boot>>) => Promise<void>,
): Promise<void> => {
  const d = await boot(rig, tree);
  const r = await call(d, 'GET', '/v1/plugins');
  const entries = (r.json?.plugins ?? []) as { id: string; on?: boolean }[];
  say(`SAYS ${tag}: ${ids.map(id => `${id}=${String(entries.find(e => e.id === id)?.on ?? 'absent')}`).join(' ')}`);
  if (then !== undefined) await then(d);
  await d.stop();
};
const file = async (rig: Rig): Promise<string> =>
  JSON.stringify(await readFile(join(rig.home, 'config/plugins.yaml'), 'utf8').catch(() => '(none)'));
const sw = async (
  d: Awaited<ReturnType<typeof boot>>,
  id: string,
  to: 'on' | 'off',
  extra: Record<string, unknown> = {},
): Promise<string> => {
  const r = await call(d, 'POST', '/v1/plugins/switch', { id, to, ...extra });
  return `${String(r.status)} ${r.text.slice(0, 220)}`;
};

// 3a
{
  const root = join(OUT, 'row3a');
  await mkdir(join(root, 'user-home'), { recursive: true });
  await cp(FROM, join(root, 'fy-home'), { recursive: true });
  const rig = rigOf(root);
  say(`ROW3A plugins.yaml at the start: ${await file(rig)}`);
  await says(rig, OLD, '3a start: OLD on the home as filled');
  for (const step of ['off', 'on'] as const) {
    let note = '';
    await says(rig, NEW, `3a NEW before agenda ${step}`, async d => {
      note = await sw(d, 'agenda', step, { withDependents: true });
    });
    say(`ROW3A NEW switch agenda ${step}: ${note}`);
    say(`ROW3A plugins.yaml after: ${await file(rig)}`);
    await says(rig, NEW, `3a NEW restarted (agenda ${step})`);
    await says(rig, OLD, `3a OLD reads the file (agenda ${step})`);
  }
  say(`ROW3A counts: ${JSON.stringify(countHome(rig.home, '3a end').values['asks/asks.asks.rows'])} asks rows`);
}
// 3b
{
  const root = join(OUT, 'row3b');
  const rig = await makeRig(root);
  await seedFerret(rig, NEW);
  say(`ROW3B plugins.yaml at the start: ${await file(rig)}`);
  let note = '';
  await says(rig, NEW, '3b NEW fresh home, work off', async d => {
    note = await sw(d, 'board', 'on');
    if (!note.startsWith('200')) note += ` | retry withNeeds: ${await sw(d, 'board', 'on', { withNeeds: true })}`;
  });
  say(`ROW3B NEW switch board on: ${note}`);
  say(`ROW3B plugins.yaml after: ${await file(rig)}`);
  await says(rig, NEW, '3b NEW restarted');
  await says(rig, OLD, '3b OLD reads the file');
}
