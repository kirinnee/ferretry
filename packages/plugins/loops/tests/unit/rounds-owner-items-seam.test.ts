/**
 * THE SEAM BETWEEN THE OUTBOX AND THE OWNER'S ITEM: a breaker trip moves the Board, notes the task and tells the lead, and that is all
 * the runner does. It reaches no Asks port (the owner-items reconcile raises the item while the Board's hold stands), and the choices
 * the item may offer are exactly three.
 */
import { describe, expect, test } from 'bun:test';
import { heldAskKey, OWNER_CHOICES } from '../../contract/index.ts';
import { CHOICE_WORDS, OFFERED_CHOICES, tripAsk } from '../../daemon/lib/rounds/breaker.ts';
import { facts } from '../support/rounds-facts.ts';
import { rig } from '../support/rounds-rig.ts';

describe('a runner trip reaches no Asks port', () => {
  test('the deadline trip leaves one Board move, one note and one word to the lead, and nothing else is asked', async () => {
    const r = await rig(undefined, fakes => {
      fakes.task = facts({ deadlineMs: 1_000_000 + 60_000 });
    });
    await r.ticks(2);
    r.fakes.advance(2 * 60_000);
    await r.ticks(2);
    expect((await r.run())?.state).toBe('tripped');

    // the rig has no Inbox at all: there is nothing a trip could have been raised on
    expect('inbox' in r.fakes).toBe(false);
    expect('asked' in r.fakes).toBe(false);
    expect(r.fakes.staged).toHaveLength(1);
    expect(r.fakes.staged[0]).toMatchObject({ task: 'F12', stage: 'failed' });
    expect(r.fakes.staged[0]?.ask).toMatch(/^loops\.trip:F12:g1:\d+$/u);
    expect(r.fakes.notes).toHaveLength(1);
    expect(r.fakes.sent.filter(each => each.sendId.endsWith(':trip'))).toHaveLength(1);
    // a deadline trip raises no item: the lead is told so, and is never told to wait for an answer
    const told = r.fakes.sent.at(-1)?.message ?? '';
    expect(told).toContain('F12 is now failed: the task failed on its deadline');
    expect(told).toContain('Nobody was asked and no item was raised');
    expect(told).toContain('you decide (tell the owner, or write a new spec)');
    expect(told).not.toContain('one item on his agenda');
    expect(told).not.toContain('do not start the rounds again until he answers');

    await r.ticks(3);
    expect(r.fakes.staged).toHaveLength(1);
    expect(r.fakes.notes).toHaveLength(1);
  });

  test('a trip the Board refused tells the lead to move the task, says nobody was asked, and promises no item', async () => {
    const r = await rig(undefined, fakes => {
      fakes.task = facts({ deadlineMs: 1_000_000 + 60_000 });
      fakes.stageResult = { moved: false, reason: 'the Board refused: the card is locked' };
    });
    await r.ticks(2);
    r.fakes.advance(2 * 60_000);
    await r.ticks(2);
    expect((await r.run())?.state).toBe('tripped');
    const told = r.fakes.sent.find(each => each.sendId.endsWith(':trip'))?.message ?? '';
    expect(told).toContain('F12 was NOT moved to failed (the Board refused: the card is locked): move it yourself');
    expect(told).toContain('Nobody was asked');
    expect(told).not.toContain('one item on his agenda');
    expect(told).not.toContain('three choices');
  });

  test('the Board’s key of the trip and the owner’s item key are two different keys', async () => {
    const ask = tripAsk({
      task: 'F12',
      generation: 1,
      round: 3,
      outcome: { stage: 'stalled', reasons: ['round-cap'], text: 'The round limit is used up.' },
      choices: OWNER_CHOICES,
      board: { moved: true },
    });
    expect(ask.key).toBe(heldAskKey('F12', 1, 3));
    expect(ask.key).toBe('loops.held:F12:g1:3');
    expect(ask.key).not.toBe('loops.trip:F12:g1:3');
  });
});

describe('the owner is offered exactly three choices', () => {
  test('breaker.ts exports More rounds, New spec and Drop it, in that order, and Split stays stored only', () => {
    expect([...OFFERED_CHOICES]).toEqual(['more-rounds', 'change-spec', 'drop']);
    expect(OWNER_CHOICES).toContain('split');
    expect(OFFERED_CHOICES.map(choice => CHOICE_WORDS[choice].label)).toEqual(['More rounds', 'New spec', 'Drop it']);
  });

  test('tripAsk(...).options has no split, whatever choices the stored trip carries', () => {
    const ask = tripAsk({
      task: 'F12',
      generation: 1,
      round: 2,
      outcome: { stage: 'stalled', reasons: ['round-cap'], text: 'The round limit is used up.' },
      choices: OWNER_CHOICES,
      board: { moved: true },
    });
    expect(ask.options.map(option => option.choice)).toEqual(['more-rounds', 'change-spec', 'drop']);
    expect(ask.options.map(option => option.choice)).not.toContain('split');
  });
});
