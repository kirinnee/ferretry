import { afterEach, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { heldWorld, hostProof, type Held } from '../support/held-fixture.ts';
import { waitFor } from '../support/wait-for.ts';

const worlds: Held[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.cleanup();
});

test('"not started" is answered only when the agent is proved gone: an unproved one stays, and is said to be there', async () => {
  // A start that takes longer than its deadline (here: no time at all) while the agent is already running and the proof cannot
  // say it is gone: the answer must not let the caller start a second one beside it.
  const w = await heldWorld({ startDeadlineMs: 0, stopGraceMs: 0 });
  worlds.push(w);
  const real = w.deps.launcher;
  const slow = w.service({
    launcher: {
      launch: async request => {
        const started = await real.launch(request);
        await waitFor(() => Bun.file(join(request.startDirectory, 'pid')).exists(), 'the agent wrote its pid');
        return started;
      },
    },
    proof: {
      startOf: pid => hostProof.startOf(pid),
      gone: async () => false,
      leadsGroup: (pid, start) => hostProof.leadsGroup(pid, start),
    },
  });
  expect(await slow.launch(w.spec())).toEqual({ ok: false, error: 'already-running' });
});

test('"not started" after the deadline means the agent is gone: the pane ended and the proof says so', async () => {
  const w = await heldWorld({ startDeadlineMs: 0 });
  worlds.push(w);
  const answer = await w.pipes.launch(w.spec());
  expect(answer).toEqual({ ok: false, error: 'not-started' });
  const generation = await w.files.current(w.ferret);
  const pid = Number((await readFile(join(w.folder(generation as string), 'pid'), 'utf8').catch(() => '0')).trim());
  // An agent that came up in the meantime has been ended, not left beside the next launch.
  if (pid > 0) expect(await hostProof.startOf(pid)).toBeUndefined();
});

test('a script that cannot be written is its own refusal and starts nothing', async () => {
  const w = await heldWorld();
  worlds.push(w);
  w.files.writeRun = async () => {
    throw new Error('the disk is full');
  };
  expect(await w.pipes.launch(w.spec())).toEqual({ ok: false, error: 'no-folder' });
  expect(await w.pipes.alive(w.ferret)).toBe(false);
});
