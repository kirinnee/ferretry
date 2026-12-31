/**
 * THE DEVICE'S SAVED DRAFT IS WRITTEN BEFORE THE PAGE GOES, AND ONLY WHAT THIS BOX CHANGED.
 *
 * A reload (the failure card's Reload, the browser's own, a closed tab) inside the 400 ms window used to bring the box back
 * with the older saved words and drop the newer suffix. The page hides before it goes, so the pending write is made then; the
 * failure card's Reload makes it by name, just before it reloads.
 *
 * A box that only DREW what it loaded changed nothing, and a flush or the timer must not write it back: a second view of the
 * same ferret (another tab) may have saved newer words under that key, and an untouched box would delete or replace them.
 */
import { pageClock } from '../../../support/app/page-clock.ts';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { flushPendingDrafts, useSavedDraft } from '../../../../app/composer/use-saved-draft.ts';

const scope = daemonFerretScope(daemonConnection('saved-draft-flush'), 's1');
const other = daemonFerretScope(daemonConnection('saved-draft-flush'), 's2');
const mounted: Mounted[] = [];

beforeEach(() => ensureDom());
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

type Store = { readonly save: (scope: unknown, text: string) => boolean };

/** One device's storage shared by every store view, as two tabs share localStorage. */
const device = () => {
  const saves: string[] = [];
  const saved = new Map<string, string>();
  const view = (): Store => ({
    save: (to: unknown, text: string) => {
      saves.push(text);
      saved.set(JSON.stringify(to), text);
      return true;
    },
  });
  return { saves, saved, view };
};

const recorder = () => {
  const { saves, view } = device();
  return { saves, store: view() };
};

const Box = ({
  store,
  text,
  to = scope,
}: {
  readonly store: Store;
  readonly text: string;
  readonly to?: typeof scope;
}) => {
  const unkept = useSavedDraft(store, to, text);
  return (
    <div>
      {text}
      {unkept}
    </div>
  );
};

const draw = async (store: Store, text: string, to = scope): Promise<Mounted> => {
  const view = await mount(<Box store={store} text={text} to={to} />);
  mounted.push(view);
  return view;
};

const typed = async (view: Mounted, store: Store, text: string, to = scope): Promise<void> =>
  view.render(<Box store={store} text={text} to={to} />);

const wait = (ms: number): Promise<void> => clock.wait(ms);

const clock = pageClock();

describe('words this device cannot keep', () => {
  test('one line says so while it is so, for that ferret alone, and an emptied box says nothing', async () => {
    const long = 'x'.repeat(16_001);
    // A browser that keeps nothing at all: words the machine's shared draft holds are not lost, only longer ones are.
    const store: Store = { save: () => false };
    const said = (view: Mounted): number => view.container.querySelectorAll('[data-composer-unkept]').length;
    const view = await draw(store, '');
    await typed(view, store, long);
    await interact(() => wait(400));
    expect(said(view)).toBe(1);
    await typed(view, store, 'short');
    await interact(() => wait(400));
    expect(said(view)).toBe(0);
    await typed(view, store, long);
    await interact(() => wait(400));
    await typed(view, store, '');
    await interact(() => wait(400));
    expect(said(view)).toBe(0);
    await typed(view, store, long);
    await interact(() => wait(400));
    await typed(view, store, 'theirs', other);
    expect(said(view)).toBe(0);
  });
});

