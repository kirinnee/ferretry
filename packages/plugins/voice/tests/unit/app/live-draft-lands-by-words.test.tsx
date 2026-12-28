import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { LiveDraftBubbles, type LiveDraftProps, NOT_IN_CHAT_LABEL } from '../../../app/components/live-draft.tsx';
import type { LiveDraft } from '../../../app/lib/voice-mode/draft.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';

/**
 * Owner 2026-12-22 (own harness, fresh machine): every spoken sentence stood TWICE, as the chat's message with its ticks and as
 * a grey line above the box, and the grey one stayed. The line left only when its send id matched a chat row's send or the
 * ledger; any other way a message lands (another id, a row the chat could not tie to the send, a missed `sent` word) kept it for
 * good. A message with the same words that landed after the line began is the line's message, whatever carried it.
 */
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const T0 = 1_000_000;
const draft = (turn: number, text: string, extra: Partial<LiveDraft> = {}): LiveDraft => ({
  turn,
  text,
  final: true,
  seenAt: T0,
  ...extra,
});
const spoken = (id: string, words: string, at: number, extra: object = {}) => ({
  id,
  kind: 'user' as const,
  text: `(voice) ${words}`,
  at,
  ...extra,
});
const lines = (): string[] =>
  [...(mounted?.container.querySelectorAll('[data-live-draft]') ?? [])].map(node => node.textContent ?? '');
const tree = (props: LiveDraftProps): ReactElement => <LiveDraftBubbles now={() => T0 + 1_000} {...props} />;

