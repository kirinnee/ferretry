import { afterEach, describe, expect, test } from 'bun:test';
import type { FerretLiveActivity } from '@ferretry/core-ferrets/contract';
import {
  InterruptedLine,
  LiveActivityLine,
  type PaneFrameReader,
  usePaneActivity,
} from '../../../../app/transcript/live-activity.tsx';
import { type PaneReading, UNREAD_PANE } from '../../../../app/transcript/session-activity.ts';
import { ensureDom as installDom } from '@ferretry/app/testing';

installDom();
import { render, run, runAsync } from '@ferretry/app/testing';
import { manualScheduler } from '@ferretry/app/testing';
import { settleUntil } from '@ferretry/app/testing';

const textOf = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).join('');
  if (value !== null && typeof value === 'object' && 'children' in value)
    return textOf((value as { readonly children: unknown }).children);
  return '';
};

/**
 * One settle turn on the real clock. The hook reads again on a real 5ms interval, so a wait for its NEXT read must let
 * wall time pass; counting bare turns gives up in a few milliseconds on a fast machine.
 */
const onTheClock = async (_turn: () => Promise<void>): Promise<void> =>
  await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 1)));

let seen: PaneReading | 'unset' = 'unset';
/** The status line the last reading carried, or `null` when there was none (or nothing was read). */
const line = () => (seen === 'unset' ? 'unset' : seen.activity);
function Probe({ read, active }: { readonly read: PaneFrameReader | undefined; readonly active: boolean }) {
  seen = usePaneActivity(read, active, 5);
  return null;
}

afterEach(() => {
  seen = 'unset';
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

describe('usePaneActivity', () => {
  test('reads the pane while active, keeps reading, and clears when the session goes idle', async () => {
    const frames = ['✽ Pontificating… (1s · esc to interrupt)', '✽ Pontificating… (2s · esc to interrupt)'];
    let reads = 0;
    const read: PaneFrameReader = async () => frames[Math.min(reads++, 1)] as string;
    const view = render(<Probe active read={read} />);
    await settleUntil(
      () => line() !== null && line() !== 'unset' && (line() as { elapsed?: string }).elapsed === '2s',
      'the second frame',
      onTheClock,
    );
    expect(seen).toMatchObject({ read: true });
    run(() => view.update(<Probe active={false} read={read} />));
    expect(seen).toEqual(UNREAD_PANE);
    const after = reads;
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 30)));
    expect(reads).toBe(after);
    run(() => view.unmount());
  });

  test('a frame with no status line is READ, and carries no activity — an agent at its prompt', async () => {
    const read: PaneFrameReader = async () => '❯ \n  ? for shortcuts';
    const view = render(<Probe active read={read} />);
    await settleUntil(() => seen !== 'unset' && seen.read, 'a first reading', runAsync);
    expect(seen).toEqual({ read: true, activity: null });
    run(() => view.unmount());
  });

  test('a failed read clears the line instead of keeping a stale verb', async () => {
    let fail = false;
    const read: PaneFrameReader = async () => {
      if (fail) throw new Error('pane gone');
      return '✻ Thinking…';
    };
    const view = render(<Probe active read={read} />);
    await settleUntil(() => line() !== null && line() !== 'unset', 'a first reading', runAsync);
    fail = true;
    await settleUntil(() => seen !== 'unset' && !seen.read, 'the failure to clear the line', onTheClock);
    expect(seen).toEqual(UNREAD_PANE);
    run(() => view.unmount());
  });

  test('reads nothing while the page is hidden or no reader is wired', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    let reads = 0;
    const read: PaneFrameReader = async () => {
      reads += 1;
      return '✻ Thinking…';
    };
    const view = render(<Probe active read={read} />);
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 30)));
    expect(reads).toBe(0);
    run(() => view.update(<Probe active read={undefined} />));
    expect(seen).toEqual(UNREAD_PANE);
    run(() => view.unmount());
  });

  test('an answer that lands after the session went idle is discarded', async () => {
    let release: (frame: string) => void = () => undefined;
    const read: PaneFrameReader = () =>
      new Promise<string>(resolve => {
        release = resolve;
      });
    const view = render(<Probe active read={read} />);
    run(() => view.update(<Probe active={false} read={read} />));
    await runAsync(async () => release('✻ Late…'));
    expect(seen).toEqual(UNREAD_PANE);
    run(() => view.unmount());
  });

  test('a failure that lands after the session went idle is discarded too', async () => {
    let reject: (reason: unknown) => void = () => undefined;
    const read: PaneFrameReader = () =>
      new Promise<string>((_resolve, no) => {
        reject = no;
      });
    const view = render(<Probe active read={read} />);
    run(() => view.update(<Probe active={false} read={read} />));
    await runAsync(async () => reject(new Error('late')));
    expect(seen).toEqual(UNREAD_PANE);
    run(() => view.unmount());
  });
});

