/**
 * AN ASK'S WORDS ARE A WORK DOCUMENT: drawn by the one Work prose view, and, once rewritten, marked "changed since you last
 * read it" with the version this device last showed its reader. What a device remembers is per MACHINE, and a page that
 * is not drawn for one machine remembers nothing, so a test never inherits another test's memory.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, WithViewPlace } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

const KEY = 'fy-work-last-read-v1';
let mounted: Mounted | null = null;
let restore: () => void = () => undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  restore();
});

/** A fresh browser storage for one test, put back after it. */
const freshStorage = (): Map<string, string> => {
  const host = globalThis as { localStorage?: unknown };
  const original = Object.getOwnPropertyDescriptor(host, 'localStorage');
  const data = new Map<string, string>();
  Object.defineProperty(host, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    },
  });
  restore = () => {
    if (original === undefined) delete host.localStorage;
    else Object.defineProperty(host, 'localStorage', original);
  };
  return data;
};

const open = async (why: string, daemon: string | null): Promise<HTMLElement> => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, { why, from: 'ferret-1' });
  const table = tableOf(world);
  const page = <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />;
  const drawn: ReactNode =
    daemon === null ? page : <WithViewPlace place={{ daemon, machine: 'Box' } as never}>{page}</WithViewPlace>;
  mounted = await mountShell(drawn);
  await spin(20);
  return mounted.container;
};

describe('the words of an ask', () => {
  it('say what changed since this device last read them, and show both versions on request', async () => {
    const data = freshStorage();
    const first = await open('The plan is **A**', 'm1');
    expect(first.querySelector('[data-ask-why] [data-work-changed]')).toBeNull();
    expect(Object.keys(JSON.parse(data.get(KEY) ?? '{}'))).toEqual(['m1:agenda:A1:why']);
    await mounted?.unmount();
    const second = await open('The plan is **B**', 'm1');
    expect(second.querySelector('[data-ask-why] [data-work-changed]')).not.toBeNull();
    await click(second, '[data-ask-why] [data-work-changed] button');
    expect(second.querySelector('[data-rendered-side="old"]')?.textContent).toContain('The plan is A');
    expect(second.querySelector('[data-rendered-side="new"]')?.textContent).toContain('The plan is B');
  });

  it('are another machine’s ask when the machine is another one, even with the same id', async () => {
    freshStorage();
    await open('The plan is **A**', 'm1');
    await mounted?.unmount();
    const other = await open('A different ask entirely', 'm2');
    expect(other.querySelector('[data-ask-why] [data-work-changed]')).toBeNull();
  });

  it('are remembered nowhere when the page is not drawn for a machine', async () => {
    const data = freshStorage();
    await open('The plan is **A**', null);
    await mounted?.unmount();
    const second = await open('The plan is **B**', null);
    expect(second.querySelector('[data-ask-why] [data-work-changed]')).toBeNull();
    expect(data.size).toBe(0);
  });
});
