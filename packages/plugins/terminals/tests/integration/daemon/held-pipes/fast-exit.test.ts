import { afterEach, expect, test } from 'bun:test';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { heldWorld, hostProof, type Held } from '../support/held-fixture.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
import { waitFor } from '../support/wait-for.ts';

const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const pipe of handles.splice(0)) await pipe.stop();
  for (const w of worlds.splice(0)) await w.cleanup();
});

test('a child that left while its writer was starting is held without a writer, never refused', async () => {
  // The race is the one a fast child loses under load: the proof still reads it as running when the writer is
  // created, and by the time the writer opens the FIFO the pane shell (its only reader) has left. Pinned exactly:
  // the shell is gone first, then the proof is made to believe the child is alive for the one look that builds a writer.
  let believed: number | undefined;
  const w = await heldWorld(
    {},
    {
      proof: {
        startOf: async pid => believed ?? (await hostProof.startOf(pid)),
        gone: (pid, start) => hostProof.gone(pid, start),
        leadsGroup: (pid, start) => hostProof.leadsGroup(pid, start),
      },
    },
  );
  worlds.push(w);
  const first = await w.pipes.launch(w.spec([process.execPath, '-e', '']));
  if (!first.ok) throw new Error(first.error);
  handles.push(first.value);
  expect(await first.value.exited).toBe(0);
  const start = await w.files.number(`${w.ferret}/${first.value.generation}`, 'start');
  if (start === undefined) throw new Error('the child recorded no start mark');
  const tmux = new BunTmuxProcess('tmux', w.socket);
  await waitFor(async () => {
    const sessions = await tmux.execute(['list-sessions']).catch(() => undefined);
    return sessions === undefined || sessions.code !== 0 || sessions.stdout.trim() === '';
  }, 'the pane shell left');
  believed = start;
  const again = await w.pipes.reattach(w.ferret, { generation: first.value.generation, offset: 0 });
  if (!again.ok) throw new Error(again.error);
  const held = again.value;
  if (held?.kind !== 'held') throw new Error('the finished generation was not held');
  if (held === undefined) throw new Error('the finished generation was not held');
  handles.push(held);
  expect(() => held.write('{"id":1}\n')).toThrow('gone');
});
