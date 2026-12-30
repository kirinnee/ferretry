import { describe, expect, it } from 'bun:test';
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

/** Selects from the start of one node's text to the end of another's, as a person dragging would. */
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
const buttons = (mounted: Mounted, name: string) =>
  [...(actions(mounted, name)?.querySelectorAll('button') ?? [])].map(button => button.textContent);

const frame = (children: ReactNode) => (
  <ComposeDock
    address={ADDRESS}
    client={client}
    headSha={'b'.repeat(40)}
    onChanged={() => undefined}
    pullUrl="https://github.com/octo/demo/pull/7"
  >
    {children}
  </ComposeDock>
);

describe('quoting a selection in the conversation', () => {
  it('offers Quote under a selection inside GitHub text, and not for a heading or an empty selection', async () => {
    const mounted = await mount(
      frame(
        <QuoteScope>
          <h2 data-title="">A heading</h2>
          <div data-gh-text="">
            <p data-p1="">Keep the old route for one release.</p>
            <p data-p2="">Second paragraph.</p>
          </div>
        </QuoteScope>,
      ),
    );
    select(textOf(mounted.container, '[data-title]'), textOf(mounted.container, '[data-title]'));
    await interact(() => undefined);
    expect(actions(mounted, 'prose')).toBeNull();
    select(textOf(mounted.container, '[data-p1]'), textOf(mounted.container, '[data-p2]'), 6);
    await settleUntil(() => actions(mounted, 'prose') !== null, 'the Quote button', interact);
    expect(buttons(mounted, 'prose')).toEqual(['Quote']);
    // A selection that begins in the heading and ends in the text is not a quote of GitHub's words.
    select(textOf(mounted.container, '[data-title]'), textOf(mounted.container, '[data-p2]'), 3);
    await settleUntil(() => actions(mounted, 'prose') === null, 'the button going away', interact);
    await mounted.unmount();
  });

  it('Quote opens the comment box with the selected words behind "> " and clears the selection', async () => {
    const mounted = await mount(
      frame(
        <QuoteScope>
          <div data-gh-text="">
            <p data-p1="">Keep the old route for one release.</p>
          </div>
        </QuoteScope>,
      ),
    );
    select(textOf(mounted.container, '[data-p1]'), textOf(mounted.container, '[data-p1]'), 13);
    await settleUntil(() => actions(mounted, 'prose') !== null, 'the Quote button', interact);
    const quote = must(actions(mounted, 'prose')?.querySelector('button'), 'Quote');
    await interact(() => (quote as HTMLButtonElement).click());
    expect(must(mounted.container.querySelector<HTMLTextAreaElement>('[data-compose-box]'), 'box').value).toBe(
      '> Keep the old\n\n',
    );
    expect(actions(mounted, 'prose')).toBeNull();
    await mounted.unmount();
  });
});

describe('selecting diff lines', () => {
  const row = (kind: string, side: string, number: number, text: string) => (
    <div
      data-diff-line={kind}
      data-diff-number={number}
      data-diff-path="src/a.ts"
      data-diff-side={side}
      key={`${side}${number}`}
    >
      <span data-text={`${side}${number}`}>{text}</span>
    </div>
  );
  const scene = (
    <DiffSelectionScope>
      <div>
        {row('context', 'right', 10, 'keep')}
        {row('add', 'right', 11, 'const a = 1;')}
        {row('add', 'right', 12, 'const b = 2;')}
        {row('del', 'left', 11, 'old line')}
        <div data-diff-line="add" data-diff-number="13" data-diff-path="src/b.ts" data-diff-side="right">
          <span data-text="other">other file</span>
          <div data-compose-extras="">
            <span data-text="thread">a thread under the line</span>
          </div>
        </div>
      </div>
    </DiffSelectionScope>
  );

  it('offers Quote and "Comment on these lines" for lines of one file and side, and sets the range in order', async () => {
    const mounted = await mount(frame(scene));
    // Dragged upward: the last line is the start of the range as the page orders it.
    select(textOf(mounted.container, '[data-text="right10"]'), textOf(mounted.container, '[data-text="right12"]'));
    await settleUntil(() => actions(mounted, 'diff') !== null, 'the diff actions', interact);
    expect(buttons(mounted, 'diff')).toEqual(['Quote', 'Comment on these lines']);
    const comment = must(
      [...(actions(mounted, 'diff')?.querySelectorAll('button') ?? [])].find(
        b => b.textContent === 'Comment on these lines',
      ),
      'comment button',
    );
    await interact(() => (comment as HTMLButtonElement).click());
    expect(mounted.container.querySelector('[data-compose-dock="line"] h3')?.textContent).toBe(
      'Comment on src/a.ts:10-12',
    );
    await mounted.unmount();
  });

  it('offers only Quote when the lines are on different sides or files, and nothing for a thread drawn under a line', async () => {
    const mounted = await mount(frame(scene));
    select(textOf(mounted.container, '[data-text="right12"]'), textOf(mounted.container, '[data-text="left11"]'));
    await settleUntil(() => actions(mounted, 'diff') !== null, 'the diff actions', interact);
    expect(buttons(mounted, 'diff')).toEqual(['Quote']);
    select(textOf(mounted.container, '[data-text="right12"]'), textOf(mounted.container, '[data-text="other"]'));
    await settleUntil(() => buttons(mounted, 'diff').join() === 'Quote', 'quote only', interact);
    select(textOf(mounted.container, '[data-text="other"]'), textOf(mounted.container, '[data-text="thread"]'));
    await settleUntil(() => actions(mounted, 'diff') === null, 'no actions', interact);
    await mounted.unmount();
  });

  it('Quote heads the quote with the file and lines', async () => {
    const mounted = await mount(frame(scene));
    select(textOf(mounted.container, '[data-text="right11"]'), textOf(mounted.container, '[data-text="right12"]'));
    await settleUntil(() => actions(mounted, 'diff') !== null, 'the diff actions', interact);
    const quote = must(actions(mounted, 'diff')?.querySelector('button'), 'Quote');
    await interact(() => (quote as HTMLButtonElement).click());
    const value = must(mounted.container.querySelector<HTMLTextAreaElement>('[data-compose-box]'), 'box').value;
    expect(value.startsWith('> `src/a.ts:11-12`\n>\n> ')).toBe(true);
    await mounted.unmount();
  });
});

