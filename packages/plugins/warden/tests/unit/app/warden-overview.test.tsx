import { InstantSchema } from '@ferretry/std';
import { describe, expect, it } from 'bun:test';
import type { WardenActorCounts, WardenDayStats, WardenStatusView } from '../../../app/wire.ts';

import {
  WardenChipBadge,
  WardenOverview,
  type WardenOverviewProps,
} from '../../../app/features/warden/warden-overview.tsx';
import type { WardenReportTarget } from '../../../app/features/warden/warden-overview-model.ts';
import type { WardenReadState } from '../../../app/hooks/use-warden-poll.ts';
import { daemonConnection } from '../../../app/lib/machine.ts';
import { interact, mount, must } from '@ferretry/app/testing';
import { ferretView } from '../../support/app/ferrets.ts';
import { Screens } from '../../support/app/screens.tsx';
import {
  agendaItem,
  wardenAction,
  wardenAgenda,
  wardenFlag,
  wardenConfig,
  wardenFailover,
  wardenInvestigation,
  type OwnerWardenStatusView,
  wardenStatus,
} from '../../support/app/warden.ts';

const NOW = Date.parse('2026-07-31T12:00:00.000Z');
const connection = daemonConnection({ daemonId: 'daemon-a' });

const ready = <T,>(view: T): WardenReadState<T> => ({ status: 'ready', view });

interface Calls {
  readonly sweeps: number[];
  readonly leaves: string[];
  readonly reports: WardenReportTarget[];
  readonly navigations: string[];
}

const props = (overrides: Partial<WardenOverviewProps> = {}): { props: WardenOverviewProps; calls: Calls } => {
  const calls: Calls = { sweeps: [], leaves: [], reports: [], navigations: [] };
  return {
    calls,
    props: {
      connection,
      status: ready(wardenStatus({ lastSweepAt: '2026-07-31T11:59:00.000Z' })),
      attention: ready(wardenAgenda()),
      now: NOW,
      settingsHref: '/d/daemon-a/settings#warden',
      onNavigate: to => calls.navigations.push(to),
      onSweep: () => calls.sweeps.push(1),
      onOpenReport: target => calls.reports.push(target),
      ...overrides,
    },
  };
};

const render = async (overrides: Partial<WardenOverviewProps> = {}) => {
  const built = props(overrides);
  const view = await mount(
    <Screens>
      <WardenOverview {...built.props} />
    </Screens>,
  );
  return { ...view, calls: built.calls };
};

const button = (container: HTMLElement, text: string): HTMLButtonElement =>
  must(
    [...container.querySelectorAll('button')].find(candidate => candidate.textContent?.includes(text)),
    `the ${text} button`,
  );

const counts = (auto = 0, jev = 0, llm = 0, owner?: number): WardenActorCounts => ({
  auto,
  jev,
  llm,
  ...(owner === undefined ? {} : { owner }),
});

const day = (date: string, overrides: Partial<WardenDayStats> = {}): WardenDayStats => ({
  day: date,
  flags: 0,
  jevDecisions: 0,
  investigations: 0,
  jevUsd: 0,
  investigationUsd: 0,
  moved: counts(),
  cleared: counts(),
  stopped: counts(),
  asked: counts(),
  ...overrides,
});

/** Today (Fri 31 Jul) and 6 days back, with 28 Jul missing. */
const history = (): WardenDayStats[] => [
  day('2026-07-25', {
    flags: 10,
    jevDecisions: 8,
    investigations: 2,
    moved: counts(1, 3, 0),
    cleared: counts(0, 4, 1),
  }),
  day('2026-07-26', { flags: 1, moved: counts(1, 0, 0) }),
  day('2026-07-27'),
  day('2026-07-29', { flags: 6, jevDecisions: 5, investigations: 1, cleared: counts(0, 5, 1) }),
  day('2026-07-30', { flags: 4, jevDecisions: 4, moved: counts(2, 2, 0) }),
  day('2026-07-31', {
    flags: 7,
    jevDecisions: 6,
    investigations: 2,
    moved: counts(3, 5, 1),
    cleared: counts(0, 2, 0),
    stopped: counts(0, 0, 1),
    asked: counts(0, 1, 0, 1),
  }),
];