describe('a grey line goes the moment its message is in the chat', () => {
  test('a message with the same words, tied to no send, takes the line away (a harness the chat cannot tie)', async () => {
    const drafts = [draft(1, 'Okay.', { sendId: 'stream-1-1' })];
    mounted = await mount(tree({ drafts, rows: [], sends: [] }));
    expect(lines()).toEqual(['Okay.']);
    await mounted.render(tree({ drafts, rows: [spoken('r1', 'Okay.', T0 + 2_000)], sends: [] }));
    expect(lines()).toEqual([]);
  });

  test('a line whose `sent` word never came is taken away by its message too', async () => {
    const drafts = [draft(2, 'What do you mean?')];
    mounted = await mount(tree({ drafts, rows: [], sends: [] }));
    await mounted.render(tree({ drafts, rows: [spoken('r1', 'What do you mean?', T0 + 500)], sends: [] }));
    expect(lines()).toEqual([]);
  });

  test('a message from BEFORE the line began is not its message', async () => {
    const drafts = [draft(3, 'Okay.', { sendId: 'stream-1-3' })];
    mounted = await mount(tree({ drafts, rows: [spoken('old', 'Okay.', T0 - 10 * 60_000)], sends: [] }));
    expect(lines()).toEqual(['Okay.']);
  });

  test('the same sentence said twice: one message takes one line, the second message the other', async () => {
    const drafts = [draft(1, 'Okay.', { sendId: 's-1' }), draft(2, 'Okay.', { sendId: 's-2', seenAt: T0 + 5_000 })];
    mounted = await mount(tree({ drafts, rows: [spoken('r1', 'Okay.', T0 + 1_000)], sends: [] }));
    expect(lines()).toEqual(['Okay.']);
    await mounted.render(
      tree({ drafts, rows: [spoken('r1', 'Okay.', T0 + 1_000), spoken('r2', 'Okay.', T0 + 6_000)], sends: [] }),
    );
    expect(lines()).toEqual([]);
  });

  test('two sentences fast: each message takes its own line, in either order of arrival', async () => {
    const drafts = [draft(1, 'First one.'), draft(2, 'Second one.', { seenAt: T0 + 1_000 })];
    mounted = await mount(tree({ drafts, rows: [spoken('r2', 'Second one.', T0 + 3_000)], sends: [] }));
    expect(lines()).toEqual(['First one.']);
  });

  test('a send the chat already tied by id still takes its line, with different words in the row', async () => {
    const drafts = [draft(1, 'check the logs', { sendId: 's-1' })];
    mounted = await mount(
      tree({
        drafts,
        rows: [{ id: 'send:s-1', kind: 'user', text: 'something else', send: { sendId: 's-1' } }],
        sends: [],
      }),
    );
    expect(lines()).toEqual([]);
  });

  test('a message the chat tied to another send still takes a line whose sent word never came', async () => {
    const drafts = [draft(1, 'Okay.')];
    mounted = await mount(
      tree({ drafts, rows: [spoken('r1', 'Okay.', T0 + 1_000, { send: { sendId: 'stream-1-1' } })], sends: [] }),
    );
    expect(lines()).toEqual([]);
    // ...but a message tied to some OTHER turn's send is not this line's.
    await mounted.render(
      tree({ drafts, rows: [spoken('r1', 'Okay.', T0 + 1_000, { send: { sendId: 'stream-1-7' } })], sends: [] }),
    );
    expect(lines()).toEqual(['Okay.']);
  });

  test('a machine not updated yet names the send with a colon: its row takes the line the same way', async () => {
    const drafts = [draft(1, 'Okay.')];
    const row = (sendId: string) => [spoken('r1', 'Okay.', T0 + 1_000, { send: { sendId } })];
    mounted = await mount(tree({ drafts, rows: row('stream-1:1'), sends: [] }));
    expect(lines()).toEqual([]);
    await mounted.render(tree({ drafts, rows: row('stream-1:7'), sends: [] }));
    expect(lines()).toEqual(['Okay.']);
  });

  test('a line already tied to its own message takes no second one: the second sentence keeps its line', async () => {
    const drafts = [draft(1, 'Okay.', { sendId: 's-1' }), draft(2, 'Okay.', { sendId: 's-2', seenAt: T0 + 5_000 })];
    mounted = await mount(
      tree({
        drafts,
        rows: [spoken('r1', 'Okay.', T0 + 1_000, { send: { sendId: 's-1' } }), spoken('r2', 'Okay.', T0 + 6_000)],
        sends: [],
      }),
    );
    expect(lines()).toEqual([]);
    await mounted.render(
      tree({ drafts, rows: [spoken('r1', 'Okay.', T0 + 1_000, { send: { sendId: 's-1' } })], sends: [] }),
    );
    expect(lines()).toEqual(['Okay.']);
  });

  test('words still being heard, or held for more, are never taken away by a message with those words', async () => {
    const hearing = [draft(1, 'Okay.', { final: false })];
    mounted = await mount(tree({ drafts: hearing, rows: [spoken('r1', 'Okay.', T0 + 1_000)], sends: [] }));
    expect(lines()).toEqual(['Okay.']);
    await mounted.render(
      tree({ drafts: [draft(1, 'Okay.', { held: true })], rows: [spoken('r1', 'Okay.', T0 + 1_000)], sends: [] }),
    );
    expect(lines()).toEqual(['Okay.Not sent yet']);
  });

  test('after a reconnect (turns count from 0 again) an older stream’s row with the same words is not the line of a send that knows its own id', async () => {
    const drafts = [draft(1, 'Okay.', { sendId: 's2-1' })];
    mounted = await mount(
      tree({ drafts, rows: [spoken('old', 'Okay.', T0 + 1_000, { send: { sendId: 's1-1' } })], sends: [] }),
    );
    expect(lines()).toEqual(['Okay.']);
  });

  test('a message of a peer ferret with the same words is not the person’s', async () => {
    const drafts = [draft(1, 'Okay.', { sendId: 's-1' })];
    mounted = await mount(tree({ drafts, rows: [spoken('p', 'Okay.', T0 + 1_000, { peer: true })], sends: [] }));
    expect(lines()).toEqual(['Okay.']);
  });
});

describe('words are never lost', () => {
  test('a line whose message never comes stays and says so once it has waited', async () => {
    const drafts = [draft(1, 'Please check.', { sendId: 's-1' })];
    mounted = await mount(tree({ drafts, rows: [], sends: [], now: () => T0 + 5_000 }));
    expect(lines()).toEqual(['Please check.']);
    await mounted.render(tree({ drafts, rows: [], sends: [], now: () => T0 + 90_000 }));
    expect(lines()).toEqual([`Please check.${NOT_IN_CHAT_LABEL}`]);
  });

  test('words still being heard never get the note', async () => {
    const drafts = [draft(1, 'and the', { final: false })];
    mounted = await mount(tree({ drafts, rows: [], sends: [], now: () => T0 + 600_000 }));
    expect(lines()).toEqual(['and the']);
  });
});
