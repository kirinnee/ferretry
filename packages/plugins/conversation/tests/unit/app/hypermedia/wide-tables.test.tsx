/**
 * A table wider than its room carries a mark for the edge with more beyond it (`use-wide-tables.ts`), which the theme fades. happy-dom lays
 * nothing out, so the boxes are given their sizes here; that Chrome gives them is seen in the picture walk.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import { readFileSync } from 'node:fs';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { createWideTableMarks } from '../../../../app/hypermedia/use-wide-tables.ts';
import { fixture, inShell } from './surface-fixture.tsx';

/** A stylesheet of the plugin, without its comments. */
const sheet = (path: string): string =>
  readFileSync(new URL(`../../../../app/${path}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const TABLE = '| What | Where |\n| --- | --- |\n| Lamps | Over the street |';
let mounted: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const draw = async (text: string): Promise<HTMLElement[]> => {
  const f = fixture();
  mounted = await mount(
    inShell(
      <ReferenceSurfaceProvider surface={f.surface}>
        <HypermediaProse text={text} />
      </ReferenceSurfaceProvider>,
    ) as never,
  );
  await interact(() => Promise.resolve());
  return [...mounted.container.querySelectorAll<HTMLElement>('.table-wrap')];
};
/** The box is `room` wide, its table `table` wide, slid to `left`; the page hears of it as of a finger's slide. */
const slide = (box: HTMLElement, room: number, table: number, left: number): string | undefined => {
  Object.defineProperty(box, 'clientWidth', { configurable: true, value: room });
  Object.defineProperty(box, 'scrollWidth', { configurable: true, value: table });
  Object.defineProperty(box, 'scrollLeft', { configurable: true, value: left });
  box.dispatchEvent(new Event('scroll'));
  return box.dataset.fyMore;
};

describe('a table in a message', () => {
  it('marks the edge with more beyond it while it slides, and nothing once it fits', async () => {
    const [box] = await draw(TABLE);
    if (box === undefined) throw new Error('no table');
    expect(box.dataset.fyMore).toBeUndefined();
    expect(slide(box, 360, 385, 0)).toBe('end');
    expect(slide(box, 360, 385, 12)).toBe('both');
    expect(slide(box, 360, 385, 25)).toBe('start');
    // The screen was turned: all of it is seen again.
    expect(slide(box, 965, 965, 0)).toBeUndefined();
  });

  it('that fits has no edge at all: nothing is marked, and only a marked box is faded', async () => {
    const [box] = await draw(TABLE);
    if (box === undefined) throw new Error('no table');
    expect(slide(box, 360, 360, 0)).toBeUndefined();
    // A pixel of rounding is no slide.
    expect(slide(box, 360, 361, 0)).toBeUndefined();
    expect(
      sheet('hypermedia/dh-theme.css')
        .match(/[^{}]+\{[^{}]*mask-image/gu)
        ?.map(rule => rule.trim().split(' {')[0]),
    ).toEqual(['.fy-hm .dh-doc .table-wrap[data-fy-more]']);
  });

  it('keeps its words whole; a long word or link anywhere else in a message still breaks, or the chat would slide sideways', () => {
    const rules = (sheet('hypermedia/dh-theme.css').match(/[^{}]+\{[^{}]*overflow-wrap:[^;]*;/gu) ?? [])
      // An address written after a link of strangers breaks anywhere, as every address in a message does.
      .filter(rule => !rule.includes('data-fy-strangers'));
    expect(rules.map(rule => rule.trim().replace(/\s+/gu, ' '))).toEqual([
      '.fy-hm .dh-doc .table-wrap { overflow-wrap: break-word;',
    ]);
    expect(sheet('chat/chat.css')).toMatch(/\n\.fy-message \{[^}]*overflow-wrap: anywhere;/u);
  });

  it('is marked by its own slide, not by its neighbour’s', async () => {
    const [first, second] = await draw(`${TABLE}\n\nAnd:\n\n${TABLE}`);
    if (first === undefined || second === undefined) throw new Error('two tables');
    slide(first, 360, 385, 0);
    slide(second, 360, 360, 0);
    expect([first.dataset.fyMore, second.dataset.fyMore]).toEqual(['end', undefined]);
  });

  it('is faded by the theme at that edge', () => {
    const theme = sheet('hypermedia/dh-theme.css');
    for (const edge of ['start', 'end'])
      expect(theme).toContain(
        `.table-wrap:is([data-fy-more='${edge}'], [data-fy-more='both']) {\n  --fyhm-more-${edge}: 28px;`,
      );
    expect(theme).toMatch(/\.table-wrap\[data-fy-more\] \{\n {2}mask-image: linear-gradient\(/u);
  });
});

describe('the marks of many tables in one frame', () => {
  /** An observer that only remembers what it watches and lets the test deliver its call. */
  const fakeObserver = () => {
    const targets = new Set<Element>();
    let deliver: ResizeObserverCallback = () => undefined;
    class Fake {
      constructor(callback: ResizeObserverCallback) {
        deliver = callback;
      }
      observe(target: Element): void {
        targets.add(target);
      }
      unobserve(target: Element): void {
        targets.delete(target);
      }
      disconnect(): void {}
    }
    return {
      Observer: Fake as unknown as typeof ResizeObserver,
      targets,
      deliver: () =>
        deliver(
          [...targets].map(target => ({ target }) as ResizeObserverEntry),
          {} as ResizeObserver,
        ),
    };
  };
  /** A box that says what is read from it and what is written to it, in the order it happens. */
  const recorded = (log: string[], room: number, table: number): HTMLElement => {
    const box = document.createElement('div');
    box.append(document.createElement('table'));
    document.body.append(box);
    for (const [name, value] of [
      ['scrollLeft', 0],
      ['clientWidth', room],
      ['scrollWidth', table],
    ] as const)
      Object.defineProperty(box, name, {
        configurable: true,
        get: () => {
          log.push('read');
          return value;
        },
      });
    const set = box.setAttribute.bind(box);
    const remove = box.removeAttribute.bind(box);
    box.setAttribute = (name: string, value: string): void => {
      log.push('write');
      set(name, value);
    };
    box.removeAttribute = (name: string): void => {
      log.push('write');
      remove(name);
    };
    return box;
  };

  it('measures nothing in the effect, then reads every box before it writes any mark, once for 30 messages', () => {
    ensureDom();
    const log: string[] = [];
    const watched = fakeObserver();
    const marks = createWideTableMarks(watched.Observer);
    // 30 messages, each with a table box, each in its own effect; every other one is wider than its room.
    const boxes = Array.from({ length: 30 }, (_, at) => recorded(log, 360, at % 2 === 0 ? 500 : 360));
    for (const box of boxes) marks.watch([box]);
    expect(log).toEqual([]);
    expect(watched.targets.size).toBe(60);
    watched.deliver();
    const firstWrite = log.indexOf('write');
    expect(firstWrite).toBeGreaterThan(0);
    expect(log.lastIndexOf('read')).toBeLessThan(firstWrite);
    expect(log.filter(entry => entry === 'write')).toHaveLength(15);
    expect(boxes.map(box => box.dataset.fyMore)).toEqual(boxes.map((_, at) => (at % 2 === 0 ? 'end' : undefined)));
    // Nothing moved since: the same call reads, and writes nothing.
    log.length = 0;
    watched.deliver();
    expect(log.includes('write')).toBe(false);
    expect(log.includes('read')).toBe(true);
  });

  it('settles the box that was scrolled and no other, and lets go of a box that leaves', () => {
    ensureDom();
    const log: string[] = [];
    const watched = fakeObserver();
    const marks = createWideTableMarks(watched.Observer);
    const [first, second] = [recorded(log, 360, 500), recorded(log, 360, 500)] as [HTMLElement, HTMLElement];
    const leave = marks.watch([first]);
    marks.watch([second]);
    log.length = 0;
    first.dispatchEvent(new Event('scroll'));
    expect(log).toEqual(['read', 'read', 'read', 'read', 'write']);
    expect(first.dataset.fyMore).toBe('end');
    expect(second.dataset.fyMore).toBeUndefined();
    leave();
    expect(watched.targets.size).toBe(2);
    log.length = 0;
    first.dispatchEvent(new Event('scroll'));
    expect(log).toEqual([]);
  });

  it('lets go of the table it watched, even when the box holds another table by then', () => {
    ensureDom();
    const watched = fakeObserver();
    const marks = createWideTableMarks(watched.Observer);
    const box = recorded([], 360, 500);
    const old = box.firstElementChild;
    const leave = marks.watch([box]);
    expect(watched.targets.has(old as Element)).toBe(true);
    box.replaceChildren(document.createElement('table'));
    leave();
    expect(watched.targets.size).toBe(0);
  });
});
