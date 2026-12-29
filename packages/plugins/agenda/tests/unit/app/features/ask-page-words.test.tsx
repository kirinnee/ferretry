/**
 * THE WORDS OF AN ITEM: the page says WHAT it shows, once (the item, and its version as the stamp that moves when the text is rewritten), and
 * nothing is asked where no plugin gives words. No page here names the plugin that keeps them.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { PROSE_WORDS_HOOK } from '@ferretry/app';
import { ensureDom, type Mounted, WithAppHooks, WithViewPlace } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** The same list every time, as the plugin gives it while nothing changed (a new one each time would never settle). */
const NO_WORDS: readonly unknown[] = [];

/** What the plugin that keeps words is asked, as the shell's door asks it. */
const keeper = () => {
  const asked: unknown[] = [];
  return {
    asked,
    value: {
      read: () => NO_WORDS,
      watch: (shown: unknown) => {
        asked.push(shown);
        return () => undefined;
      },
    },
  };
};

const open = async (provided: Record<string, unknown>) => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, { type: 'yesno' });
  mounted = await mountShell(
    <WithAppHooks provided={provided}>
      <WithViewPlace place={{ daemon: 'd1', authorityOf: () => ({ kind: 'open' }) } as never}>
        <AskPage ask="A1" onBack={() => {}} runtime={tableOf(world).runtime} />
      </WithViewPlace>
    </WithAppHooks>,
  );
  await spin();
  return mounted.container;
};

describe('the words of an item on its page', () => {
  it('asks once for the item it shows, with its version as the stamp', async () => {
    const plugin = keeper();
    const root = await open({ [PROSE_WORDS_HOOK]: plugin.value });
    expect(root.querySelector('[data-ask-page]')).not.toBeNull();
    expect(plugin.asked.length).toBe(1);
    const shown = plugin.asked[0] as { item?: string; stamp?: string };
    expect(shown.item).toBe('A1');
    expect(typeof shown.stamp).toBe('string');
  });

  it('asks nothing where no plugin gives words, and draws the page as it was', async () => {
    const root = await open({});
    expect(root.querySelector('[data-ask-page]')).not.toBeNull();
  });
});
