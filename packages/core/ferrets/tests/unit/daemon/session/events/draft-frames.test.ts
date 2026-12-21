import { describe, it } from 'bun:test';
import should from 'should';
import {
  SESSION_DRAFT_MAX_CHARS,
  SESSION_DRAFT_PIECE_MAX_CHARS,
  applyDraftPiece,
} from '../../../../../daemon/lib/protocol/session-live.ts';
import {
  commonPrefixLength,
  planDraftFrames,
  type DraftMemory,
} from '../../../../../daemon/lib/session/events/draft-frames.ts';

const AT = '2026-12-17T00:00:00.000Z';
const plan = (memory: DraftMemory | undefined, reading: { id: string; text: string; tooLong?: boolean } | undefined) =>
  planDraftFrames(memory, reading, 's1', AT);

describe('commonPrefixLength', () => {
  it('should count the leading characters two texts share', () => {
    should(commonPrefixLength('hello world', 'hello there')).equal(6);
    should(commonPrefixLength('abc', 'abcdef')).equal(3);
    should(commonPrefixLength('abcdef', 'abc')).equal(3);
    should(commonPrefixLength('', 'abc')).equal(0);
  });
});

describe('planDraftFrames', () => {
  it('carries the sampling boundary on every from-zero frame including a rejoined socket', () => {
    const reading = { id: 'a', text: 'Invented reply', after: { epoch: 3, seq: 7 } };
    should(planDraftFrames(undefined, reading, 's1', AT).frames[0]).containEql({ after: reading.after });
    should(planDraftFrames(undefined, reading, 's1', AT).frames[0]).containEql({ after: reading.after });
  });
  it('should send a text of exactly the piece cap as one frame, and never cut a surrogate pair in two', () => {
    // Arrange — an emoji straddles the cut.
    const text = 'a'.repeat(SESSION_DRAFT_PIECE_MAX_CHARS - 1) + '😀' + 'tail';

    // Act
    const exact = plan(undefined, { id: 'a', text: 'b'.repeat(SESSION_DRAFT_PIECE_MAX_CHARS) });
    const split = plan(undefined, { id: 'a', text });

    // Assert
    should(exact.frames).have.length(1);
    should(split.frames).have.length(2);
    should(split.frames[0]?.text).equal('a'.repeat(SESSION_DRAFT_PIECE_MAX_CHARS - 1));
    should(split.frames[1]).containEql({ from: SESSION_DRAFT_PIECE_MAX_CHARS - 1, text: '😀tail' });
    should(split.frames.map(frame => frame.text).join('')).equal(text);
  });

  it('should split a long first draft and a long append into frames a sealed record can hold', () => {
    // Arrange
    const first = 'x'.repeat(SESSION_DRAFT_PIECE_MAX_CHARS + 100);

    // Act
    const started = plan(undefined, { id: 'a', text: first });
    const grown = plan(started.memory, { id: 'a', text: first + 'y'.repeat(SESSION_DRAFT_PIECE_MAX_CHARS * 2) });

    // Assert
    should(started.frames.map(frame => frame.text?.length)).deepEqual([SESSION_DRAFT_PIECE_MAX_CHARS, 100]);
    should(grown.frames.map(frame => [frame.from, frame.text?.length])).deepEqual([
      [first.length, SESSION_DRAFT_PIECE_MAX_CHARS],
      [first.length + SESSION_DRAFT_PIECE_MAX_CHARS, SESSION_DRAFT_PIECE_MAX_CHARS],
    ]);
  });

  it('should treat a source that says the draft is too long as past the cap', () => {
    // Act
    const planned = plan({ id: 'a', text: 'short', over: false }, { id: 'a', text: '', tooLong: true });

    // Assert
    should(planned.frames).deepEqual([{ sessionId: 's1', id: 'a', at: AT, end: true }]);
    should(planned.memory).deepEqual({ id: 'a', text: '', over: true });
  });

  it('should send the whole first draft from 0', () => {
    // Act
    const planned = plan(undefined, { id: 'a', text: 'Hello' });

    // Assert
    should(planned.frames).deepEqual([{ sessionId: 's1', id: 'a', at: AT, from: 0, text: 'Hello' }]);
    should(planned.memory).deepEqual({ id: 'a', text: 'Hello', over: false });
  });

  it('should send only the new tail when the same draft grows', () => {
    // Act
    const planned = plan({ id: 'a', text: 'Hello', over: false }, { id: 'a', text: 'Hello, world' });

    // Assert
    should(planned.frames).deepEqual([{ sessionId: 's1', id: 'a', at: AT, from: 5, text: ', world' }]);
    should(planned.memory?.text).equal('Hello, world');
  });

  it('should send from the shared prefix when the draft is rewritten', () => {
    // Act
    const planned = plan({ id: 'a', text: 'Hello big world', over: false }, { id: 'a', text: 'Hello small world' });

    // Assert — a reader applying it lands on the new text.
    const [frame] = planned.frames;
    should(frame).containEql({ from: 6, text: 'small world' });
    should(applyDraftPiece('Hello big world', frame as { from: number; text: string })).equal('Hello small world');
  });

  it('should send an empty tail from the prefix when the draft shrinks', () => {
    // Act
    const planned = plan({ id: 'a', text: 'Hello world', over: false }, { id: 'a', text: 'Hello' });

    // Assert
    should(planned.frames).deepEqual([{ sessionId: 's1', id: 'a', at: AT, from: 5, text: '' }]);
  });

  it('should send nothing while the text has not changed', () => {
    // Act
    const planned = plan({ id: 'a', text: 'same', over: false }, { id: 'a', text: 'same' });

    // Assert
    should(planned.frames).be.empty();
    should(planned.memory).deepEqual({ id: 'a', text: 'same', over: false });
  });

  it('should end the old draft and start the new one from 0 when the id changes', () => {
    // Act
    const planned = plan({ id: 'a', text: 'first', over: false }, { id: 'b', text: 'second' });

    // Assert
    should(planned.frames).deepEqual([
      { sessionId: 's1', id: 'a', at: AT, end: true },
      { sessionId: 's1', id: 'b', at: AT, from: 0, text: 'second' },
    ]);
    should(planned.memory).deepEqual({ id: 'b', text: 'second', over: false });
  });

  it('should end a draft once when the source has none any more', () => {
    // Act
    const first = plan({ id: 'a', text: 'gone', over: false }, undefined);
    const again = plan(first.memory, undefined);

    // Assert
    should(first.frames).deepEqual([{ sessionId: 's1', id: 'a', at: AT, end: true }]);
    should(first.memory).be.undefined();
    should(again.frames).be.empty();
  });

  it('should read an empty draft as none', () => {
    // Act
    const planned = plan({ id: 'a', text: 'x', over: false }, { id: 'a', text: '' });

    // Assert
    should(planned.frames).deepEqual([{ sessionId: 's1', id: 'a', at: AT, end: true }]);
    should(planned.memory).be.undefined();
  });

  it('should say nothing when there was no draft and still is none', () => {
    should(plan(undefined, undefined).frames).be.empty();
  });

  it('should end a draft that outgrows the cap, once, and ignore it until the id changes', () => {
    // Arrange
    const big = 'x'.repeat(SESSION_DRAFT_MAX_CHARS + 1);

    // Act
    const over = plan({ id: 'a', text: 'short', over: false }, { id: 'a', text: big });
    const quiet = plan(over.memory, { id: 'a', text: big });
    const shrunk = plan(over.memory, { id: 'a', text: 'short again' });
    const next = plan(over.memory, { id: 'b', text: 'fresh' });

    // Assert
    should(over.frames).deepEqual([{ sessionId: 's1', id: 'a', at: AT, end: true }]);
    should(over.memory).deepEqual({ id: 'a', text: '', over: true });
    should(quiet.frames).be.empty();
    should(shrunk.frames).be.empty();
    should(next.frames).deepEqual([{ sessionId: 's1', id: 'b', at: AT, from: 0, text: 'fresh' }]);
  });

  it('should end the old draft, and send nothing for a new id that is already past the cap', () => {
    // Arrange
    const big = 'x'.repeat(SESSION_DRAFT_MAX_CHARS + 1);

    // Act
    const planned = plan({ id: 'a', text: 'short', over: false }, { id: 'b', text: big });
    const afterOver = plan({ id: 'a', text: '', over: true }, { id: 'b', text: big });

    // Assert
    should(planned.frames).deepEqual([{ sessionId: 's1', id: 'a', at: AT, end: true }]);
    should(planned.memory).deepEqual({ id: 'b', text: '', over: true });
    should(afterOver.frames).be.empty();
  });

  it('should send a draft of exactly the cap', () => {
    // Act
    const planned = plan(undefined, { id: 'a', text: 'x'.repeat(SESSION_DRAFT_MAX_CHARS) });

    // Assert — a draft AT the cap is carried (in pieces), never ended.
    should(planned.frames.every(frame => frame.end === undefined)).be.true();
    should(planned.frames.map(frame => frame.text).join('')).have.length(SESSION_DRAFT_MAX_CHARS);
  });

  it('should send nothing more for an ended id that ends because the source went away after the cap', () => {
    // Act
    const planned = plan({ id: 'a', text: '', over: true }, undefined);

    // Assert — its end was already sent.
    should(planned.frames).be.empty();
    should(planned.memory).be.undefined();
  });
});

describe('planDraftFrames turn', () => {
  it("should carry the reading's turn on every piece, and leave it off when the reading has none", () => {
    // Arrange / Act
    const withTurn = planDraftFrames(undefined, { id: 't:0', turn: 't', text: 'hi' }, 's1', AT);
    const without = plan(undefined, { id: 'a', text: 'hi' });

    // Assert
    should(withTurn.frames[0]).containEql({ id: 't:0', turn: 't' });
    should(without.frames[0]).not.have.property('turn');
  });
});
