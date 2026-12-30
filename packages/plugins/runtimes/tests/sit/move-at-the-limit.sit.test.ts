/**
 * A FERRET AT ITS LIMIT IS MOVED, WHATEVER IT LEFT RUNNING, the whole way: the REAL daemon, the REAL `fy`, a REAL terminal, two logins of the
 * stand-in `claude` (`two-logins-world.ts`) and real programs below it: a job Ferretry keeps, a job it does not, a tools server, and one
 * from before an update that started the next one. Beside it stands a second ferret, which must not notice.
 *
 * No minute is waited for: the Warden's own note of when it began to wait stands in its file, and the test moves that note back.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Reply } from '../support/claude-turns.ts';
import { eventually } from '../support/over-world.ts';
import { TwoLoginsWorld } from '../support/two-logins-world.ts';

setDefaultTimeout(240_000);

const RESETS_AT = Math.ceil(Date.now() / 3_600_000) * 3600 + 3 * 3600;
const LATER = 'And look at the gate afterwards.';

/** One program of the test: the number it wrote down itself, and whether it still runs under it. */
const commandOf = (pid: number): string => {
  try {
    return readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8').replaceAll('\0', ' ').trim();
  } catch {
    return '';
  }
};

describe.skipIf(process.platform !== 'linux')('a ferret whose login is full while its programs run (SIT)', () => {
  let world: TwoLoginsWorld;
  let folder = '';
  const written = new Set<string>();
  /** The number a program wrote to its file. */
  const pidOf = async (name: string): Promise<number> => {
    let pid = 0;
    await eventually(
      `${name} runs`,
      async () => {
        pid = Number((await readFile(path.join(folder, name), 'utf8').catch(() => '')).trim());
        return pid > 0;
      },
      () => world.why(),
    );
    return pid;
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

  beforeAll(async () => {
    world = await TwoLoginsWorld.start();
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

    world.model.script = async ({ ferret, login }) => {
      if (login !== undefined && full.has(login)) return { act: 'limit', resetsAt: RESETS_AT };
      while (!plans.has(ferret)) await planned.promise;
      return plans.get(ferret)?.shift();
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

  /** The Warden began to wait five minutes earlier than it did. */
  const fiveMinutesOn = async (id: string): Promise<void> => {
    const file = path.join(world.daemon.home, 'state/warden/state.json');
    const state = JSON.parse(await readFile(file, 'utf8'));
    const entry = Object.values(state as Record<string, any>).find(value => value?.sessions?.[id]?.asked !== undefined)
      ?.sessions[id];
    expect(entry, JSON.stringify(state).slice(0, 2_000)).toBeDefined();
    entry.asked.at = new Date(Date.parse(entry.asked.at) - 5 * 60_000).toISOString();
    await writeFile(file, JSON.stringify(state));
  };
  const at = async (id: string, status: string): Promise<void> =>
    await eventually(
      `${id} is ${status}`,
      async () => JSON.stringify(await world.read(id)).includes(`"${status}"`),
      () => world.why(),
    );

  it('waits for its job, then stops that job alone, moves it, and tells it: nothing it keeps and nobody beside it is touched', async () => {
    // Arrange: both work, all their programs run, and the first login is full.
    const main = await world.ferret('first', 'begin');
    plan(main, [
      { act: 'tools' },
      { act: 'tools', through: [path.join(folder, 'before/fy'), 'mcp', 'serve'] },
      { act: 'job', command: `fy job run --name kept -- '${work('kept')}'` },
      { act: 'job', command: `cd /tmp && ${work('unkept')}` },
      { say: 'All of it runs.' },
    ]);
    const beside = await world.ferret('second', 'begin');
    plan(beside, [{ act: 'job', command: work('beside') }, { say: 'Mine runs too.' }]);
    const [kept, unkept, oldTools, other] = [
      await pidOf('kept'),
      await pidOf('unkept'),
      await pidOf('old-tools'),
      await pidOf('beside'),
    ];
    await world.state(main, 'idle');
    await world.state(beside, 'idle');
    full.add('first');
    await world.uses('first', 100);
    await world.send(main, 'Go on.');
    await at(main, 'rate_limited');
    const from = performance.now();

    // Act: the first look waits.
    await world.look();
    expect(JSON.stringify(await world.wardenSaid(main))).toContain('waits up to 5 minutes');
    expect(commandOf(unkept)).not.toBe('');
    // A message that comes while it stands there.
    await world.send(main, LATER).catch(() => undefined);
    await fiveMinutesOn(main);
    await world.look();
    await eventually(
      'it is on the other login',
      async () => (await world.loginOf(main)) === 'second',
      () => world.why(),
    );
    await eventually(
      'it works there',
      () => world.model.asked.some(asked => asked.login === 'second' && asked.latest.includes('Warden moved you')),
      () => world.why(),
    );
    console.log(`MEASURE from the limit to working on the other login: ${((performance.now() - from) / 1000).toFixed(1)} s`);

    // Assert: what ended, and what did not.
    expect(commandOf(unkept)).toBe('');
    expect(commandOf(oldTools)).toBe('');
    expect(commandOf(kept)).toContain('work.js');
    expect(commandOf(other)).toContain('work.js');
    const told = world.model.asked.find(asked => asked.latest.includes('Warden moved you'))?.latest ?? '';
    expect(told).toContain('fy job run --name');
    expect(told).toContain('work.js');
    expect(JSON.stringify(await world.wardenSaid(main))).toContain('Stopped its background jobs first');
    await eventually(
      'the message that came meanwhile is told',
      () => world.model.asked.some(asked => asked.login === 'second' && asked.latest.includes(LATER)),
      () => world.why(),
    );
    expect((await world.read(beside)).state).toBe('idle');
  });
});