/** The lines as the app draws them in one column: each says its number on both sides, and its sign stands before its words. */
describe('where a quote of a change says its words are', () => {
  const line = (path: string, kind: 'context' | 'add' | 'del', was: number | undefined, now: number | undefined) => (
    <div
      data-diff-line={kind}
      data-diff-now={now}
      data-diff-number={now ?? was}
      data-diff-path={path}
      data-diff-side={now === undefined ? 'left' : 'right'}
      data-diff-was={was}
      key={`${path}${String(was)}/${String(now)}`}
    >
      <span aria-hidden="true">{kind === 'add' ? '+' : ' '}</span>
      <span data-text={`${path}:${String(was ?? '')}/${String(now ?? '')}`}>{`${kind} ${String(now ?? was)}`}</span>
    </div>
  );
  const change = (
    <DiffSelectionScope>
      <div>
        {line('src/a.ts', 'context', 10, 20)}
        {line('src/a.ts', 'del', 11, undefined)}
        {line('src/a.ts', 'del', 12, undefined)}
        {line('src/a.ts', 'add', undefined, 21)}
        {line('src/a.ts', 'add', undefined, 22)}
        {line('src/a.ts', 'context', 13, 23)}
        {line('src/b.ts', 'context', 1, 1)}
        <div
          data-diff-line="context"
          data-diff-now="7"
          data-diff-number="5"
          data-diff-path="src/c.ts"
          data-diff-side="left"
        >
          <span data-text="half">the old half</span>
        </div>
      </div>
    </DiffSelectionScope>
  );
  const quoted = async (mark: (at: (name: string) => Node) => void): Promise<string> => {
    const mounted = await mount(frame(change));
    mark(name => textOf(mounted.container, `[data-text="${name}"]`));
    await settleUntil(() => actions(mounted, 'diff') !== null, 'the diff actions', interact);
    const quote = must(actions(mounted, 'diff')?.querySelector('button'), 'Quote');
    await interact(() => (quote as HTMLButtonElement).click());
    const { value } = must(mounted.container.querySelector<HTMLTextAreaElement>('[data-compose-box]'), 'box');
    await mounted.unmount();
    return value.split('\n')[0] ?? '';
  };
  const marks: readonly (readonly [string, (at: (name: string) => Node) => void, string])[] = [
    [
      'over a removed line and the new ones: the new lines',
      at => select(at('src/a.ts:12/'), at('src/a.ts:/22')),
      '> `src/a.ts:21-22`',
    ],
    [
      'from an unchanged line over the whole change: the new lines',
      at => select(at('src/a.ts:10/20'), at('src/a.ts:/21')),
      '> `src/a.ts:20-21`',
    ],
    [
      'over an unchanged line and removed ones: the old side has them all',
      at => select(at('src/a.ts:10/20'), at('src/a.ts:12/')),
      '> `src/a.ts:10-12 (old side)`',
    ],
    [
      'on into the next file: the lines of the first',
      at => select(at('src/a.ts:/22'), at('src/b.ts:1/1')),
      '> `src/a.ts:22-23`',
    ],
    [
      'three clicks on a line end at the start of the next one: that line alone',
      at => select(at('src/a.ts:/21'), at('src/a.ts:/22'), 0),
      '> `src/a.ts:21`',
    ],
    [
      'three clicks that end IN the sign of the next line, as Chrome ends them: the same',
      at =>
        select(at('src/a.ts:/21'), must(at('src/a.ts:/22').parentElement?.previousSibling?.firstChild, 'its sign'), 1),
      '> `src/a.ts:21`',
    ],
    [
      'three clicks that end behind the sign of the next line: the same',
      at => select(at('src/a.ts:/21'), must(at('src/a.ts:/22').parentElement?.parentElement, 'the next line'), 1),
      '> `src/a.ts:21`',
    ],
    ['an unchanged line on the old half: its new number', at => select(at('half'), at('half')), '> `src/c.ts:7`'],
  ];
  for (const [name, mark, head] of marks) it(name, async () => expect(await quoted(mark)).toBe(head));

  it('a mark that begins behind the last letter of a line does not name that line', async () => {
    expect(
      await quoted(at => {
        const from = at('src/a.ts:/21');
        const range = document.createRange();
        range.setStart(from, (from.textContent ?? '').length);
        range.setEnd(at('src/a.ts:/22'), 4);
        const selection = must(window.getSelection(), 'a selection');
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
      }),
    ).toBe('> `src/a.ts:22`');
  });
});

