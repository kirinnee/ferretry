import { describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { interact, mount } from '@ferretry/app/testing';
import { compactionSentence } from '../../../app/features/context/growth-chart.tsx';
import { ContextPanel } from '../../../app/features/context/context-panel.tsx';
import { InsightList } from '../../../app/features/context/insight-list.tsx';
import { refusalSentence } from '../../../app/features/context/use-context.ts';
import {
  agoText,
  axisTicks,
  clockText,
  durationText,
  estimate,
  percentText,
  tokensText,
  usdText,
} from '../../../app/features/context/format.ts';
import { DaemonCallError } from '../../../app/shell.ts';
import { bigPackAnalysis, contextAnalysis, IDS } from './support/context-analysis.ts';
import { fakeClient, type RecordedCall, refusingClient } from './support/client.ts';
import { mountOpened, startClosed } from './support/folds.ts';

startClosed();

const ROUTE = 'GET /v1/ferrets/:ferretId/context';
const NOW = Date.UTC(2026, 11, 20, 9, 0, 0) + 192 * 60_000;
const text = (container: HTMLElement): string => container.textContent ?? '';

const open = async (answer: (call: RecordedCall) => unknown, scope: 'pack' | 'self' = 'pack') => {
  const client = fakeClient({ [ROUTE]: answer });
  const view = await mountOpened(
    <ContextPanel client={client} subject={IDS.mara} initialScope={scope} now={() => NOW} />,
  );
  return { client, view };
};

describe('usage#0 Context panel (ferret.side)', () => {
  it('draws the figures, the growth chart, where the input went, the turns and the tools', async () => {
    const { client, view } = await open(call => contextAnalysis(call.query?.scope === 'self' ? 'self' : 'pack'));
    try {
      const shown = text(view.container);
      for (const part of ['$19.57', '20.3M', '91%', '168k', 'Context growth', 'Where the input went', 'Turns', 'Tools'])
        expect(shown).toContain(part);
      expect(shown).toContain('~8.73M');
      expect(shown).toContain('Fixed load');
      expect(shown).toContain('mara');
      expect(shown).toContain('C1 · tobi turn 2 auto 168k → 61.0k');
      expect(view.container.querySelector('[data-context-chart] svg')).not.toBeNull();
      expect(client.calls[0]).toMatchObject({ route: ROUTE, params: { ferretId: IDS.mara }, query: { scope: 'pack' } });
    } finally {
      view.unmount();
    }
  });

  it('marks every estimated figure with ~ and says why a turn has no cost', async () => {
    const { view } = await open(() => contextAnalysis());
    try {
      const turns = view.container.querySelector('[data-context-turns]') as HTMLElement;
      expect(text(turns)).toContain('no list price');
      expect(text(turns)).toContain('Read handlers.ts ~3.9k');
      expect(text(view.container.querySelector('[data-context-tools]') as HTMLElement)).toContain('~214k');
      expect(text(view.container.querySelector('[data-context-sources]') as HTMLElement)).toContain('~3.86M');
    } finally {
      view.unmount();
    }
  });

  it('opens a turn to what it added and why the cache missed', async () => {
    const { view } = await open(() => contextAnalysis());
    try {
      const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('.ctx-rowbtn')];
      const ttl = buttons.find(
        button => text(button).includes('tobi') && text(button).includes('1'),
      ) as HTMLButtonElement;
      await interact(() => ttl.click());
      expect(text(view.container)).toContain('Idle 6m 40s; the 5-minute cache expired');
      expect(text(view.container)).toContain('Added this turn ~');
      expect(ttl.getAttribute('aria-expanded')).toBe('true');
      await interact(() => ttl.click());
      expect(text(view.container)).not.toContain('Added this turn ~');
    } finally {
      view.unmount();
    }
  });

  it('narrows to one ferret from the scope switch, and back to the pack', async () => {
    const { client, view } = await open(call => contextAnalysis(call.query?.scope === 'self' ? 'self' : 'pack'));
    try {
      const chips = view.container.querySelectorAll<HTMLButtonElement>('[data-context-scope] button');
      expect([...chips].map(chip => text(chip))).toEqual(['Pack', 'This ferret', 'tobi', 'ines']);
      await interact(() => chips[2]?.click());
      expect(client.calls.at(-1)).toMatchObject({ params: { ferretId: IDS.tobi }, query: { scope: 'self' } });
      await interact(() => chips[0]?.click());
      expect(client.calls.at(-1)).toMatchObject({ params: { ferretId: IDS.mara }, query: { scope: 'pack' } });
    } finally {
      view.unmount();
    }
  });

  it('starts on the ferret alone when asked, and recomputes fresh', async () => {
    const { client, view } = await open(() => contextAnalysis('self'), 'self');
    try {
      expect(client.calls[0]).toMatchObject({ query: { scope: 'self' } });
      expect(view.container.querySelector('[data-context-scope]')).toBeNull();
      const recompute = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(
        b => text(b) === 'Recompute',
      );
      await interact(() => recompute?.click());
      expect(client.calls.at(-1)).toMatchObject({ query: { scope: 'self', fresh: '1' } });
    } finally {
      view.unmount();
    }
  });

  it('says what was cut and what could not be read', async () => {
    const analysis = contextAnalysis('pack', {
      partial: { why: 'Stopped after 20 s; the next read continues.', readFerrets: 2, ofFerrets: 3 },
      members: contextAnalysis().members.map(member =>
        member.id === IDS.ines
          ? { ...member, status: 'unreadable' as const, note: 'Its transcript is not on this machine.' }
          : member,
      ),
    });
    const { view } = await open(() => analysis);
    try {
      const notes = text(view.container.querySelector('[data-context-notes]') as HTMLElement);
      expect(notes).toContain('Partial: Stopped after 20 s');
      expect(notes).toContain('2 of 3 ferrets read in full');
      expect(notes).toContain('ines — Its transcript is not on this machine.');
    } finally {
      view.unmount();
    }
  });

  it('says why a figure is missing instead of drawing a zero', async () => {
    const empty = contextAnalysis('self', {
      kpis: {
        ...contextAnalysis().kpis,
        calls: 0,
        turns: 0,
        tokensIn: 0,
        tokensInNew: 0,
        tokensOut: 0,
        cacheHitPercent: null,
        inPerTurn: null,
        peak: null,
        wallMs: null,
        cost: { usdMicros: 0, unpricedCalls: 0 },
      },
      growth: { window: null, series: [], omittedSeries: 0, misses: [] },
      compactions: [],
      turns: [],
      turnsTotal: 0,
      tools: [],
      inputSources: [],
    });
    const { view } = await open(() => empty, 'self');
    try {
      expect(text(view.container)).toContain('No model request was found in the transcripts read');
      expect(text(view.container)).toContain('no input billed');
      expect(text(view.container)).toContain('no request stated one');
    } finally {
      view.unmount();
    }
  });

  it('says an unpriced cost and an unknown window plainly, and a growth chart with no sizes', async () => {
    const base = contextAnalysis('self');
    const view1 = await open(
      () =>
        contextAnalysis('self', {
          kpis: {
            ...base.kpis,
            cost: { usdMicros: 0, unpricedCalls: 34, why: 'No price is known for gpt-5-codex.' },
            peak: { tokens: 58_000, window: null, ferret: IDS.ines, turn: 1 },
          },
          growth: { window: null, series: [], omittedSeries: 0, misses: [] },
          tools: [],
          inputSources: [],
          turns: [],
          turnsTotal: 0,
          compactions: [],
        }),
      'self',
    );
    try {
      const shown = text(view1.view.container);
      expect(shown).toContain('34 of 34 calls unpriced');
      expect(shown).toContain('window not stated');
      expect(shown).toContain('no curve to draw');
      expect(shown).toContain('nothing to split');
      expect(shown).toContain('No tool was called');
      expect(shown).toContain('No model request was found in the transcripts read, so there are no turns');
    } finally {
      view1.view.unmount();
    }
  });

  it('shows a truncated list of turns with its count', async () => {
    const { view } = await open(() => contextAnalysis('pack', { turnsTotal: 400 }));
    try {
      expect(text(view.container)).toContain('The newest 6 of 400 turns are shown; 394 older turns are left out.');
    } finally {
      view.unmount();
    }
  });

  it('opens a pack of more than 500 turns on its costliest, and one of 500 on its newest', async () => {
    const big = await open(() => contextAnalysis('pack', { turnsTotal: 501 }));
    try {
      expect(text(big.view.container)).toContain('The 6 costliest of 501 turns, costliest first.');
    } finally {
      big.view.unmount();
    }
    const edge = await open(() => contextAnalysis('pack', { turnsTotal: 500 }));
    try {
      expect(text(edge.view.container)).toContain('The newest 6 of 500 turns are shown');
    } finally {
      edge.view.unmount();
    }
  });

  it('opens on the newest turns when a big pack has no costliest list to show', async () => {
    const { view } = await open(() => contextAnalysis('pack', { turnsTotal: 900, costliest: [] }));
    try {
      expect(text(view.container)).toContain('The newest 6 of 900 turns are shown');
    } finally {
      view.unmount();
    }
  });

  it('says a refusal in its own words and tries again on a press', async () => {
    let busy = true;
    const client = fakeClient({
      [ROUTE]: () => {
        if (busy)
          throw new DaemonCallError(429, 'context_busy', 'Two analyses are already running; try again in a moment.');
        return contextAnalysis('self');
      },
    });
    const view = await mountOpened(
      <ContextPanel client={client} subject={IDS.mara} initialScope="self" now={() => NOW} />,
    );
    try {
      expect(view.container.querySelector('[role=alert]')?.textContent).toContain('Two analyses are already running');
      busy = false;
      const retry = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(
        b => text(b) === 'Try again',
      );
      await interact(() => retry?.click());
      expect(text(view.container)).toContain('$19.57');
    } finally {
      view.unmount();
    }
  });

  it('the first read is a loader in the middle of the panel; a refresh and a refusal never leave one behind', async () => {
    const waiting = await mount(
      <ContextPanel
        client={fakeClient({ [ROUTE]: () => new Promise(() => undefined) })}
        subject={IDS.mara}
        initialScope="self"
        now={() => NOW}
      />,
    );
    try {
      const loader = waiting.container.querySelector('[data-loading="panel"]');
      expect(loader?.textContent).toContain('Reading the context…');
      // The scope switch above it stays put: the loader is the panel's own part, not a replacement of the panel.
      expect(loader?.parentElement?.hasAttribute('data-context-panel')).toBe(true);
    } finally {
      waiting.unmount();
    }
    // A refresh (Recompute) behind figures that stand is the header's own "reading…", never a loader over them.
    const { view } = await open(() => contextAnalysis('self'), 'self');
    try {
      const recompute = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(
        b => text(b) === 'Recompute',
      );
      await interact(() => recompute?.click());
      expect(view.container.querySelector('[data-loading="panel"]')).toBeNull();
      expect(text(view.container)).toContain('$19.57');
    } finally {
      view.unmount();
    }
    // A read that is refused ends the loader and says why.
    const refused = await mount(
      <ContextPanel client={refusingClient(429, 'context_busy', 'Busy.')} subject={IDS.mara} now={() => NOW} />,
    );
    try {
      expect(refused.container.querySelector('[data-loading="panel"]')).toBeNull();
      expect(refused.container.querySelector('[role=alert]')?.textContent).toContain('Busy.');
    } finally {
      refused.unmount();
    }
  });

  it('a panel nobody is looking at has not begun to read, so it draws no loader (a wait that never ends)', async () => {
    const hidden = await mount(
      <div hidden>
        <ContextPanel
          client={fakeClient({ [ROUTE]: () => new Promise(() => undefined) })}
          subject={IDS.mara}
          now={() => NOW}
        />
      </div>,
    );
    try {
      expect(hidden.container.querySelector('[data-loading]')).toBeNull();
      expect(text(hidden.container)).toContain('Reading the context…');
    } finally {
      hidden.unmount();
    }
  });

  it('draws nothing but a sentence without a ferret', async () => {
    const view = await mountOpened(<ContextPanel client={refusingClient(500, 'x', 'x')} subject={undefined} />);
    try {
      expect(text(view.container)).toContain('Open a ferret');
    } finally {
      view.unmount();
    }
  });

  it('refuses an answer in the wrong shape with a sentence, not a half-drawn page', async () => {
    const { view } = await open(() => ({ v: 2 }), 'self');
    try {
      expect(view.container.querySelector('[role=alert]')?.textContent).toContain('could not be read');
    } finally {
      view.unmount();
    }
  });
});

