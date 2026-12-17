/**
 * AN ASK'S WORDS ARE A WORK DOCUMENT: drawn by the one Work prose view, and, once rewritten, marked "changed since you last
 * read it" with the version this device last showed its reader.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const open = async (why: string): Promise<HTMLElement> => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, { why, from: 'ferret-1' });
  const table = tableOf(world);
  mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
  await spin(20);
  return mounted.container;
};

describe('the words of an ask', () => {
  it('say what changed since this device last read them, and show both versions on request', async () => {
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
    try {
      const first = await open('The plan is **A**');
      expect(first.querySelector('[data-ask-why] [data-work-changed]')).toBeNull();
      await mounted?.unmount();
      const second = await open('The plan is **B**');
      expect(second.querySelector('[data-ask-why] [data-work-changed]')).not.toBeNull();
      await click(second, '[data-ask-why] [data-work-changed] button');
      expect(second.querySelector('[data-rendered-side="old"]')?.textContent).toContain('The plan is A');
      expect(second.querySelector('[data-rendered-side="new"]')?.textContent).toContain('The plan is B');
    } finally {
      if (original === undefined) delete host.localStorage;
      else Object.defineProperty(host, 'localStorage', original);
    }
  });
});
