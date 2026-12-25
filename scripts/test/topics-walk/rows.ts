/**
 * THE FIVE EXTRA ROWS (geary, topics walk; jamila's reader notes), each on a COPY of the filled home, counted with counts.ts while no daemon runs.
 *
 *   bun scripts/test/topics-walk/rows.ts --old <root> --new <root> --home <filled fy-home> --out <dir> --rows t4,row5,row3,row4 [--stand 190]
 *
 *   t4    (rows 1+2) T4's word question is pressed `own` while Board is OFF in the old build (the press is recorded by Asks, Board never applies it), the daemon
 *         stops at once; then the NEW build with topics ON: the word is applied ONCE (ask_topic_autonomy_answers 0 -> 1, T4 only), a second start applies nothing more.
 *   row5  one write with a request id to the old build (a new topic), the daemon stops, the SAME request id and the SAME body to the new build: one topic, same id.
 *   row3  a hand-written plugins.yaml that strands a plugin (agenda off while Board is on): first start of the new build: what the daemon itself says is on.
 *         A hand edit is HELD, so the fallback may never be reached: that is written down as an answer, not forced.
 *   row4  a fresh home with ONLY what the owner's switch writes for the work plugins (Kirin's shape), updated: no ferret started, plugins.yaml byte for byte equal.
 * Board's switch: the switch route (a hand edit is only held). Never kills anything it did not start.
 */
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { boot, call, makeRig, rigOf, seedFerret, sha256, type Running, type Rig } from './lib.ts';
import { countHome, type Counts } from './counts.ts';

const arg = (name: string, fallback?: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  const value = at < 0 ? fallback : process.argv[at + 1];
  if (value === undefined) throw new Error(`--${name} is needed`);
  return value;
};
const OLD = resolve(arg('old'));
const NEW = resolve(arg('new'));
const FROM = resolve(arg('home'));
const OUT = resolve(arg('out'));
const STAND = Number(arg('stand', '190'));
const ROWS = arg('rows', 't4,row5,row3,row4').split(',');
await mkdir(OUT, { recursive: true });
const lines: string[] = [];
const say = (text: string): void => {
  lines.push(text);
  console.log(text);
};
const plugins = async (d: Running): Promise<string> => {
  const r = await call(d, 'GET', '/v1/plugins');
  const running = [...r.text.matchAll(/"id":"([a-z0-9-]+)"[^{}]*?"running":true/gu)].map(m => m[1]);
  return `${String(r.status)} running=${running.length > 0 ? running.join(',') : r.text.slice(0, 400)}`;
};
const copyOf = async (name: string): Promise<Rig> => {
  const root = join(OUT, name);
  await mkdir(join(root, 'user-home'), { recursive: true });
  await cp(FROM, join(root, 'fy-home'), { recursive: true });
  return rigOf(root);
};
const column = (rig: Rig, label: string, into: Counts[]): void => {
  into.push(countHome(rig.home, label));
};
const table = (name: string, cols: Counts[]): void => {
  const keys = [...new Set(cols.flatMap(c => Object.keys(c.values)))].sort();
  const differing = keys.filter(k => new Set(cols.map(c => String(c.values[k] ?? '-'))).size > 1);
  say(
    `# ${name} TABLE: ${String(keys.length)} counts; equal at every stop: ${String(keys.length - differing.length)}; different: ${String(differing.length)}`,
  );
  for (const k of differing) say(`DIFF ${name} ${k}: ${cols.map(c => `[${String(c.values[k] ?? '-')}]`).join(' ')}`);
  for (const k of keys.filter(
    key => key.includes('ask_topic_autonomy') || key.startsWith('asks.by.topic') || key === 'topic.bodies.rows',
  ))
    say(`ROW ${name} ${k}: ${cols.map(c => String(c.values[k] ?? '-')).join(' | ')}`);
};
const stand = async (
  rig: Rig,
  tree: string,
  seconds: number,
  note: Record<string, unknown>,
  tag: string,
): Promise<void> => {
  const d = await boot(rig, tree);
  note[`${tag}.daemonSays`] = await plugins(d);
  await Bun.sleep(seconds * 1000);
  const log = d.log.join('');
  note[`${tag}.stood`] = await d.stop();
  note[`${tag}.launchLines`] = log
    .split('\n')
    .filter(l => /launch|round start|starting ferret/iu.test(l))
    .slice(0, 5);
  note[`${tag}.errorLines`] = log
    .split('\n')
    .filter(l => /\b(error|refus|fail)/iu.test(l))
    .slice(0, 8);
};

