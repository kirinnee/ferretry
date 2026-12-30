import { describe, expect, test } from 'bun:test';
import { guestFileInstruction } from '@ferretry/core-ferrets/contract';
import { parseHandoffPointer } from '../../../contract/cleanup/plumbing.ts';
import { notThePersonsWords } from '../../../contract/not-the-person.ts';

describe('the sentence typed for a guest’s message', () => {
  test('is Ferretry’s, on both roads, and never read as something the person said', () => {
    const turn = guestFileInstruction('/s/turns/turn-004.md');
    const queued = guestFileInstruction('/s/channel/queued-a1.md');
    expect(parseHandoffPointer(turn)).toEqual({ kind: 'turn', path: '/s/turns/turn-004.md' });
    expect(parseHandoffPointer(queued)).toEqual({ kind: 'queued', path: '/s/channel/queued-a1.md' });
    for (const said of [turn, queued]) expect(notThePersonsWords(said)).toBe(true);
    expect(notThePersonsWords(`why does it say: ${turn}`)).toBe(false);
  });
});
