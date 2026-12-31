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


type World = Awaited<ReturnType<typeof start>>;
/** Prints only what changed since the last look: letters, the line of each task, the owner's list. */
const watcher = (w: World, ferrets: Record<string, string>, cards: string[]) => {
  const seen = new Map<string, number>(), lines = new Map<string, string>();
  let list = '';
  const look = async () => {
    for (const [name, id] of Object.entries(ferrets)) {
      const all = w.letters(id).filter(each => !each.startsWith('(no queue'));
      for (const each of all.slice(seen.get(id) ?? 0)) say(w.at(), 'LETTER to', name + ':', each.replaceAll(/\s+/gu, ' ').slice(0, 520));
      seen.set(id, all.length);
      const it = (await w.d.call('GET', `/v1/ferrets/${id}`)).json ?? {};
      const line = `${it.state} lead ${w.names.get(it.parent) ?? it.parent ?? '-'} ${it.waiting?.condition ?? ''}`;
      const calm = line.replace(/^(idle|working)/u, 'up');
      if (lines.get(id) !== calm) say(w.at(), 'FERRET', name, line);
      lines.set(id, calm);
    }
    for (const id of cards) {
      const line = await w.card(id);
      if (lines.get(id) !== line) say(w.at(), 'TASK', line);
      lines.set(id, line);
    }
    const machine = await w.d.call('GET', '/v1/machine/agenda');
    if (machine.status !== 200) throw new Error('the owner list could not be read');
    const now = (machine.json.items as any[]).map(it => `[${it.id}] ${it.subject} :: ${it.why} :: ${String(it.context ?? '').replaceAll(/\s+/gu, ' ').slice(0, 700)} :: ${String(it.howToResolve ?? '').slice(0, 260)}`).join('\n      ') || 'empty';
    if (now !== list) say(w.at(), 'OWNER LIST', now.slice(0, 2600));
    list = now;
  };
  return Object.assign(look, { add: (name: string, id: string) => { ferrets[name] = id; }, card: (id: string) => cards.push(id) });
};
const types = async (w: World, id: string, ...commands: string[]) => {
  const out = path.join(w.d.root, `said-${crypto.randomUUID().slice(0, 6)}.txt`);
  w.model.todo.set(id, commands.map(command => ({ run: `(${command}; echo "exit $?") >> ${out} 2>&1` })));
  await w.send(id, 'Go on.');
  for (let i = 0; i < 60; i += 1) {
    await Bun.sleep(1_000);
    let text = ''; try { text = readFileSync(out, 'utf8'); } catch {}
    if ((text.match(/^exit \d+$/gmu) ?? []).length >= commands.length) { say(w.at(), w.names.get(id), 'typed:', commands.join(' ; ').slice(0, 300), '=>', text.replaceAll(/\s+/gu, ' ').slice(0, 900)); if (/^exit [1-9]/mu.test(text)) throw new Error('a typed command was refused'); return text; }
  }
  say('NOT TYPED', commands.join(' ; '), readFileSync(out, 'utf8')); return '';
};
const road = (n: string, walk: (w: World) => Promise<void>) =>
  test.skipIf(!ROADS.includes(n))(`road ${n}`, async () => {
    const w = await start();
    say(`===== ROAD ${n}`);
    try { await walk(w); } catch (error) { say('THREW', String(error).slice(0, 3000)); }
    finally { say('log', w.d.logs().split('\n').filter(l => /"level":"(error|warn)"|hand:/u.test(l)).slice(-8).join('\n').slice(0, 2500)); await w.stop(); }
  }, 1_500_000);

