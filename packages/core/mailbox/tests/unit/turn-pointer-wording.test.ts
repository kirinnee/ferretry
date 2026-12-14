import { describe, it } from 'bun:test';
import should from 'should';
import { parseHandoffPointer, queuedMessageInstruction, turnFileInstruction } from '../../contract/index.ts';

/**
 * The line typed into an agent's composer to hand it a long message is the agent's whole first turn, so
 * its wording decides whether the agent narrates "I'll read the turn file first" to a person who never
 * typed a path. The pointer therefore says the file IS the person's message and to say nothing of it.
 */
describe('the turn pointer wording', () => {
  const file = '/home/x/.ferretry/state/sessions/ms-1/turns/turn-001.md';

  it('tells the agent to act on the file and never mention it', () => {
    const pointer = turnFileInstruction(file);
    should(pointer).containEql('It is the message the person sent');
    should(pointer).containEql('act on it directly');
    should(pointer).containEql('never mention the file or that you read it');
  });

  it('is still read back whole as a turn pointer', () => {
    should(parseHandoffPointer(turnFileInstruction(file))).eql({ kind: 'turn', name: 'turn-001', turn: 1, path: file });
  });

  it('leaves a queued-message pointer parseable', () => {
    const queued = '/home/x/.ferretry/state/sessions/ms-1/channel/queued-send-1.md';
    should(parseHandoffPointer(queuedMessageInstruction(queued))?.kind).equal('queued');
  });
});
