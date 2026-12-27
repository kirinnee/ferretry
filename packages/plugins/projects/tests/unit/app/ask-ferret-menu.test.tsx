import { describe, expect, it } from 'bun:test';
import { registerComposerQuoteTarget } from '@ferretry/app';
import { newFerretHandoff } from '@ferretry/core-ferrets/contract';
import { interact, mount, must } from '@ferretry/app/testing';
import { putWordsInBox } from '../../../app/features/file-reader/ask-words.ts';
import { AskFerretMenu } from '../../../app/features/file-reader/ask-ferret-menu.tsx';
import { ferret, scripted, clickEvent } from './support/client.ts';

const about = () => ({ path: 'src/a.ts', text: 'one\ntwo', selection: { line: 2, endLine: 3 } });
const WORDS = 'src/a.ts:2-3\n\n> one\n> two\n\n';

const menu = (
  navigated: string[],
  ferrets = [ferret('f-1', '/work/ferretry', { name: 'hayden', state: 'working' })],
) => (
  <AskFerretMenu
    client={scripted({})}
    daemon="workstation"
    folder="/work/ferretry"
    ferrets={ferrets}
    about={about}
    onNavigate={to => void navigated.push(to)}
  />
);

const open = async (view: Awaited<ReturnType<typeof mount>>) =>
  await interact(() =>
    must(view.container.querySelector('button[aria-haspopup="menu"]'), 'the button').dispatchEvent(clickEvent()),
  );

describe('Ask a ferret about this', () => {
  it('always opens a list, also with one ferret: its name and state, then "A new ferret" at the end', async () => {
    const view = await mount(menu([]));
    await open(view);
    const items = [...view.container.querySelectorAll('[role="menuitem"]')].map(item => item.textContent);
    expect(items).toEqual(['hayden' + 'working', 'A new ferret']);
    await view.unmount();
  });

  it('with no ferret the list holds only "A new ferret"', async () => {
    const view = await mount(menu([], []));
    await open(view);
    expect([...view.container.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual([
      'A new ferret',
    ]);
    await view.unmount();
  });

  it('A new ferret hands the words to New ferret and opens it for this folder; nothing is sent', async () => {
    const navigated: string[] = [];
    const view = await mount(menu(navigated));
    await open(view);
    await interact(() =>
      must(view.container.querySelector('[data-ask-ferret-new]'), 'A new ferret').dispatchEvent(clickEvent()),
    );
    expect(newFerretHandoff.peek('workstation')).toBe(WORDS);
    expect(navigated).toEqual(['/d/workstation/new?folder=%2Fwork%2Fferretry']);
    newFerretHandoff.clear();
    await view.unmount();
  });

  it('a chosen ferret opens its chat; the words go to its box by the box, not by the page', async () => {
    const navigated: string[] = [];
    const view = await mount(menu(navigated));
    await open(view);
    await interact(() =>
      must(view.container.querySelector('[data-ask-ferret-row="f-1"]'), 'the ferret row').dispatchEvent(clickEvent()),
    );
    expect(navigated).toEqual(['/d/workstation/ferrets/f-1/chat']);
    await view.unmount();
  });
});

describe('putting the words in a ferret’s message box', () => {
  it('goes after what the box already holds, and only into the box of that ferret on that machine; nothing is sent', () => {
    const drafts: string[] = [];
    const other: string[] = [];
    const target = (daemonId: string, ferretId: string, draft: string, into: string[]) =>
      registerComposerQuoteTarget({
        daemonId,
        ferretId,
        draft: () => draft,
        replaceDraft: (next: string) => void into.push(next),
      } as never);
    const off = [
      target('fake', 'f-1', 'my note', drafts),
      target('fake', 'f-2', '', other),
      target('far', 'f-1', '', other),
    ];
    putWordsInBox('fake', 'f-1', WORDS);
    expect(drafts).toEqual([`my note\n\n${WORDS}`]);
    expect(other).toEqual([]);
    for (const dispose of off) dispose();
  });

  it('puts the words in an empty box as they are', () => {
    const drafts: string[] = [];
    const off = registerComposerQuoteTarget({
      daemonId: 'fake',
      ferretId: 'f-9',
      draft: () => '  ',
      replaceDraft: (next: string) => void drafts.push(next),
    } as never);
    putWordsInBox('fake', 'f-9', WORDS);
    expect(drafts).toEqual([WORDS]);
    off();
  });
});
