import { describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { callsHeadline, readingText, slowestList, toolName } from '../../../app/features/time/calls-model.ts';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { fakeClient, refusingClient } from './support/client.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { timeCalls } from './support/time-calls.ts';

const pause = (ms: number) => interact(() => new Promise(resolve => setTimeout(resolve, ms)));
const choose = async (container: HTMLElement, word: string) =>
  interact(() =>
    (
      [...container.querySelectorAll('[role="radio"], button')].find(each => each.textContent === word) as HTMLElement
    ).click(),
  );
const nbsp = (text: string | null | undefined) => (text ?? '').replaceAll('\u00a0', ' ');

describe('usage#0 Time: the calls', () => {
  it('says the slowest call that WORKED, never a wait, and every machine number says "at least"', () => {
    const calls = timeCalls();
    expect(nbsp(callsHeadline(calls))).toBe('The slowest call took 12 min: a test run.');
    expect(slowestList(calls, true).map(row => row.offset)).toEqual([100, 500, 700]);
    expect(slowestList(calls, false)).toHaveLength(4);
    expect(readingText(calls.slowest[1] as never)).toMatchObject({ cpu: 'at least 40 min', memory: 'at least 1.2 GB' });
    // no number is blank, with its reason in words; a call the meter does not know says nothing
    expect(readingText(calls.slowest[2] as never)).toEqual({ cpu: '', memory: '', why: 'other work ran beside it' });
    expect(readingText(calls.slowest[3] as never).why).toBeNull();
    expect(toolName('mcp__tracker__issue_read')).toEqual({ name: 'issue_read', server: 'tracker' });
    expect(callsHeadline(timeCalls({ slowest: [], callsTotal: 0 }))).toBe('No call has ended yet.');
  });

  it('shows the lists and the table, and a tap on a call goes back to the timeline zoomed to it', async () => {
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/time': () => timeAnalysis(),
      'GET /v1/ferrets/:ferretId/time/calls': () => timeCalls(),
    });
    const view = await mount(<TimePanel client={client} subject={FERRET} />);
    await pause(20);
    await choose(view.container, 'Calls');
    await pause(20);
    expect(view.container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe('Calls');
    expect(nbsp(view.container.querySelector('[data-time-say]')?.textContent)).toBe(
      'The slowest call took 12 min: a test run.',
    );
    // waiting is left out by default
    expect(view.container.querySelectorAll('[data-calls-list="slowest"] li')).toHaveLength(3);
    expect(view.container.querySelectorAll('[data-calls-list="heaviest"] li')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-calls-tools] tbody tr')).toHaveLength(2);
    expect(view.container.textContent).toContain('Commands under about 10 seconds are too short to measure.');
    await interact(() => (view.container.querySelector('[data-calls-list="slowest"] button') as HTMLElement).click());
    await pause(20);
    expect(view.container.querySelector('[data-calls-list]')).toBeNull();
    // the timeline asks for a finer read of just that call: 12 minutes from the 10th, with a margin
    await pause(500);
    const zoom = client.calls.find(call => call.route.endsWith('/time') && call.query?.from !== undefined);
    expect(Number(zoom?.query?.from)).toBeLessThanOrEqual(600_000);
    expect(Number(zoom?.query?.to)).toBeGreaterThanOrEqual(600_000 + 720_000);
    expect(Number(zoom?.query?.to) - Number(zoom?.query?.from)).toBeLessThan(2_000_000);
    await view.unmount();
  });

  it('a daemon with no meter has no CPU or memory column, and says why once', async () => {
    const why = 'This daemon has no call meter (it measures on Linux only), so CPU and memory are not measured here.';
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/time': () => timeAnalysis(),
      'GET /v1/ferrets/:ferretId/time/calls': () =>
        timeCalls({
          meter: { state: 'off', why },
          heaviest: [],
          slowest: timeCalls().slowest.map(row => ({ ...row, reading: null })),
        }),
    });
    const view = await mount(<TimePanel client={client} subject={FERRET} />);
    await pause(20);
    await choose(view.container, 'Calls');
    await pause(20);
    expect(view.container.querySelector('[data-calls-nometer]')?.textContent).toBe(why);
    expect(view.container.querySelector('[data-label="CPU"]')).toBeNull();
    expect(view.container.querySelector('[data-calls-list="heaviest"]')).toBeNull();
    expect([...view.container.querySelectorAll('[data-calls-tools] th')].map(each => each.textContent)).not.toContain(
      'CPU',
    );
    await view.unmount();
  });

  it('a refused read says so and offers another try', async () => {
    const view = await mount(
      <TimePanel
        client={{
          call: (async (route: string) => {
            if (route.endsWith('/calls')) return await refusingClient(403, 'forbidden', 'no').call(route as never);
            return timeAnalysis();
          }) as never,
        }}
        subject={FERRET}
      />,
    );
    await pause(20);
    await choose(view.container, 'Calls');
    await pause(20);
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('Try again');
    await view.unmount();
  });
});
