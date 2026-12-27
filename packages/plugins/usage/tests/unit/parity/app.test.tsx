/**
 * The usage-owned S rows of docs/design/rebuild-parity.tsv, one test per row, each named by its id. Every test drives the
 * real thing — the page, the settings tab, the screen the app half builds — through a scripted daemon client, and asserts
 * what a person sees. Nothing here ticks the tsv.
 */
import { describe, expect, it } from 'bun:test';
import { viewerClock } from '@ferretry/app';
import { ANALYTICS_PRICING_RATE_APPLICABILITY, type AnalyticsResponse } from '../../../contract/index.ts';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { credentialUsageRows } from '../../../daemon/lib/usage/credential-usage.ts';
import type { ReactElement } from 'react';
import app from '../../../app/index.ts';
import { AnalyticsOverviewPage } from '../../../app/features/analytics/analytics-overview-page.tsx';
import { AnalyticsQueryPage } from '../../../app/features/analytics/analytics-query-page.tsx';
import { AnalyticsResponseView } from '../../../app/features/analytics/analytics-response-view.tsx';
import { GlobalAnalyticsPage } from '../../../app/features/analytics/global-analytics-page.tsx';
import { PerformanceSettings } from '../../../app/features/settings/performance-settings.tsx';
import { daemonInsightsPath, daemonInsightsQueryPath } from '../../../app/shell.ts';
import manifest from '../../../manifest.ts';
import { fullReport, minimalReport } from '../contract/performance-report-fixtures.ts';
import { fakeClient, type RecordedCall } from '../app/support/client.ts';
import { interact, mount, must } from '@ferretry/app/testing';
import { aggregateResponse, group } from '../app/support/analytics-query-fixtures.ts';
import { rawResponse, rawRow } from '../app/support/analytics-rows.ts';
import { daemonConnection } from '../app/support/shell.ts';
import { openAllSections, startClosed } from '../app/support/folds.ts';

startClosed();

const INSIGHTS = 'GET /v1/usage/insights';
const COMMANDS = 'GET /v1/usage/insights/commands';
const COST = 'GET /v1/usage/cost';
// The overview's Commands section asks the same daemon, beside the session rows.
const NO_COMMANDS = {
  v: 1,
  from: '2026-10-01',
  to: '2026-10-16',
  cost: { rows: [], inputUsdMicros: 0, otherInputUsdMicros: 0, partial: null },
  sessions: { counted: 0, notCounted: 0 },
};
const daemonA = daemonConnection({ daemonId: 'daemon-a' });
const NOW = (): Date => new Date('2026-10-16T12:00:00Z');

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 12; turn += 1)
    await interact(async () => {
      for (let inner = 0; inner < 10; inner += 1) await Promise.resolve();
    });
};

