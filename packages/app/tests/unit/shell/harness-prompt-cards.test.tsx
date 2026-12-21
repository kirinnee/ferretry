/**
 * WHICH HARNESS PROMPT CARDS ARE SHOWN IN A CHAT: the card's panel reports while it draws, a chat surface reads the kinds
 * live. A card that is not reported (its plugin off or blocked, its read failed) is simply not in the set.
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

function Reader({ ferret }: { readonly ferret: string | undefined }) {
  return <span data-cards="">{[...useHarnessPromptCards(ferret)].join(',')}</span>;
}

function Card({
  ferret,
  kind,
  on,
}: {
  readonly ferret: string | undefined;
  readonly kind: string;
  readonly on: boolean;
}) {
  useReportHarnessPromptCard(ferret, kind, on);
  return null;
}

const text = (): string => mounted?.container.querySelector('[data-cards]')?.textContent ?? '';

describe('the harness prompt cards shown for a ferret', () => {
  it('lists the kinds reported for that ferret only, sorted, and drops one when its report clears', async () => {
    const clearDialog = reportHarnessPromptCard('f1', 'dialog');
    const clearPermission = reportHarnessPromptCard('f1', 'permission');
    const other = reportHarnessPromptCard('f2', 'dialog');
    expect(harnessPromptCardsOf('f1')).toEqual(['dialog', 'permission']);
    expect(harnessPromptCardsOf(undefined)).toEqual([]);
    mounted = await mount(<Reader ferret="f1" />);
    expect(text()).toBe('dialog,permission');

    await interact(() => clearDialog());
    expect(text()).toBe('permission');
    await interact(() => clearPermission());
    expect(text()).toBe('');
    other();
  });

  it('keeps a kind while any report of it stands, and a report clears once however often it is called', async () => {
    const first = reportHarnessPromptCard('f1', 'dialog');
    const second = reportHarnessPromptCard('f1', 'dialog');
    mounted = await mount(<Reader ferret="f1" />);

    await interact(() => first());
    await interact(() => first());
    expect(text()).toBe('dialog');
    await interact(() => second());
    expect(text()).toBe('');
  });

  it('is shown for exactly as long as the card’s panel is mounted and holds a prompt', async () => {
    mounted = await mount(
      <>
        <Reader ferret="f1" />
        <Card ferret="f1" kind="dialog" on />
      </>,
    );
    expect(text()).toBe('dialog');

    await mounted.render(
      <>
        <Reader ferret="f1" />
        <Card ferret="f1" kind="dialog" on={false} />
      </>,
    );
    expect(text()).toBe('');

    await mounted.render(
      <>
        <Reader ferret="f1" />
        <Card ferret="f1" kind="dialog" on />
      </>,
    );
    expect(text()).toBe('dialog');

    await mounted.render(<Reader ferret="f1" />);
    expect(text()).toBe('');
  });

  it('reports nothing without a ferret, and reads nothing for none', async () => {
    mounted = await mount(
      <>
        <Reader ferret={undefined} />
        <Card ferret={undefined} kind="dialog" on />
      </>,
    );
    expect(text()).toBe('');
    expect(harnessPromptCardsOf('f1')).toEqual([]);
  });
});
