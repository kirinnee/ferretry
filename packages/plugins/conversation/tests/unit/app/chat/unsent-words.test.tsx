/** Words half written to a ferret that was deleted under the page: they stand there and can be copied. */
import { afterEach, describe, expect, test } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { useState } from 'react';
import { UnsentWords } from '../../../../app/chat/unsent-words.tsx';
import { forgetAttachmentShelves, shelfFor } from '../../../../app/composer/attachment-shelf.ts';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { daemonConnection, daemonFerretKey, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { useSavedDraft } from '../../../../app/composer/use-saved-draft.ts';

ensureDom();
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetAttachmentShelves();
});

class MemoryStorage implements DraftStorage {
  readonly held = new Map<string, string>();
  getItem = (key: string): string | null => this.held.get(key) ?? null;
  setItem = (key: string, value: string): void => void this.held.set(key, value);
  removeItem = (key: string): void => void this.held.delete(key);
}

const scope = (item?: string) => daemonFerretScope(daemonConnection('alpha'), 'shared', item);
const shown = () => mounted?.container.querySelector('[data-unsent-words]') ?? null;

describe('words to a ferret that was deleted', () => {
  test('what was typed a moment before the box went is there, whole, and Copy takes it', async () => {
    const store = new DaemonDraftStore(new MemoryStorage());
    const copied: string[] = [];
    let remove: () => void = () => undefined;
    const Box = ({ words }: { words: string }) => {
      const [draft, setDraft] = useState('');
      useSavedDraft(store, scope(), draft);
      return <button type="button" data-type="" onClick={() => setDraft(words)} />;
    };
    const Page = () => {
      const [deleted, setDeleted] = useState(false);
      remove = () => setDeleted(true);
      return deleted ? (
        <UnsentWords daemonId="alpha" ferretId="shared" store={store} write={async text => void copied.push(text)} />
      ) : (
        <Box words={'one line\nand a second'} />
      );
    };
    mounted = await mount(<Page />);
    await interact(() => mounted?.container.querySelector<HTMLElement>('[data-type]')?.click());
    await interact(() => remove());
    expect(shown()?.textContent).toContain('You had started to write:one line\nand a second');
    await interact(() => shown()?.querySelector<HTMLElement>('button')?.click());
    expect(copied).toEqual(['one line\nand a second']);
  });

  test('files that were added and not sent are named, with or without words', async () => {
    const shelf = shelfFor(daemonFerretKey(scope()));
    shelf.configure({
      upload: async () => await new Promise(() => undefined),
      wait: async () => undefined,
      defer: false,
      offline: () => false,
    });
    shelf.add([new File(['a'], 'plan.txt', { type: 'text/plain' })]);
    mounted = await mount(
      <UnsentWords daemonId="alpha" ferretId="shared" store={new DaemonDraftStore(new MemoryStorage())} />,
    );
    expect(shown()?.textContent).toBe('This file was not sent and is not kept here: plan.txt');
    await interact(() => shelf.add([new File(['b'], 'map.txt', { type: 'text/plain' })]));
    expect(shown()?.textContent).toBe('These files were not sent and are not kept here: plan.txt, map.txt');
    await interact(() => shelf.clear());
    expect(shown()).toBeNull();
  });

  test('nothing written: nothing is said; an item has its own words, never the ones of the chat', async () => {
    const store = new DaemonDraftStore(new MemoryStorage());
    store.save(scope(), 'for the chat');
    mounted = await mount(<UnsentWords daemonId="alpha" ferretId="shared" item="A6" store={store} />);
    expect(shown()).toBeNull();
    store.save(scope('A6'), 'for the item');
    await mounted.unmount();
    mounted = await mount(<UnsentWords daemonId="alpha" ferretId="shared" item="A6" store={store} />);
    expect(shown()?.textContent).toContain('for the item');
    expect(shown()?.textContent).not.toContain('for the chat');
  });
});
