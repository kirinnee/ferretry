/**
 * The browser entry for the Time view over INVENTED data and the REAL panel:
 *
 *   ?scene=normal | big | cost | partial | empty      what the fake daemon answers (big: 1,500 spans and 300 background commands)
 *   &theme=<palette>-<mode>  &style=<style> (studio, genz, ...)   &look=practical|cool   &pane=<px> the width of the side pane the panel sits in
 *   &measure=1               instead of the panel, time the bare chart over 1,500 bars and write the numbers into #measure
 */
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { TimelineChart, type TimelineBar } from '@ferretry/app/ui';
import { TimePanel } from '../../../../app/features/time/time-panel.tsx';
import { DaemonCallError, type UsageClient } from '../../../../app/shell.ts';
import { bigTimeAnalysis, FERRET, timeAnalysis } from '../../../unit/app/support/time-analysis.ts';

const params = new URLSearchParams(window.location.search);
// The three axes the app publishes on the root (theme/preferences.ts): a style is NOT part of data-theme.
const [palette = 'studio', mode = 'light'] = (params.get('theme') ?? 'studio-light').split('-');
Object.assign(document.documentElement.dataset, {
  style: params.get('style') ?? 'studio',
  palette,
  mode,
  theme: `${palette}-${mode}`,
});
const scene = params.get('scene') ?? 'normal';
const root = document.getElementById('root');

const answer = () => {
  if (scene === 'big') return bigTimeAnalysis();
  if (scene === 'ferret')
    return timeAnalysis({
      totals: [
        { kind: 'ferret', waiting: true, ms: 190 * 60_000 },
        { kind: 'model', waiting: false, ms: 20 * 60_000 },
      ],
      wallMs: 210 * 60_000,
      window: { from: 0, to: 210 * 60_000 },
      main: [
        { kind: 'model', waiting: false, from: 0, to: 20 * 60_000, turn: 1 },
        {
          kind: 'ferret',
          waiting: true,
          from: 20 * 60_000,
          to: 210 * 60_000,
          tool: 'Bash',
          target: 'fy',
          command: 'ferret',
        },
      ],
      beside: [],
      besideTotal: 0,
      longestWaits: [
        {
          kind: 'ferret',
          waiting: true,
          from: 20 * 60_000,
          to: 210 * 60_000,
          tool: 'Bash',
          target: 'fy',
          command: 'ferret',
        },
      ],
    });
  if (scene === 'partial')
    return timeAnalysis({
      status: 'partial',
      cut: ['time'],
      note: 'Stopped after 20 s; the next read continues from where this one stopped.',
    });
  if (scene === 'empty')
    return timeAnalysis({
      startedAt: null,
      wallMs: 0,
      main: [],
      beside: [],
      besideTotal: 0,
      totals: [],
      longestWaits: [],
      window: { from: 0, to: 0 },
    });
  return timeAnalysis();
};
const client = {
  call: async () => {
    if (scene === 'loading') return new Promise(() => undefined);
    if (scene === 'error') throw new DaemonCallError(409, 'time_busy', 'busy');
    return answer();
  },
} as unknown as UsageClient;

const nextFrame = (): Promise<number> => new Promise(resolve => requestAnimationFrame(resolve));
const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    runs: values.length,
    mean: Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)),
    p95: Number((sorted[Math.floor(sorted.length * 0.95)] ?? 0).toFixed(2)),
    max: Number((sorted.at(-1) ?? 0).toFixed(2)),
  };
};

