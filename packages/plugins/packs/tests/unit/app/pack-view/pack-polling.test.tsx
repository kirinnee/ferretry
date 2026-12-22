import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { act, type ComponentType } from 'react';
import type { PackEvents, PackTable } from '../../../../contract/index.ts';
import { type Mounted, mount } from '../../support/dom.ts';
import { mockupEvents, PACK_NOW, mockupPack } from '../../support/pack-fixtures.ts';
import { steeredClock } from '../../support/timers.ts';
import { mockUi, pageVisible, resetOnScreen, setOnScreen, testClock } from '../../support/ui-doubles.tsx';

mockUi();
const { createPanel } = await import('../../../../app/views/pack-panel.tsx');

/**
 * WHEN THE PACK READS. Only while it is the panel on screen and the page is visible, one request at a time, and the next read is
 * armed only when the last has finished — so a hidden tab, a background page or a slow machine never piles reads up.
 */
let view: Mounted | null = null;
let clock = steeredClock(PACK_NOW);
beforeEach(() => {
  clock = steeredClock(PACK_NOW);
  testClock.impl = clock;
  resetOnScreen();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  resetOnScreen();
});

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>(done => setTimeout(done, 5));
  });
};
const tick = async (ms: number): Promise<void> => {
  await act(async () => {
    clock.advance(ms);
  });
  await settle();
};
const draw = (client: unknown) => createPanel(client as never) as unknown as ComponentType<{ subject?: string }>;

/** A client whose answers the test releases by hand, and which records who is in flight. */
const held = () => {
  const calls: string[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const waiting: Array<() => void> = [];
  return {
    calls,
    get mostInFlight() {
      return mostInFlight;
    },
    release: async () => {
      for (const done of waiting.splice(0)) done();
      await settle();
    },
    call: (route: string) => {
      calls.push(route);
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      return new Promise<PackTable | PackEvents>(done => {
        waiting.push(() => {
          inFlight -= 1;
          done(route.endsWith('/pack/events') ? mockupEvents() : mockupPack());
        });
      });
    },
  };
};
const quick = () => {
  const calls: string[] = [];
  return {
    calls,
    call: async (route: string) => {
      calls.push(route);
      return route.endsWith('/pack/events') ? mockupEvents() : mockupPack();
    },
  };
};

describe('the Pack panel reads only while it is looked at', () => {
  it('reads nothing while its panel is hidden, reads at once when shown, and stops when hidden again', async () => {
    setOnScreen(false);
    const fake = quick();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await tick(60_000);
    expect(fake.calls).toEqual([]);
    await act(async () => setOnScreen(true));
    await settle();
    expect(fake.calls).toHaveLength(2);
    await tick(10_000);
    expect(fake.calls).toHaveLength(4);
    await act(async () => setOnScreen(false));
    await tick(60_000);
    expect(fake.calls).toHaveLength(4);
  });
  it('reads nothing while the page is hidden, and again when it comes back', async () => {
    pageVisible.value = false;
    const fake = quick();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await tick(30_000);
    expect(fake.calls).toEqual([]);
    pageVisible.value = true;
    await view.render(<Panel subject="f-mara" />);
    await settle();
    expect(fake.calls).toHaveLength(2);
  });
  it('asks for one thing at a time, and never starts a refresh while the last is unanswered', async () => {
    const fake = held();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    expect(fake.calls).toEqual(['GET /v1/ferrets/:ferretId/pack']);
    await tick(60_000);
    expect(fake.calls).toEqual(['GET /v1/ferrets/:ferretId/pack']);
    await fake.release();
    expect(fake.calls).toEqual(['GET /v1/ferrets/:ferretId/pack', 'GET /v1/ferrets/:ferretId/pack/events']);
    await tick(9_000);
    expect(fake.calls).toHaveLength(2);
    await fake.release();
    await tick(10_000);
    await fake.release();
    await fake.release();
    expect(fake.calls).toHaveLength(4);
    expect(fake.mostInFlight).toBe(1);
  });
  it('drops an answer that arrives after the panel was closed or hidden, and schedules nothing', async () => {
    const fake = held();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await act(async () => setOnScreen(false));
    await fake.release();
    expect(fake.calls).toEqual(['GET /v1/ferrets/:ferretId/pack']);
    await act(async () => setOnScreen(true));
    await settle();
    await fake.release();
    await act(async () => setOnScreen(false));
    await fake.release();
    await tick(60_000);
    expect(fake.calls).toHaveLength(3);
  });
});

describe('a hidden Pack panel is not waiting', () => {
  it('draws no loading line while its panel is hidden, draws one while it reads, and none once it is answered', async () => {
    setOnScreen(false);
    const fake = held();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    expect(view.container.textContent).not.toContain('Reading the pack…');
    await act(async () => setOnScreen(true));
    await settle();
    expect(view.container.textContent).toContain('Reading the pack…');
    await fake.release();
    await fake.release();
    expect(view.container.textContent).not.toContain('Reading the pack…');
  });
});

describe('hiding and showing the panel never puts two requests out at once', () => {
  it('waits for a table read still out before it reads again, however quickly it was shown again', async () => {
    const fake = held();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    expect(fake.calls).toEqual(['GET /v1/ferrets/:ferretId/pack']);
    await act(async () => setOnScreen(false));
    await act(async () => setOnScreen(true));
    await settle();
    // Shown again, and the answer still held: nothing new was sent.
    expect(fake.calls).toEqual(['GET /v1/ferrets/:ferretId/pack']);
    await fake.release();
    // The held answer arrived and was dropped (its panel run had stopped); only now does the new run read.
    expect(fake.calls).toEqual(['GET /v1/ferrets/:ferretId/pack', 'GET /v1/ferrets/:ferretId/pack']);
    await fake.release();
    expect(fake.calls).toEqual([
      'GET /v1/ferrets/:ferretId/pack',
      'GET /v1/ferrets/:ferretId/pack',
      'GET /v1/ferrets/:ferretId/pack/events',
    ]);
    expect(fake.mostInFlight).toBe(1);
  });
  it('does the same when the request still out was the log', async () => {
    const fake = held();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await fake.release();
    expect(fake.calls).toEqual(['GET /v1/ferrets/:ferretId/pack', 'GET /v1/ferrets/:ferretId/pack/events']);
    await act(async () => setOnScreen(false));
    await act(async () => setOnScreen(true));
    await settle();
    expect(fake.calls).toHaveLength(2);
    await fake.release();
    expect(fake.calls).toHaveLength(3);
    expect(fake.calls[2]).toBe('GET /v1/ferrets/:ferretId/pack');
    expect(fake.mostInFlight).toBe(1);
  });
  it('lets only the last of several quick hides and shows read', async () => {
    const fake = held();
    const Panel = draw(fake);
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    for (let round = 0; round < 3; round += 1) {
      await act(async () => setOnScreen(false));
      await act(async () => setOnScreen(true));
    }
    await settle();
    expect(fake.calls).toHaveLength(1);
    await fake.release();
    expect(fake.calls).toHaveLength(2);
    expect(fake.mostInFlight).toBe(1);
  });
});

describe('a browser with no way to ask', () => {
  it('takes the panel to be shown and reads', async () => {
    const globals = globalThis as { IntersectionObserver?: unknown };
    const observer = globals.IntersectionObserver;
    globals.IntersectionObserver = undefined;
    try {
      const fake = quick();
      const Panel = draw(fake);
      view = await mount(<Panel subject="f-mara" />);
      await settle();
      expect(fake.calls).toHaveLength(2);
    } finally {
      globals.IntersectionObserver = observer;
    }
  });
});
