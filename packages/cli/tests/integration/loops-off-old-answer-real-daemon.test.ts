import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A TASK AN OLDER BUILD GAVE A LOOP, on a real daemon with Loops off. Nothing asks for that answer any more, so the file is written here as
 * the older build left it: the task still says that its loop stands still, once, and a second start says it no second time.
 */

setDefaultTimeout(120_000);

const LEAD = 'fx-lead';
const STILL = 'Loops is off: the loop of this task stands still';
const SPEC = [
  '# Make spec',
  '## Goal\n\nSort the pine ledger.',
  '## Done when\n\n- G1: the ledger is sorted',
  '## Built check\n\n- run: true (proves G1)',
  '## Fits with the open work\n\nnothing fits: a ledger of its own',
  '## Approach\n\nSort the ledger by hand.',
  '## Decisions\n\n- Keep the old order in a copy.',
  '## Not doing\n\n- Any rewrite of the ledger format.',
  '## Risk\n\n- Low: the copy is kept.\n',
].join('\n\n');

let daemon: RealDaemon;
let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'fy-loops-old-answer-'));
  daemon = await bootRealDaemon([{ id: LEAD, mode: 'auto' }], {}, { workOn: true, restartable: true });
});
afterAll(async () => {
  await daemon?.dispose();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

const ran = async (who: string, ...args: string[]) => {
  const done = await daemon.fy(who, args);
  expect(done.code, `fy ${args.join(' ')} (as ${who}): ${done.err}${done.out}`).toBe(0);
  return done;
};
const shown = async (id: string): Promise<string> => (await ran('owner', 'task', 'show', id, '--json')).out;

describe('Loops off, and an answer from before', () => {
  it('the task says once that its loop stands still, however often the daemon starts', async () => {
    const flags = [
      '--kind',
      'feature',
      '--ask',
      'Please sort the ledger.',
      '--ask-source',
      'https://example.test/pine',
    ];
    const made = await ran('owner', 'task', 'new', 'Pine ledger', ...flags, '--assignee', LEAD, '--json');
    const { id } = (made.json as { task: { id: string } }).task;
    await ran(LEAD, 'task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low');
    await ran('owner', 'task', 'stage', id, 'spec', '--reason', 'triaged');
    const spec = join(folder, 'spec.md');
    await writeFile(spec, SPEC);
    await ran('owner', 'task', 'spec', id, '--file', spec);
    await ran('owner', 'task', 'approve', id);
    expect(await shown(id)).not.toContain('stands still');

    const answer = { loop: 'yes', why: 'a wrong order is hard to see', by: 'ferret', at: '2026-12-20T08:00:00.000Z' };
    await writeFile(
      join(daemon.home, 'state/board/loops.json'),
      JSON.stringify({ format: 1, tasks: { [id]: answer } }),
    );
    await ran('owner', 'daemon', 'restart');
    let task = '';
    for (const until = Date.now() + 30_000; Date.now() < until && !task.includes(STILL); await Bun.sleep(300))
      task = await shown(id);
    expect(task).toContain(STILL);

    await ran('owner', 'daemon', 'restart');
    // The look after a start is quick: this long without a second line is the proof.
    await Bun.sleep(3000);
    expect((await shown(id)).split(STILL)).toHaveLength(2);
  });
});
