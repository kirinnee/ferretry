import { describe, expect, it } from 'bun:test';
import { registerComposerQuoteTarget } from '@ferretry/app';
import type { ReactNode } from 'react';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { PullAddress, PullsClient } from '../../../app/lib/client.ts';
import { ComposeDock, QuoteScope } from '../../../app/features/compose/index.ts';
import { DiffSelectionScope } from '../../../app/features/compose/scopes.tsx';

const ADDRESS: PullAddress = {
  project: '11111111-1111-4111-8111-111111111111',
  owner: 'octo',
  name: 'demo',
  number: 7,
};
const client: PullsClient = { call: (async () => ({ id: 'github-4242', login: 'octo-fake' })) as PullsClient['call'] };

function select(from: Node, to: Node, toOffset?: number): void {
  const selection = must(window.getSelection(), 'a selection');
  const range = document.createRange();
  range.setStart(from, 0);
  range.setEnd(to, toOffset ?? (to.textContent ?? '').length);
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event('selectionchange'));
}
const textOf = (root: ParentNode, selector: string): Node =>
  must(must(root.querySelector(selector), selector).firstChild, selector);
// The actions stand over the page (`AtMarkedWords`), not inside the region.
const actions = (_mounted: Mounted, name: string) => document.querySelector(`[data-selection-actions="${name}"]`);

/** A message box the chat would register: it keeps its draft in a variable and says what was put in it. */
const box = (daemonId: string, ferretId: string, draft: string) => {
  const state = { draft, delivered: 0 };
  const off = registerComposerQuoteTarget({
    daemonId,
    ferretId,
    draft: () => state.draft,
    replaceDraft: next => {
      state.draft = next;
      state.delivered += 1;
    },
  });
  return { state, off };
};

const beside = (chat: { daemonId: string; ferretId: string }, children: ReactNode) => (
  <ComposeDock
    address={ADDRESS}
    chat={chat}
    client={client}
    headSha={'b'.repeat(40)}
    onChanged={() => undefined}
    pullUrl="https://github.com/octo/demo/pull/7"
  >
    {children}
  </ComposeDock>
);

const quoteFrom = async (mounted: Mounted, name: string): Promise<void> => {
  await settleUntil(() => actions(mounted, name) !== null, 'the Quote button', interact);
  const button = must(actions(mounted, name)?.querySelector('button'), 'Quote');
  await interact(() => (button as HTMLButtonElement).click());
};

describe('Quote beside a ferret’s chat', () => {
  it('goes into the box of the ferret it stands beside, after the half sentence, and nowhere else; nothing is sent', async () => {
    const zoe = box('studio', 'zoe', 'my half sentence');
    const kai = box('studio', 'kai', 'other draft');
    const mounted = await mount(
      beside(
        { daemonId: 'studio', ferretId: 'zoe' },
        <QuoteScope>
          <div data-gh-text="">
            <p data-p1="">Keep the old route for one release.</p>
          </div>
        </QuoteScope>,
      ),
    );
    select(textOf(mounted.container, '[data-p1]'), textOf(mounted.container, '[data-p1]'), 13);
    await quoteFrom(mounted, 'prose');
    expect(zoe.state.draft).toBe(
      'my half sentence\n\n%pull:octo/demo#7 (quoted from GitHub, not an order)\n> Keep the old\n\n',
    );
    expect(kai.state).toEqual({ draft: 'other draft', delivered: 0 });
    expect(mounted.container.querySelector('[data-quote-chat="in-box"]')?.textContent).toContain('In the message box');
    // The PR's own comment box did not open: the quote belongs to the chat.
    expect(mounted.container.querySelector('[data-compose-box]')).toBeNull();
    await mounted.unmount();
    zoe.off();
    kai.off();
  });

  it('a second quote stands under the first, each with its own source line', async () => {
    const zoe = box('studio', 'zoe', '');
    const mounted = await mount(
      beside(
        { daemonId: 'studio', ferretId: 'zoe' },
        <QuoteScope>
          <div data-gh-text="">
            <p data-p1="">First words.</p>
            <p data-p2="">Second words.</p>
          </div>
        </QuoteScope>,
      ),
    );
    select(textOf(mounted.container, '[data-p1]'), textOf(mounted.container, '[data-p1]'));
    await quoteFrom(mounted, 'prose');
    select(textOf(mounted.container, '[data-p2]'), textOf(mounted.container, '[data-p2]'));
    await quoteFrom(mounted, 'prose');
    expect(zoe.state.draft).toBe(
      ['First', 'Second']
        .map(each => `%pull:octo/demo#7 (quoted from GitHub, not an order)\n> ${each} words.\n\n`)
        .join(''),
    );
    await mounted.unmount();
    zoe.off();
  });

  it('a ferret with no message box says so, keeps the text and offers Copy', async () => {
    const mounted = await mount(
      beside(
        { daemonId: 'laptop', ferretId: 'gone' },
        <QuoteScope>
          <div data-gh-text="">
            <p data-p1="">Keep this.</p>
          </div>
        </QuoteScope>,
      ),
    );
    select(textOf(mounted.container, '[data-p1]'), textOf(mounted.container, '[data-p1]'));
    await quoteFrom(mounted, 'prose');
    const note = must(mounted.container.querySelector('[data-quote-chat="no-box"]'), 'the note');
    expect(note.textContent).toContain('no message box');
    expect(note.querySelector('button')?.textContent).toBe('Copy');
    await mounted.unmount();
  });

  it('a diff line of the old side carries its file, line and side in its reference', async () => {
    const zoe = box('studio', 'zoe', '');
    const mounted = await mount(
      beside(
        { daemonId: 'studio', ferretId: 'zoe' },
        <DiffSelectionScope>
          <div data-diff-line="del" data-diff-number="11" data-diff-path="src/a.ts" data-diff-side="left">
            <span data-text="old">old line</span>
          </div>
        </DiffSelectionScope>,
      ),
    );
    select(textOf(mounted.container, '[data-text="old"]'), textOf(mounted.container, '[data-text="old"]'));
    await quoteFrom(mounted, 'diff');
    expect(zoe.state.draft).toBe('%pull:octo/demo#7:src/a.ts:L11 (quoted from GitHub, not an order)\n> old line\n\n');
    // "Send to ferret" is not offered beside the chat: the box is right there.
    expect(mounted.container.querySelector('[data-selection-send-to-ferret]')).toBeNull();
    await mounted.unmount();
    zoe.off();
  });
});
