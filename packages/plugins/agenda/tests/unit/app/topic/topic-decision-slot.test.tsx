/**
 * THE DECISION SLOT ON A DECISIONS ROW (Work E16, `agenda.decision-action`): an agenda about tasks mounts the slot with its tasks, a panel there
 * may claim some of the agenda's own options (the row then draws the rest) and tells the row when it is done (the topic is read again); with no
 * panel installed, or an agenda about no task, there is no slot and the row is the agenda's alone.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { TopicPage } from '../../../support/app/topic-page-host.tsx';
import { type AgendaDecisionSlotProps, isAgendaDecisionSlotProps } from '../../../../contract/index.ts';
import { click, mountShell, spin } from '../../../support/app/agenda-mount.tsx';
import { openAgenda, summary, topicRead, topicWorld } from '../../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** The panel Board puts in the decision slot: it records what it is handed, and a button claims `yes` / says it is done. */
const gatePanels = (seen: (AgendaDecisionSlotProps & { readonly subject?: string })[]) => {
  const gate = (props: Record<string, unknown>): ReactNode => {
    if (!isAgendaDecisionSlotProps(props)) return null;
    seen.push({ ...props, subject: props.subject as string });
    return (
      <div data-gate="">
        <button data-claim="" onClick={() => props.claim(['yes'])} type="button">
          claim
        </button>
        <button data-claim-plan="" onClick={() => props.claim(['approve'])} type="button">
          claim the plan
        </button>
        <button data-unclaim="" onClick={() => props.claim([])} type="button">
          unclaim
        </button>
        <button data-done="" onClick={() => props.onDone()} type="button">
          done
        </button>
      </div>
    );
  };
  return { 'agenda.decision-action': [{ plugin: 'board', id: 'decision-action', view: gate }] };
};

const world = (tasks: string[]) => {
  const w = topicWorld();
  w.topic = topicRead({ agendas: [summary(2)] });
  const open = openAgenda(2);
  w.agendas = { A2: { ...open, agenda: { ...open.agenda, links: { tasks } } } };
  return w;
};

const drawWithGate = async (
  w: ReturnType<typeof topicWorld>,
  seen: (AgendaDecisionSlotProps & { readonly subject?: string })[],
) => {
  mounted = await mountShell(
    <TopicPage
      now={Date.parse('2026-12-20T12:00:00.000Z')}
      onBack={() => undefined}
      panels={gatePanels(seen)}
      runtime={w.runtime}
      tab="decisions"
      topic="A1"
    />,
  );
  return mounted.container as HTMLElement;
};

/** Every element that asked to be brought into view, by its text, while `during` ran. */
const broughtIntoView = async (during: (asked: readonly string[]) => Promise<void>): Promise<void> => {
  const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  const asked: string[] = [];
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement): void {
    asked.push(this.textContent ?? '');
  };
  try {
    await during(asked);
  } finally {
    if (before === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    else Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', before);
  }
};

const buttons = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('[data-agenda="A2"] .fy-topic__answers button')].map(
    each => each.querySelector('.fy-topic__answer-label')?.textContent ?? '',
  );