road('1', async w => {
  const boss = await w.ferret('boss', 'You lead.');
  const nova = await w.ferret('nova', 'You build.', { parent: boss });
  await w.rests(boss); await w.rests(nova);
  for (const title of ['A green badge', 'A login page for guests', 'Faster search in long chats', 'Print the monthly bill']) await w.task(title, boss);
  await types(w, boss, ...['F1', 'F2', 'F3', 'F4'].map(id => `fy task assign ${id} ${nova}`));
  await types(w, boss, ...['F1', 'F2', 'F3', 'F4'].map(id => `fy task stage ${id} work`));
  await types(w, nova, 'fy task focus F1');
  w.model.busy.add(nova); await w.send(nova, 'Go on with it.');
  const look = watcher(w, { boss, nova }, ['F1', 'F2', 'F3', 'F4']);
  await look();
  await w.pass(32 * 60, 10, look);
  w.model.busy.delete(nova); say(w.at(), 'nova rests now');
  await w.pass(4 * 60, 10, look);
});
road('2', async w => {
  const top = await w.ferret('top', 'You lead all.');
  const mid = await w.ferret('mid', 'You lead two.', { parent: top });
  await w.rests(top); await w.rests(mid);
  const runtime = (await w.ok('GET', '/v1/runtimes')).runtimes[0].name;
  await w.task('A red badge', mid); await w.task('A map of all shops', mid);
  await types(w, mid, 'fy task stage F1 work', 'fy task stage F2 work');
  w.full(true); await Bun.sleep(8_000);
  await types(w, mid, `fy new --runtime ${runtime} --task F1 --name "Red Badge" "You build the red badge."`, `fy new --runtime ${runtime} --task F2 --name "Shop Map" "You build the map."`);
  const look = watcher(w, { top, mid }, ['F1', 'F2']);
  const all0 = (await w.ok('GET', '/v1/ferrets')); say('list shape', JSON.stringify(all0).slice(0, 200)); const all = (Array.isArray(all0) ? all0 : (all0.rows ?? all0.items ?? all0.sessions ?? Object.values(all0).find(Array.isArray))) as any[];
  for (const each of all.filter(it => it.id !== top && it.id !== mid)) { w.names.set(each.id, each.name); look.add(each.name, each.id); }
  await look();
  await w.pass(9, 1, look);
  say('stop', (await w.d.call('POST', `/v1/ferrets/${mid}/stop`, {})).status);
  await Bun.sleep(20_000); await w.pass(4, 1, look); await Bun.sleep(5_000); await look();
  say('fy ps', (await w.over.fy('ps').done(20_000)).out.slice(0, 1200));
  say('fy task show', (await w.over.fy('task', 'show', 'F2').done(20_000)).out.slice(0, 900));
  await w.pass(90, 10, look);
  await w.d.restart(); say(w.at(), 'RESTARTED while full'); await Bun.sleep(8_000);
  await w.pass(90, 10, look);
  w.full(false); say(w.at(), 'room again');
  for (let i = 0; i < 8; i += 1) { await Bun.sleep(4_000); await w.pass(1, 1, look); }
});
/** top leads boss, boss leads nova. */
const three = async (w: World) => {
  const top = await w.ferret('top', 'You lead all.');
  const boss = await w.ferret('boss', 'You lead.', { parent: top });
  const nova = await w.ferret('nova', 'You build.', { parent: boss });
  await w.rests(top); await w.rests(boss); await w.rests(nova);
  return { top, boss, nova };
};
road('3', async w => {
  const all = await three(w); const { boss, nova } = all;
  await w.task('A green badge', boss); await w.task('A login page for guests', boss);
  await types(w, boss, `fy task assign F1 ${nova}`, `fy task assign F2 ${nova}`, 'fy task stage F1 work', 'fy task stage F2 work');
  await types(w, nova, 'fy task focus F1');
  const look = watcher(w, all, ['F1', 'F2']);
  await look();
  await w.pass(14 * 60, 10, look);
});
road('5', async w => {
  const all = await three(w); const { boss, nova } = all;
  await w.task('A green badge', boss); await w.task('Print the monthly bill', boss);
  await types(w, boss, `fy task assign F1 ${nova}`, 'fy task stage F1 work', 'fy task stage F2 work');
  await types(w, nova, 'fy task focus F1');
  const look = watcher(w, all, ['F1', 'F2']);
  await look();
  w.model.todo.set(nova, [{ run: 'fy signal done "The badge is green."' }]); await w.send(nova, 'Go on.');
  await Bun.sleep(12_000);
  const told = () => w.letters(boss).some(each => each.includes('fy notice take'));
  for (let i = 0; i < 60 && !told(); i += 1) await w.pass(5, 5, look);
  await types(w, boss, 'fy notice take F1', 'fy notice take F1', 'fy task focus F2');
  await look();
  w.model.busy.add(boss); await w.send(boss, 'Go on with the bill.');
  await w.pass(6 * 60, 10, look);
  await w.d.restart(); say(w.at(), 'RESTARTED'); await Bun.sleep(8_000);
  await w.pass(3 * 60, 10, look);
  w.model.busy.delete(boss); say(w.at(), 'boss rests now');
  await w.pass(4 * 60, 10, look);
});
road('6', async w => {
  const all = await three(w); const { top, boss, nova } = all;
  await w.task('A green badge', top); await w.task('Send the invoice', top);
  await types(w, top, `fy task assign F1 ${nova}`, `fy task assign F2 ${nova}`, 'fy task stage F1 work', 'fy task stage F2 work');
  await types(w, nova, 'fy task focus F1');
  await types(w, top, 'fy task block F1 "which green" --kind decision', 'fy task block F2 "the address of the customer" --kind access');
  const look = watcher(w, all, ['F1', 'F2']);
  await look();
  await w.pass(28 * 60, 10, look);
});
road('4', async w => {
  const boss = await w.ferret('boss', 'You lead.');
  const nova = await w.ferret('nova', 'You build.', { parent: boss });
  const solo = await w.ferret('solo', 'You build alone.');
  await w.rests(boss); await w.rests(nova); await w.rests(solo);
  await w.task('A green badge', boss); await w.task('A login page for guests', boss); await w.task('Print the monthly bill', solo); await w.task('Faster search in long chats', solo);
  await types(w, boss, `fy task assign F1 ${nova}`, `fy task assign F2 ${nova}`, 'fy task stage F1 work', 'fy task stage F2 work');
  await types(w, solo, 'fy task stage F3 work', 'fy task stage F4 work');
  await types(w, nova, 'fy task focus F1'); await types(w, solo, 'fy task focus F3');
  const look = watcher(w, { boss, nova, solo }, ['F1', 'F2', 'F3', 'F4']);
  await look();
  for (const [id, words] of [[nova, 'The badge is green.'], [solo, 'The bill prints.']] as const) { w.model.todo.set(id, [{ run: `fy signal done "${words}"` }]); await w.send(id, 'Go on.'); }
  await Bun.sleep(12_000);
  await w.pass(5 * 60, 10, look);
  await w.d.restart(); say(w.at(), 'RESTARTED'); await Bun.sleep(8_000);
  await w.pass(10 * 60, 10, look);
});
