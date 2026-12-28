import { expect, test } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { interact, mount } from '@ferretry/app/testing';
import { GrowthChart } from '../../../app/features/context/growth-chart.tsx';
import { contextAnalysis } from './support/context-analysis.ts';

for (const initiallyEmpty of [false, true]) {
  test(`a chart measures before the first resize callback, including first data after empty (${String(initiallyEmpty)})`, async () => {
    const dom = await mount(<div />);
    await dom.unmount();
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const putRectBack = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
    const originalObserver = globalThis.ResizeObserver;
    let notify: ((entries: ResizeObserverEntry[]) => void) | undefined;
    let observed = 0;
    let disconnected = 0;
    HTMLElement.prototype.getBoundingClientRect = function () {
      return this.classList.contains('ctx-chart') ? new DOMRect(0, 0, 358, 190) : originalRect.call(this);
    };
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        notify = entries => callback(entries, this as unknown as ResizeObserver);
      }
      observe() {
        observed += 1;
      }
      unobserve() {}
      disconnect() {
        disconnected += 1;
      }
    } as unknown as typeof ResizeObserver;
    const input = contextAnalysis();
    const empty = { ...input, growth: { ...input.growth, series: [] } };
    let view: Awaited<ReturnType<typeof mount>> | undefined;
    try {
      view = await mount(<GrowthChart analysis={initiallyEmpty ? empty : input} selected={undefined} />);
      if (initiallyEmpty) {
        expect(view.container.querySelector('svg')).toBeNull();
        await view.render(<GrowthChart analysis={input} selected={undefined} />);
      }
      // The browser has not delivered a resize notification yet: no fallback desktop coordinates can escape.
      expect(view.container.querySelector('svg')?.getAttribute('width')).toBe('358');
      expect(observed).toBe(1);
      await interact(() => notify?.([{ contentRect: { width: 512 } } as ResizeObserverEntry]));
      expect(view.container.querySelector('svg')?.getAttribute('width')).toBe('512');
    } finally {
      await view?.unmount();
      putRectBack();
      globalThis.ResizeObserver = originalObserver;
    }
    expect(disconnected).toBe(1);
  });
}
