import { test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Reply } from '../support/claude-turns.ts';
import { OverWorld, ScriptedModel } from '../support/over-world.ts';
import { scriptedClaude } from '../support/scripted-harness.ts';

const HAND = path.resolve(import.meta.dir, '../support/zz-hand.ts');
const ROADS = (process.env.ROADS ?? '1').split(',');
const say = (...words: unknown[]) => console.log('SEE', ...words);

class Model extends ScriptedModel {
  readonly todo = new Map<string, Reply[]>();
  readonly busy = new Set<string>();
  readonly heard = new Map<string, string[]>();
  now = () => 0;
  override async answer(messages: readonly string[], called: boolean, _store = '', ferret = ''): Promise<Reply> {
    const latest = messages.at(-1) ?? '';
    if (!called) this.heard.set(ferret, [...(this.heard.get(ferret) ?? []), latest]);
    await Bun.sleep(700);
    const next = this.todo.get(ferret)?.shift();
    if (next !== undefined) return next;
    if (this.busy.has(ferret)) return { run: 'sleep 1' };
    return { say: 'I have read it.' };
  }
}

const start = async () => {
  const model = new Model();
  const harness = scriptedClaude(model);
  let hand = '';
  const over = await OverWorld.start('claude-code', model, {
    ...harness.options,
    daemonNamed: 'bun',
    backgroundDelaySeconds: 0,
    preloads: [HAND],
    seed: async where => {
      hand = path.join(where.root, 'hand.json');
      writeFileSync(hand, '{"off":0}');
      await harness.options.seed?.(where);
      const file = path.join(where.bin, 'claude');
      const text = await readFile(file, 'utf8');
      await writeFile(file, text.replace('exec "', `HAND_FILE="${hand}" exec "`).replace(`"${process.execPath}" "`, `"${process.execPath}" --preload "${HAND}" "`), { mode: 0o755 });
    },
  });
  const d = over.daemon;
  let off = 0;
  let free = 0.6;
  const put = () => writeFileSync(hand, JSON.stringify({ off, free }));
  const at = () => `${(off / 3_600_000).toFixed(2)}h`;
  const ok = async (method: string, route: string, body?: unknown, id?: string): Promise<any> => {
    const answer = await d.call(method, route, body, id);
    if (answer.status >= 300) throw new Error(`${method} ${route}: ${answer.status} ${answer.text.slice(0, 600)}\n${d.logs().slice(-1500)}`);
    return answer.json;
  };
  const names = new Map<string, string>();
  const w = {
    model, over, d, ok, at, names,
    full: (is: boolean) => { free = is ? 0.02 : 0.6; put(); },
    /** The hand goes on, in steps the daemon takes for ordinary time. */
    pass: async (minutes: number, step = 10, each?: () => Promise<void>) => {
      for (let gone = 0; gone < minutes; gone += step) {
        off += step * 60_000;
        put();
        await Bun.sleep(1_300);
        await each?.();
      }
    },
    ferret: async (name: string, prompt: string, more: Record<string, unknown> = {}) => {
      const runtimes = (await ok('GET', '/v1/runtimes')).runtimes;
      const made = await ok('POST', '/v1/ferrets', { folder: d.project, harness: 'claude-code', mode: 'auto', runtime: runtimes[0].name, prompt, ...more });
      names.set(made.id, name);
      say(at(), 'started', name, made.id, made.name);
      return made.id as string;
    },
    state: async (id: string) => (await d.call('GET', `/v1/ferrets/${id}`)).json?.state,
    rests: async (id: string) => { for (let i = 0; i < 120 && (await w.state(id)) !== 'idle'; i += 1) await Bun.sleep(500); return await w.state(id); },
    send: async (id: string, message: string) => { const sendId = crypto.randomUUID(); await ok('POST', `/v1/ferrets/${id}/send`, { message, sendId }, sendId); },
    task: async (title: string, assignee: string, more = {}) => {
      const made = await ok('POST', '/v1/board/tasks', { kind: 'feature', title, assignee, ask: { text: `Please build: ${title}.`, source: 'owner' }, ...more });
      return made.task.id as string;
    },
    card: async (id: string) => { const { task } = await ok('GET', `/v1/board/tasks/${id}`); return `${id} ${task.laneId} ${task.activity} | ${task.loopNow ?? '-'} | owner ${names.get(task.owner) ?? task.owner} assignee ${names.get(task.assignee) ?? task.assignee}`; },
    /** Every letter the daemon put in this ferret's queue, whole. */
    letters: (id: string): string[] => {
      try {
        const rows = readFileSync(path.join(d.home, 'state/conversation', id, 'queue.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const texts = new Map<string, string>();
        for (const row of rows) { const it = row.message ?? row.entry ?? row; const text = it.text ?? it.message ?? it.body; if (typeof text === 'string') texts.set(it.id ?? it.sendId ?? text, text); }
        return [...texts.values()];
      } catch (error) { return [`(no queue: ${String(error).slice(0, 80)})`]; }
    },
    owners: async () => ((await ok('GET', '/v1/agendas')).asks ?? (await ok('GET', '/v1/agendas')).agendas ?? []).map((a: any) => `${a.id} [${a.state}] ${a.title} :: ${String(a.subject ?? a.text ?? '').slice(0, 160)}`),
    warden: async () => (await d.call('GET', '/v1/warden/status')).text.slice(0, 700),
    stop: async () => { await d.stop(); await harness.stop(); },
  };
  return w;
};

test('walk', async () => {
  const w = await start();
  try {
    say('warden', await w.warden());
    if (ROADS.includes('0')) {
      const out = path.join(w.d.root, 'said.txt');
      const run = (command: string): Reply => ({ run: `(echo "\$ ${command.replaceAll('"', "'")}"; ${command}) >> ${out} 2>&1` });
      const boss = await w.ferret('boss', 'You lead.');
      const nova = await w.ferret('nova', 'You build.', { parent: boss });
      await w.rests(boss); await w.rests(nova);
      const id = await w.task('A green badge', nova);
      w.model.todo.set(nova, [run(`fy task focus ${id}`), run('fy task --help'), run('fy signal --help')]);
      await w.send(nova, 'Go on.');
      await Bun.sleep(12_000);
      say(await w.card(id));
      w.full(true);
      await Bun.sleep(8_000);
      w.model.todo.set(boss, [run('fy task create "A blue badge" --ask "Please build a blue badge." --assignee ' + nova), run('fy new --help'), run('fy new --name "Red Badge" "You build the red badge."')]);
      await w.send(boss, 'Go on.');
      await Bun.sleep(14_000);
      say(readFileSync(out, 'utf8').slice(0, 9000));
      for (const args of [['agenda', '--help'], ['agenda', 'all'], ['task', 'list']]) { const it = await w.over.fy(...args).done(20_000); say(args.join(' '), it.code, it.out.slice(0, 2300), it.err.slice(0, 400)); }
    }
  } catch (error) { say('THREW', String(error).slice(0, 3000)); }
  finally { say('log', w.d.logs().split('\n').filter(l => /"level":"(error|warn)"|hand:/u.test(l)).slice(-15).join('\n').slice(0, 3500)); await w.stop(); }
}, 1_500_000);
