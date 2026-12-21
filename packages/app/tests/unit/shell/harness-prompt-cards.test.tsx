/**
 * WHICH HARNESS PROMPT CARDS ARE SHOWN IN A CHAT: the card's panel reports (kind and the prompt's own id) while it draws, a chat
 * surface asks live whether the card for ONE wait is shown. A card that is not reported (its plugin off or blocked, its read
 * failed) is simply not shown.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  harnessPromptCardsOf,
  reportHarnessPromptCard,
  useHarnessPromptCards,
  useReportHarnessPromptCard,
} from '../../../src/shell/harness-prompt-cards.ts';
import { interact, type Mounted, mount } from '../../support/dom.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

/** What each reader asks, as `kind/prompt` for every card it is asked about. */
function Reader({
  ferret,
  asks = ['dialog/p1', 'dialog/p2', 'permission/p1'],
}: {
  readonly ferret: string | undefined;
  readonly asks?: readonly string[];
}) {
  const cards = useHarnessPromptCards(ferret);
  return <span data-cards="">{asks.filter(ask => cards.shows(ask.split('/')[0]!, ask.split('/')[1]!)).join(',')}</span>;
}

function Card({
  ferret,
  kind,
  prompt,
}: {
  readonly ferret: string | undefined;
  readonly kind: string;
  readonly prompt: string | undefined;
}) {
  useReportHarnessPromptCard(ferret, kind, prompt);
  return null;
}

const text = (): string => mounted?.container.querySelector('[data-cards]')?.textContent ?? '';

describe('the harness prompt cards shown for a ferret', () => {
  it('lists the cards reported for that ferret only, sorted, and drops one when its report clears', async () => {
    const clearDialog = reportHarnessPromptCard('f1', 'dialog', 'p1');
    const clearPermission = reportHarnessPromptCard('f1', 'permission', 'p1');
    const other = reportHarnessPromptCard('f2', 'dialog', 'p2');
    expect(harnessPromptCardsOf('f1')).toEqual([
      { kind: 'dialog', prompt: 'p1' },
      { kind: 'permission', prompt: 'p1' },
    ]);
    expect(harnessPromptCardsOf(undefined)).toEqual([]);
    mounted = await mount(<Reader ferret="f1" />);
    expect(text()).toBe('dialog/p1,permission/p1');

    await interact(() => clearDialog());
    expect(text()).toBe('permission/p1');
    await interact(() => clearPermission());
    expect(text()).toBe('');
    other();
  });

  it('shows a card for its own prompt only: the same kind for another prompt, or the same prompt of another kind, is not it', async () => {
    const clear = reportHarnessPromptCard('f1', 'dialog', 'p1');
    mounted = await mount(<Reader ferret="f1" />);
    expect(text()).toBe('dialog/p1');

    await interact(() => clear());
    const next = reportHarnessPromptCard('f1', 'dialog', 'p2');
    await interact(() => undefined);
    expect(text()).toBe('dialog/p2');
    await interact(() => next());
  });

  it('keeps a card while any report of it stands, and a report clears once however often it is called', async () => {
    const first = reportHarnessPromptCard('f1', 'dialog', 'p1');
    const second = reportHarnessPromptCard('f1', 'dialog', 'p1');
    mounted = await mount(<Reader ferret="f1" />);
    expect(text()).toBe('dialog/p1');
    await interact(() => first());
    await interact(() => first());
    expect(text()).toBe('dialog/p1');
    await interact(() => second());
    expect(text()).toBe('');
  });

  it('is shown for exactly as long as the card’s panel is mounted and holds a prompt, and follows it to the next prompt', async () => {
    mounted = await mount(
      <>
        <Reader ferret="f1" />
        <Card ferret="f1" kind="dialog" prompt="p1" />
      </>,
    );
    expect(text()).toBe('dialog/p1');

    await mounted.render(
      <>
        <Reader ferret="f1" />
        <Card ferret="f1" kind="dialog" prompt="p2" />
      </>,
    );
    expect(text()).toBe('dialog/p2');

    await mounted.render(
      <>
        <Reader ferret="f1" />
        <Card ferret="f1" kind="dialog" prompt={undefined} />
      </>,
    );
    expect(text()).toBe('');

    await mounted.render(
      <>
        <Reader ferret="f1" />
        <Card ferret="f1" kind="dialog" prompt="p1" />
      </>,
    );
    expect(text()).toBe('dialog/p1');

    await mounted.render(<Reader ferret="f1" />);
    expect(text()).toBe('');
  });

  it('reports nothing without a ferret, and reads nothing for none', async () => {
    mounted = await mount(
      <>
        <Reader ferret={undefined} />
        <Card ferret={undefined} kind="dialog" prompt="p1" />
      </>,
    );
    expect(text()).toBe('');
    expect(harnessPromptCardsOf('f1')).toEqual([]);
  });
});