describe('the decision slot', () => {
  it('mounts the slot on an agenda about tasks and hands the panel the agenda, the topic, its tasks and a way to claim and finish', async () => {
    const seen: (AgendaDecisionSlotProps & { readonly subject?: string })[] = [];
    const root = await drawWithGate(world(['F1']), seen);
    expect(root.querySelector('[data-agenda="A2"] [data-slot="agenda.decision-action"] [data-gate]')).not.toBeNull();
    expect(seen.at(-1)).toMatchObject({ agenda: 'A2', topic: 'A1', tasks: ['F1'], subject: 'A2' });
    expect(typeof seen.at(-1)?.stamp).toBe('string');
    expect(buttons(root)).toEqual(['Yes', 'No']);
  });

  it('hides the options a panel claims, and gives them back when it lets go', async () => {
    const seen: (AgendaDecisionSlotProps & { readonly subject?: string })[] = [];
    const root = await drawWithGate(world(['F1']), seen);
    await click(root, '[data-claim]');
    expect(buttons(root)).toEqual(['No']);
    await click(root, '[data-unclaim]');
    expect(buttons(root)).toEqual(['Yes', 'No']);
  });

  it('reads the topic again when the panel says it is done', async () => {
    const w = world(['F1']);
    const root = await drawWithGate(w, []);
    const reads = (): number => w.asked.filter(each => each.route === 'GET /v1/topics/:id').length;
    const before = reads();
    await click(root, '[data-done]');
    expect(reads()).toBeGreaterThan(before);
  });

  it('mounts no slot for an agenda about no task', async () => {
    const root = await drawWithGate(world([]), []);
    expect(root.querySelector('[data-slot="agenda.decision-action"]')).toBeNull();
    expect(buttons(root)).toEqual(['Yes', 'No']);
  });

  it('with no panel installed (no board) the row has no slot and no Approve of its own: only the agenda’s buttons', async () => {
    const w = world(['F1']);
    mounted = await mountShell(
      <TopicPage
        now={Date.parse('2026-12-20T12:00:00.000Z')}
        onBack={() => undefined}
        runtime={w.runtime}
        tab="decisions"
        topic="A1"
      />,
    );
    const root = mounted.container as HTMLElement;
    expect(root.querySelector('[data-slot="agenda.decision-action"]')).toBeNull();
    expect(root.querySelector('[data-spec-gate]')).toBeNull();
    expect(buttons(root)).toEqual(['Yes', 'No']);
  });
});

