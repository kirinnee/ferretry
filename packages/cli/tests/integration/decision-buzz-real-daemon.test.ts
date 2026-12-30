import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OpenQuestions } from '../../../core/asks/contract/v2/questions.ts';
import { enrolment, PRELOAD, pushes } from './support/one-phone.ts';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * WORK THAT STANDS STILL UNTIL THE OWNER DECIDES REACHES HIS PHONE, once, on a real daemon with the real `fy` and one made-up phone. With the Agenda off a
 * plan that waits for his yes rings by itself, and not again when the daemon restarts; one its ferret writes again is a new item, and has its own. With the
 * Agenda on it is seen on an item of its ferret, so it rings nobody by itself: the stop of that ferret does, as for each of its items, and when no item
 * shows it the Board's own notice (`not-shown.test.ts`). The first row is the control: this phone is reached at all.
 */

setDefaultTimeout(240_000);

const HEADINGS: Readonly<Record<string, string>> = {
  '## Done when': '- G1: the lamp is warmer',
  '## Built check': '- run: bun test (proves G1)',
  '## Fits with the open work': 'nothing fits: a lamp of its own',
};

describe.each([
  ['Agenda OFF', 'work: on\nplugins:\n  agenda: off\n'],
  ['Agenda ON', 'work: on\n'],
] as const)('the phone, for work that waits for a decision, with the %s', (name, workOn) => {
  /** How often one plan that waits rings by itself. */
  const rings = name === 'Agenda OFF' ? 1 : 0;
  let daemon: RealDaemon;
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fy-decision-'));
    daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], await enrolment(), {
      preload: PRELOAD,
      workOn,
      restartable: true,
    });
  });
  afterAll(async () => {
    await daemon?.dispose();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  });

  const fy = async (actor: string, args: readonly string[]) => {
    const ran = await daemon.fy(actor, args);
    expect(ran.code, `fy ${args.join(' ')} (as ${actor}): ${ran.err}${ran.out}`).toBe(0);
    return ran;
  };
  /** The count once it is `wanted` (a push goes out after the answer), then a settle in which one too many would show. */
  const settled = async (wanted: number): Promise<number> => {
    for (let waited = 0; waited < 6_000 && (await pushes(daemon)) < wanted; waited += 100) await Bun.sleep(100);
    await Bun.sleep(400);
    return await pushes(daemon);
  };

  it('is reached at all: a notice that asks for the phone', async () => {
    await fy('f1', ['notify', 'Relay is down', '--buzz', '--ferret', 'f1']);
    expect(await settled(1)).toBe(1);
  });

  it(`buzzes ${rings === 1 ? 'once' : 'not at all by itself'} for a plan that waits for the yes, and not again after a restart`, async () => {
    const before = await pushes(daemon);
    const wish = ['--kind', 'feature', '--assignee', 'f1', '--ask-source', 'https://example.test/chat/1'];
    const made = await fy('owner', [
      ...['task', 'new', '--title', 'Warm the porch lamp', '--ask', 'Please warm the porch lamp.', '--json'],
      ...wish,
    ]);
    const { id } = (made.json as { task: { id: string } }).task;
    await fy('f1', ['task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'medium']);
    await fy('f1', ['task', 'stage', id, 'spec', '--reason', 'triaged']);
    expect(await settled(before)).toBe(before);

    const template = (await fy('f1', ['task', 'spec', '--template', 'make'])).out;
    const plan = join(dir, 'plan.md');
    const lines = template
      .split('\n')
      .flatMap(line => (line.startsWith('## ') ? [line, HEADINGS[line] ?? 'said', ''] : [line]));
    await writeFile(plan, lines.join('\n'));
    await fy('f1', ['task', 'spec', id, '--file', plan]);
    // The plan does wait for him: without this a missing push would prove nothing.
    const waits = async (): Promise<void> => {
      const read = await daemon.call('GET', `/v1/questions?task=${id}`);
      expect((JSON.parse(read.text) as OpenQuestions).questions, read.text).toHaveLength(rings);
      const plan = await daemon.call('GET', `/v1/board/tasks/${id}/spec`);
      expect(JSON.parse(plan.text), plan.text).toMatchObject({ state: 'waiting-owner' });
    };
    await waits();
    expect(await settled(before + rings)).toBe(before + rings);
    // It still waits after a restart, and says nothing again.
    await fy('owner', ['daemon', 'restart']);
    await waits();
    expect(await settled(before + rings)).toBe(before + rings);
    // The ferret writes its plan again while it waits: the old item is closed and a new one stands in its place, so the tap of the
    // first message leads to no button any more. The new item has its own message, one.
    await writeFile(plan, lines.join('\n').replace('the lamp is warmer', 'the lamp is warmer and dimmer'));
    await fy('f1', ['task', 'spec', id, '--file', plan]);
    await waits();
    expect(await settled(before + 2 * rings)).toBe(before + 2 * rings);
    // His yes ends it: the work that starts now sends nothing.
    await fy('owner', ['task', 'approve', id]);
    expect(await settled(before + 2 * rings)).toBe(before + 2 * rings);
  });
});