const tileText = (container: HTMLElement, key: string): string =>
  must(container.querySelector(`[data-stat="${key}"]`), `the ${key} tile`).textContent ?? '';

const rows = (container: HTMLElement): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('[data-warden-trigger]'),
];

const known = [
  ferretView('sess-a', { config: { name: 'maryah' } }),
  ferretView('sess-b', { config: { name: 'marin' } }),
  ferretView('sess-c', { config: { name: 'kamila' } }),
];

const actionsStatus = (): OwnerWardenStatusView =>
  wardenStatus({
    lastSweepAt: '2026-07-31T11:59:00.000Z',
    history: history(),
    actions: [
      wardenAction({
        ferret: 'sess-a',
        action: 'restart',
        at: '2026-07-31T11:50:00.000Z',
        by: 'jev',
        confidence: 0.96,
        detail: 'Restarted its process; its terminal had closed.',
        reason: 'The terminal pane had closed.',
        anomalyKind: 'dead_monitor',
      }),
      wardenAction({
        ferret: 'sess-b',
        action: 'stop',
        at: '2026-07-31T11:40:00.000Z',
        by: 'warden',
        actor: 'llm',
        investigator: 'warden-00002a',
        reportPath: 'reports/stop.md',
        detail: 'Stopped it after a long loop.',
      }),
      wardenAction({
        ferret: 'sess-c',
        action: 'nudge',
        at: '2026-07-31T11:30:00.000Z',
        detail: 'Asked it to report.',
      }),
      wardenAction({
        ferret: 'sess-c',
        action: 'nudge',
        at: '2026-07-31T11:20:00.000Z',
        detail: 'Asked it to report.',
      }),
      wardenAction({
        ferret: 'sess-c',
        action: 'nudge',
        at: '2026-07-31T11:10:00.000Z',
        detail: 'Asked it to report.',
      }),
      wardenAction({
        ferret: 'sess-a',
        action: 'bless',
        at: '2026-07-31T10:00:00.000Z',
        by: 'jev',
        confidence: 0.9,
        detail: 'Left alone for 1 h.',
      }),
    ],
  });