const row = {
  async t4(): Promise<void> {
    const rig = await copyOf('t4');
    const note: Record<string, unknown> = {};
    const cols: Counts[] = [countHome(rig.home, '0 copy as filled')];
    const ids = JSON.parse(await readFile(join(FROM, '../../fill-ids.json'), 'utf8').catch(() => '{}')) as Record<
      string,
      string
    >;
    const question = ids['T4.question'];
    const topic = ids.T4;
    say(`# t4: T4=${String(topic)} its question=${String(question)}`);
    // the OLD build with Board OFF: switch off by the route, start again, put Board's switch back ON in the file (daemon not running Board), press `own`, stop at once
    let d = await boot(rig, OLD);
    const off = await call(d, 'POST', '/v1/plugins/switch', { id: 'board', to: 'off', withDependents: true });
    note.boardOff = `${String(off.status)} ${off.text.slice(0, 300)}`;
    await d.stop();
    d = await boot(rig, OLD);
    note.oldSays = await plugins(d);
    const on = await call(d, 'POST', '/v1/plugins/switch', { id: 'board', to: 'on', withNeeds: true });
    note.boardOnInFile = `${String(on.status)} ${on.text.slice(0, 200)}`;
    const read = await call(d, 'GET', `/v1/agendas/${String(question)}`);
    const press = await call(d, 'POST', `/v1/agendas/${String(question)}/answer`, {
      etag: read.json?.etag,
      reply: { type: 'choice', choice: 'own' },
    });
    note.press = `${String(press.status)} ${press.text.slice(0, 300)}`;
    note.stoodAtOnce = await d.stop();
    say(`# t4 old, Board off, press: ${JSON.stringify(note)}`);
    column(rig, '1 old: press recorded, stopped at once', cols);
    for (const n of [1, 2]) {
      const sub: Record<string, unknown> = {};
      await stand(rig, NEW, n === 1 ? STAND : 60, sub, `new${String(n)}`);
      say(`# t4 new start ${String(n)}: ${JSON.stringify(sub)}`);
      column(rig, `${String(n + 1)} new, topics on (start ${String(n)})`, cols);
    }
    table('t4', cols);
  },
  async row5(): Promise<void> {
    const rig = await copyOf('row5');
    const cols: Counts[] = [countHome(rig.home, '0 copy as filled')];
    const requestId = '6c1f5c52-37a1-4a5d-9a43-0d1c9e2e7a11';
    const body = {
      topic: {
        title: 'Fence post spacing',
        premise: 'A made-up topic written once.',
        context: '',
        tabs: [],
        pinned: [],
      },
    };
    let d = await boot(rig, OLD);
    const first = await call(d, 'POST', '/v1/topics', body, {}, requestId);
    say(`# row5 old build: ${String(first.status)} ${first.text.slice(0, 160)}`);
    await d.stop();
    column(rig, '1 old, one write', cols);
    d = await boot(rig, NEW);
    const second = await call(d, 'POST', '/v1/topics', body, {}, requestId);
    say(`# row5 new build, same request id and same body: ${String(second.status)} ${second.text.slice(0, 160)}`);
    await d.stop();
    column(rig, '2 new, the same write again', cols);
    say(
      `# row5 verdict: same answer ${String(first.text === second.text)}; topics rows ${String(cols[0]?.values['asks.by.topic.open'])} -> ${String(cols[1]?.values['asks.by.topic.open'])} -> ${String(cols[2]?.values['asks.by.topic.open'])}`,
    );
    table('row5', cols);
  },
  async row3(): Promise<void> {
    const rig = await copyOf('row3');
    const note: Record<string, unknown> = {};
    const file = join(rig.home, 'config/plugins.yaml');
    note.before = (await readFile(file, 'utf8').catch(() => '')).split('\n');
    // one line turns off what another needs: the agenda off while Board is on
    await writeFile(
      file,
      `${String(note.before ? (note.before as string[]).join('\n') : '').trimEnd()}\nagenda: off\n`,
    );
    const cols: Counts[] = [countHome(rig.home, '0 copy, stranding line written by hand')];
    const d = await boot(rig, NEW);
    note.daemonSays = await plugins(d);
    const topic = await call(d, 'GET', `/v1/topics/${'A3'}`);
    note.topicRead = `${String(topic.status)} ${topic.text.slice(0, 120)}`;
    await Bun.sleep(30_000);
    const held = await call(d, 'GET', '/v1/agendas?topic=A1&limit=5');
    note.heldItems = `${String(held.status)}`;
    note.stood = await d.stop();
    say(`# row3: ${JSON.stringify(note)}`);
    cols.push(countHome(rig.home, '1 new build, first start'));
    table('row3', cols);
  },
  async row4(): Promise<void> {
    const root = join(OUT, 'row4');
    const rig = await makeRig(root);
    await seedFerret(rig, OLD);
    const note: Record<string, unknown> = {};
    let d = await boot(rig, OLD);
    for (const id of ['work', 'board']) {
      const r = await call(d, 'POST', '/v1/plugins/switch', { id, to: 'on', withNeeds: true });
      note[`switch.${id}`] = `${String(r.status)} ${r.text.slice(0, 160)}`;
      if (r.status === 200) break;
    }
    await d.stop();
    const file = join(rig.home, 'config/plugins.yaml');
    const before = await readFile(file, 'utf8').catch(() => '');
    note.pluginsYaml = before.split('\n');
    const shaBefore = sha256(before);
    d = await boot(rig, OLD);
    note.oldSays = await plugins(d);
    await Bun.sleep(5000);
    await d.stop();
    const cols: Counts[] = [countHome(rig.home, '0 old, Kirin shape, started once')];
    const sub: Record<string, unknown> = {};
    await stand(rig, NEW, STAND, sub, 'new');
    cols.push(countHome(rig.home, '1 new, updated'));
    note.newStart = sub;
    note.pluginsYamlSame = sha256(await readFile(file, 'utf8').catch(() => '')) === shaBefore;
    const ferrets = (
      await Bun.file(join(rig.home, 'state/ferrets/tokens.json'))
        .text()
        .catch(() => '{}')
    ).length;
    note.ferretTokensBytes = ferrets;
    say(`# row4: ${JSON.stringify(note)}`);
    table('row4', cols);
  },
};
for (const name of ROWS) {
  try {
    say(`# ---- ${name}`);
    await row[name as keyof typeof row]();
  } catch (error) {
    say(`FAIL ${name}: ${error instanceof Error ? error.message.slice(0, 900) : String(error)}`);
  }
}
await writeFile(join(OUT, 'rows.log'), lines.join('\n'));
