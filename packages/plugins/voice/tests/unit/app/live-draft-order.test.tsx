import { afterEach, describe, expect, test } from 'bun:test';
import { type ReactElement } from 'react';
import { LiveDraftBubbles, type LiveDraftProps } from '../../../app/components/live-draft.tsx';
import type { LiveDraft } from '../../../app/lib/voice-mode/draft.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';

/**
 * V5 (owner, 2026-12-17): "our message (after we say) should be before they reply us". The grey bubble sits BELOW the whole
 * chat, so once the turn is sent it must give way to the chat's own row (drawn in place, before the reply) the moment the
 * ledger has the send OR a reply has begun under it — never stay under a reply.
 */
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const SENT: LiveDraft = { turn: 3, text: 'check the logs', final: true, sendId: 'stream-1:3' };
const HEARING: LiveDraft = { turn: 4, text: 'and the', final: false };
const row = (id: string, kind: 'user' | 'assistant' | 'tool') => ({ id, kind });
const bubbles = (): string[] =>
  [...(mounted?.container.querySelectorAll('[data-live-draft]') ?? [])].map(node => node.textContent ?? '');

const tree = (props: LiveDraftProps): ReactElement => <LiveDraftBubbles {...props} />;

describe('the grey draft bubble and the ferret’s reply', () => {
  test('a sent turn stays while nothing has answered it', async () => {
    mounted = await mount(tree({ drafts: [SENT], rows: [row('old', 'user')], sends: [] }));
    expect(bubbles()).toEqual(['check the logs']);
  });

  test('a sent turn the ledger holds is gone: the chat draws it in place, before the reply', async () => {
    mounted = await mount(tree({ drafts: [SENT], rows: [row('old', 'user')], sends: [] }));
    await mounted.render(tree({ drafts: [SENT], rows: [row('old', 'user')], sends: [{ sendId: 'stream-1:3' }] }));
    expect(bubbles()).toEqual([]);
  });

  test('a reply that begins before the ledger has the send takes the grey bubble away (never reply, then our chat)', async () => {
    const before = [row('old', 'user')];
    mounted = await mount(tree({ drafts: [SENT], rows: before, sends: [] }));
    expect(bubbles()).toEqual(['check the logs']);
    await mounted.render(tree({ drafts: [SENT], rows: [...before, row('draft:d1', 'assistant')], sends: [] }));
    expect(bubbles()).toEqual([]);
    // The tool call that follows does not bring it back.
    await mounted.render(
      tree({ drafts: [SENT], rows: [...before, row('draft:d1', 'assistant'), row('t', 'tool')], sends: [] }),
    );
    expect(bubbles()).toEqual([]);
  });

  test('words still being heard are never taken away by a reply (they are not sent yet)', async () => {
    const before = [row('old', 'user')];
    mounted = await mount(tree({ drafts: [HEARING], rows: before, sends: [] }));
    await mounted.render(tree({ drafts: [HEARING], rows: [...before, row('a', 'assistant')], sends: [] }));
    expect(bubbles()).toEqual(['and the']);
  });

  test('a reply already on screen when the turn is sent does not count as an answer to it', async () => {
    const rows = [row('old', 'user'), row('a', 'assistant')];
    mounted = await mount(tree({ drafts: [SENT], rows, sends: [] }));
    expect(bubbles()).toEqual(['check the logs']);
  });
});