async function measure(): Promise<void> {
  const big = bigTimeAnalysis();
  const bar = (key: string, from: number, to: number, striped: boolean, tone: string): TimelineBar => ({
    key,
    from,
    to,
    label: key,
    tone,
    striped,
    readout: `${key}\nsecond line`,
  });
  const main = big.main.map((span, index) =>
    bar(`m${String(index)}`, span.from, span.to, span.waiting, `var(--viz-${String((index % 6) + 1)})`),
  );
  const beside = big.beside.map((span, index) => bar(`b${String(index)}`, span.from, span.to, false, 'var(--viz-2)'));
  const lanes = [
    { key: 'main', label: 'What it was doing', bars: main },
    { key: 'beside', label: 'In the background', bars: beside },
  ];
  const length = big.wallMs;
  let setWindow: (from: number, to: number) => void = () => undefined;
  function Harness() {
    const [window, set] = React.useState({ from: 0, to: length });
    setWindow = (from, to) => set({ from, to });
    return (
      <TimelineChart
        formatAxis={String}
        formatSpan={String}
        lanes={lanes}
        length={length}
        onWindow={set}
        title="measure"
        window={window}
      />
    );
  }
  const container = document.createElement('div');
  container.style.width = '720px';
  document.body.append(container);
  const mounted = createRoot(container);
  const first = performance.now();
  flushSync(() => mounted.render(<Harness />));
  const firstCommit = performance.now() - first;
  await nextFrame();
  const bars = document.querySelectorAll('[data-tl-bar]').length;
  const commit: number[] = [];
  const frame: number[] = [];
  const run = async (from: number, to: number): Promise<void> => {
    const begin = performance.now();
    flushSync(() => setWindow(from, to));
    commit.push(performance.now() - begin);
    await nextFrame();
    frame.push(performance.now() - begin);
  };
  const phase = async (
    count: number,
    at: (step: number) => [number, number],
  ): Promise<{ commit: number[]; frame: number[] }> => {
    commit.length = 0;
    frame.length = 0;
    for (let step = 0; step < count; step += 1) await run(...at(step));
    return { commit: [...commit], frame: [...frame] };
  };
  // Pan a tenth of the length across the whole ferret (about 180 bars on screen), then zoom out and in again between a tenth and all of it.
  const span = length / 10;
  const pan = await phase(40, step => [(length - span) * (step / 39), (length - span) * (step / 39) + span]);
  const half = length / 2;
  const zoom = await phase(40, step => {
    const width = half * (0.1 + 0.9 * Math.abs(Math.sin((step / 39) * Math.PI)));
    return [half - width, half + width];
  });
  // A wide window (six tenths of the length, about 1,000 bars on screen) moved across the rest.
  const wide = await phase(20, step => [length * 0.4 * (step / 19), length * 0.4 * (step / 19) + length * 0.6]);
  const hover: number[] = [];
  const targets = [...document.querySelectorAll('[data-tl-bar]')].slice(0, 40);
  for (const target of targets) {
    const begin = performance.now();
    flushSync(() => target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })));
    hover.push(performance.now() - begin);
  }
  const out = {
    bars,
    firstCommitMs: Number(firstCommit.toFixed(1)),
    pan: { commit: stats(pan.commit), toNextFrame: stats(pan.frame) },
    zoom: { commit: stats(zoom.commit), toNextFrame: stats(zoom.frame) },
    widePan: { commit: stats(wide.commit), toNextFrame: stats(wide.frame) },
    readoutChange: stats(hover),
  };
  const pre = document.createElement('pre');
  pre.id = 'measure';
  pre.textContent = JSON.stringify(out);
  document.body.prepend(pre);
}

if (root !== null && params.get('measure') === '1') void measure();
else if (root !== null) {
  const pane = Number(params.get('pane') ?? 0);
  createRoot(root).render(
    <main style={{ maxWidth: pane === 0 ? 1_056 : pane, margin: pane === 0 ? '0 auto' : '0', background: 'var(--bg)' }}>
      <TimePanel client={client} subject={FERRET} />
    </main>,
  );
  // Practical or Cool is this browser's own choice and Duration is the page's first view: both are chosen with the controls.
  const choose = (value: string): void => {
    const timer = setInterval(() => {
      const segment = document.querySelector<HTMLElement>(`[data-segment="${value}"]`);
      if (segment === null) return;
      clearInterval(timer);
      segment.click();
    }, 50);
  };
  choose(params.get('look') === 'cool' ? 'cool' : 'practical');
  if (params.get('unit') === 'cost') choose('cost');
}