describe('usage#0 Context panel · a pack of 340 ferrets', () => {
  const openBig = async () => {
    const big = bigPackAnalysis();
    const client = fakeClient({
      [ROUTE]: (call: RecordedCall) =>
        call.query?.scope === 'self' ? contextAnalysis('self', { ferret: call.params?.ferretId as never }) : big,
    });
    const view = await mountOpened(<ContextPanel client={client} subject={big.ferret} now={() => NOW} />);
    return { big, client, view };
  };

  it('keeps Pack and This ferret and puts the other 339 behind one searchable picker, not 340 chips', async () => {
    const { view } = await openBig();
    try {
      const scope = view.container.querySelector('[data-context-scope]') as HTMLElement;
      expect([...scope.querySelectorAll('button')].filter(b => !b.getAttribute('role')).map(b => text(b))).toEqual([
        'Pack',
        'This ferret',
      ]);
      expect(text(scope.querySelector('[role="combobox"]') as HTMLElement)).toContain('Another ferret (339)');
      expect(scope.querySelectorAll('button').length).toBeLessThan(6);
    } finally {
      view.unmount();
    }
  });

  it('chooses another ferret from the picker and reads that ferret alone', async () => {
    const { client, view } = await openBig();
    try {
      const box = view.container.querySelector('[data-context-pick] [role="combobox"]') as HTMLElement;
      await interact(() => box.click());
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item =>
        (item.textContent ?? '').includes('old-77'),
      );
      expect(option).toBeDefined();
      await interact(() => option?.click());
      expect(client.calls.at(-1)).toMatchObject({ params: { ferretId: 'f-big-77' }, query: { scope: 'self' } });
    } finally {
      view.unmount();
    }
  });

  it('says how many curves, compactions and turns are left out, and draws the newest 50 turns a page at a time', async () => {
    const { view } = await openBig();
    try {
      const shown = text(view.container);
      expect(shown).toContain('6 curves drawn: the ferrets with the largest context.');
      expect(shown).toContain('334 more ferrets have a curve that is not drawn');
      expect(shown).toContain('The newest 6 of 90 compactions are marked; the older ones are left out.');
      // A pack this big opens on its costliest turns; the Newest toggle gives the pages of the newest.
      expect(shown).toContain('The 25 costliest of 12000 turns, costliest first.');
      const rows = () => view.container.querySelectorAll('[data-context-turns] tbody tr').length;
      expect(rows()).toBe(25);
      await interact(() => (view.container.querySelector('[data-segment="newest"]') as HTMLButtonElement).click());
      expect(text(view.container)).toContain('The newest 50 of 12000 turns are shown; 11950 older turns are left out.');
      expect(rows()).toBe(50);
      const more = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(b =>
        text(b).startsWith('Show 50 older turns'),
      ) as HTMLButtonElement;
      await interact(() => more.click());
      expect(rows()).toBe(100);
      expect(text(view.container)).toContain(
        'The newest 100 of 12000 turns are shown; 11900 older turns are left out.',
      );
    } finally {
      view.unmount();
    }
  });

  it('gives a pack of a few ferrets a chip for each, and a ferret alone no scope switch', async () => {
    const { view } = await open(() => contextAnalysis('pack'));
    try {
      expect(view.container.querySelector('[data-context-pick]')).toBeNull();
    } finally {
      view.unmount();
    }
  });
});

