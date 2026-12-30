/**
 * THE ROWS of "each message arrives once, and a deleted ferret is gone", on the REAL daemon with a REAL terminal, for one harness:
 * `sit/each-message-once*.sit.test.ts` run them for Claude Code's stand-in and for the pinned Codex. What arrived is counted in what the
 * MODEL was shown, not in what the daemon believes it sent.
 */
import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FreshDaemon } from './fresh-daemon.ts';
import { eventually, OverWorld, type Reply, ScriptedModel } from './over-world.ts';
import type { ScriptedHarness } from './scripted-harness.ts';

const DAY_MS = 86_400_000;

/** One whole look of the tracker (2 s after a send) and of the queue, and as much again: a second copy after the proof is typed by then. */
const ONE_LOOK_MS = 6_000;
const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const AFTER_THE_STOP = 'after-the-stop';
const CALLED_OFF = 'called-off';

/** A model that only counts: how often each word is in the conversation it was shown, over every run of the harness. */
class CountingModel extends ScriptedModel {
  /** Each run of the harness: the messages it was shown (`sent`), and what arrived with them (`shown`). */
  readonly #runs: { sent: readonly string[]; shown: readonly string[] }[] = [];
  /** Every message any ferret ever showed: whether it was heard at all, also where its list is left out of the count. */
  readonly #heard = new Set<string>();
  /** How long an answer takes: a message sent meanwhile meets a busy pane. */
  thinkMs = 200;

  /** `forgets`: whether this harness, started again, shows the model only what came after (the stand-in), not the whole talk (Codex). */
  constructor(private readonly forgets: boolean) {
    super();
  }

