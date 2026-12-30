/**
 * Step 6b — a polite stop, whatever the program is doing. For each situation a ferret of its own: at its prompt, with words in its box, over a dialog of its
 * own, with a tool running, with a job of its own in the background, and one that hangs. It is stopped, and then resumed with one more message: the
 * conversation is whole (the first task and the new message stand in it once each) and goes on. How long the stop took is a fact too: a program that leaves
 * by itself, at the first interrupt key (Codex) or when it is asked twice (Claude Code), is not waited for longer than that.
 */
import { readFileSync } from 'node:fs';
import {
  type Ctx,
  type Facts,
  type StepDef,
  RigFault,
  answeredNonce,
  knownStateOf,
  newNonce,
  sleep,
  startFerret,
  typedNonce,
  waitFor,
  waitSaid,
} from '../ctx.ts';

interface Situation {
  readonly name: string;
  /** Script lines after the nonce. */
  readonly script?: string;
  /** Whether the first task is answered before the stop. */
  readonly answered: boolean;
  /** What is done to the pane before the stop; it may go on during the stop, until the answer is called. */
  readonly then?: (pane: Pane) => Promise<(() => void) | undefined>;
}

interface Pane {
  readonly press: (...keys: string[]) => void;
  /** The processes of the program itself: the pane's, or the ones under it (Codex runs below a shell). */
  readonly program: () => readonly number[];
}

const SITUATIONS: readonly Situation[] = [
  { name: 'at its prompt', answered: true },
  {
    name: 'words in its box',
    answered: true,
    then: async pane => {
      pane.press('-l', 'half a sentence');
      await sleep(1_000);
      return undefined;
    },
  },
  {
    name: 'a dialog open',
    answered: true,
    then: async pane => {
      pane.press('-l', '/model');
      await sleep(1_500);
      pane.press('Enter');
      await sleep(2_500);
      return undefined;
    },
  },
  { name: 'a tool runs', script: 'RUN: sleep 45', answered: false },
  { name: 'a job in the background', script: 'JOB: sleep 300', answered: true },
  {
    name: 'it hangs',
    answered: true,
    // Its own processes, by their numbers, halted again and again: tmux wakes a halted pane by itself.
    then: async pane => {
      const pids = pane.program();
      if (pids.length === 0) throw new RigFault('the program was not found under its pane');
      const halt = setInterval(() => {
        for (const pid of pids)
          try {
            process.kill(pid, 'SIGSTOP');
          } catch {
            // it has ended
          }
      }, 10);
      await sleep(300);
      return () => clearInterval(halt);
    },
  },
];

const paneOf = (ctx: Ctx, id: string): Pane => {
  const sockets = Bun.spawnSync([
    'find',
    ctx.world.fyHome,
    '-maxdepth',
    '5',
    '-name',
    '*.sock',
    '-not',
    '-name',
    'fyd.sock',
  ])
    .stdout.toString()
    .split('\n')
    .filter(line => line !== '');
  const tmux = (...args: string[]): string => {
    for (const socket of sockets) {
      const ran = Bun.spawnSync(['tmux', '-S', socket, ...args], { stdout: 'pipe', stderr: 'ignore' });
      if (ran.exitCode === 0) return ran.stdout.toString().trim();
    }
    return '';
  };
  return {
    press: (...keys) => void tmux('send-keys', '-t', `=fy-${id}:`, ...keys),
    program: () => {
      const below = (pid: number): readonly number[] => [
        pid,
        ...Bun.spawnSync(['ps', '-o', 'pid=', '--ppid', String(pid)])
          .stdout.toString()
          .split('\n')
          .map(Number)
          .filter(child => child > 1)
          .flatMap(below),
      ];
      const root = Number(tmux('list-panes', '-s', '-t', `=fy-${id}`, '-F', '#{pane_pid}'));
      if (!(root > 1)) return [];
      return below(root).filter(pid => {
        try {
          return readFileSync(`/proc/${String(pid)}/comm`, 'utf8').includes(ctx.program.binaryName);
        } catch {
          return false;
        }
      });
    },
  };
};

const one = async (ctx: Ctx, situation: Situation, number: number): Promise<Facts> => {
  const first = newNonce();
  const second = newNonce();
  const s = await startFerret(ctx, {
    name: `StopSituation${String(number)}`,
    prompt: `${first}\n${situation.script ?? ''}`,
    mode: 'interactive',
  });
  if (s.id === '') throw new RigFault(`${situation.name}: the start answered ${String(s.status)} ${s.text}`);
  const ready = situation.answered
      ? (await waitFor(`${situation.name}: first answer`, () => answeredNonce(ctx, s.id, first), 90_000, 250)) &&
        (await waitFor(`${situation.name}: idle`, async () => (await knownStateOf(ctx, s.id)) === 'idle', 40_000, 250))
      : await waitFor(
          `${situation.name}: tool`,
          () => ctx.model.of(s.id).some(seen => seen.answered === 'tool'),
          60_000,
        );
  await sleep(situation.answered ? 1_500 : 4_000);
  const over = await situation.then?.(paneOf(ctx, s.id));
  const from = Date.now();
  const stop = await ctx.world.api('POST', `/v1/ferrets/${s.id}/stop`, {});
  const stopMs = Date.now() - from;
  over?.();
  const stateAfterStop = await knownStateOf(ctx, s.id);
  const resume = await ctx.world.api('POST', `/v1/ferrets/${s.id}/resume`, { message: `${second} words` });
  const answered = await waitFor(
    `${situation.name}: second answer`,
    () => answeredNonce(ctx, s.id, second),
    90_000,
    250,
  );
  const said = await waitSaid(ctx, [second]);
  const facts = {
    name: situation.name,
    ready,
    stopStatus: stop.status,
    stopMs,
    stateAfterStop,
    resumeStatus: resume.status,
    goesOn: answered && said.has(second),
    firstTyped: typedNonce(ctx, s.id, first),
    secondTyped: typedNonce(ctx, s.id, second),
  };
  ctx.log(JSON.stringify(facts));
  await ctx.world.api('POST', `/v1/ferrets/${s.id}/stop?how=now`, {});
  return facts;
};

export const s6b: StepDef = {
  id: '6b',
  name: 'Stop, whatever it does',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const situations: Facts[] = [];
    for (const [index, situation] of SITUATIONS.entries()) situations.push(await one(ctx, situation, index + 1));
    return { situations };
  },
};