describe('usage#0 Context panel · spelling of numbers', () => {
  it('writes sizes three or four figures wide and every estimate with a tilde', () => {
    expect([912, 9_100, 67_300, 168_000, 1_750_000, 20_300_000].map(tokensText)).toEqual([
      '912',
      '9.1k',
      '67.3k',
      '168k',
      '1.75M',
      '20.3M',
    ]);
    expect(estimate(4_260_000)).toBe('~4.26M');
    expect(percentText(91.4)).toBe('91%');
  });
  it('writes dollars, durations and times', () => {
    expect([19_570_000, 4_000, 0].map(usdText)).toEqual(['$19.57', '$0.004', '$0.00']);
    expect([400, 45_000, 250_000, 11_520_000].map(durationText)).toEqual(['<1s', '45s', '4m 10s', '3h 12m']);
    expect(clockText(75 * 60_000)).toBe('1:15');
    expect([10_000, 120_000, 3 * 3_600_000, 2 * 86_400_000].map(agoText)).toEqual([
      'just now',
      '2m ago',
      '3h ago',
      '2d ago',
    ]);
  });
  it('puts round ticks on an axis, two at least', () => {
    expect(axisTicks(168_000)).toEqual([0, 100_000, 200_000]);
    expect(axisTicks(0)).toEqual([0, 1]);
  });
  it('writes a compaction with or without the sizes the harness recorded', () => {
    const base = {
      ferret: IDS.mara,
      at: '2026-12-20T09:00:00.000Z',
      turn: 3,
      trigger: null,
      before: null,
      after: null,
    };
    expect(compactionSentence(base, 'mara', 2)).toBe('C2 · mara turn 3 compaction (the harness recorded no sizes)');
  });
  it('turns a refusal into a sentence and tells a busy daemon from a broken one', () => {
    expect(refusalSentence(new DaemonCallError(429, 'context_busy', 'busy'))).toEqual({ why: 'busy', busy: true });
    expect(refusalSentence(new DaemonCallError(403, 'forbidden', 'No.'))).toEqual({ why: 'No.', busy: false });
    expect(refusalSentence('x').why).toBe('The read failed.');
  });
});