describe('selecting words of a review comment', () => {
  const thread = (id: string, attributes: Record<string, string>, body: string) => (
    <details data-side="right" data-thread={id} {...attributes}>
      <summary data-text={`${id}-summary`}>Open 1 comment</summary>
      <p data-thread-text="" data-text={`${id}-body`}>
        {body}
      </p>
    </details>
  );
  const scene = (
    <DiffSelectionScope>
      <div data-diff-line="add" data-diff-number="13" data-diff-path="src/a.ts" data-diff-side="right">
        <span data-text="line">const a = 1;</span>
        <div data-compose-extras="">
          {thread(
            'T1',
            { 'data-thread-path': 'src/a.ts', 'data-thread-line': '14', 'data-thread-start': '12' },
            'Rename this one.',
          )}
          {thread('T2', { 'data-thread-path': 'src/a.ts' }, 'No line on this one.')}
        </div>
      </div>
    </DiffSelectionScope>
  );

  it('offers Quote for words inside one comment, and nothing when the mark leaves it', async () => {
    const mounted = await mount(frame(scene));
    select(textOf(mounted.container, '[data-text="T1-body"]'), textOf(mounted.container, '[data-text="T1-body"]'), 6);
    await settleUntil(() => actions(mounted, 'diff') !== null, 'the thread actions', interact);
    // A comment is words about lines, not lines: nothing is offered to comment on them from here.
    expect(buttons(mounted, 'diff')).toEqual(['Quote']);
    select(
      textOf(mounted.container, '[data-text="T1-summary"]'),
      textOf(mounted.container, '[data-text="T1-body"]'),
      6,
    );
    await settleUntil(() => actions(mounted, 'diff') === null, 'no actions', interact);
    select(textOf(mounted.container, '[data-text="T1-body"]'), textOf(mounted.container, '[data-text="T2-body"]'), 4);
    await settleUntil(() => actions(mounted, 'diff') === null, 'no actions across two comments', interact);
    await mounted.unmount();
  });

  it("Quote names the thread's file and lines and says the words are a comment on them", async () => {
    const mounted = await mount(frame(scene));
    select(textOf(mounted.container, '[data-text="T1-body"]'), textOf(mounted.container, '[data-text="T1-body"]'), 6);
    await settleUntil(() => actions(mounted, 'diff') !== null, 'the thread actions', interact);
    await interact(() =>
      (must(actions(mounted, 'diff')?.querySelector('button'), 'Quote') as HTMLButtonElement).click(),
    );
    const value = must(mounted.container.querySelector<HTMLTextAreaElement>('[data-compose-box]'), 'box').value;
    expect(value).toBe('> `src/a.ts:12-14` (a review comment on these lines)\n>\n> Rename\n\n');
    await mounted.unmount();
  });

  it('a comment whose thread has no line is quoted without a place', async () => {
    const mounted = await mount(frame(scene));
    select(textOf(mounted.container, '[data-text="T2-body"]'), textOf(mounted.container, '[data-text="T2-body"]'), 7);
    await settleUntil(() => actions(mounted, 'diff') !== null, 'the thread actions', interact);
    await interact(() =>
      (must(actions(mounted, 'diff')?.querySelector('button'), 'Quote') as HTMLButtonElement).click(),
    );
    expect(must(mounted.container.querySelector<HTMLTextAreaElement>('[data-compose-box]'), 'box').value).toBe(
      '> No line\n\n',
    );
    await mounted.unmount();
  });
});
