/**
 * AT ITS LIMIT CLAUDE CAN STAND AT A QUESTION INSTEAD OF ITS PROMPT ("What do you want to do?"). Its turn is over there as well, so a job it
 * left running is stopped and the ferret is moved, as from the prompt. ANOTHER question may stand in the middle of a call: under that one
 * nothing is stopped and nobody is moved, though the same limit stands in the record. The REAL daemon, the REAL `fy`, a REAL terminal, two
 * logins of the stand-in `claude`, and its questions as they were recorded from the real one.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Reply } from '../support/claude-turns.ts';
import { TwoLoginsWorld } from '../support/two-logins-world.ts';

setDefaultTimeout(240_000);

const RESETS_AT = Math.ceil(Date.now() / 3_600_000) * 3600 + 3 * 3600;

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

describe.skipIf(process.platform !== 'linux')(
  'a full login whose Claude asks a question while a job runs (SIT)',
  () => {
    let world: TwoLoginsWorld;
    let folder = '';
    const written: string[] = [];
    /** The ferrets with what each does next, and the question it stands at once the first login is full. */
    const plans = new Map<string, { readonly asks: 'limit' | 'permission'; readonly steps: Reply[] }>();
    let full = false;
    let planned = Promise.withResolvers<void>();

    const work = (name: string): string =>
      `${process.execPath} ${path.join(folder, 'work.js')} ${path.join(folder, name)}`;
    const pidOf = async (name: string): Promise<number> => {
      const read = async () => Number((await readFile(path.join(folder, name), 'utf8').catch(() => '')).trim());
      await world.met(`${name} runs`, async () => (await read()) > 0);
      return await read();
    };
    /** A ferret on the first login that leaves one job running and rests. */
    const ferretWithJob = async (name: string, asks: 'limit' | 'permission'): Promise<{ id: string; pid: number }> => {
      const id = await world.ferret('first', 'begin');
      written.push(name);
      plans.set(id, { asks, steps: [{ act: 'job', command: `cd /tmp && ${work(name)}` }, { say: 'It runs.' }] });
      planned.resolve();
      planned = Promise.withResolvers<void>();
      const pid = await pidOf(name);
      await world.state(id, 'idle');
      return { id, pid };
    };

    /** What the daemon wrote down of the ferret: its status, and whose turn it is. */
    const stands = async (id: string): Promise<string> => {
      for await (const file of new Bun.Glob(`state/**/${id}/state.json`).scan({
        cwd: world.daemon.home,
        absolute: true,
      })) {
        const state = (await Bun.file(file).json()) as { status?: string; turnState?: string };
        return `${String(state.status)} ${String(state.turnState)}`;
      }
      return 'nothing written';
    };

    beforeAll(async () => {
      world = await TwoLoginsWorld.start('claude-code');
      folder = world.daemon.root;
      await writeFile(
        path.join(folder, 'work.js'),
        "require('fs').writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);",
      );
      world.model.script = async ({ ferret, login }) => {
        while (!plans.has(ferret)) await planned.promise;
        const plan = plans.get(ferret);
        if (full && login === 'first') return { act: 'limit', resetsAt: RESETS_AT, asks: plan?.asks };
        return plan?.steps.shift();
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

    it('stops the job and moves it from the question about the limit, and does neither under another question', async () => {
      // Arrange
      const asked = await ferretWithJob('asked', 'limit');
      const other = await ferretWithJob('other', 'permission');
      full = true;
      await world.uses('first', 100);
      for (const { id } of [asked, other]) {
        await world.send(id, 'Go on.');
        await world.met(`${id} stands at its question`, async () => (await stands(id)) === 'rate_limited needs-input');
      }

      // Act
      const said = async (id: string) => JSON.stringify(await world.wardenSaid(id));
      await world.met('the Warden waits for the job', async () => {
        await world.look();
        return (await said(asked.id)).includes('waits up to 5 minutes');
      });
      expect(commandOf(asked.pid)).toContain('work.js');
      await world.met('it is on the other login', async () => {
        await world.waitedFiveMinutes(asked.id);
        await world.waitedFiveMinutes(other.id);
        await world.look();
        return (await world.loginOf(asked.id)) === 'second';
      });

      // Assert
      expect(commandOf(asked.pid)).toBe('');
      expect(await said(asked.id)).toContain('Stopped its background jobs first');
      await world.look();
      expect(commandOf(other.pid)).toContain('work.js');
      expect(await world.loginOf(other.id)).toBe('first');
      expect(await said(other.id)).not.toContain('Stopped its background jobs');
    });
  },
);
