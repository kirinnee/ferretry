/**
 * "YOUR ANSWER DID NOT COUNT" (`src/notices/not-counted.tsx`): one function writes the words, one line per key, kept until it is closed. Every name is invented.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  dismissNotCounted,
  type NotCounted,
  NotCountedNotices,
  notCountedWords,
  tellNotCounted,
} from '../../../src/notices/not-counted.tsx';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { ensureDom, interact, type Mounted, mount, must } from '../../../src/testing/index.ts';

ensureDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  for (const key of ['a', 'b']) dismissNotCounted(key);
});

const facts = (over: Partial<NotCounted> = {}): NotCounted => ({ key: 'a', ...over });
const lines = (): string[] =>
  [...(view?.container.querySelectorAll('[data-not-counted-line]') ?? [])].map(line => line.textContent ?? '');

describe('the words of an answer that did not count', () => {
  it('say who answered first and what, for a choice', () => {
    expect(notCountedWords(facts({ about: 'Roof slate', by: { kind: 'device', name: 'Pixel' }, answer: 'Red' }))).toBe(
      'Your answer to “Roof slate” did not count: already answered on Pixel: Red.',
    );
  });

  it('say "another device" where the device has no name, and no title where the item has none', () => {
    expect(notCountedWords(facts({ by: { kind: 'device' }, answer: 'Red' }))).toBe(
      'Your answer did not count: already answered on another device: Red.',
    );
    expect(notCountedWords(facts({ by: { kind: 'device', name: '  ' }, answer: 'Red' }))).toBe(
      'Your answer did not count: already answered on another device: Red.',
    );
  });

  it('say the machine, a ferret by its name, and this device in another tab, not "another device" for all', () => {
    expect(notCountedWords(facts({ about: 'Gate hinge', by: { kind: 'machine' }, answer: 'Blue' }))).toBe(
      'Your answer to “Gate hinge” did not count: already answered at the machine: Blue.',
    );
    expect(notCountedWords(facts({ by: { kind: 'ferret', name: 'Junie' }, answer: 'Blue' }))).toBe(
      'Your answer did not count: already answered by Junie: Blue.',
    );
    expect(notCountedWords(facts({ by: { kind: 'tab' }, answer: 'Blue' }))).toBe(
      'Your answer did not count: already answered here, in another tab: Blue.',
    );
  });

  it('say what was answered for a permission and a setting, which are choices, and never for a password, a code or free words', () => {
    for (const kindOfAnswer of ['permission', 'setting'] as const)
      expect(notCountedWords(facts({ by: { kind: 'device', name: 'Pixel' }, kindOfAnswer, answer: 'Allowed' }))).toBe(
        'Your answer did not count: already answered on Pixel: Allowed.',
      );
    for (const kindOfAnswer of ['secret', 'code', 'text'] as const)
      expect(notCountedWords(facts({ by: { kind: 'device', name: 'Pixel' }, kindOfAnswer, answer: 'hunter2' }))).toBe(
        'Your answer did not count: already answered on Pixel.',
      );
  });

  it('say that it changed, that it was withdrawn, the daemon’s own sentence, or that nobody knows', () => {
    expect(notCountedWords(facts({ about: 'Gate hinge', why: 'changed' }))).toBe(
      'Your answer to “Gate hinge” did not count. It changed, look again.',
    );
    expect(notCountedWords(facts({ why: 'withdrawn' }))).toBe('Your answer did not count. It was withdrawn.');
    expect(notCountedWords(facts({ why: 'refused', sentence: 'This device may not answer it.' }))).toBe(
      'Your answer did not count: This device may not answer it.',
    );
    expect(notCountedWords(facts({ about: 'Gate hinge', why: 'lost' }))).toBe(
      'Not sure your answer to “Gate hinge” arrived: the connection was lost. Look before you answer again.',
    );
  });

  it('are one short line of plain text: a ferret’s title is not cut open, folded or made a link', () => {
    const title = `# Big\n\n[click](https://example.invalid) ${'x'.repeat(200)}`;
    const said = notCountedWords(facts({ about: title, by: { kind: 'device', name: 'Pixel' }, answer: 'Red' }));
    expect(said).not.toContain('\n');
    expect(said.length).toBeLessThan(160);
    expect(said).toContain('…');
  });
});

describe('the line wherever the person is', () => {
  it('draws nothing while nothing did not count', async () => {
    view = await mount(<NotCountedNotices />);
    expect(view.container.querySelector('[data-not-counted]')).toBeNull();
  });

  it('stays until it is closed, and one key holds one line, the newest words', async () => {
    view = await mount(<NotCountedNotices />);
    await interact(() =>
      tellNotCounted(facts({ about: 'Roof slate', by: { kind: 'device', name: 'Pixel' }, answer: 'Red' })),
    );
    await interact(() =>
      tellNotCounted(facts({ about: 'Roof slate', by: { kind: 'device', name: 'Pixel' }, answer: 'Blue' })),
    );
    await interact(() => tellNotCounted(facts({ key: 'b', about: 'Gate hinge', why: 'changed' })));
    expect(lines()).toEqual([
      'Your answer to “Roof slate” did not count: already answered on Pixel: Blue.',
      'Your answer to “Gate hinge” did not count. It changed, look again.',
    ]);
    const first = view.container.querySelector('[data-not-counted-line="a"] button') as HTMLButtonElement;
    await interact(() => first.click());
    expect(lines()).toEqual(['Your answer to “Gate hinge” did not count. It changed, look again.']);
  });

  it('tells the place that holds the same refusal when it is closed here, and not when another place took it away', async () => {
    view = await mount(<NotCountedNotices />);
    const told: string[] = [];
    await interact(() => tellNotCounted(facts({ onClose: () => told.push('closed') })));
    await interact(() => dismissNotCounted('a'));
    expect(told).toEqual([]);
    await interact(() => tellNotCounted(facts({ onClose: () => told.push('closed') })));
    await interact(() =>
      must(view, 'mounted').container.querySelector<HTMLButtonElement>('[data-not-counted-line="a"] button')?.click(),
    );
    expect(told).toEqual(['closed']);
  });
});

/** A shell with only what the line reads: which machines this device holds, and which are locked. */
const shellOf = (held: Set<string>, locked: Set<string>) => {
  const listeners = new Set<() => void>();
  const runtime = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    daemons: { get: (daemon: string) => (held.has(daemon) ? {} : undefined) },
    lockedDaemons: () => [...locked],
  };
  return {
    model: { runtime } as unknown as ShellModel,
    changed: () =>
      listeners.forEach(each => {
        each();
      }),
  };
};