describe('WardenOverview', () => {
  it('should name the daemon it reads in its heading, and leave the heading bare without one', async () => {
    // Arrange
    const named = await render({ machineName: 'Office EC2' });
    const bare = await render();
    try {
      // Assert
      expect(named.container.querySelector('h2')?.textContent).toBe('Warden · Office EC2');
      expect(named.container.querySelector('[data-warden-machine]')?.textContent).toBe('Office EC2');
      expect(named.container.querySelector('[aria-label="Warden on Office EC2"]')).not.toBeNull();
      expect(bare.container.querySelector('h2')?.textContent).toBe('Warden');
      expect(bare.container.querySelector('[data-warden-machine]')).toBeNull();
    } finally {
      await named.unmount();
      await bare.unmount();
    }
  });

  it('should say which daemon a failed status is about', async () => {
    // Arrange
    const view = await render({ machineName: 'Office MBP', status: { status: 'error', reason: 'offline' } });
    try {
      // Assert
      expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('Office MBP');
    } finally {
      await view.unmount();
    }
  });

  it('should say it is reading while the status is loading, and count nothing while the feed loads', async () => {
    // Arrange
    const view = await render({ status: { status: 'loading' }, attention: { status: 'loading' } });
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('Reading the Warden’s status…');
      expect(view.container.querySelector('[data-warden-inbox]')).toBeNull();
      expect(text).not.toContain('Watching');
    } finally {
      await view.unmount();
    }
  });

  it('should call a failed status unknown rather than all clear and warn when the notifications cannot be counted', async () => {
    // Arrange
    const view = await render({
      status: { status: 'error', reason: 'status refused' },
      attention: { status: 'error', reason: 'feed refused' },
    });
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('Warden status unavailable');
      expect(text).toContain('status refused. This is unknown, not an all-clear.');
      expect(view.container.querySelector('[data-warden-inbox="warning"]')?.textContent).toBe(
        'Couldn’t count Warden notifications',
      );
      expect(text).not.toContain('No Warden notifications');
    } finally {
      await view.unmount();
    }
  });

  it('should keep the last Warden notification count after a failed refresh and say it is stale', async () => {
    // Arrange
    const view = await render({
      attention: {
        status: 'stale',
        view: wardenAgenda({ outcome: 'items', items: [agendaItem({ ferret: 'sess-a' })] }),
        reason: 'offline',
      },
    });
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('1 Warden notification in Inbox');
      expect(text).toContain('Couldn’t refresh; this is the last count.');
    } finally {
      await view.unmount();
    }
  });

  it('should keep a stale status on screen and say so', async () => {
    // Arrange
    const view = await render({
      status: {
        status: 'stale',
        view: wardenStatus({ lastSweepAt: '2026-07-31T11:59:00.000Z' }),
        reason: 'timeout',
      },
      attention: { status: 'stale', view: wardenAgenda(), reason: 'offline' },
    });
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('Could not refresh the status (timeout); this is the last good read.');
      expect(view.container.querySelector('[data-warden-inbox="warning"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should show the header, the status line, empty lists and a how-it-works disclosure when ready', async () => {
    // Arrange
    const view = await render();
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(view.container.querySelector('h2')?.textContent).toBe('Warden');
      expect(text).toContain('Rules only');
      expect(text).toContain('Nothing is being watched right now.');
      expect(text).toContain('No investigations yet today.');
      expect(text).toContain('The Warden has not flagged or acted on any ferret yet.');
      expect(text).toContain('none reported');
      expect(view.container.querySelector('details summary')?.textContent).toBe('How the Warden works');
      expect(button(view.container, 'Sweep now').disabled).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it('should never show a Needs you heading, the old savings box or an Investigate button', async () => {
    // Arrange
    const view = await render({
      status: ready(actionsStatus()),
      attention: ready(
        wardenAgenda({ outcome: 'items', items: [agendaItem({ ferret: 'sess-a', source: 'question' })] }),
      ),
      ferrets: known,
    });
    try {
      // Act
      const headings = [...view.container.querySelectorAll('h2, h3')].map(node => node.textContent ?? '');
      const text = view.container.textContent ?? '';

      // Assert
      expect(headings.join('|')).not.toContain('Needs you');
      expect(text).not.toContain('Needs you');
      expect(text).not.toContain('Investigate');
      expect(text).not.toContain('Today: ');
    } finally {
      await view.unmount();
    }
  });

  it('should disable Sweep while off', async () => {
    // Arrange
    const off = wardenStatus({ config: wardenConfig({ enabled: false }) });
    const view = await render({ status: ready(off) });
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('The Warden is off.');
      expect(button(view.container, 'Sweep now').disabled).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('should show a sweeping button and a cap warning chip', async () => {
    // Arrange
    const capped = wardenStatus({
      config: wardenConfig({ layers: { jev: false, llm: true } }),
      triage: {
        jev: { configured: false, active: false, reason: 'configured' },
        llm: { configured: true, active: false, reason: 'investigation_cap' },
      },
    });
    const view = await render({ status: ready(capped), sweeping: true });
    try {
      // Act
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toMatch(
        /Full checks paused until [A-Z][a-z]{2}, (?:Jul 31|Aug 1), \d+:00 [AP]M [A-Z]+ \(today’s cap is reached\) — new flags wait for you/u,
      );
      expect(button(view.container, 'Sweeping…').disabled).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('should announce an ok notice as status and an error notice as an alert', async () => {
    // Arrange
    const ok = await render({ notice: { tone: 'ok', text: 'Swept: nothing flagged.' } });
    const err = await render({ notice: { tone: 'err', text: 'The sweep did not run: no' } });
    try {
      // Act
      const okNotice = [...ok.container.querySelectorAll('[role="status"]')].find(node =>
        node.textContent?.includes('Swept'),
      );
      const errNotice = [...err.container.querySelectorAll('[role="alert"]')].find(node =>
        node.textContent?.includes('did not run'),
      );

      // Assert
      expect(okNotice?.className).toContain('text-muted');
      expect(errNotice?.className).toContain('text-err');
    } finally {
      await ok.unmount();
      await err.unmount();
    }
  });

  it('should link to the Inbox with the notification count and route the click', async () => {
    // Arrange
    const agenda = wardenAgenda({
      outcome: 'items',
      items: [
        agendaItem({ id: 'a', ferret: 'sess-a', source: 'question' }),
        agendaItem({ id: 'b', ferret: 'sess-b', source: 'question' }),
      ],
    });
    const one = await render({
      attention: ready(wardenAgenda({ outcome: 'items', items: [agendaItem({ ferret: 'sess-a' })] })),
    });
    const two = await render({ attention: ready(agenda) });
    try {
      // Act
      const link = must(two.container.querySelector<HTMLElement>('[data-warden-inbox="link"] a'), 'the inbox link');
      await interact(() => link.click());

      // Assert
      expect(link.textContent).toBe('2 Warden notifications in Inbox ›');
      expect(one.container.querySelector<HTMLElement>('[data-warden-inbox="link"] a')?.textContent).toBe(
        '1 Warden notification in Inbox ›',
      );
      expect(two.calls.navigations).toHaveLength(1);
    } finally {
      await one.unmount();
      await two.unmount();
    }
  });

  it('should never say there are no notifications while the Warden has an open notice, and list it', async () => {
    // Arrange: a clean ferret feed, and a status that carries one open disk notice
    const open = {
      id: 'A9',
      title: 'The disk is nearly full',
      why: 'Disk: 97% full.',
      howToResolve: 'Free disk space: delete old worktrees, caches and build output you do not need.',
      since: InstantSchema.parse('2026-07-31T11:00:00.000Z'),
      needsOwner: true,
    };
    const view = await render({
      status: ready(wardenStatus({ lastSweepAt: '2026-07-31T11:59:00.000Z', notices: [open] })),
      attention: ready(wardenAgenda({ outcome: 'clean-sweep' })),
    });
    try {
      // Act
      const text = view.container.textContent ?? '';
      const listed = [...view.container.querySelectorAll('[data-warden-notice]')].map(row => row.textContent);

      // Assert
      expect(text).not.toContain('No Warden notifications');
      expect(view.container.querySelector('[data-warden-inbox="none"]')).toBeNull();
      expect(view.container.querySelector('[data-warden-inbox="link"]')?.textContent).toContain(
        '1 Warden notification in Inbox',
      );
      expect(listed).toHaveLength(1);
      expect(listed[0]).toContain(open.title);
      expect(listed[0]).toContain(open.howToResolve);
      // Its words are drawn as on the item itself, so a link in them is a link here too.
      expect(view.container.querySelector('[data-warden-notice] .fy-work-prose')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should count an open notice without naming an Inbox when no Agenda is installed', async () => {
    const view = await mount(
      <WardenOverview
        {...props({
          status: ready(
            wardenStatus({
              lastSweepAt: '2026-07-31T11:59:00.000Z',
              notices: [
                {
                  id: 'A9',
                  title: 'The disk is nearly full',
                  why: 'w',
                  howToResolve: '',
                  since: InstantSchema.parse('2026-07-31T11:00:00.000Z'),
                  needsOwner: true,
                },
              ],
            }),
          ),
          attention: ready(wardenAgenda({ outcome: 'clean-sweep' })),
        }).props}
      />,
    );
    try {
      const line = view.container.querySelector('[data-warden-inbox="link"]');
      expect(line?.textContent).toBe('1 Warden notification');
      expect(line?.querySelector('a')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should list no notice, and say none, once the notice has closed', async () => {
    // Arrange
    const view = await render({
      status: ready(wardenStatus({ lastSweepAt: '2026-07-31T11:59:00.000Z', notices: [] })),
      attention: ready(wardenAgenda({ outcome: 'clean-sweep' })),
    });
    try {
      // Assert
      expect(view.container.querySelector('[data-warden-notice]')).toBeNull();
      expect(view.container.textContent).toContain('No Warden notifications');
    } finally {
      await view.unmount();
    }
  });

  it('should say there are no notifications as plain text, not a link', async () => {
    // Arrange
    const view = await render({ attention: ready(wardenAgenda({ outcome: 'clean-sweep' })) });
    try {
      // Act
      const line = must(view.container.querySelector('[data-warden-inbox="none"]'), 'the none line');

      // Assert
      expect(line.textContent).toBe('No Warden notifications');
      expect(line.querySelector('a')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should warn instead of reporting none when the feed is degraded or no sweep has run', async () => {
    // Arrange
    const degraded = await render({
      attention: ready(wardenAgenda({ outcome: 'degraded', wardenDegraded: { reason: 'boards unreadable' } })),
    });
    const noSweep = await render({ attention: ready(wardenAgenda({ outcome: 'no-sweep' })) });
    try {
      // Act
      const lines = [degraded, noSweep].map(view => view.container.querySelector('[data-warden-inbox]'));

      // Assert
      for (const line of lines) {
        expect(line?.getAttribute('data-warden-inbox')).toBe('warning');
        expect(line?.textContent).toBe('Couldn’t count Warden notifications');
      }
    } finally {
      await degraded.unmount();
      await noSweep.unmount();
    }
  });
});

describe('WardenOverview stats', () => {
  it('should show today’s tiles with the actor split, and switch to the seven-day sums', async () => {
    // Arrange
    const view = await render({ status: ready(actionsStatus()) });
    try {
      // Act
      const today = Object.fromEntries(
        ['flagged', 'moved', 'cleared', 'stopped', 'asked'].map(key => [key, tileText(view.container, key)]),
      );
      await interact(() => button(view.container, '7 days').click());
      const week = Object.fromEntries(
        ['flagged', 'moved', 'cleared', 'stopped', 'asked'].map(key => [key, tileText(view.container, key)]),
      );

      // Assert
      expect(today['flagged']).toContain('7');
      expect(today['flagged']).toContain('Jev decided 6 · LLM investigated 2');
      expect(today['moved']).toContain('9');
      expect(today['moved']).toContain('Auto 3');
      expect(today['moved']).toContain('Jev 5');
      expect(today['moved']).toContain('LLM 1');
      expect(today['stopped']).toContain('LLM 1');
      expect(today['asked']).toContain('You 1');
      expect(week['flagged']).toContain('28');
      expect(week['flagged']).toContain('Jev decided 23 · LLM investigated 5');
      expect(week['moved']).toContain('18');
      expect(button(view.container, '7 days').getAttribute('aria-pressed')).toBe('true');
      expect(button(view.container, 'Today').getAttribute('aria-pressed')).toBe('false');
    } finally {
      await view.unmount();
    }
  });

  it('should say how many days a week covers when one has no record', async () => {
    // Arrange
    const view = await render({ status: ready(actionsStatus()) });
    try {
      // Act
      await interact(() => button(view.container, '7 days').click());

      // Assert
      expect(view.container.textContent).toContain('6 of 7 days recorded');
    } finally {
      await view.unmount();
    }
  });

  it('should show an unknown today as a dash, never a zero', async () => {
    // Arrange
    const noToday = wardenStatus({ history: [day('2026-07-30', { flags: 3 })] });
    const view = await render({ status: ready(noToday) });
    try {
      // Act
      const flagged = must(view.container.querySelector('[data-stat="flagged"]'), 'flagged');

      // Assert
      expect(flagged.textContent).toContain('—');
      expect(flagged.querySelector('[aria-label="Flagged: no record"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('should draw the per-day chart with a note for a day without a record', async () => {
    // Arrange
    const view = await render({ status: ready(actionsStatus()) });
    try {
      // Act
      const chart = must(view.container.querySelector('[data-analytics-chart]'), 'the chart');
      const text = chart.parentElement?.textContent ?? '';

      // Assert
      expect(text).toContain('Actions per day');
      expect(text).toContain('Auto');
      expect(text).toContain('Jev');
      expect(text).toContain('LLM');
      expect(text).toContain('Tue?');
      expect(text).toContain('A day marked ? has no record; it is not a quiet day.');
    } finally {
      await view.unmount();
    }
  });

  it('should say which login an automatic move left and which it went to', async () => {
    // Arrange
    const moved = wardenStatus({
      actions: [
        wardenAction({
          ferret: 'sess-a',
          at: '2026-07-31T11:00:00.000Z',
          action: 'failover',
          by: 'warden',
          actor: 'auto',
          agent: 'claude-b',
          fromAgent: 'claude-a',
          detail: 'Moved it from claude-a to claude-b because claude-a hit its usage limit.',
        }),
      ],
    });
    const view = await render({ status: ready(moved) });
    try {
      // Act
      const row = must(view.container.querySelector<HTMLElement>('[data-warden-trigger]'), 'row');
      await interact(() => must(row.querySelector<HTMLButtonElement>('button[aria-expanded]'), 'toggle').click());
      const text = view.container.textContent ?? '';

      // Assert
      expect(text).toContain('Moved login claude-a → claude-b');
    } finally {
      await view.unmount();
    }
  });

  it('should draw a Jev spend bar that turns warn when paced', async () => {
    // Arrange
    const base = actionsStatus();
    const paced = wardenStatus({
      ...base,
      config: wardenConfig({ layers: { jev: true, llm: true } }),
      spend: {
        ...base.spend,
        jevUsd: 0.31,
        jevCapUsd: 0.5,
        capsPaced: ['jev'],
        pacedUntil: InstantSchema.parse('2026-07-31T13:00:00.000Z'),
      },
    });
    const view = await render({ status: ready(paced) });
    try {
      // Act
      const jev = must(view.container.querySelector('[data-layer="jev"]'), 'the Jev line');
      const bar = must(jev.querySelector('[role="progressbar"]'), 'the Jev bar');

      // Assert
      expect(jev.textContent).toContain('$0.31 of $0.50');
      expect(bar.getAttribute('aria-valuenow')).toBe('62');
      expect(bar.firstElementChild?.className).toContain('bg-warn');
    } finally {
      await view.unmount();
    }
  });

  it('should say today’s spend for both layers and together, and nothing when neither spends', async () => {
    // Arrange
    const base = actionsStatus();
    const both = wardenStatus({
      ...base,
      config: wardenConfig({ layers: { jev: true, llm: true } }),
      spend: { ...base.spend, jevUsd: 0.0055, investigationUsd: 1.2 },
    });
    const view = await render({ status: ready(both) });
    const rulesOnly = await render({ status: ready(wardenStatus({ ...base, config: wardenConfig() })) });
    try {
      // Act
      const totals = view.container.querySelector('[data-warden-spend]');

      // Assert
      expect(totals?.textContent).toBe('Today: Jev $0.0055 · LLM $1.20 · together $1.21');
      expect(rulesOnly.container.querySelector('[data-warden-spend]')).toBeNull();
    } finally {
      await view.unmount();
      await rulesOnly.unmount();
    }
  });
});

describe('WardenOverview recent triggers', () => {
  it('should list one row per trigger and open its report with the ferret, path and time', async () => {
    // Arrange
    const view = await render({ status: ready(actionsStatus()), ferrets: known });
    try {
      // Act
      const list = rows(view.container);
      const llm = must(list[1], 'the LLM row');
      await interact(() => must(llm.querySelector<HTMLElement>('button[aria-label="Open report"]'), 'report').click());

      // Assert
      expect(list).toHaveLength(4);
      expect(view.container.textContent).toContain('Recent triggers');
      expect(view.calls.reports).toHaveLength(1);
      expect(view.calls.reports[0]).toMatchObject({ ferret: 'sess-b', reportPath: 'reports/stop.md' });
    } finally {
      await view.unmount();
    }
  });

  it('should link the ferret’s name to its ferret', async () => {
    // Arrange
    const view = await render({ status: ready(actionsStatus()), ferrets: known });
    try {
      // Act
      await interact(() => must(must(rows(view.container)[0], 'row').querySelector<HTMLElement>('a'), 'link').click());

      // Assert
      expect(view.calls.navigations).toEqual(['/d/daemon-a/ferrets/sess-a/chat']);
    } finally {
      await view.unmount();
    }
  });
});

describe('WardenOverview investigations and watching', () => {
  const status = (): WardenStatusView =>
    wardenStatus({
      lastSweepAt: '2026-07-31T11:59:00.000Z',
      flags: [wardenFlag({ ferret: 'sess-a', name: 'maryah', since: '2026-07-31T11:40:00.000Z' })],
      investigations: [
        wardenInvestigation({
          id: 'done-1',
          state: 'done',
          target: 'sess-b',
          verdict: 'cleared',
          reportPath: 'reports/done.md',
          finishedAt: '2026-07-31T11:30:00.000Z',
          costUsd: 0.31,
          wardenName: 'warden-00002a',
          jev: { verdict: 'skipped', why: 'jev_cap', confidence: 0, costUsd: 0 },
        }),
        wardenInvestigation({
          id: 'run-1',
          state: 'running',
          target: 'sess-a',
          startedAt: '2026-07-31T11:55:00.000Z',
        }),
      ],
      failover: wardenFailover({
        accounts: [
          { agent: 'claude-default', eligible: true },
          { agent: 'codex-default', eligible: false, reason: 'at limit' },
        ],
        lastSelection: { agent: 'claude-default', policy: 'fallback', at: '2026-07-31T11:00:00.000Z', reason: 'x' },
      }),
    });

  it('should name an investigator warden-00002A, fall back for an unnamed one and open its report', async () => {
    // Arrange
    const view = await render({ status: ready(status()), ferrets: known });
    try {
      const named = must(view.container.querySelector('[data-warden-investigation="investigation:done-1"]'), 'named');
      const unnamed = must(
        view.container.querySelector('[data-warden-investigation="investigation:run-1"]'),
        'unnamed',
      );

      // Act
      await interact(() =>
        must(named.querySelector<HTMLElement>('button[aria-label="Open report"]'), 'report').click(),
      );

      // Assert
      expect(named.textContent).toContain('warden-00002A');
      expect(named.textContent).toContain('Marin');
      expect(named.textContent).toContain('$0.31');
      expect(unnamed.textContent).toContain('Investigation');
      expect(unnamed.textContent).toContain('investigating');
      expect(view.calls.reports.map(target => target.reportPath)).toEqual(['reports/done.md']);
      expect(named.querySelector('[data-warden-jev]')?.textContent).toBe(
        'Jev: skipped — daily cap spent → investigated',
      );
      expect(view.calls.reports[0]?.jev).toBe('Jev: skipped — daily cap spent → investigated');
      expect(unnamed.querySelector('[data-warden-jev]')?.textContent).toBe('Jev: no record of what it did');
    } finally {
      await view.unmount();
    }
  });

  it('should list what is being watched, offer Leave it longer only with a handler, and show the accounts', async () => {
    // Arrange
    const withLeave = await render({
      status: ready(status()),
      ferrets: known,
      onLeave: (ferret, duration) => withLeaveCalls.push(`${ferret}:${duration}`),
    });
    const withoutLeave = await render({ status: ready(status()), ferrets: known });
    const withLeaveCalls: string[] = [];
    try {
      // Act
      const row = must(withLeave.container.querySelector('[data-warden-row="watch:sess-a"]'), 'watch row');
      const toggle = must(
        [...row.querySelectorAll('button')].find(item => item.textContent === 'Leave it longer…'),
        'leave toggle',
      );
      const closedBefore = toggle.getAttribute('aria-expanded');
      await interact(() => toggle.click());
      const openAfter = toggle.getAttribute('aria-expanded');
      const choice = must(
        [...withLeave.container.querySelectorAll('fieldset button')].find(item => item.textContent === 'For 4 hours'),
        'choice',
      ) as HTMLButtonElement;
      await interact(() => choice.click());
      const text = withLeave.container.textContent ?? '';

      // Assert
      expect(row.textContent).toContain('Maryah');
      expect(row.textContent).toContain('pane lost');
      expect(closedBefore).toBe('false');
      expect(openAfter).toBe('true');
      expect(withLeaveCalls).toEqual(['sess-a:4h']);
      expect(withLeave.container.querySelector('fieldset')).toBeNull();
      expect(withoutLeave.container.textContent).not.toContain('Leave it longer');
      expect(text).toContain('claude-default · in use');
      expect(text).toContain('codex-default · at limit');
    } finally {
      await withLeave.unmount();
      await withoutLeave.unmount();
    }
  });

  it('should work without a navigator and show an unknown ferret by its short id', async () => {
    // Arrange
    const unknown = wardenStatus({ flags: [wardenFlag({ ferret: 'sess-bare' })] });
    const view = await render({ status: ready(unknown), onNavigate: undefined });
    try {
      const row = must(view.container.querySelector('[data-warden-row="watch:sess-bare"]'), 'row');

      // Act
      await interact(() => must(row.querySelector<HTMLElement>('a'), 'the row link').click());

      // Assert
      expect(row.textContent).toContain('sess-bar');
      expect(view.calls.navigations).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it('should show a system callsign as warden-00002A, never title-cased', async () => {
    // Arrange
    const system = ferretView('sess-sys', { config: { name: 'warden-00002a' } });
    const view = await render({
      status: ready(wardenStatus({ flags: [wardenFlag({ ferret: 'sess-sys', name: 'warden-00002a' })] })),
      ferrets: [system],
    });
    try {
      // Act
      const row = must(view.container.querySelector('[data-warden-row="watch:sess-sys"]'), 'row');

      // Assert
      expect(row.textContent).toContain('warden-00002A');
      expect(row.textContent).not.toContain('Warden-00002a');
    } finally {
      await view.unmount();
    }
  });
});

describe('WardenChipBadge', () => {
  it('spins beside the label only while the chip is busy', async () => {
    const busy = await mount(<WardenChipBadge chip={{ label: 'investigating', tone: 'accent', busy: true }} />);
    const idle = await mount(<WardenChipBadge chip={{ label: 'flagged', tone: 'accent' }} />);
    try {
      expect(busy.container.textContent).toBe('investigating');
      expect(busy.container.querySelector('svg.fy-spinner') === null).toBe(false);
      expect(idle.container.textContent).toBe('flagged');
      expect(idle.container.querySelector('svg')).toBeNull();
    } finally {
      await busy.unmount();
      await idle.unmount();
    }
  });

  it('is sentence case, not upper-case letter-spaced', async () => {
    const view = await mount(<WardenChipBadge chip={{ label: 'Moved', tone: 'ok' }} />);
    try {
      expect(view.container.firstElementChild?.className).toContain('normal-case');
    } finally {
      await view.unmount();
    }
  });
});
