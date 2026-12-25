/**
 * WALK 1 (geary, topics walk): nobody writes. ONE filled home, built by the OLD build, walked: old, new, new with topics off, new again, old.
 * Each stop: boot, stand, probe by reads, stop; THEN the sqlite files are counted (from a copy, daemon stopped). Last, the old build is asked
 * to do what an owner does (read, answer one, rewrite one): counted as its own column, because that one writes.
 *
 *   bun scripts/test/topics-walk/walk1.ts --old <root> --new <root> --home <fy-home dir to copy from> --out <dir> [--stand 190] [--long 960]
 *
 * --stand: seconds the daemon stands at a stop (retention ticks every 60 s: at least 190 = 3 ticks). --long: the one stop on the new build with
 * topics on that stands long enough for the archive check (every 15 minutes). Made-up values only; loopback only. Never kills anything it did not start.
 */
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { boot, call, rigOf, sha256, type Running } from './lib.ts';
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
const LONG = Number(arg('long', '960'));
await mkdir(OUT, { recursive: true });

const lines: string[] = [];
const say = (text: string): void => {
  lines.push(text);
  console.log(text);
};

// the home to walk is a copy (the filled tar's own folder is never walked on)
const root = join(OUT, 'walk');
await mkdir(join(root, 'user-home'), { recursive: true });
await cp(FROM, join(root, 'fy-home'), { recursive: true });
const rig = rigOf(root);
const plugins = join(rig.home, 'config/plugins.yaml');
const readPlugins = async (): Promise<string> => await readFile(plugins, 'utf8').catch(() => '');

interface Stop {
  readonly name: string;
  readonly tree: string;
  readonly stand: number;
  /** Topics switched like the owner does it: the switch route, then the daemon starts again (a hand edit of plugins.yaml is only HELD). */
  readonly switchTopics?: 'on' | 'off';
}
const base = await readPlugins();
const stops: Stop[] = [
  { name: '1 old', tree: OLD, stand: STAND },
  { name: '2 new, topics on (long)', tree: NEW, stand: LONG },
  { name: '3 new, topics off (switch route)', tree: NEW, stand: STAND, switchTopics: 'off' },
  { name: '4 new, topics on again (switch route)', tree: NEW, stand: STAND, switchTopics: 'on' },
  { name: '5 old again', tree: OLD, stand: STAND },
];

const PROBES = [
  '/v1/topics?limit=50',
  `/v1/topics/A1`,
  `/v1/agendas?topic=A1&limit=100`,
  '/v1/agendas?topic=A1&state=closed&limit=100',
];
const probe = async (d: Running): Promise<Record<string, string>> => {
  const out: Record<string, string> = {};
  for (const path of PROBES) {
    const r = await call(d, 'GET', path);
    out[path] = `${String(r.status)} ${sha256(r.text).slice(0, 12)}`;
  }
  return out;
};
/** What the DAEMON says is running (never what the file says). */
const pluginsOn = async (d: Running): Promise<string> => {
  const r = await call(d, 'GET', '/v1/plugins');
  const running = [...r.text.matchAll(/"id":"([a-z0-9-]+)"[^{}]*?"running":true/gu)].map(m => m[1]);
  return `${String(r.status)} running=${running.length > 0 ? running.join(',') : r.text.slice(0, 500)}`;
};
const startedFerrets = async (): Promise<number> =>
  (await readdir(join(rig.home, 'state/ferrets'), { withFileTypes: true })).filter(e => e.isDirectory()).length;

const columns: Counts[] = [countHome(rig.home, '0 as filled')];
say(`# column 0 read, plugins.yaml: ${JSON.stringify(base)}`);
const stopNotes: Record<string, Record<string, unknown>> = {};
for (const stop of stops) {
  const before = await startedFerrets();
  const note: Record<string, unknown> = {
    tree: stop.tree,
    standSeconds: stop.stand,
    pluginsSha: sha256(await readPlugins()).slice(0, 12),
  };
  let d: Running | undefined;
  try {
    d = await boot(rig, stop.tree);
    if (stop.switchTopics !== undefined) {
      const sw = await call(d, 'POST', '/v1/plugins/switch', {
        id: 'topics',
        to: stop.switchTopics,
        withDependents: true,
      });
      note.switch = `${String(sw.status)} ${sw.text.slice(0, 400)}`;
      await d.stop();
      d = await boot(rig, stop.tree);
    }
    note.daemonSays = await pluginsOn(d);
    note.probeAtStart = await probe(d);
    await Bun.sleep(stop.stand * 1000);
    note.probeAtEnd = await probe(d);
    note.stoodSeconds = await d.stop();
    const log = d.log.join('');
    note.logLines = log.split('\n').length;
    note.launchLines = log
      .split('\n')
      .filter(l => /launch|round start|starting ferret|start(ed)? a ferret/iu.test(l))
      .slice(0, 8);
    note.errorLines = log
      .split('\n')
      .filter(l => /\b(error|refus|fail)/iu.test(l))
      .slice(0, 12);
    note.ferretDirsBeforeAfter = [before, await startedFerrets()];
  } catch (error) {
    note.bootFailed = error instanceof Error ? error.message.slice(0, 1200) : String(error);
    if (d !== undefined) await d.stop().catch(() => undefined);
  }
  say(`# stop ${stop.name}: ${JSON.stringify(note).slice(0, 2500)}`);
  stopNotes[stop.name] = note;
  columns.push(countHome(rig.home, stop.name));
}