describe('many lines, and a machine that goes away', () => {
  it('shows three lines and counts the rest, so they never cover the message box', async () => {
    view = await mount(<NotCountedNotices />);
    for (const key of ['a', 'b', 'c', 'd', 'e'])
      await interact(() => tellNotCounted(facts({ key, about: `Item ${key}`, why: 'changed' })));
    expect(lines()).toHaveLength(3);
    expect(view.container.querySelector('[data-not-counted-more]')?.textContent).toBe('2 more in the Inbox.');
    for (const key of ['c', 'd', 'e']) dismissNotCounted(key);
  });

  it('takes the lines of a machine away when this device lets it go, or while it is locked, and brings them back with it', async () => {
    const held = new Set(['m1', 'm2']);
    const locked = new Set<string>();
    const shell = shellOf(held, locked);
    view = await mount(
      <ShellContext.Provider value={shell.model}>
        <NotCountedNotices />
      </ShellContext.Provider>,
    );
    await interact(() => tellNotCounted(facts({ key: 'a', daemon: 'm1', about: 'Roof slate', why: 'changed' })));
    await interact(() => tellNotCounted(facts({ key: 'b', daemon: 'm2', about: 'Gate hinge', why: 'changed' })));
    expect(lines()).toHaveLength(2);
    held.delete('m1');
    await interact(() => shell.changed());
    expect(lines()).toEqual(['Your answer to “Gate hinge” did not count. It changed, look again.']);
    locked.add('m2');
    await interact(() => shell.changed());
    expect(lines()).toEqual([]);
    locked.delete('m2');
    await interact(() => shell.changed());
    expect(lines()).toHaveLength(1);
  });

  it('says that the words beside an answer were not taken when the same option was already chosen', () => {
    expect(notCountedWords(facts({ about: 'Roof slate', why: 'words' }))).toBe(
      'Your answer to “Roof slate” was taken, but the words you wrote beside it were not: it had already been answered the same way.',
    );
  });
});
