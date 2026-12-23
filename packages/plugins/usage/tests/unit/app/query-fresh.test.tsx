import { afterEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import type { AnalyticsResponse } from '../../../contract/index.ts';
import { AnalyticsQueryPage } from '../../../app/features/analytics/analytics-query-page.tsx';
import { OVERVIEW_REFRESH_MS } from '../../../app/features/analytics/overview-refresh.ts';
import { aggregateResponse, group } from './support/analytics-query-fixtures.ts';
import { fakeClient } from './support/client.ts';
import { pageClock } from './support/page-clock.ts';
import { daemonConnection } from './support/shell.ts';

const clock = pageClock();
const connection = daemonConnection({ daemonId: 'daemon-a' });
const answer = (query: string): AnalyticsResponse =>
  aggregateResponse(query, [group({ model: 'claude-opus-5-5' })], { groupBy: ['model'], metric: 'cost_usd' });

afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState');
});

const open = async () => {
  const calls: string[] = [];
  let fail = false;
  const view = await mount(
    <AnalyticsQueryPage
      client={fakeClient({})}
      connection={connection}
      now={() => new Date('2026-10-16T12:34:00Z')}
      requestAnalytics={async (_daemon, query) => {
        calls.push(query ?? '');
        if (fail) throw new Error('the machine did not answer');
        return answer(query ?? '');
      }}
    />,
  );
  const q = (selector: string) => view.container.querySelector(selector) as HTMLElement | null;
  const run = async () => {
    await interact(() => (q('form') as HTMLFormElement).requestSubmit());
    await clock.wait(50);
  };
  return { calls, view, q, run, failNext: (value: boolean) => (fail = value) };
};

describe('usage#0 Insights query: Keep it fresh', () => {
  it('is off at the start, and asks nothing again on its own until it is switched on', async () => {
    const page = await open();
    expect((page.q('[data-analytics-fresh]') as HTMLInputElement).checked).toBe(false);
    expect(page.view.container.textContent).toContain('Keep it fresh');
    await page.run();
    const afterRun = page.calls.length;
    expect(afterRun).toBeGreaterThan(0);
    await clock.wait(OVERVIEW_REFRESH_MS * 3);
    expect(page.calls.length).toBe(afterRun);
    await page.view.unmount();
  });

  it('asks the answer on screen again on the rhythm once switched on, and keeps the old one when a read fails', async () => {
    const page = await open();
    await page.run();
    await interact(() => (page.q('[data-analytics-fresh]') as HTMLElement).click());
    const before = page.calls.length;
    await clock.wait(OVERVIEW_REFRESH_MS + 500);
    expect(page.calls.length).toBeGreaterThan(before);
    page.failNext(true);
    await clock.wait(OVERVIEW_REFRESH_MS + 500);
    expect(page.view.container.textContent).toMatch(/Not updated since .*the last read failed/u);
    expect(page.view.container.textContent).toContain('claude-opus-5-5');
    await page.view.unmount();
  });

  it('asks nothing while the page is hidden', async () => {
    const page = await open();
    await page.run();
    await interact(() => (page.q('[data-analytics-fresh]') as HTMLElement).click());
    await interact(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const before = page.calls.length;
    await clock.wait(OVERVIEW_REFRESH_MS * 3);
    expect(page.calls.length).toBe(before);
    await page.view.unmount();
  });

  it('clears an old error when a quiet read works: a good answer never sits under "The query failed"', async () => {
    const page = await open();
    page.failNext(true);
    await page.run();
    expect(page.q('[role="alert"]')).not.toBeNull();
    page.failNext(false);
    await interact(() => (page.q('[data-analytics-fresh]') as HTMLElement).click());
    await clock.wait(OVERVIEW_REFRESH_MS + 500);
    expect(page.q('[role="alert"]')).toBeNull();
    expect(page.view.container.textContent).toContain('claude-opus-5-5');
    await page.view.unmount();
  });

  it('is not a live region: the result changes on every quiet read and only the state sentences speak', async () => {
    const page = await open();
    await page.run();
    expect(page.q('[data-analytics-query-result]')?.hasAttribute('aria-live')).toBe(false);
    await page.view.unmount();
  });
});
