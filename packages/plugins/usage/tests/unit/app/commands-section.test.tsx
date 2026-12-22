import { describe, expect, it } from 'bun:test';
import { StrictMode } from 'react';
import { mount } from '@ferretry/app/testing';
import type { CommandInsights } from '../../../contract/index.ts';
import { CommandInsightsSection } from '../../../app/features/commands/command-insights-section.tsx';
import { commandCost, SEVEN_KINDS } from './support/command-cost.ts';
import { pageClock } from './support/page-clock.ts';
import { daemonConnection } from './support/shell.ts';

const clock = pageClock();
const MACHINE = { connection: daemonConnection({ daemonId: 'daemon-a' }), name: 'studio-mac' };
const MACHINES = [MACHINE];
const DAYS = ['2026-12-21', '2026-12-22'];
const NEXT_DAYS = ['2026-12-22', '2026-12-23'];
const insights = (from: string, to: string): CommandInsights => ({
  v: 1,
  from,
  to,
  cost: commandCost(SEVEN_KINDS),
  sessions: { counted: 12, notCounted: 0 },
});

/** A section whose reads the test can hold, fail and count. */
const setup = () => {
  const calls: string[] = [];
  let fail = false;
  let hold: Promise<void> | null = null;
  let release: () => void = () => undefined;
  const request = async (_daemon: unknown, from: string, to: string): Promise<CommandInsights> => {
    calls.push(`${from}..${to}`);
    if (hold !== null) await hold;
    if (fail) throw new Error('the machine did not answer');
    return insights(from, to);
  };
  return {
    calls,
    request,
    fail: (value: boolean) => (fail = value),
    hold: () => {
      hold = new Promise<void>(resolve => {
        release = resolve;
      });
    },
    release: () => {
      release();
      hold = null;
    },
  };
};
const element = (
  request: ReturnType<typeof setup>['request'],
  days: readonly string[],
  refreshedAt: number | undefined,
  now: () => number = () => Date.UTC(2026, 11, 22, 19, 42),
) => (
  <CommandInsightsSection
    days={days}
    machines={MACHINES}
    now={now}
    request={request as never}
    zone="UTC"
    {...(refreshedAt === undefined ? {} : { refreshedAt })}
  />
);
const text = (view: { container: HTMLElement }): string => view.container.textContent ?? '';

describe('usage#0 the Commands section of the Insights overview', () => {
  it('reads once when it opens, and the page finishing its own first read is not a refresh', async () => {
    const page = setup();
    const view = await mount(element(page.request, DAYS, undefined));
    await clock.wait(50);
    expect(page.calls).toEqual(['2026-12-21..2026-12-22']);
    expect(text(view)).toContain('Tests cost the most');
    await view.render(element(page.request, DAYS, 1_000));
    await clock.wait(50);
    expect(page.calls).toHaveLength(1);
    await view.unmount();
  });

  it('reads again quietly when the page refreshes: the rows stay while the new read is out', async () => {
    const page = setup();
    const view = await mount(element(page.request, DAYS, undefined));
    await clock.wait(50);
    await view.render(element(page.request, DAYS, 1_000));
    page.hold();
    await view.render(element(page.request, DAYS, 61_000));
    await clock.wait(50);
    expect(page.calls).toHaveLength(2);
    // The read is out: the old rows are on screen and nothing says "Reading".
    expect(text(view)).toContain('Tests cost the most');
    expect(text(view)).not.toContain('Reading studio-mac');
    expect(text(view)).not.toContain('Still waiting for');
    page.release();
    await clock.wait(50);
    expect(text(view)).toContain('Tests cost the most');
    await view.unmount();
  });

  it('keeps the old rows when a refresh fails, and says since when they are old', async () => {
    const page = setup();
    const view = await mount(element(page.request, DAYS, undefined));
    await clock.wait(50);
    await view.render(element(page.request, DAYS, 1_000));
    page.fail(true);
    await view.render(element(page.request, DAYS, 61_000));
    await clock.wait(50);
    expect(text(view)).toContain('Tests cost the most');
    // The time is the clock's when the LAST GOOD answer came (the first read, at 19:42), not the page's stamp and never 12:00 AM.
    expect(view.container.querySelector('[data-command-stale]')?.textContent).toBe(
      'Not updated since 7:42 PM: studio-mac did not answer the last read, so its commands are the ones from then.',
    );
    // The next good read clears it.
    page.fail(false);
    await view.render(element(page.request, DAYS, 121_000));
    await clock.wait(50);
    expect(view.container.querySelector('[data-command-stale]')).toBeNull();
    await view.unmount();
  });

  it('at midnight, when the days and the stamp move together, reads ONCE, quietly, and keeps the rows', async () => {
    const page = setup();
    const view = await mount(element(page.request, DAYS, undefined));
    await clock.wait(50);
    await view.render(element(page.request, DAYS, 1_000));
    page.hold();
    await view.render(element(page.request, NEXT_DAYS, 61_000));
    await clock.wait(50);
    expect(page.calls).toEqual(['2026-12-21..2026-12-22', '2026-12-22..2026-12-23']);
    expect(text(view)).toContain('Tests cost the most');
    expect(text(view)).not.toContain('Reading studio-mac');
    expect(text(view)).not.toContain('Still waiting for');
    page.release();
    await clock.wait(50);
    expect(page.calls).toHaveLength(2);
    await view.unmount();
  });

  it('a new period chosen by the reader (the page starts over) clears to "Reading" and reads once', async () => {
    const page = setup();
    const view = await mount(element(page.request, DAYS, undefined));
    await clock.wait(50);
    await view.render(element(page.request, DAYS, 1_000));
    page.hold();
    await view.render(element(page.request, NEXT_DAYS, undefined));
    await clock.wait(50);
    expect(text(view)).toContain('Reading studio-mac');
    expect(page.calls).toHaveLength(2);
    page.release();
    await clock.wait(50);
    expect(text(view)).toContain('Tests cost the most');
    await view.unmount();
  });

  it('says a machine that never answered the first read, in words', async () => {
    const page = setup();
    page.fail(true);
    const view = await mount(element(page.request, DAYS, undefined));
    await clock.wait(50);
    expect(text(view)).toContain('studio-mac did not answer');
    await view.unmount();
  });

  it('says the time of the last good answer even when the page never stamped its own first read', async () => {
    const page = setup();
    // Two clocks: the first read answers at 19:42, the page's own stamp comes much later and never matches it.
    const view = await mount(element(page.request, DAYS, undefined, () => Date.UTC(2026, 11, 22, 19, 42)));
    await clock.wait(50);
    // The page's own first stamp is not a refresh; the next one is, and it fails.
    await view.render(element(page.request, DAYS, 1_000, () => Date.UTC(2026, 11, 22, 20, 0)));
    page.fail(true);
    await view.render(element(page.request, DAYS, 9_999_999, () => Date.UTC(2026, 11, 22, 21, 5)));
    await clock.wait(50);
    expect(view.container.querySelector('[data-command-stale]')?.textContent).toContain('Not updated since 7:42 PM');
    await view.unmount();
  });

  it('reads and shows its rows in React strict mode, where the effects run twice in development', async () => {
    const page = setup();
    const view = await mount(<StrictMode>{element(page.request, DAYS, undefined)}</StrictMode>);
    await clock.wait(50);
    expect(text(view)).toContain('Tests cost the most');
    expect(text(view)).not.toContain('Reading studio-mac');
    await view.unmount();
  });
});
