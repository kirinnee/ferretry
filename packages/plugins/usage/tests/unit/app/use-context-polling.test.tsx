import { expect, test } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { ContextPanel } from '../../../app/features/context/context-panel.tsx';
import { contextAnalysis, IDS } from './support/context-analysis.ts';
import { fakeClient } from './support/client.ts';

test('visible polls continue partial reads and pause for hidden tabs, side panes and the document', async () => {
  const dom = await mount(<div />);
  dom.unmount();
  // Arrange: virtualize only the Context poll timer; React and the DOM keep their real scheduling.
  const original = {
    setTimeout,
    clearTimeout,
    visibility: Object.getOwnPropertyDescriptor(document, 'visibilityState'),
  };
  const pending = new Map<number, () => void>();
  let next = -1;
  let visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  globalThis.setTimeout = ((callback: () => void, delay?: number, ...rest: unknown[]) => {
    if (delay !== 5_000) return original.setTimeout(callback, delay, ...rest);
    const id = next--;
    pending.set(id, callback);
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    if (!pending.delete(Number(id))) original.clearTimeout(id);
  }) as typeof clearTimeout;
  let answers = 0;
  const client = fakeClient({
    'GET /v1/ferrets/:ferretId/context': () => {
      answers += 1;
      return contextAnalysis('self', {
        partial:
          answers < 3
            ? { why: 'A byte budget cut this read; its cursor is saved.', readFerrets: 0, ofFerrets: 1 }
            : null,
      });
    },
  });
  const view = await mount(
    <div data-pane="">
      <ContextPanel client={client} subject={IDS.mara} initialScope="self" />
    </div>,
  );
  const fire = async () =>
    await interact(() => {
      const due = [...pending.values()];
      pending.clear();
      for (const callback of due) callback();
    });
  const changed = async (work: () => void) =>
    await interact(async () => {
      work();
      await new Promise<void>(resolve => original.setTimeout(resolve, 0));
    });
  const pane = view.container.querySelector<HTMLElement>('[data-pane]')!;
  try {
    // Act: several ordinary visible polls advance the saved server cursor, without requesting a reset.
    expect(client.calls).toHaveLength(1);
    await fire();
    await fire();
    expect(client.calls).toHaveLength(3);
    expect(view.container.textContent).not.toContain('Partial:');
    expect(client.calls.every(call => call.query?.fresh === undefined)).toBe(true);

    // Assert: CSS-hidden tab, collapsed pane, and hidden document are all silent, then resume normally.
    await changed(() => {
      pane.style.display = 'none';
    });
    expect(pending.size).toBe(0);
    await fire();
    expect(client.calls).toHaveLength(3);
    await changed(() => {
      pane.style.display = '';
    });
    expect(client.calls).toHaveLength(4);
    await changed(() => {
      pane.hidden = true;
    });
    expect(pending.size).toBe(0);
    await changed(() => {
      pane.hidden = false;
    });
    expect(client.calls).toHaveLength(5);
    await changed(() => {
      visibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(pending.size).toBe(0);
    await changed(() => {
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(client.calls).toHaveLength(6);

    const recompute = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(
      b => b.textContent === 'Recompute',
    );
    await interact(() => recompute?.click());
    expect(client.calls.at(-1)?.query?.fresh).toBe('1');
    await fire();
    expect(client.calls.at(-1)?.query?.fresh).toBeUndefined();
    await changed(() => {
      pane.hidden = true;
    });
    await changed(() => {
      pane.hidden = false;
    });
    expect(client.calls.at(-1)?.query?.fresh).toBeUndefined();
  } finally {
    view.unmount();
    expect(pending.size).toBe(0);
    globalThis.setTimeout = original.setTimeout;
    globalThis.clearTimeout = original.clearTimeout;
    if (original.visibility) Object.defineProperty(document, 'visibilityState', original.visibility);
    else Reflect.deleteProperty(document, 'visibilityState');
  }
});
