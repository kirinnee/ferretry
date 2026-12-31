import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OpenQuestions } from '../../../core/asks/contract/v2/questions.ts';
import { enrolment, PRELOAD, pushes } from './support/one-phone.ts';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A PLAN THAT WAITS FOR THE OWNER'S YES RINGS NO PHONE BY ITSELF, on a real daemon with the real `fy` and one made-up phone. With the Agenda on it is seen on
 * an item of its ferret, and the stop of that ferret rings, as for each of its items; with the Agenda off it stands on its task, which says that it needs the
 * owner. Not after a restart either, nor when it is written again. The first row is the control: this phone is reached at all.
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
] as const)('the phone, for a plan that waits for the yes, with the %s', (_name, workOn) => {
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

  it('is not rung by the plan itself, nor after a restart, nor when it is written again', async () => {
    const before = await pushes(daemon);
    const wish = ['--kind', 'feature', '--assignee', 'f1', '--ask-source', 'https://example.test/chat/1'];
    // About money, so the yes is the owner's.
    const made = await fy('owner', [
      ...[
        'task',
        'new',
        '--title',
        'Charge guests for the lamp',
        '--ask',
        'Please charge guests for the lamp.',
        '--json',
      ],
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
    // The plan does wait for the owner, on its task alone: without this a missing push would prove nothing.
    const waits = async (): Promise<void> => {
      const read = await daemon.call('GET', `/v1/questions?task=${id}`);
      expect((JSON.parse(read.text) as OpenQuestions).questions, read.text).toEqual([]);
      const shown = await daemon.call('GET', `/v1/board/tasks/${id}`);
      expect((JSON.parse(shown.text) as { task: { badges: string[] } }).task.badges, shown.text).toContain('needs-you');
      const plan = await daemon.call('GET', `/v1/board/tasks/${id}/spec`);
      expect(JSON.parse(plan.text), plan.text).toMatchObject({ state: 'waiting-owner' });
    };
    await waits();
    expect(await settled(before)).toBe(before);
    // It still waits after a restart, and says nothing again.
    await fy('owner', ['daemon', 'restart']);
    await waits();
    expect(await settled(before)).toBe(before);
    // The ferret writes its plan again while it waits.
    await writeFile(plan, lines.join('\n').replace('the lamp is warmer', 'the lamp is warmer and dimmer'));
    await fy('f1', ['task', 'spec', id, '--file', plan]);
    await waits();
    expect(await settled(before)).toBe(before);
    // His yes ends it: the work that starts now sends nothing.
    await fy('owner', ['task', 'approve', id]);
    expect(await settled(before)).toBe(before);
  });
});