  override async answer(messages: readonly string[], _called: boolean): Promise<Reply> {
    const shown: string[] = [];
    for (const message of messages) {
      // A long message goes by a file its pointer names; what the ferret reads there is what arrived.
      const file = /(\/[^\s"\\]+\.md)/u.exec(message)?.[1];
      const read = file === undefined ? undefined : await readFile(file, 'utf8').catch(() => undefined);
      shown.push(read ?? message);
    }
    for (const text of shown) this.#heard.add(text);
    const run = this.#runOf(messages);
    if (run !== undefined) Object.assign(run, { sent: messages, shown });
    else if (this.#runs.length === 0 || this.forgets) this.#runs.push({ sent: messages, shown });
    await Bun.sleep(this.thinkMs);
    return { say: 'noted' };
  }

  /**
   * The run that goes on with these messages. One that forgets goes on when all it was shown stands at their beginning: the first list of another
   * ferret can be as long, and must not take its place.
   */
  #runOf(messages: readonly string[]) {
    if (this.forgets) return this.#runs.findLast(run => run.sent.every((message, at) => message === messages[at]));
    const newest = this.#runs.at(-1);
    return newest !== undefined && messages.length >= newest.sent.length ? newest : undefined;
  }

  heard(word: string): boolean {
    return [...this.#heard].some(text => text.includes(word));
  }

  /** Every message that holds the word, whole: what the ferret read. */
  holding(word: string): readonly string[] {
    return this.#runs.flatMap(run => run.shown).filter(text => text.includes(word));
  }

  /** How often the word itself reached the model: two copies inside one message are two. */
  times(word: string): number {
    return this.#runs.flatMap(run => run.shown).reduce((sum, text) => sum + text.split(word).length - 1, 0);
  }
}

/** Moves a stopped ferret's end ten days back, with no daemon running: old enough to be archived and deleted. */
export async function age(daemon: FreshDaemon, id: string): Promise<void> {
  const base = path.join(daemon.home, 'state/ferrets');
  const today = new Date().toISOString().slice(0, 10);
  const then = new Date(Date.now() - 10 * DAY_MS).toISOString().slice(0, 10);
  for (const name of ['ferret.json', 'state.json', 'config.json']) {
    const file = path.join(base, id, name);
    const text = await readFile(file, 'utf8').catch(() => undefined);
    if (text !== undefined) await writeFile(file, text.replaceAll(today, then));
  }
  for (const name of (await readdir(base)).filter(file => file.endsWith('.sqlite'))) {
    const db = new Database(path.join(base, name));
    const tables = db.query("select name from sqlite_master where type = 'table'").all() as { name: string }[];
    for (const table of tables) {
      const columns = (db.query(`pragma table_info("${table.name}")`).all() as { name: string }[]).map(c => c.name);
      for (const column of columns.filter(word => word.includes('ended')))
        db.run(
          `update "${table.name}" set "${column}" = "${column}" - ${String(10 * DAY_MS)} where "${column}" is not null`,
        );
    }
    db.close();
  }
}

/** `forgets`: see {@link CountingModel}. */
export function eachMessageRows({
  name,
  skip,
  forgets,
  script,
}: {
  readonly name: 'claude-code' | 'codex';
  readonly skip: boolean;
  readonly forgets: boolean;
  readonly script: (model: ScriptedModel) => ScriptedHarness;
}): void {
  describe.skipIf(skip)(`messages to a ${name} ferret in a terminal (SIT)`, () => {
    const model = new CountingModel(forgets);
    let harness: ScriptedHarness;
    let world: OverWorld;
    let ferret = '';
    /** The id of every message that was taken. */
    const sent = new Set<string>();

    const send = async (word: string, sendId = `${name}-${word}`): Promise<void> => {
      const answer = await world.daemon.call(
        'POST',
        `/v1/ferrets/${ferret}/send`,
        { message: `Note ${word}.`, sendId },
        sendId,
      );
      expect([200, 202], `${word}: ${answer.text}`).toContain(answer.status);
      sent.add(sendId);
    };
    const why = (): string => world.daemon.logs().slice(-3_000);
    const arrived = async (words: readonly string[]): Promise<void> => {
      await eventually(
        `all of ${words.join(' ')}`,
        () => words.every(word => model.times(`Note ${word}.`) > 0),
        () => `${words.map(word => `${word}: ${String(model.times(`Note ${word}.`))}`).join(', ')}\n${why()}`,
      );
    };
    const idle = async (): Promise<void> =>
      await eventually(
        'the ferret is idle',
        async () => (await world.daemon.call('GET', `/v1/ferrets/${ferret}`)).json?.state === 'idle',
        why,
      );

    /** The messages of these rows the daemon has not proved to have arrived. A proved one is never typed again, an open one can be. */
    let open: readonly unknown[] = [];
    const unproved = async (): Promise<number> => {
      const rows = (await world.daemon.call('GET', `/v1/ferrets/${ferret}/sends?limit=100`)).json.sends as {
        sendId: string;
        fate: string;
        message: string;
      }[];
      const mine = rows.filter(row => sent.has(row.sendId) || row.sendId.startsWith(`${name}-`));
      // Counted by message, not by row: several that come close together to a busy Claude go as ONE turn, which is one row.
      const words = mine.flatMap(row => row.message.match(/Note [\w-]+\./gu) ?? []);
      expect(words.length, words.join(' ')).toBe(sent.size);
      expect(new Set(words).size, words.join(' ')).toBe(sent.size);
      open = mine.filter(row => row.fate !== 'delivered');
      return open.length;
    };
    /** Every one of `words` arrived, is proved, and is still there ONCE a whole look later. */
    const eachOnce = async (words: readonly string[]): Promise<void> => {
      const proved = async (): Promise<void> =>
        await eventually(
          'every message is proved',
          async () => (await unproved()) === 0,
          () => `${JSON.stringify(open)}\n${why()}`,
        );
      await proved();
      await Bun.sleep(ONE_LOOK_MS);
      await idle();
      await proved();
      countedOnce(words);
    };
    const countedOnce = (words: readonly string[]): void => {
      expect(words.map(word => [word, model.times(`Note ${word}.`)])).toEqual(words.map(word => [word, 1]));
    };

    beforeAll(async () => {
      harness = script(model);
      world = await OverWorld.start(name, model, { ...harness.options, backgroundDelaySeconds: 0 });
      ferret = await world.ferret('LEAD', 'hello');
      await eventually('the first turn', () => model.times('LEAD-GO') > 0, why);
      await idle();
    });
    afterAll(async () => {
      await world?.daemon.stop();
      await harness?.stop();
    });

    it('ten in a row, two at once, over a busy turn and a restart of the daemon: each arrives once', async () => {
      for (const word of WORDS.slice(0, 3)) {
        await send(word);
        await arrived([word]);
        await idle();
      }
      await Promise.all([send('four'), send('five')]);
      await arrived(['four', 'five']);
      await idle();
      model.thinkMs = 6_000;
      await send('six');
      await Bun.sleep(1_500);
      await send('seven');
      await world.daemon.restart();
      await arrived(['six', 'seven']);
      model.thinkMs = 200;
      await idle();
      for (const word of WORDS.slice(7)) await send(word);
      await arrived(WORDS);
      await idle();
      await eachOnce(WORDS);
    });

    it('a stopped ferret is started again by the message, which arrives once, though its first screen is still moving', async () => {
      harness.restless?.(true);
      expect((await world.daemon.call('POST', `/v1/ferrets/${ferret}/stop`, {})).status).toBeLessThan(300);
      await eventually(
        'stopped',
        async () => (await world.daemon.call('GET', `/v1/ferrets/${ferret}`)).json?.state === 'stopped',
        why,
      );
      await send(AFTER_THE_STOP);
      harness.restless?.(false);
      await arrived([AFTER_THE_STOP]);
      await idle();
      await eachOnce([AFTER_THE_STOP]);
    });

    it('a message that a stop called off, twice over, and that is sent again each time arrives once and with nothing but its own words', async () => {
      const state = async () => (await world.daemon.call('GET', `/v1/ferrets/${ferret}`)).json?.state;
      const stop = async () => await world.daemon.call('POST', `/v1/ferrets/${ferret}/stop`, {});
      await stop();
      await eventually('stopped', async () => (await state()) === 'stopped', why);
      // The message, then "Send again" under the id the page works out from the first (`queue/not-sent.ts`). Each starts the ferret and waits
      // for the first screen; each time the stop comes before its first key: a stand-in draws no screen until the stop is in.
      for (const sendId of [`off-${name}`, `off-${name}-again-1`]) {
        const screen = harness.holdFirstScreen?.();
        const pressed = world.daemon.call(
          'POST',
          `/v1/ferrets/${ferret}/send`,
          { message: `Note ${CALLED_OFF}.`, sendId },
          sendId,
        );
        let answered = 'the send has not answered';
        void pressed.then(answer => (answered = `the send answered ${String(answer.status)}: ${answer.text}`));
        await eventually(
          'it is starting',
          async () => (await state()) !== 'stopped' && (screen?.started() ?? true),
          () => `${answered}\n${why()}`,
        );
        await stop();
        screen?.release();
        const refused = await pressed;
        expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
        expect(refused.text).toContain('nothing was typed; send it again');
        await eventually('stopped again', async () => (await state()) === 'stopped', why);
        expect(model.heard(`Note ${CALLED_OFF}.`)).toBe(false);
      }

      await send(CALLED_OFF, `off-${name}-again-2`);
      await arrived([CALLED_OFF]);
      await idle();
      await eachOnce([CALLED_OFF]);
      const read = model.holding(`Note ${CALLED_OFF}.`);
      expect(read).toHaveLength(1);
      expect(read[0]?.match(/Note [\w-]+\./gu)).toEqual([`Note ${CALLED_OFF}.`]);
    });

    it('an archived ferret is deleted by `fy purge`, which says what stays; a live one is untouched', async () => {
      const kept = await world.ferret('LEAD-2', 'stay');
      // Heard first: a second ferret's words must not hide what reached the one before it.
      await eventually('the other ferret is heard', () => model.heard('LEAD-2-GO'), why);
      await world.daemon.call('POST', `/v1/ferrets/${ferret}/stop`, {});
      await eventually(
        'stopped',
        async () => (await world.daemon.call('GET', `/v1/ferrets/${ferret}`)).json?.state === 'stopped',
        why,
      );
      await world.daemon.restart(async () => await age(world.daemon, ferret));
      await eventually(
        'it is archived',
        async () => (await world.daemon.call('GET', '/v1/retention/due?kind=ferret')).text.includes(ferret),
        why,
        240_000,
      );
      // The restart above looked at every message again: none was typed a second time.
      countedOnce([...WORDS, AFTER_THE_STOP, CALLED_OFF]);
      const dry = await world.fy('purge', '--kind', 'ferret').done(30_000);
      expect(dry.out).toContain("What was said stays on this computer in the agent's own files.");
      const purge = async () => await world.fy('purge', '--kind', 'ferret', '--yes').done(60_000);
      let purged = await purge();
      // On a busy machine it stands back for the live ferrets and says so itself: it is run again, as it asks.
      for (let again = 0; again < 5 && purged.out.includes('More are still due: run'); again += 1) {
        expect(purged.out, purged.err).toContain('Deleted 0 ferret items.');
        purged = await purge();
      }
      expect(purged.out, purged.err).toContain('Deleted 1 ferret item.');
      expect(purged.out).toContain("What was said stays on this computer in the agent's own files.");
      expect([404, 410]).toContain((await world.daemon.call('GET', `/v1/ferrets/${ferret}`)).status);
      expect((await world.daemon.call('GET', `/v1/ferrets/${kept}`)).status).toBe(200);
      const log = await readFile(path.join(world.daemon.home, 'logs/fyd.log'), 'utf8');
      expect(log.split('\n').filter(line => /attempt (ledger|file)/u.test(line))).toEqual([]);
    });
  });
}
