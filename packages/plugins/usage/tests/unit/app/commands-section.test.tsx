import { describe, expect, it } from 'bun:test';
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
) => (
  <CommandInsightsSection
    days={days}
    machines={MACHINES}
    request={request as never}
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
    expect(view.container.querySelector('[data-command-stale]')?.textContent).toMatch(
      /^Not updated since \d{1,2}:\d{2} [AP]M: studio-mac did not answer the last read, so its commands are the ones from then\.$/u,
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
});