describe('useSavedDraft flushes before the page goes', () => {
  test('pagehide writes the words typed inside the 400 ms window', async () => {
    const { saves, store } = recorder();
    const view = await draw(store, 'older words');
    await typed(view, store, 'full words typed just now');
    expect(saves).toEqual([]);

    await interact(() => void window.dispatchEvent(new Event('pagehide')));

    expect(saves).toEqual(['full words typed just now']);
  });

  test('flushPendingDrafts writes the pending words by name, once, and the timer then writes nothing', async () => {
    const { saves, store } = recorder();
    const view = await draw(store, '');
    await typed(view, store, 'typed before Reload');

    await interact(() => flushPendingDrafts());
    expect(saves).toEqual(['typed before Reload']);

    await interact(() => flushPendingDrafts());
    await wait(450);

    expect(saves).toEqual(['typed before Reload']);
  });

  test('the 400 ms timer writes what was typed, once', async () => {
    const { saves, store } = recorder();
    const view = await draw(store, 'a');
    await typed(view, store, 'ab');
    await wait(450);

    expect(saves).toEqual(['ab']);
  });

  test('a box that is gone no longer answers pagehide or a flush by name', async () => {
    const { saves, store } = recorder();
    const view = await draw(store, 'old');
    await typed(view, store, 'left behind');
    await view.unmount();
    mounted.splice(0);
    const written = saves.length;
    expect(saves).toEqual(['left behind']);

    await interact(() => {
      window.dispatchEvent(new Event('pagehide'));
      flushPendingDrafts();
    });

    expect(saves.length).toBe(written);
  });

  test('a box that goes on to another ferret inside the 400 ms writes what it leaves, for the ferret it leaves, once', async () => {
    const { saved, saves, view: tab } = device();
    const store = tab();
    const view = await draw(store, '');
    await typed(view, store, 'typed right before the answer');
    await typed(view, store, 'theirs', other);
    expect([...saved]).toEqual([[JSON.stringify(scope), 'typed right before the answer']]);
    await wait(450);
    await typed(view, store, 'typed right before the answer');
    await wait(450);
    expect(saves).toHaveLength(1);
  });

  test('with nothing pending, a flush writes nothing', async () => {
    const { saves, store } = recorder();
    const view = await draw(store, 'old');
    await typed(view, store, 'saved already');
    await wait(450);
    const written = saves.length;

    await interact(() => flushPendingDrafts());

    expect(saves.length).toBe(written);
  });
});

describe('useSavedDraft never writes what it only loaded', () => {
  test('an untouched box on pagehide leaves another tab\u2019s newer draft alone, even an empty box over a real one', async () => {
    const { saved, saves, view } = device();
    const first = await draw(view(), '');
    mounted.push(first);
    // A second tab of the same ferret saves newer words under the same key.
    view().save(scope, 'newer words from the other tab');
    const before = saves.length;

    await interact(() => void window.dispatchEvent(new Event('pagehide')));
    await interact(() => flushPendingDrafts());

    expect(saves.length).toBe(before);
    expect([...saved.values()]).toEqual(['newer words from the other tab']);
  });

  test('the still-pending timer of an untouched box writes nothing 400 ms later', async () => {
    const { saved, saves, view } = device();
    await draw(view(), 'loaded words');
    view().save(scope, 'newer words from the other tab');
    const before = saves.length;

    await interact(() => void window.dispatchEvent(new Event('pagehide')));
    await wait(450);

    expect(saves.length).toBe(before);
    expect([...saved.values()]).toEqual(['newer words from the other tab']);
  });

  test('two boxes: the one that was typed in writes, the untouched one leaves it alone', async () => {
    const { saved, view } = device();
    const typedStore = view();
    const idleStore = view();
    const typedBox = await draw(typedStore, 'base');
    const idleBox = await mount(<Box store={idleStore} text="base" />);
    mounted.push(idleBox);

    await typed(typedBox, typedStore, 'base and more');
    await interact(() => void window.dispatchEvent(new Event('pagehide')));
    await wait(450);

    expect([...saved.values()]).toEqual(['base and more']);
  });

  test('a box gone untouched writes nothing when it unmounts', async () => {
    const { saves, store } = recorder();
    const view = await draw(store, 'loaded');
    await view.unmount();
    mounted.splice(0);

    expect(saves).toEqual([]);
  });

  test('deleting every word is a change the box made, and is written', async () => {
    const { saves, store } = recorder();
    const view = await draw(store, 'words');
    await typed(view, store, '');
    await interact(() => void window.dispatchEvent(new Event('pagehide')));

    expect(saves).toEqual(['']);
  });

  test('words typed back to what was loaded are not a change', async () => {
    const { saves, store } = recorder();
    const view = await draw(store, 'same');
    await typed(view, store, 'same!');
    await typed(view, store, 'same');
    await interact(() => void window.dispatchEvent(new Event('pagehide')));
    await wait(450);

    expect(saves).toEqual([]);
  });

  test('after a save the saved words are the new baseline: another flush writes nothing', async () => {
    const { saves, store } = recorder();
    const view = await draw(store, 'a');
    await typed(view, store, 'ab');
    await wait(450);
    await interact(() => void window.dispatchEvent(new Event('pagehide')));

    expect(saves).toEqual(['ab']);
  });

  test('a box drawn for another ferret starts from that ferret\u2019s loaded words', async () => {
    const { saved, saves, view } = device();
    const store = view();
    const box = await draw(store, 'first ferret words');
    await typed(box, store, 'second ferret loaded words', other);
    await interact(() => void window.dispatchEvent(new Event('pagehide')));
    await wait(450);

    expect(saves).toEqual([]);
    expect(saved.size).toBe(0);
  });
});