describe('LiveActivityLine', () => {
  test('prints the harness’s own verb and numbers', () => {
    const view = render(
      <LiveActivityLine
        activity={{ harness: 'claude', verb: 'Pontificating…', elapsed: '42s', tokens: '↓ 3.1k tokens' }}
      />,
    );
    const status = view.root.findByProps({ role: 'status' });
    expect(status.props['data-activity-harness']).toBe('claude');
    expect(textOf(view.toJSON())).toBe('Pontificating · 42 s · 3.1k tokens out');
  });

  test('falls back to the daemon’s sentence, then to Working', () => {
    expect(textOf(render(<LiveActivityLine activity={null} fallback="Editing app.tsx (3s)" />).toJSON())).toBe(
      'Editing app.tsx',
    );
    const bare = render(<LiveActivityLine activity={{ harness: 'codex', verb: 'Working…' }} />);
    expect(textOf(bare.toJSON())).toBe('Working');
    const none = render(<LiveActivityLine activity={null} />);
    expect(none.root.findByProps({ role: 'status' }).props['data-activity-harness']).toBe('unknown');
    expect(textOf(none.toJSON())).toBe('Working');
  });
});

const TURN = '2026-10-18T07:00:00.000Z';
const TURN_MS = Date.parse(TURN);

const liveSample = (overrides: Partial<FerretLiveActivity> = {}): FerretLiveActivity => ({
  sessionId: 's1',
  at: '2026-10-18T07:00:05.000Z',
  turnStartedAt: TURN,
  ...overrides,
});

const detailOf = (view: ReturnType<typeof render>) => view.root.findByProps({ className: 'fy-live-activity-detail' });

