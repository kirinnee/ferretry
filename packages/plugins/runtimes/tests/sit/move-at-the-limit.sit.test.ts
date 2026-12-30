/**
 * A FERRET AT ITS LIMIT IS MOVED, WHATEVER IT LEFT RUNNING, the whole way: the REAL daemon, the REAL `fy`, a REAL terminal, two logins of the
 * stand-in `claude` (`two-logins-world.ts`) and real programs below it: a job Ferretry keeps, a job it does not, a tools server, and one
 * from before an update that started the next one. Beside it stands its lead, which must lose nothing.
 *
 * No minute is waited for: the Warden's own note of when it began to wait stands in its file, and the test moves that note back.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Reply } from '../support/claude-turns.ts';
import { TwoLoginsWorld } from '../support/two-logins-world.ts';

setDefaultTimeout(240_000);

const RESETS_AT = Math.ceil(Date.now() / 3_600_000) * 3600 + 3 * 3600;
const LATER = 'And look at the gate afterwards.';

/** What runs under a number the program wrote down itself; empty when nothing does. */
const commandOf = (pid: number): string => {
  try {
    return readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8')
      .replaceAll('\0', ' ')
      .trim();
  } catch {
    return '';
  }
};

describe.skipIf(process.platform !== 'linux')('a ferret whose login is full while its programs run (SIT)', () => {
  let world: TwoLoginsWorld;
  let folder = '';
  let lead = '';
  let ferret = '';
  const written = new Set<string>();
  const met = async (what: string, is: () => boolean | Promise<boolean>) => await world.met(what, is);
  /** The number a program wrote to its file. */
  const pidOf = async (name: string): Promise<number> => {
    const read = async () => Number((await readFile(path.join(folder, name), 'utf8').catch(() => '')).trim());
    await met(`${name} runs`, async () => (await read()) > 0);
    return await read();
  };
  /** A command nobody can call safe to end, that writes its number down first and answers to nothing but a signal. */
  const work = (name: string): string => {
    written.add(name);
    return `${process.execPath} ${path.join(folder, 'work.js')} ${path.join(folder, name)}`;
  };

  /** What a ferret does in its first turn, one act for each time the model is asked; known once the ferret has its id. */
  const plans = new Map<string, Reply[]>();
  let planned = Promise.withResolvers<void>();
  const plan = (id: string, steps: Reply[]): void => {
    plans.set(id, steps);
    planned.resolve();
    planned = Promise.withResolvers<void>();
  };
  /** The logins that are full: whoever is asked there meets the limit. */
  const full = new Set<string>();
  /** The model does not answer these words before it is let. */
  let slow: { readonly words: string; readonly until: Promise<void> } | undefined;

  beforeAll(async () => {
    world = await TwoLoginsWorld.start('claude-code');
    folder = world.daemon.root;
    await writeFile(
      path.join(folder, 'work.js'),
      "require('fs').writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);",
    );
    // The server from before an update: a program called fy, that started the fy of today and stays above it.
    const before = path.join(folder, 'before', 'fy');
    await Bun.write(before, `#!/bin/sh\necho $$ > ${path.join(folder, 'old-tools')}\nfy mcp serve\n`);
    await chmod(before, 0o755);
    written.add('old-tools');
    world.model.script = async ({ ferret: asked, login, latest }) => {
      if (slow !== undefined && wordsOf(latest).includes(slow.words)) await slow.until;
      if (login !== undefined && full.has(login)) return { act: 'limit', resetsAt: RESETS_AT };
      while (!plans.has(asked)) await planned.promise;
      return plans.get(asked)?.shift();
    };
  });

  afterAll(async () => {
    for (const name of written) {
      const pid = Number((await readFile(path.join(folder, name), 'utf8').catch(() => '0')).trim());
      // Only the program the test itself started, by its own number, and only while that number is still it.
      if (pid > 1 && commandOf(pid).includes(folder)) process.kill(pid, 'SIGKILL');
    }
    await world?.stop();
  });

  const said = async (id: string): Promise<string> => JSON.stringify(await world.wardenSaid(id));
  /** Looks, round after round, until the Warden wrote these words down of the ferret. */
  const looksUntil = async (id: string, words: string): Promise<void> =>
    await met(`the Warden says "${words}" of ${id}`, async () => {
      await world.look();
      return (await said(id)).includes(words);
    });
  const cut = async (id: string, words: string): Promise<void> => {
    await world.send(id, words);
    await met(`${id} met its limit`, () => heard(id, words) !== undefined);
  };
  /** What the ferret was told: a long message comes as a file to read. */
  const wordsOf = (latest: string): string => {
    const file = /^Read the file (\S+\.md) now/u.exec(latest)?.[1];
    return file === undefined ? latest : readFileSync(file, 'utf8');
  };
  const heard = (id: string, words: string) =>
    world.model.asked
      .map(asked => ({ ...asked, latest: wordsOf(asked.latest) }))
      .find(asked => asked.ferret === id && asked.latest.includes(words));

  it('tells the end of every round once, and of none that only a launch made: a start, a move, a revive', async () => {
    const ends = async (id: string): Promise<number> =>
      (await readFile(path.join(world.daemon.home, 'logs/fyd.log'), 'utf8'))
        .split('\n')
        .filter(line => line.includes('conversation.turn_ended') && line.includes(id)).length;
    /** At rest, and no end more than these after the looks of some seconds. */
    const restsWith = async (id: string, count: number): Promise<void> => {
      await world.state(id, 'idle');
      await met(`${String(count)} ends told`, async () => (await ends(id)) >= count);
      await Bun.sleep(4_000);
      expect([id, await ends(id), (await world.read(id)).state]).toEqual([id, count, 'idle']);
    };

    // A start with words: one round, however short.
    const asked = await world.ferret('second', 'Say when it is done.');
    plan(asked, [{ say: 'It is done.' }]);
    await met('it was asked', () => heard(asked, 'Say when it is done.') !== undefined);
    await restsWith(asked, 1);

    // A start without a word sits idle and ended nothing; its first message makes its first round.
    const silent = await world.ferret('second', '', { mode: 'interactive', prompt: undefined });
    plan(silent, []);
    await restsWith(silent, 0);
    await world.send(silent, 'Good morning.');
    await met('it was greeted', () => heard(silent, 'Good morning.') !== undefined);
    await restsWith(silent, 1);

    // Moved, then stopped and brought back, with nothing said to it: its old round does not end again.
    await world.ok('POST', `/v1/ferrets/${silent}/move`, { agent: 'on-first' }, crypto.randomUUID());
    await restsWith(silent, 1);
    await world.ok('POST', `/v1/ferrets/${silent}/stop`, {});
    await world.state(silent, 'stopped');
    await world.ok('POST', `/v1/ferrets/${silent}/resume`, {}, crypto.randomUUID());
    await restsWith(silent, 1);
    await world.send(silent, 'And good night.');
    await met('it was told good night', () => heard(silent, 'And good night.') !== undefined);
    await restsWith(silent, 2);
    for (const id of [asked, silent]) await world.ok('POST', `/v1/ferrets/${id}/stop`, {});
  });

  it('waits for its job, then stops that job alone, moves it, and tells it: nothing it keeps and nobody beside it is touched', async () => {
    // Arrange: both work, all their programs run, a card of the owner's is open, and the first login is full.
    lead = await world.ferret('second', 'begin');
    plan(lead, [{ act: 'job', command: work('beside') }, { say: 'Mine runs too.' }]);
    ferret = await world.ferret('first', 'begin', { parent: lead });
    plan(ferret, [
      { act: 'tools', through: [path.join(folder, 'before/fy'), 'mcp', 'serve'] },
      { act: 'tools' },
      { act: 'job', command: `fy job run --name kept -- 'cd /tmp && ${work('kept')}'` },
      { act: 'job', command: `cd /tmp && ${work('unkept')}` },
      {
        act: 'call',
        tool: 'secret_request',
        with: {
          prompt: 'A made-up word',
          rows: [{ id: 'word', kind: 'secret', name: 'MADE_UP_WORD', why: 'a made-up service' }],
        },
      },
      { say: 'All of it runs.' },
    ]);
    const [kept, unkept, oldTools, other] = [
      await pidOf('kept'),
      await pidOf('unkept'),
      await pidOf('old-tools'),
      await pidOf('beside'),
    ];
    await world.state(ferret, 'idle');
    await world.state(lead, 'idle');
    const cards = async () =>
      (await world.ok('GET', `/v1/ferrets/${ferret}/input-requests`)).requests as { id: string }[];
    await met('the card of the owner stands', async () => (await cards()).length === 1);
    full.add('first');
    await world.uses('first', 100);
    await cut(ferret, 'Go on.');

    // Act and assert: what the owner has open holds it, and nothing begins to wait.
    await looksUntil(ferret, 'something of the owner open');
    expect(await said(ferret)).not.toContain('waits up to');
    const [card] = await cards();
    await world.ok('POST', `/v1/ferrets/${ferret}/input-requests/${String(card?.id)}/cancel`, {});

    // The next look waits for the job; a message comes meanwhile.
    await looksUntil(ferret, 'waits up to 5 minutes');
    expect(commandOf(unkept)).toContain('work.js');
    // It is tried on the full login first: a look in just that moment finds the ferret at work. That is no end of the wait, and no failure.
    const since = await world.waitsSince(ferret);
    expect(since).toBeDefined();
    const answer = Promise.withResolvers<void>();
    slow = { words: LATER, until: answer.promise };
    try {
      await world.send(ferret, LATER);
      await met('the message is tried', () => heard(ferret, LATER)?.login === 'first');
      const before = await said(ferret);
      for (let look = 0; look < 3; look += 1) await world.look();
      expect(await said(ferret)).toBe(before);
      expect(await world.waitsSince(ferret)).toBe(since);
    } finally {
      slow = undefined;
      answer.resolve();
    }
    await met('it is on the other login', async () => {
      await world.waitedFiveMinutes(ferret);
      await world.look();
      return (await world.loginOf(ferret)) === 'second';
    });
    await met('it works there', () => heard(ferret, 'Warden moved you')?.login === 'second');

    // What ended, and what did not.
    expect(commandOf(unkept)).toBe('');
    expect(commandOf(oldTools)).toBe('');
    expect(commandOf(kept)).toContain('work.js');
    expect(commandOf(other)).toContain('work.js');
    const told = heard(ferret, 'Warden moved you')?.latest ?? '';
    expect(told).toContain('it stopped a background job you had started');
    expect(told).toContain(`fy job run --name bun -- 'cd /tmp && ${work('unkept')}'`);
    expect(told).not.toContain(path.join(folder, 'kept'));
    expect(await said(ferret)).toContain('Stopped its background jobs first');
    // A notice to a lead starts no turn: it stands under the next message the lead gets.
    const log = path.join(world.daemon.home, 'logs/fyd.log');
    await met('a notice lies ready for the lead', async () =>
      (await readFile(log, 'utf8')).includes('warden_lead_told'),
    );
    await world.send(lead, 'How far is it?');
    await met('the lead hears one line', () => heard(lead, 'was moved from') !== undefined);
    const conversation = await world.ok('GET', `/v1/ferrets/${ferret}/messages`);
    expect(JSON.stringify(conversation), 'the message that came meanwhile is not lost').toContain(LATER);
    // It is for the ferret to start the job again, never for Ferretry: its file still holds the number of the one that ended.
    expect(await pidOf('unkept')).toBe(unkept);
  });

  it('leaves a full login in its very first turn too: nobody named a model, and it has answered with none', async () => {
    // Arrange: the first login is still full.
    const words = 'Begin on the full login.';
    const fresh = await world.ferret('first', words);
    plan(fresh, [{ say: 'Here I work.' }]);
    await met('its first turn met the limit', () => heard(fresh, words)?.login === 'first');

    // Act
    await met('it is on the other login', async () => {
      await world.look();
      return (await world.loginOf(fresh)) === 'second';
    });

    // Assert
    await met('it works there', () => heard(fresh, 'Warden moved you')?.login === 'second');
  });

  it('waits where it is when every login is full, and says so once', async () => {
    // Arrange: the one that was never moved; a ferret just moved waits for another reason, its one move an hour.
    await world.state(lead, 'idle');
    full.add('second');
    await world.uses('second', 100);
    await cut(lead, 'And now this.');
    const [kept, other] = [await pidOf('kept'), await pidOf('beside')];

    // Act
    await looksUntil(lead, 'no login could take it');
    const once = (await world.wardenSaid(lead)).filter(row => row.detail.includes('no login could take it'));
    await world.look();
    await world.look();
    const still = (await world.wardenSaid(lead)).filter(row => row.detail.includes('no login could take it'));

    // Assert
    expect(once).toHaveLength(1);
    expect(still).toHaveLength(1);
    expect(await world.loginOf(lead)).toBe('second');
    expect(commandOf(kept)).toContain('work.js');
    expect(commandOf(other)).toContain('work.js');
  });
});