describe('the yes to a plan or a design on a row', () => {
  const PLAN_ACTION = {
    type: 'choice',
    options: [
      { id: 'approve', label: 'Approve' },
      { id: 'not-now', label: 'Not now' },
    ],
    recommended: 'approve',
    why: 'It is right.',
  } as never;
  const planWorld = (raiseKey: string, tasks: string[] = ['F1']) => {
    const w = world(tasks);
    const open = openAgenda(2, { action: PLAN_ACTION });
    w.agendas = { A2: { ...open, agenda: { ...open.agenda, links: { tasks } } } };
    w.asks = { A2: { raiser: 'board', raiseKey } };
    return w;
  };

  it('is offered by no row, with no panel, with a panel that never answers and with one that lets go; the row leads to the text', async () => {
    for (const [raiseKey, way] of [
      ['board.spec:F1:v2', 'Read the spec'],
      ['board.design:F1:v2', 'Read the design'],
      ['board.spec:F1:v2:after-A7', 'Read the spec'],
    ] as const) {
      const w = planWorld(raiseKey);
      const root = await drawWithGate(w, []);
      expect(buttons(root)).toEqual(['Not now']);
      expect(root.querySelector('[data-read-plan]')?.textContent).toBe(way);
      expect(root.querySelector('[data-read-plan]')?.getAttribute('href')).toContain('A2');
      await click(root, '[data-unclaim]');
      expect(buttons(root)).toEqual(['Not now']);
      await mounted?.unmount();
      // An agenda about no task mounts no panel at all.
      const alone = await drawWithGate(planWorld(raiseKey, []), []);
      expect(alone.querySelector('[data-gate]')).toBeNull();
      expect(buttons(alone)).toEqual(['Not now']);
      expect(alone.querySelector('[data-read-plan]')?.textContent).toBe(way);
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('shows one way, not two: the row’s own goes when the panel shows its own', async () => {
    const root = await drawWithGate(planWorld('board.spec:F1:v2'), []);
    await click(root, '[data-claim-plan]');
    expect(root.querySelector('[data-read-plan]')).toBeNull();
    expect(buttons(root)).toEqual(['Not now']);
  });
});

describe('what a panel says a press came to is kept by the tab, keyed to the agenda and the task', () => {
  const SENTENCE = '&F1 holds spec version 3, not 2: read it again';
  /** A live refresh closed A2 (the spec moved to v3) and raised A3: the row, and the panel in it, are gone. */
  const supersede = async (w: ReturnType<typeof world>): Promise<void> => {
    const open = openAgenda(3);
    w.agendas = { A3: { ...open, agenda: { ...open.agenda, links: { tasks: ['F1'] } } } };
    w.topic = topicRead({ agendas: [summary(3), summary(2, { state: 'dismissed', closeReason: 'superseded' })] });
    await interact(() => w.changed());
    await spin();
  };
  const alerts = (root: HTMLElement): string[] =>
    [...root.querySelectorAll('[data-decision-outcome]')].map(each => each.textContent ?? '');

  it('still shows a refusal that arrives AFTER a live refresh took the row away (the response comes last)', async () => {
    const seen: (AgendaDecisionSlotProps & { readonly subject?: string })[] = [];
    const w = world(['F1']);
    const root = await drawWithGate(w, seen);
    const first = seen[0] as AgendaDecisionSlotProps;
    await interact(() => first.outcome('F1', null));
    await supersede(w);
    expect(root.querySelector('[data-agenda="A2"]')).toBeNull();
    await interact(() => first.outcome('F1', SENTENCE));
    expect(root.querySelector('[data-decision-outcome="A2"]')?.getAttribute('role')).toBe('alert');
    expect(alerts(root)).toEqual([SENTENCE]);
  });

  it('still shows a refusal that came first when the refresh then takes the row away (the refresh comes last)', async () => {
    const seen: (AgendaDecisionSlotProps & { readonly subject?: string })[] = [];
    const w = world(['F1']);
    const root = await drawWithGate(w, seen);
    await interact(() => (seen[0] as AgendaDecisionSlotProps).outcome('F1', SENTENCE));
    // While the row stands, the sentence is under it.
    expect(root.querySelector('[data-agenda="A2"] [data-decision-outcome]')?.textContent).toBe(SENTENCE);
    await supersede(w);
    expect(root.querySelector('[data-agenda="A2"]')).toBeNull();
    expect(alerts(root)).toEqual([SENTENCE]);
  });

  it('keeps one sentence per agenda and task, and a new press (a null) clears only its own', async () => {
    const seen: (AgendaDecisionSlotProps & { readonly subject?: string })[] = [];
    const root = await drawWithGate(world(['F1', 'F2']), seen);
    const first = seen[0] as AgendaDecisionSlotProps;
    await interact(() => first.outcome('F1', 'no authority'));
    await interact(() => first.outcome('F2', 'already approved'));
    await interact(() => first.outcome('F1', SENTENCE));
    expect(alerts(root)).toEqual(['already approved', SENTENCE]);
    await interact(() => first.outcome('F2', null));
    expect(alerts(root)).toEqual([SENTENCE]);
  });

  it('brings each refusal into view once: another drawing of the row does not, another sentence does', async () => {
    const seen: (AgendaDecisionSlotProps & { readonly subject?: string })[] = [];
    const root = await drawWithGate(world(['F1', 'F2']), seen);
    const first = seen[0] as AgendaDecisionSlotProps;
    await broughtIntoView(async asked => {
      await interact(() => first.outcome('F1', 'no authority'));
      expect(asked).toEqual(['no authority']);
      // A second task's refusal draws the row again, and the first one still stands in it.
      await interact(() => first.outcome('F2', 'already approved'));
      expect(alerts(root)).toEqual(['no authority', 'already approved']);
      expect(asked).toEqual(['no authority', 'already approved']);
      await interact(() => first.outcome('F1', SENTENCE));
      expect(asked).toEqual(['no authority', 'already approved', SENTENCE]);
    });
  });
});

describe('the narrowing of a row’s props', () => {
  it('accepts what a row hands and nothing less', () => {
    expect(
      isAgendaDecisionSlotProps({
        agenda: 'A1',
        tasks: [],
        claim: () => undefined,
        onDone: () => undefined,
        outcome: () => undefined,
      }),
    ).toBe(true);
    expect(isAgendaDecisionSlotProps({ agenda: 'A1', tasks: [] })).toBe(false);
    expect(isAgendaDecisionSlotProps(undefined)).toBe(false);
  });
});
