/**
 * THE DECISION SLOT ON A DECISIONS ROW (Work E16, `agenda.decision-action`): an agenda about tasks mounts the slot with its tasks, a panel there
 * may claim some of the agenda's own options (the row then draws the rest) and tells the row when it is done (the topic is read again); with no
 * panel installed, or an agenda about no task, there is no slot and the row is the agenda's alone.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { ReactNode } from 'react';
import { TopicPage } from '../../../../app/features/agenda/topic-page.tsx';
import { type AgendaDecisionSlotProps, isAgendaDecisionSlotProps } from '../../../../contract/index.ts';
import { click, mountShell, spin } from '../../../support/app/agenda-mount.tsx';
import { openAgenda, summary, topicRead, topicWorld } from '../../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** A shell with one panel in the decision slot: it records what it is handed, and a button claims `yes` / says it is done. */
const shellWithGate = (seen: (AgendaDecisionSlotProps & { readonly subject?: string })[]) => {
  const gate = (props: Record<string, unknown>): ReactNode => {
    if (!isAgendaDecisionSlotProps(props)) return null;
    seen.push({ ...props, subject: props.subject as string });
    return (
      <div data-gate="">
        <button data-claim="" onClick={() => props.claim(['yes'])} type="button">
          claim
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
  return {
    runtime: {
      surfaces: [],
      appHook: (): unknown => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({ kind: 'ready', panels: { 'decision-action': gate } }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: {
      named: () => undefined,
      panels: (slot: string) =>
        slot === 'agenda.decision-action' ? [{ plugin: 'board', id: 'decision-action', order: 1 }] : [],
    },
  } as never;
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
  mounted = await mount(
    <ShellContext.Provider value={shellWithGate(seen)}>
      <RouterProvider>
        <TopicPage
          now={Date.parse('2026-12-20T12:00:00.000Z')}
          onBack={() => undefined}
          runtime={w.runtime}
          tab="decisions"
          topic="A1"
        />
      </RouterProvider>
    </ShellContext.Provider>,
  );
  await spin();
  return mounted.container as HTMLElement;
};

const buttons = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('[data-agenda="A2"] .fy-topic__answers button')].map(each => each.textContent ?? '');

describe('the decision slot', () => {
  it('mounts the slot on an agenda about tasks and hands the panel the agenda, the topic, its tasks and a way to claim and finish', async () => {
    const seen: (AgendaDecisionSlotProps & { readonly subject?: string })[] = [];
    const root = await drawWithGate(world(['F1']), seen);
    expect(root.querySelector('[data-agenda="A2"] [data-slot="agenda.decision-action"] [data-gate]')).not.toBeNull();
    expect(seen.at(-1)).toMatchObject({ agenda: 'A2', topic: 'A1', tasks: ['F1'], subject: 'A2' });
    expect(typeof seen.at(-1)?.stamp).toBe('string');
    expect(buttons(root)).toEqual(['Yes', 'No', 'Later']);
  });

  it('hides the options a panel claims, and gives them back when it lets go', async () => {
    const seen: (AgendaDecisionSlotProps & { readonly subject?: string })[] = [];
    const root = await drawWithGate(world(['F1']), seen);
    await click(root, '[data-claim]');
    expect(buttons(root)).toEqual(['No', 'Later']);
    await click(root, '[data-unclaim]');
    expect(buttons(root)).toEqual(['Yes', 'No', 'Later']);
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
    expect(buttons(root)).toEqual(['Yes', 'No', 'Later']);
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
    expect(buttons(root)).toEqual(['Yes', 'No', 'Later']);
  });
});

describe('the narrowing of a row’s props', () => {
  it('accepts what a row hands and nothing less', () => {
    expect(
      isAgendaDecisionSlotProps({ agenda: 'A1', tasks: [], claim: () => undefined, onDone: () => undefined }),
    ).toBe(true);
    expect(isAgendaDecisionSlotProps({ agenda: 'A1', tasks: [] })).toBe(false);
    expect(isAgendaDecisionSlotProps(undefined)).toBe(false);
  });
});