it('shows a fork’s populated history chart even before it spends on a new call', async () => {
  // Arrange
  const base = contextAnalysis();
  const input = {
    ...base,
    kpis: { ...base.kpis, calls: 0, tokensIn: 0, tokensOut: 0, cost: { usdMicros: 0, unpricedCalls: 0 } },
  };
  // Act
  const { view } = await open(() => input);
  try {
    // Assert
    expect(text(view.container)).toContain('Context growth');
    expect(view.container.querySelector('[data-context-chart] svg')).not.toBeNull();
    expect(text(view.container)).not.toContain('No model request was found');
  } finally {
    view.unmount();
  }
});

describe('usage#0 Context panel · fixed load', () => {
  it('lists what the launch loaded with ~ sizes, never-used servers, the unrecorded rest and the measured first request', async () => {
    const { view } = await open(() => contextAnalysis());
    try {
      const fixed = text(view.container.querySelector('[data-context-fixed]') as HTMLElement);
      for (const part of [
        'CLAUDE.md',
        '~7.4k',
        'mobbin',
        'never used',
        'ferretry',
        'used · 41',
        'not recorded',
        '~21.2k',
        'Codex',
      ])
        expect(fixed).toContain(part);
      expect(fixed).toContain('First request, measured');
      expect(fixed).toContain('31.0k');
      expect(fixed).toContain('16% of window');
    } finally {
      view.unmount();
    }
  });

  it('says "unknown" where the evidence is partial and "not tracked" for a harness whose calls name no server', async () => {
    const base = contextAnalysis();
    const answer = contextAnalysis('pack', {
      fixedLoad: {
        ...base.fixedLoad,
        rows: [
          { kind: 'mcp', name: 'mobbin', size: null, use: 'unknown', calls: 0 },
          { kind: 'mcp', name: 'ferretry', size: null, use: 'used', calls: null },
          { kind: 'skill', name: 'cli-authoring', size: null, use: 'not-tracked', calls: 0 },
          { kind: 'brief', name: 'Assigned task', size: null, use: 'not-tracked', calls: 0 },
        ],
      },
    });
    const { view } = await open(() => answer);
    try {
      const rows = [...view.container.querySelectorAll('[data-context-fixed] tbody tr')].map(row =>
        text(row as HTMLElement),
      );
      expect(rows[0]).toContain('unknown');
      expect(rows[0]).not.toContain('never used');
      expect(rows[1]).toMatch(/used$/u);
      expect(rows[2]).toContain('not tracked');
      expect(rows[3]).not.toContain('not tracked');
      expect(text(view.container.querySelector('[data-context-fixed]') as HTMLElement)).toContain(
        'Codex’s calls do not name an MCP server or a skill',
      );
    } finally {
      view.unmount();
    }
  });

  it('says there is no launch record, and lists nothing in its place', async () => {
    const answer = contextAnalysis('pack', {
      fixedLoad: {
        ferret: IDS.mara,
        record: { status: 'none', why: 'No launch record' },
        firstRequest: null,
        rows: [],
        recorded: { tokens: 0, estimated: true },
        unrecorded: null,
      },
    });
    const { view } = await open(() => answer);
    try {
      const fixed = text(view.container.querySelector('[data-context-fixed]') as HTMLElement);
      expect(fixed).toContain('No launch record');
      expect(fixed).not.toContain('Loaded at start');
    } finally {
      view.unmount();
    }
  });
});