// the old build as an owner uses it: read, answer one, rewrite one (writes: its own column)
{
  const note: Record<string, unknown> = {};
  let d: Running | undefined;
  try {
    d = await boot(rig, OLD);
    const list = await call(d, 'GET', '/v1/agendas?topic=A1&limit=100');
    note.list = `${String(list.status)} ${(list.json?.agendas ?? []).length} items`;
    const open = (list.json?.agendas ?? []) as { id: string; title: string }[];
    const choice = open.find(i => i.title === 'Roof colour');
    if (choice !== undefined) {
      const read = await call(d, 'GET', `/v1/agendas/${choice.id}`);
      const option = read.json?.agenda?.rounds?.at(-1)?.action?.options?.[0];
      const answered = await call(d, 'POST', `/v1/agendas/${choice.id}/answer`, {
        etag: read.json?.etag,
        reply: { type: 'choice', choice: option?.id ?? 'green' },
      });
      note.answerOne = `${String(answered.status)} ${answered.text.slice(0, 160)}`;
    }
    const todo = open.find(i => i.title === 'Three jobs on the shed frame');
    if (todo !== undefined) {
      const read = await call(d, 'GET', `/v1/agendas/${todo.id}`);
      const doc = {
        topic: 'A1',
        title: 'Three jobs on the shed frame',
        type: 'todo',
        about: 'The shed frame needs three small jobs before the roof goes on.',
        where: 'The base is level and the frame boards are cut (rewritten by the walk).',
        need: 'Tick the jobs as you finish them.',
        tabs: [
          { id: 'notes', title: 'Notes', body: 'The saw is in the blue box.' },
          { id: 'plan-ref', 'from-topic': 'plan' },
        ],
        steps: [
          { id: 'level', text: 'Check the base is level', detail: 'Use the long spirit level.' },
          { id: 'brace', text: 'Fit the corner braces' },
          { id: 'paint', text: 'Paint the lower boards' },
        ],
        after: 'Then the roof boards are ordered.',
      };
      const rewritten = await call(d, 'PUT', `/v1/agendas/${todo.id}`, { etag: read.json?.etag, item: doc });
      note.readKeys = Object.keys(read.json ?? {}).join(',');
      note.rewriteOne = `${String(rewritten.status)} ${rewritten.text.slice(0, 160)}`;
      const after = await call(d, 'GET', `/v1/agendas/${todo.id}`);
      note.tickKept = JSON.stringify(after.json?.page?.ticks ?? after.json?.agenda?.ticks ?? null).slice(0, 200);
    }
    note.stoodSeconds = await d.stop();
  } catch (error) {
    note.failed = error instanceof Error ? error.message.slice(0, 1200) : String(error);
    if (d !== undefined) await d.stop().catch(() => undefined);
  }
  say(`# stop 6 old, owner actions: ${JSON.stringify(note)}`);
  stopNotes['6 old, owner actions'] = note;
  columns.push(countHome(rig.home, '6 old + owner actions (writes)'));
}

// the table: only keys that are not equal in columns 0 to 5 are listed; the rest is one line
const keys = [...new Set(columns.flatMap(c => Object.keys(c.values)))].sort();
const differing = keys.filter(k => new Set(columns.slice(0, 6).map(c => String(c.values[k] ?? '-'))).size > 1);
say(
  `# TABLE: ${String(keys.length)} counts and hashes read at ${String(columns.length)} stops; equal in stops 0..5: ${String(keys.length - differing.length)}; different: ${String(differing.length)}`,
);
for (const k of differing) say(`DIFF ${k}: ${columns.map(c => `[${String(c.values[k] ?? '-')}]`).join(' ')}`);
const asksKeys = keys.filter(
  k => /^(asks\.by|asks\.[a-z_]+\.rows|topic\.bodies)/u.test(k) || k.includes('ask_topic_autonomy'),
);
for (const k of asksKeys) say(`ROW ${k}: ${columns.map(c => String(c.values[k] ?? '-')).join(' | ')}`);
await writeFile(join(OUT, 'walk1.json'), JSON.stringify({ stops: stopNotes, columns }, null, 1));
await writeFile(join(OUT, 'walk1.log'), lines.join('\n'));
