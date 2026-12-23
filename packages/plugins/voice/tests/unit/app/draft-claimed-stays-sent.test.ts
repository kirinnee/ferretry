import { describe, expect, test } from 'bun:test';
import type { StreamSnapshot } from '../../../contract/index.ts';
import { draftOnSnapshot, draftOnWords, NO_DRAFTS } from '../../../app/lib/voice-mode/draft.ts';

/** A turn the person claimed ("That was me") and the machine sent stays sent, though the machine's `last` still says it was refused. */

const base = { v: 2, n: '0'.repeat(16), scanned: 0 } as const;
const snap = (patch: object) => ({ ...base, state: 'listening', turn: 1, ...patch }) as unknown as StreamSnapshot;

describe.each(['other_speaker', 'speaker_unsure'] as const)('a refused turn (%s) that was claimed and sent', code => {
  const last = { turn: 1, outcome: 'dropped', code } as const;
  const sentClaim = { lock: 'locked', claims: [{ turn: 1, outcome: 'sent', sendId: 's1:1' }] } as const;

  test('is not turned back into "not sent" by the snapshot after the claim result goes', () => {
    let state = draftOnSnapshot(NO_DRAFTS, snap({ state: 'hearing' }));
    state = draftOnWords(state, { turn: 1, text: 'buy it now today', final: true });
    state = draftOnSnapshot(state, snap({ last }));
    expect(state.drafts[0]?.notSent).toBe(code);
    state = draftOnSnapshot(state, snap({ last, speaker: sentClaim }));
    expect(state.drafts[0]).toMatchObject({ sendId: 's1:1' });
    const later = draftOnSnapshot(state, snap({ last, speaker: { lock: 'locked' } }));
    expect(later.drafts[0]?.notSent).toBeUndefined();
    expect(later.drafts[0]?.sendId).toBe('s1:1');
  });
});