describe('usage#0 Context panel · repeats, large results and sub-ferrets', () => {
  it('lists files read again with ~ sizes and the turns, large reads nothing touched, and never-called MCP servers', async () => {
    const { view } = await open(() => contextAnalysis());
    try {
      const repeats = text(view.container.querySelector('[data-context-repeats]') as HTMLElement);
      for (const part of [
        'Read handlers.ts',
        '6×',
        '3 ferrets',
        '~74.0k',
        '~14.8k',
        'mara #3',
        'Read build.log',
        '~31.2k',
      ])
        expect(repeats).toContain(part);
      expect(text(view.container.querySelector('[data-context-idle-mcp]') as HTMLElement)).toContain('mobbin');
    } finally {
      view.unmount();
    }
  });

  it('says so when nothing was read twice, and draws the sub-ferret table with its brief and result', async () => {
    const { view } = await open(() =>
      contextAnalysis('pack', { repeats: [], repeatsTotal: 0, unreferenced: [], repeatsPartial: true }),
    );
    try {
      expect(text(view.container.querySelector('[data-context-repeats]') as HTMLElement)).toContain(
        'Nothing was read more than once among the reads tracked',
      );
      const helpers = text(view.container.querySelector('[data-context-subferrets]') as HTMLElement);
      for (const part of ['tobi', '~9.1k', '~3.4k', '$1.16', 'no list price', 'none yet', 'not stated'])
        expect(helpers).toContain(part);
    } finally {
      view.unmount();
    }
  });
});