const submit = async (container: HTMLElement): Promise<void> => {
  const form = must(container.querySelector('form'), 'the query form');
  await interact(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await settle();
};

/** The half the shell builds for one daemon, over a scripted client. */
const halfOver = (routes: Parameters<typeof fakeClient>[0]) => {
  const client = fakeClient(routes);
  const half = must(app.build, 'the app half builder')({ manifest, client: client as never });
  return { client, half };
};

const costed = (query: string): AnalyticsResponse =>
  aggregateResponse(query, [group({ model: 'claude-opus-5-5' }), group({ model: 'gpt-6-astra' }, { sessions: 2 })], {
    groupBy: ['model'],
    metric: 'cost_usd',
  });

const PRICING_VIEW = {
  catalog: [],
  catalogFingerprint: 'catalog-current',
  sources: [],
  sourcesFingerprint: 'sources-current',
  rateApplicability: ANALYTICS_PRICING_RATE_APPLICABILITY,
  modelCatalogRates: [],
};

const ROOT = rawRow({ id: 'root', tree: 'root', equivalentApiCostUsdMicros: 43_510_000, tokens: 10_800_000 });
const CHILD = rawRow({ id: 'kid', tree: 'root', parent: 'root', equivalentApiCostUsdMicros: 5_000_000 });

const asElement = (value: unknown): ReactElement => value as ReactElement;

describe('usage parity · the app half', () => {
  it('S-0027 AnalyticsOverviewPage leads with the cost of the period across the machines asked', async () => {
    const view = await mount(
      <AnalyticsOverviewPage
        machines={[{ connection: daemonA, name: 'studio-mac' }]}
        requestAnalytics={async (_daemon, query) =>
          rawResponse([rawRow({ id: 'root', day: '2026-10-14', equivalentApiCostUsdMicros: 12_000_000 })], query)
        }
        now={NOW}
      />,
    );
    await settle();
    await openAllSections(view.container);
    expect(view.container.textContent).toContain('Last 14 days');
    expect(view.container.textContent).toContain('$12.00');
    expect(view.container.textContent).toContain('Equivalent API cost per day');
    await view.unmount();
  });

  it('S-0028 AnalyticsQueryPage opens on its default query and asks nothing until Run', async () => {
    const client = fakeClient({ [INSIGHTS]: (call: RecordedCall) => costed(call.query?.q ?? '') });
    const view = await mount(<AnalyticsQueryPage connection={daemonA} client={client} now={NOW} />);
    const box = must(
      view.container.querySelector<HTMLTextAreaElement | HTMLInputElement>('[role="combobox"]'),
      'the box',
    );
    expect(box.value.length).toBeGreaterThan(0);
    expect(view.container.textContent).toContain('Run a query, or start from an example below.');
    expect(client.calls).toEqual([]);
    await view.unmount();
  });

  it('S-0029 AnalyticsResponseView shows a raw session and never turns an unpriced one into $0.00', async () => {
    const response = rawResponse([rawRow({ id: 'session-one', equivalentApiCostUsdMicros: null })]);
    const view = await mount(<AnalyticsResponseView response={response} />);
    expect(view.container.textContent).toContain('session-one');
    expect(view.container.textContent).toContain('No list price');
    expect(view.container.textContent).not.toContain('$0.00');
    await view.unmount();
  });

  it('S-0030 AnalyticsRoute: the insights screen puts the overview under the Insights and Warden strip', async () => {
    const { half } = halfOver({ [INSIGHTS]: (call: RecordedCall) => rawResponse([ROOT], call.query?.q) });
    const view = await mount(asElement(half.screens.insights({ params: {} })));
    await settle();
    const frame = must(view.container.querySelector('[data-insights="insights"]'), 'the insights frame');
    expect(Array.from(frame.querySelectorAll('[data-insights-tab]')).map(tab => tab.textContent)).toEqual([
      'Insights',
      'Warden',
      'Learning',
    ]);
    expect(frame.querySelector('[aria-label="Global insights"]')).not.toBeNull();
    await view.unmount();
  });

  it('S-0046 BudgetSection: the budgets tab gives every login a spend budget editor', async () => {
    const { half } = halfOver({
      'GET /v1/logins': {
        format: 1,
        machine: 'studio-mac',
        logins: [sampleLogin('claude-personal', { label: 'personal' })],
      },
      'GET /v1/usage/budgets': { budgets: [], limits: {}, etag: 'etag-usage-1' },
    });
    const view = await mount(asElement(half.settings.budgets({})));
    await settle();
    const editor = must(view.container.querySelector('[data-budget-editor="claude-personal"]'), 'the editor');
    expect(editor.querySelector('[data-setting-group]')?.getAttribute('data-setting-group')).toBe('personal');
    expect(editor.querySelectorAll('[data-budget-input]')).toHaveLength(4);
    await view.unmount();
  });

  it('draws a login’s spend meter in the panel it contributes to the logins.login-meter slot', async () => {
    const { half } = halfOver({});
    const budget = {
      timeZone: 'UTC',
      timeZoneSet: true,
      level: 'ok',
      unpriced: 0,
      measured: true,
      daily: {
        trigger: 10,
        spentUsd: 0,
        level: 'ok',
        startsAt: '2026-11-18T00:00:00.000Z',
        resetsAt: '2026-11-19T00:00:00.000Z',
      },
    };
    const panel = half.panels['login-budget'] as unknown as (props: object) => ReactElement | null;
    const view = await mount(asElement(panel({ subject: 'claude-personal', budget, machineName: 'studio-mac' })));
    const meter = must(view.container.querySelector('[data-credential-budget]'), 'the meter');
    expect(meter.textContent).toContain('$/day');
    expect(meter.textContent).toContain('$0.00 of $10.00');
    expect(meter.textContent).toContain('studio-mac');
    // On a phone the bar takes the full width under its label and words, instead of shrinking to a tick.
    expect(meter.querySelector('[data-budget-bar]')?.className).toContain('basis-full');
    await view.unmount();
    // A card that hands no budget draws nothing.
    expect(panel({ subject: 'claude-personal', machineName: 'studio-mac' })).toBeNull();
  });

  it('S-0106 GlobalAnalyticsPage reads this machine through the daemon client and says so', async () => {
    const client = fakeClient({
      [INSIGHTS]: (call: RecordedCall) => rawResponse([ROOT], call.query?.q),
      [COMMANDS]: () => NO_COMMANDS,
    });
    const view = await mount(
      <GlobalAnalyticsPage connection={daemonA} client={client} onNavigate={() => {}} now={NOW} initialQuery={null} />,
    );
    await settle();
    expect(view.container.querySelector('[aria-label="Global insights"]')).not.toBeNull();
    expect(view.container.textContent).toContain('this machine');
    expect(client.calls.length).toBeGreaterThan(0);
    expect(
      client.calls.every(
        call =>
          call.route === INSIGHTS || call.route === COMMANDS || call.route === COST || call.route === 'GET /v1/logins',
      ),
    ).toBe(true);
    await view.unmount();
  });
});

describe('usage parity · Performance', () => {
  const RUNNING = {
    state: 'running',
    id: 'profile-1',
    startedAt: '2026-10-21T10:00:00.000Z',
    endsAt: '2026-10-21T10:00:30.000Z',
  };
  const noTimer = () => () => undefined;
  const profileClient = (start: unknown) =>
    fakeClient({ 'POST /v1/diagnostics/profile': start, 'GET /v1/diagnostics/profile/:id': start });
  const press = async (container: HTMLElement, selector: string): Promise<void> => {
    const button = must(container.querySelector<HTMLButtonElement>(selector), selector);
    await interact(() => button.click());
    await settle();
  };

  it('S-0176 PerformanceSettings offers a 30 second recording and starts it with POST /v1/diagnostics/profile', async () => {
    const client = profileClient(RUNNING);
    const view = await mount(
      <PerformanceSettings connection={daemonA} client={client} recorder={undefined} now={() => 0} timer={noTimer} />,
    );
    expect(view.container.textContent).toContain('Record 30 s');
    await press(view.container, '[data-performance-record]');
    expect(client.calls[0]).toMatchObject({ route: 'POST /v1/diagnostics/profile', body: { seconds: 30 } });
    await view.unmount();
  });

  it('S-0177 PhaseView swaps the idle button for the report the machine finished', async () => {
    const client = profileClient({ state: 'finished', id: 'profile-1', report: minimalReport() });
    const view = await mount(
      <PerformanceSettings connection={daemonA} client={client} recorder={undefined} now={() => 0} timer={noTimer} />,
    );
    await press(view.container, '[data-performance-record]');
    expect(view.container.querySelector('[data-performance-report]')).not.toBeNull();
    expect(view.container.querySelector('[data-performance-budgets]')?.textContent).toContain('Every budget held (0)');
    expect(view.container.textContent).toContain('Record again');
    await view.unmount();
  });

  it('S-0196 RecordingView counts the window down while the machine records', async () => {
    const client = profileClient(RUNNING);
    const view = await mount(
      <PerformanceSettings connection={daemonA} client={client} recorder={undefined} now={() => 0} timer={noTimer} />,
    );
    await press(view.container, '[data-performance-record]');
    expect(view.container.querySelector('[data-performance-progress]')).not.toBeNull();
    expect(view.container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0');
    expect(view.container.textContent).toContain('30 s left');
    expect(fullReport().budgets.length).toBeGreaterThan(0);
    await view.unmount();
  });
});

describe('usage parity · Model pricing and the session surface', () => {
  it('S-0179 PricingSettings reads the catalog of this daemon and says honestly when it is empty', async () => {
    const { half, client } = halfOver({ 'GET /v1/usage/pricing': PRICING_VIEW });
    const view = await mount(asElement(half.settings['model-pricing']({})));
    await settle();
    expect(client.calls.map(call => call.route)).toEqual(['GET /v1/usage/pricing']);
    expect(view.container.querySelector('[data-pricing-empty]')).not.toBeNull();
    expect(view.container.querySelector('[data-pricing-ledger]')).toBeNull();
    await view.unmount();
  });

  it('S-0205 ResultView shows when the query ran and what it came to', async () => {
    const client = fakeClient({ [INSIGHTS]: (call: RecordedCall) => costed(call.query?.q ?? '') });
    const view = await mount(
      <AnalyticsQueryPage connection={daemonA} client={client} now={() => new Date('2026-10-16T12:34:00Z')} />,
    );
    await submit(view.container);
    expect(view.container.textContent).toContain(`Ran at ${viewerClock(Date.parse('2026-10-16T12:34:00Z'))}`);
    expect(view.container.textContent).toContain('claude-opus-5-5');
    expect(client.calls.map(call => call.route)).toEqual([INSIGHTS]);
    await view.unmount();
  });

  it('the quota is drawn on a ferret’s row in the list, never in a top bar, for the account the row’s LOGIN names', async () => {
    expect(manifest.ui.panels.find(entry => entry.id === 'quota')).toMatchObject({ slot: 'ferrets.list-row-mark' });
    expect(manifest.ui.panels.some(entry => entry.slot === 'top')).toBe(false);
    // The feed the daemon really produces: one row per LOGIN, keyed by the login id, never by a runtime's name.
    const feedOf = () => ({
      at: '2026-08-01T09:00:00.000Z',
      stale: false,
      accounts: credentialUsageRows([
        sampleLogin('claude-auto-work', { usage: { fiveHour: { usedPercent: 42 }, weekly: {} } }),
        sampleLogin('codex-tight', { usage: { fiveHour: { usedPercent: 95 }, weekly: {} } }),
        sampleLogin('runtime-a', { usage: { fiveHour: { usedPercent: 91 }, weekly: {} } }),
      ]),
    });
    const { half } = halfOver({ 'GET /v1/usage': feedOf });
    const named = await mount(
      asElement(
        half.panels.quota({
          subject: 'ferret-7',
          ferret: 'ferret-7',
          runtime: 'work-runtime',
          login: 'claude-auto-work',
        } as never),
      ),
    );
    await settle();
    expect(named.container.textContent).toContain('5h 42%');
    expect(named.container.textContent).not.toContain('95%');
    await named.unmount();
    // A ferret whose RUNTIME carries another login's name still shows its own login's quota, never that login's.
    const collide = await mount(
      asElement(
        half.panels.quota({
          subject: 'ferret-6',
          ferret: 'ferret-6',
          runtime: 'runtime-a',
          login: 'claude-auto-work',
        } as never),
      ),
    );
    await settle();
    expect(collide.container.textContent).toContain('5h 42%');
    expect(collide.container.textContent).not.toContain('91%');
    await collide.unmount();
    // A login the feed does not name draws nothing: not the account nearest its limit, not a dash, not 0%.
    const other = await mount(
      asElement(
        half.panels.quota({
          subject: 'ferret-8',
          ferret: 'ferret-8',
          runtime: 'runtime-a',
          login: 'some-other-login',
        } as never),
      ),
    );
    await settle();
    expect(other.container.textContent).toBe('');
    await other.unmount();
    // A runtime named like a login, with no login on the record, is never matched by name.
    const nameOnly = await mount(
      asElement(half.panels.quota({ subject: 'ferret-5', ferret: 'ferret-5', runtime: 'runtime-a' } as never)),
    );
    await settle();
    expect(nameOnly.container.textContent).toBe('');
    await nameOnly.unmount();
    // A row that hands no login draws nothing either.
    const bare = await mount(asElement(half.panels.quota({ subject: 'ferret-9' })));
    await settle();
    expect(bare.container.textContent).toBe('');
    await bare.unmount();
  });

  it('the composer quota draws nothing until the feed first answers, then says what it found', async () => {
    let answer: (feed: unknown) => void = () => undefined;
    const first = new Promise(resolve => {
      answer = resolve;
    });
    const { half } = halfOver({ 'GET /v1/usage': () => first });
    const view = await mount(
      asElement(
        half.panels['composer-quota']({ subject: 'ferret-7', account: { agent: 'some-other-login' } } as never),
      ),
    );
    await settle();
    // The first read is still loading: the two windows stand there EMPTY at once (never 0), so the row does not move.
    expect(view.container.querySelector('[data-ring="5h"]')?.hasAttribute('data-unknown')).toBe(true);
    expect(view.container.textContent).not.toContain('no usage data');
    answer({ at: '2026-08-01T09:00:00.000Z', stale: false, accounts: [] });
    await settle();
    // It answered and does not name this account: now it is true to say so.
    expect(view.container.querySelector('[data-ring="week"]')?.getAttribute('aria-label')).toBe('week unknown');
    expect(view.container.textContent).toContain('no usage data');
    await view.unmount();
    // A usage reading the ferret's own monitor stamped is already an answer, even while the feed loads.
    const stamped = await mount(
      asElement(
        half.panels['composer-quota']({
          subject: 'ferret-7',
          account: { agent: 'some-other-login', usage: { usage5hPercent: 7, usageWeeklyPercent: 3 } },
        } as never),
      ),
    );
    await settle();
    expect(stamped.container.querySelector('[data-ring="5h"]')?.getAttribute('aria-label')).toBe('5 h 7%');
    await stamped.unmount();
  });

  it('the composer quota is a composer.tools panel that shows the account its ferret runs on, and says so in words otherwise', async () => {
    expect(manifest.ui.panels.find(entry => entry.id === 'composer-quota')).toMatchObject({ slot: 'composer.tools' });
    const feedOf = () => ({
      at: '2026-08-01T09:00:00.000Z',
      stale: false,
      accounts: [{ agent: 'claude-auto-work', fiveHourPercent: 42, weeklyPercent: 10, atLimit: false, authOk: true }],
    });
    const { half } = halfOver({ 'GET /v1/usage': feedOf });
    // The subject is the FERRET'S id, as the composer sends it; the account it runs on rides in `account`.
    const named = await mount(
      asElement(
        half.panels['composer-quota']({ subject: 'ferret-7', account: { agent: 'claude-auto-work' } } as never),
      ),
    );
    await settle();
    expect(named.container.querySelector('[data-ring="5h"]')?.getAttribute('aria-label')).toBe('5 h 42%');
    await named.unmount();
    // A ferret whose account the feed does not name is NOT given the account nearest its limit: its usage is unknown, and the line says so.
    const other = await mount(
      asElement(
        half.panels['composer-quota']({ subject: 'ferret-7', account: { agent: 'some-other-login' } } as never),
      ),
    );
    await settle();
    expect(other.container.querySelector('[data-ring="5h"]')?.getAttribute('aria-label')).toBe('5 h unknown');
    expect(other.container.textContent).not.toContain('42%');
    await other.unmount();
    // A ferret id alone (no account handed) is never an account name: no usage data.
    const bare = await mount(asElement(half.panels['composer-quota']({ subject: 'claude-auto-work' })));
    await settle();
    expect(bare.container.querySelector('[data-ring="5h"]')?.getAttribute('aria-label')).toBe('5 h unknown');
    await bare.unmount();
    // The usage the ferret's own monitor stamped wins, as it did on today's session page.
    const stamped = await mount(
      asElement(
        half.panels['composer-quota']({
          subject: 'ferret-7',
          account: { agent: 'some-other-login', usage: { usage5hPercent: 7, usageWeeklyPercent: 3 } },
        } as never),
      ),
    );
    await settle();
    expect(stamped.container.querySelector('[data-ring="5h"]')?.getAttribute('aria-label')).toBe('5 h 7%');
    await stamped.unmount();
  });

  it('S-0228 SessionAnalyticsSurface prices the ferret beside it, then with its children', async () => {
    const { half, client } = halfOver({
      [INSIGHTS]: (call: RecordedCall) =>
        call.query?.session === undefined
          ? rawResponse([ROOT, CHILD], call.query?.q)
          : rawResponse([ROOT], call.query?.q),
    });
    const view = await mount(asElement(half.panels.insights({ subject: 'root' })));
    await settle();
    expect(view.container.textContent).toContain('This session$43.51');
    expect(view.container.textContent).toContain('With childrenAt least $48.51');
    expect(client.calls.some(call => call.query?.session === 'root')).toBe(true);
    await view.unmount();
  });
});

describe('usage parity · what the manifest declares and the half implements', () => {
  const screen = (id: string) => manifest.ui.screens.find(entry => entry.id === id);
  const setting = (id: string) => manifest.ui.settings.find(entry => entry.id === id);
  const panelOf = (id: string) => manifest.ui.panels.find(entry => entry.id === id);
  const { half } = halfOver({});

  it('S-0297 the analytics feature is exactly the screens, panels and settings the manifest names', () => {
    expect(Object.keys(half.screens).sort()).toEqual(manifest.ui.screens.map(entry => entry.id).sort());
    expect(Object.keys(half.panels).sort()).toEqual(manifest.ui.panels.map(entry => entry.id).sort());
    expect(Object.keys(half.settings).sort()).toEqual(manifest.ui.settings.map(entry => entry.id).sort());
  });

  it('S-0339 the Analytics page slot is the Insights nav entry of the insights screen', () => {
    expect(screen('insights')).toMatchObject({ path: 'insights', nav: { label: 'Insights' } });
    expect(typeof half.screens.insights).toBe('function');
  });

  it('S-0365 the overview address is /d/<daemon>/insights, the screen path under the daemon', () => {
    expect(daemonInsightsPath('alpha')).toBe(`/d/alpha/${screen('insights')?.path}`);
    expect(daemonInsightsPath('a b')).toBe('/d/a%20b/insights');
  });

  it('S-0366 the query address is /d/<daemon>/insights/query, carrying the trimmed query when there is one', () => {
    expect(daemonInsightsQueryPath('alpha')).toBe(`/d/alpha/${screen('insights-query')?.path}`);
    expect(daemonInsightsQueryPath('alpha', '  ')).toBe('/d/alpha/insights/query');
    expect(daemonInsightsQueryPath('alpha', ' sum by (model) ')).toBe(
      `/d/alpha/insights/query?q=${encodeURIComponent('sum by (model)')}`,
    );
  });

  it('S-0389 the insights-query screen mounts the query page of this daemon', async () => {
    const { half: queryHalf } = halfOver({});
    const view = await mount(asElement(queryHalf.screens['insights-query']({ params: {} })));
    await settle();
    expect(view.container.querySelector('[data-insights="insights"]')).not.toBeNull();
    expect(view.container.textContent).toContain('Run a query, or start from an example below.');
    await view.unmount();
  });

  it('S-0421 Model pricing is a Settings tab of the manifest', () => {
    expect(setting('model-pricing')).toMatchObject({ label: 'Model pricing' });
  });

  it('S-0423 Performance is a Settings tab of the manifest', () => {
    expect(setting('performance')).toMatchObject({ label: 'Performance' });
  });

  it('S-0445 a ferret’s insights is a panel beside its chat', () => {
    expect(panelOf('insights')).toMatchObject({ slot: 'ferret.side' });
    expect(typeof half.panels.insights).toBe('function');
  });

  it('S-0510 Model pricing is offered as the tab labelled “Model pricing” and it renders', async () => {
    const { half: pricingHalf } = halfOver({ 'GET /v1/usage/pricing': PRICING_VIEW });
    const view = await mount(asElement(pricingHalf.settings['model-pricing']({})));
    await settle();
    expect(setting('model-pricing')?.label).toBe('Model pricing');
    // The label is the manifest's tab title (the Settings shell draws it); the tab itself renders its content, as the labelled region.
    expect(view.container.querySelector('[aria-label="Model pricing"]')).not.toBeNull();
    expect(view.container.textContent).toContain('Current catalog');
    await view.unmount();
  });

  it('S-0526 Performance is offered as the tab labelled “Performance” and it renders its recorder', async () => {
    const view = await mount(asElement(half.settings.performance({})));
    expect(setting('performance')?.label).toBe('Performance');
    expect(view.container.querySelector('[data-performance-record]')).not.toBeNull();
    await view.unmount();
  });

  it('S-0527 the palette finds Performance by the label its Settings tab declares', () => {
    const labels = manifest.ui.settings.map(entry => entry.label.toLowerCase());
    expect(labels.some(label => label.includes('performance'))).toBe(true);
  });
});
