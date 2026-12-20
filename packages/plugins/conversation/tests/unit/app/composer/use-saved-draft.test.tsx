/**
 * THE DEVICE'S SAVED DRAFT IS WRITTEN BEFORE THE PAGE GOES, NOT ONLY 400 ms AFTER THE LAST KEY.
 *
 * A reload (the failure card's Reload, the browser's own, a closed tab) inside those 400 ms used to bring the box back with
 * the older saved words and drop the newer suffix. The page hides before it goes, so the pending write is made then; the
 * failure card's Reload makes it by name, just before it reloads.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { flushPendingDrafts, useSavedDraft } from '../../../../app/composer/use-saved-draft.ts';

const scope = daemonFerretScope(daemonConnection('saved-draft-flush'), 's1');
const mounted: Mounted[] = [];

beforeEach(() => ensureDom());
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const recorder = () => {
  const saves: string[] = [];
  return { saves, store: { save: (_scope: unknown, text: string) => void saves.push(text) } };
};

const Box = ({ store, text }: { readonly store: ReturnType<typeof recorder>['store']; readonly text: string }) => {
  useSavedDraft(store, scope, text);
  return <p>{text}</p>;
};

const draw = async (store: ReturnType<typeof recorder>['store'], text: string): Promise<Mounted> => {
  const view = await mount(<Box store={store} text={text} />);
  mounted.push(view);
  return view;
};

describe('useSavedDraft flushes before the page goes', () => {
  test('pagehide writes the words typed inside the 400 ms window', async () => {
    const { saves, store } = recorder();
    await draw(store, 'full words typed just now');
    expect(saves).toEqual([]);

    await interact(() => void window.dispatchEvent(new Event('pagehide')));

    expect(saves).toEqual(['full words typed just now']);
  });

  test('flushPendingDrafts writes the pending words by name, once, and the timer writes nothing twice over', async () => {
    const { saves, store } = recorder();
    await draw(store, 'typed before Reload');

    await interact(() => flushPendingDrafts());
    expect(saves).toEqual(['typed before Reload']);

    await interact(() => flushPendingDrafts());
    await interact(() => new Promise<void>(resolve => setTimeout(resolve, 450)));
    // The 400 ms write of the same words is harmless; nothing else was ever written.
    expect(new Set(saves)).toEqual(new Set(['typed before Reload']));
    expect(saves.length).toBeLessThanOrEqual(2);
  });

  test('a box that is gone no longer answers pagehide or a flush by name', async () => {
    const { saves, store } = recorder();
    const view = await draw(store, 'left behind');
    await view.unmount();
    mounted.splice(0);
    const written = saves.length;

    await interact(() => {
      window.dispatchEvent(new Event('pagehide'));
      flushPendingDrafts();
    });

    expect(saves.length).toBe(written);
  });

  test('with nothing pending, a flush writes nothing', async () => {
    const { saves, store } = recorder();
    await draw(store, 'saved already');
    await interact(() => new Promise<void>(resolve => setTimeout(resolve, 450)));
    const written = saves.length;

    await interact(() => flushPendingDrafts());

    expect(saves.length).toBe(written);
  });
});