describe('LiveActivityLine with the turn’s own clock', () => {
  test('prints the ticking clock and both counts, and moves on each whole second of the turn', () => {
    const scheduler = manualScheduler(TURN_MS + 41_400);
    const view = render(
      <LiveActivityLine
        activity={{ harness: 'claude', verb: 'Pontificating…' }}
        live={liveSample({ outputTokens: 3_100, inputTokens: 48_000 })}
        scheduler={scheduler}
        hold={false}
        turnStartedAt={TURN}
      />,
    );
    expect(textOf(view.toJSON())).toBe('Pontificating · 41 s · 48k tokens in · 3.1k tokens out');
    expect(detailOf(view).props['data-live-elapsed']).toBe('41');
    expect(detailOf(view).props['data-live-output']).toBe('3100');
    expect(detailOf(view).props['data-live-input']).toBe('48000');

    scheduler.advance(599);
    expect(detailOf(view).props['data-live-elapsed']).toBe('41');
    scheduler.advance(1);
    expect(textOf(view.toJSON())).toBe('Pontificating · 42 s · 48k tokens in · 3.1k tokens out');
    run(() => view.unmount());
  });

  test('prints — for a count nobody measured, and marks no data attribute for it', () => {
    const view = render(
      <LiveActivityLine
        activity={null}
        fallback="Editing app.tsx (3s)"
        scheduler={manualScheduler(TURN_MS + 5_000)}
        hold={false}
        turnStartedAt={TURN}
      />,
    );
    expect(textOf(view.toJSON())).toBe('Editing app.tsx · 5 s');
    expect(detailOf(view).props['data-live-output']).toBeUndefined();
    expect(detailOf(view).props['data-live-input']).toBeUndefined();
    run(() => view.unmount());
  });

  test('counts a new reading up from what is shown and never back down', () => {
    const scheduler = manualScheduler(TURN_MS + 1_000);
    const line = (live: FerretLiveActivity) => (
      <LiveActivityLine activity={null} hold={false} live={live} scheduler={scheduler} turnStartedAt={TURN} />
    );
    const view = render(line(liveSample({ outputTokens: 1_000, inputTokens: 2_000 })));
    run(() => view.update(line(liveSample({ outputTokens: 2_000, inputTokens: 2_000 }))));
    scheduler.advance(16);
    const mid = Number(detailOf(view).props['data-live-output']);
    expect(mid).toBeGreaterThan(1_000);
    expect(mid).toBeLessThan(2_000);
    scheduler.advance(400);
    expect(detailOf(view).props['data-live-output']).toBe('2000');

    run(() => view.update(line(liveSample({ outputTokens: 500, inputTokens: 2_000 }))));
    expect(detailOf(view).props['data-live-output']).toBe('2000');
    run(() => view.unmount());
  });

  test('a sample from another turn is not shown, and the pane’s counter is read instead', () => {
    const view = render(
      <LiveActivityLine
        activity={{ harness: 'claude', verb: 'Working…', tokens: '↓ 1.2k tokens' }}
        live={liveSample({ turnStartedAt: '2026-10-18T06:00:00.000Z', outputTokens: 99_000, inputTokens: 99_000 })}
        scheduler={manualScheduler(TURN_MS)}
        hold={false}
        turnStartedAt={TURN}
      />,
    );
    expect(textOf(view.toJSON())).toBe('Working · 0 s · 1.2k tokens out');
    run(() => view.unmount());
  });

  test('uses the browser’s clock when none is injected', () => {
    const view = render(
      <LiveActivityLine activity={null} turnStartedAt={new Date(Date.now() - 3_000).toISOString()} />,
    );
    expect(Number(detailOf(view).props['data-live-elapsed'])).toBeGreaterThanOrEqual(3);
    run(() => view.unmount());
  });

  test('with no turn boundary it prints the pane’s own detail, and no ticking attributes', () => {
    const view = render(
      <LiveActivityLine
        activity={{ harness: 'claude', verb: 'Pontificating…', elapsed: '42s', tokens: '↓ 3.1k tokens' }}
        live={liveSample({ outputTokens: 5 })}
      />,
    );
    expect(textOf(view.toJSON())).toBe('Pontificating · 42 s · 3.1k tokens out');
    expect(detailOf(view).props['data-live-elapsed']).toBeUndefined();
    expect(detailOf(view).props['data-live-output']).toBeUndefined();
    run(() => view.unmount());
  });

  test('carries the spinner mark, hidden from assistive technology', () => {
    const view = render(<LiveActivityLine activity={null} />);
    expect(view.root.findByProps({ 'data-spinner': '' }).props['aria-hidden']).toBe('true');
    run(() => view.unmount());
  });
});

describe('InterruptedLine (D1 review r2, finding 3)', () => {
  const CUT = 'the daemon restarted while this turn was running; it was not finished';
  const frame = (overrides: Partial<FerretLiveActivity> = {}): FerretLiveActivity => ({
    sessionId: 's1',
    at: '2026-10-18T07:00:05.000Z',
    ...overrides,
  });

  test("draws the runner's sentence for a stopped ferret, with no clock, counts or spinner", () => {
    const view = render(<InterruptedLine live={frame({ verb: CUT, interrupted: true })} />);
    const status = view.root.findByProps({ role: 'status' });
    expect(status.props['data-activity-interrupted']).toBe('');
    expect(textOf(view.toJSON())).toBe(CUT);
    expect(view.root.findAllByProps({ 'data-live-elapsed': '0' })).toHaveLength(0);
    run(() => view.unmount());
  });

  test('draws nothing for an ordinary frame, even one with a verb, or for none', () => {
    const view = render(<InterruptedLine live={frame({ verb: 'Pontificating…' })} />);
    expect(view.toJSON()).toBeNull();
    run(() => view.update(<InterruptedLine live={null} />));
    expect(view.toJSON()).toBeNull();
    run(() => view.unmount());
  });
});