const LESSON_ROUTE = 'POST /v1/lessons/proposals/from-evidence';
const typeInto = async (element: HTMLTextAreaElement, value: string): Promise<void> => {
  await interact(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    set?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const openSuggest = async (answers: Record<string, (call: RecordedCall) => unknown>) => {
  const client = fakeClient({ [ROUTE]: () => contextAnalysis(), ...answers });
  const view = await mountOpened(
    <ContextPanel client={client} subject={IDS.mara} initialScope="pack" now={() => NOW} />,
  );
  const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('[data-suggest-lesson]')];
  await interact(() => buttons[0]?.click());
  return { client, view };
};
const dialog = (): HTMLElement => document.body.querySelector('[role="dialog"]') as HTMLElement;

describe('usage#0 Context panel · insights and comparison', () => {
  it('ranks the insights with their savings, evidence turns and the not-known size of an idle server', async () => {
    const { view } = await open(() => contextAnalysis());
    try {
      const shown = text(view.container.querySelector('[data-context-insights]') as HTMLElement);
      for (const part of [
        '1 read was repeated in the same context',
        '~14.8k tokens',
        'mara #3',
        'Cache missed 1 time',
        '80.0k tokens',
        'size not known',
        'Suggestions only',
      ])
        expect(shown).toContain(part);
    } finally {
      view.unmount();
    }
  });

  it('opens a citation to the evidence it carries, even for a turn the table does not hold', async () => {
    const { view } = await open(() => contextAnalysis());
    try {
      const insights = view.container.querySelector('[data-context-insights]') as HTMLElement;
      const cites = [...insights.querySelectorAll<HTMLButtonElement>('[data-context-citation]')];
      expect(cites.map(cite => [text(cite), cite.getAttribute('aria-expanded')])).toEqual([
        ['mara #3', 'false'],
        ['tobi #1', 'false'],
        ['tobi #1', 'false'],
      ]);
      expect(insights.querySelector('[data-context-evidence]')).toBeNull();
      await interact(() => cites[0]?.click());
      const body = insights.querySelector('[data-context-evidence]') as HTMLElement;
      expect(text(body)).toContain('mara turn 3');
      expect(text(body)).toContain('read again; first read at turn 1 and still in the context.');
      expect(text(body)).toContain('~12.4k tokens');
      expect(cites[0]?.getAttribute('aria-expanded')).toBe('true');
      // Another citation replaces it; a measured size carries no "~".
      await interact(() => cites[2]?.click());
      expect(insights.querySelectorAll('[data-context-evidence]')).toHaveLength(1);
      expect(text(insights.querySelector('[data-context-evidence]') as HTMLElement)).toContain(
        'Idle for 12 minutes, longer than the cache lives. 80.0k tokens.',
      );
      await interact(() => cites[2]?.click());
      expect(insights.querySelector('[data-context-evidence]')).toBeNull();
      expect(text(insights)).toContain('+3 more');
    } finally {
      view.unmount();
    }
  });

  it('gives each read its own citation when one turn repeats two reads: each opens alone', async () => {
    const read = (file: string, tokens: number) => ({
      ferret: IDS.mara,
      turn: 4,
      detail: `${file} read again; first read at turn 1 and still in the context.`,
      tokens: { tokens, estimated: true },
    });
    const analysis = contextAnalysis();
    const first = analysis.insights[0];
    if (first === undefined) throw new Error('no insight');
    const { view } = await open(() =>
      contextAnalysis('pack', {
        insights: [
          { ...first, evidence: [read('a.ts', 1_000), read('b.ts', 2_000), ...first.evidence], evidenceTotal: 4 },
        ],
      }),
    );
    try {
      const insights = view.container.querySelector('[data-context-insights]') as HTMLElement;
      const cites = [...insights.querySelectorAll<HTMLButtonElement>('[data-context-citation]')];
      expect(cites.map(cite => text(cite))).toEqual(['mara #4 (1 of 2)', 'mara #4 (2 of 2)', 'mara #3', 'tobi #1']);
      await interact(() => cites[1]?.click());
      expect(cites.map(cite => cite.getAttribute('aria-expanded'))).toEqual(['false', 'true', 'false', 'false']);
      const bodies = [...insights.querySelectorAll<HTMLElement>('[data-context-evidence]')];
      expect(bodies).toHaveLength(1);
      expect(text(bodies[0] as HTMLElement)).toContain('b.ts read again');
      await interact(() => cites[0]?.click());
      expect(cites.map(cite => cite.getAttribute('aria-expanded'))).toEqual(['true', 'false', 'false', 'false']);
      expect(text(insights.querySelector('[data-context-evidence]') as HTMLElement)).toContain('a.ts read again');
      expect(insights.querySelectorAll('[data-context-evidence]')).toHaveLength(1);
    } finally {
      view.unmount();
    }
  });

  it('keeps the open citation on the same read when a poll reorders its turn', async () => {
    const read = (file: string, tokens: number) => ({
      ferret: IDS.mara,
      turn: 4,
      detail: `${file} read again; first read at turn 1 and still in the context.`,
      tokens: { tokens, estimated: true },
    });
    const base = contextAnalysis();
    const first = base.insights[0];
    if (first === undefined) throw new Error('no insight');
    const withReads = (reads: ReturnType<typeof read>[]) => ({
      ...base,
      insights: [{ ...first, evidence: reads, evidenceTotal: reads.length }],
    });
    const client = fakeClient({});
    const a = read('a.ts', 1_000);
    const b = read('b.ts', 2_000);
    const view = await mount(<InsightList analysis={withReads([a, b])} client={client} />);
    try {
      const open = () => view.container.querySelector('[data-context-evidence]');
      await interact(() => view.container.querySelectorAll<HTMLButtonElement>('[data-context-citation]')[1]?.click());
      expect(text(open() as HTMLElement)).toContain('b.ts read again');

      // Act: the next poll lists the same two reads in the other order.
      await view.render(<InsightList analysis={withReads([b, a])} client={client} />);

      // Assert: the open citation is still b.ts, now the first control; a.ts did not take its place.
      expect(text(open() as HTMLElement)).toContain('b.ts read again');
      const cites = [...view.container.querySelectorAll<HTMLButtonElement>('[data-context-citation]')];
      expect(cites.map(cite => cite.getAttribute('aria-expanded'))).toEqual(['true', 'false']);
      expect(view.container.querySelectorAll('[data-context-evidence]')).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('tells two identical reads of one turn apart by their order alone', async () => {
    const twin = {
      ferret: IDS.mara,
      turn: 4,
      detail: 'a.ts read again; first read at turn 1 and still in the context.',
      tokens: { tokens: 1_000, estimated: true },
    };
    const base = contextAnalysis();
    const first = base.insights[0];
    if (first === undefined) throw new Error('no insight');
    const view = await mount(
      <InsightList
        analysis={{ ...base, insights: [{ ...first, evidence: [twin, twin], evidenceTotal: 2 }] }}
        client={fakeClient({})}
      />,
    );
    try {
      await interact(() => view.container.querySelectorAll<HTMLButtonElement>('[data-context-citation]')[1]?.click());
      const cites = [...view.container.querySelectorAll<HTMLButtonElement>('[data-context-citation]')];
      expect(cites.map(cite => cite.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
    } finally {
      await view.unmount();
    }
  });

  it('says nothing stands out when there are no insights', async () => {
    const { view } = await open(() => contextAnalysis('pack', { insights: [] }));
    try {
      expect(text(view.container.querySelector('[data-context-insights]') as HTMLElement)).toContain(
        'Nothing stands out',
      );
    } finally {
      view.unmount();
    }
  });

  it('draws the median and range of your packs, marking only the figure outside the usual range', async () => {
    const { view } = await open(() => contextAnalysis());
    try {
      const compare = view.container.querySelector('[data-context-compare]') as HTMLElement;
      for (const part of [
        'Tokens in per turn',
        '700k',
        '520k',
        'Cache hit',
        '88%',
        'Cost per turn',
        '$0.67',
        '$0.48',
        '12 ended packs',
      ])
        expect(text(compare)).toContain(part);
      const warned = [...compare.querySelectorAll('td.ctx-warn')].map(cell => text(cell as HTMLElement));
      expect(warned).toEqual(['700k', '$0.67']);
    } finally {
      view.unmount();
    }
  });

  it('says there are not enough packs yet instead of drawing a range', async () => {
    const { view } = await open(() =>
      contextAnalysis('pack', { compare: { status: 'not-enough', packs: 2, needed: 5 } }),
    );
    try {
      expect(text(view.container.querySelector('[data-context-compare]') as HTMLElement)).toBe(
        'Not enough packs yet: 2 ended packs on this machine, and a comparison needs 5.',
      );
    } finally {
      view.unmount();
    }
  });
});

describe('usage#0 Context panel · suggest a lesson', () => {
  it('offers the sentence for the person to edit, sends THEIR text with the cited turns, and applies nothing', async () => {
    const { client, view } = await openSuggest({
      [LESSON_ROUTE]: () => ({
        outcome: 'filed',
        proposalId: 'lesson_a',
        count: 1,
        summary: 'Filed a new Global lesson for the owner to review.',
      }),
    });
    try {
      const rule = dialog().querySelector('textarea') as HTMLTextAreaElement;
      expect(rule.value).toContain('Read a file once per task');
      await typeInto(rule, 'Read each file once per task, then work from your notes.');
      await interact(() => (dialog().querySelector('[data-suggest-send]') as HTMLButtonElement).click());
      const sent = client.calls.find(call => call.route === LESSON_ROUTE);
      expect(sent?.body).toEqual({
        ferretId: IDS.mara,
        rule: 'Read each file once per task, then work from your notes.',
        scope: 'global',
        evidence: [
          { ferretId: IDS.mara, turn: 3 },
          { ferretId: IDS.tobi, turn: 1 },
        ],
      });
      expect(text(dialog())).toContain('Filed a new Global lesson for the owner to review.');
      expect(text(dialog())).toContain('Nothing is applied until you accept and apply it in Lessons.');
      expect(dialog().querySelector('[data-suggest-send]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('shows the daemon’s refusal in its own words and lets the person try again', async () => {
    const { view } = await openSuggest({
      [LESSON_ROUTE]: () => {
        throw new DaemonCallError(403, 'grant_step_up_required', 'This needs a passkey confirmation.');
      },
    });
    try {
      await interact(() => (dialog().querySelector('[data-suggest-send]') as HTMLButtonElement).click());
      expect(text(dialog())).toContain('This needs a passkey confirmation.');
      expect(dialog().querySelector('[data-suggest-send]')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('will not send an empty rule, and Cancel closes without a call', async () => {
    const { client, view } = await openSuggest({});
    try {
      await typeInto(dialog().querySelector('textarea') as HTMLTextAreaElement, '   ');
      expect((dialog().querySelector('[data-suggest-send]') as HTMLButtonElement).disabled).toBe(true);
      const cancel = [...dialog().querySelectorAll('button')].find(
        button => text(button) === 'Cancel',
      ) as HTMLButtonElement;
      await interact(() => cancel.click());
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(client.calls.some(call => call.route === LESSON_ROUTE)).toBe(false);
    } finally {
      view.unmount();
    }
  });
});

describe('usage#0 Context panel · costliest turns first', () => {
  it('lists the daemon’s costliest turns of a pack of 12 000, which the newest rows do not reach', async () => {
    const view = await mountOpened(
      <ContextPanel
        client={fakeClient({ [ROUTE]: () => bigPackAnalysis() })}
        subject={bigPackAnalysis().ferret}
        now={() => NOW}
      />,
    );
    try {
      const turns = view.container.querySelector('[data-context-turns]') as HTMLElement;
      // 12 000 turns is a big pack: it opens on the costliest, not on a page of the newest.
      expect(turns.querySelectorAll('tbody tr')).toHaveLength(25);
      const newest = turns.querySelector('[data-segment="newest"]') as HTMLButtonElement;
      await interact(() => newest.click());
      expect(turns.querySelectorAll('tbody tr')).toHaveLength(50);
      const costliest = turns.querySelector('[data-segment="costliest"]') as HTMLButtonElement;
      await interact(() => costliest.click());
      const rows = [...view.container.querySelectorAll('[data-context-turns] tbody tr')];
      expect(rows).toHaveLength(25);
      expect(text(rows[0] as HTMLElement)).toContain('$9.00');
      expect(text(view.container.querySelector('[data-context-turns-note]') as HTMLElement)).toContain(
        'The 25 costliest of 12000 turns, costliest first.',
      );
      expect(view.container.querySelector('.ctx-more')).toBeNull();
    } finally {
      view.unmount();
    }
  });
});

describe('usage#0 Context panel · compaction labels on a narrow chart', () => {
  it('gives each label its own row where lines are close, so none overlaps', async () => {
    const view = await mountOpened(
      <ContextPanel
        client={fakeClient({ [ROUTE]: () => bigPackAnalysis() })}
        subject={bigPackAnalysis().ferret}
        now={() => NOW}
      />,
    );
    try {
      const labels = [...view.container.querySelectorAll('[data-compaction-label]')];
      expect(labels.length).toBeGreaterThan(0);
      const spots = labels.map(label => `${label.getAttribute('x')}/${label.getAttribute('y')}`);
      expect(new Set(spots).size).toBe(spots.length);
    } finally {
      view.unmount();
    }
  });

  it('names the lines by number alone when they are too close for "C1", and by "C1" when they are not', async () => {
    // A phone's chart is about 358px wide; the panel's fallback width (560) leaves room for the longer names.
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const putRectBack = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
    HTMLElement.prototype.getBoundingClientRect = function () {
      return this.classList.contains('ctx-chart') ? new DOMRect(0, 0, 358, 190) : originalRect.call(this);
    };
    const names = (view: { readonly container: HTMLElement }) =>
      [...view.container.querySelectorAll('[data-compaction-label]')].map(label => label.textContent);
    const dense = await mountOpened(
      <ContextPanel
        client={fakeClient({ [ROUTE]: () => bigPackAnalysis() })}
        subject={bigPackAnalysis().ferret}
        now={() => NOW}
      />,
    );
    try {
      expect(names(dense)).toEqual(['1', '2', '3', '4', '5', '6']);
      // The sentence under the chart still says what each number is.
      expect(text(dense.container)).toContain('C1 · lead turn 3');
    } finally {
      dense.unmount();
      putRectBack();
    }
    const sparse = await open(() => contextAnalysis());
    try {
      expect(names(sparse.view)).toEqual(['C1']);
    } finally {
      sparse.view.unmount();
    }
  });
});
