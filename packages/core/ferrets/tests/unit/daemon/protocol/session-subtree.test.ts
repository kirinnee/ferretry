import { describe, it } from 'bun:test';
import should from 'should';
import type { SessionView } from '../../../../daemon/lib/protocol/session.ts';
import {
  displayModel,
  ingestEvidence,
  liveRead,
  lastLineLength,
  loginTimeline,
  withLaunch,
  parentOf,
  SUBTREE_LAST_LINE_MAX,
  SubtreeRowSchema,
  sessionsById,
  subtreeDepths,
} from '../../../../daemon/lib/protocol/session-subtree.ts';

const node = (id: string, parent?: string): SessionView =>
  ({ config: { id, ...(parent === undefined ? {} : { parent }) }, state: {} }) as unknown as SessionView;

describe('subtreeDepths', () => {
  it('should walk breadth-first from the root, the root at depth 0', () => {
    const byId = sessionsById([node('r'), node('a', 'r'), node('b', 'r'), node('c', 'a'), node('x'), node('y', 'x')]);

    should([...subtreeDepths(byId, 'r')]).deepEqual([
      ['r', 0],
      ['a', 1],
      ['b', 1],
      ['c', 2],
    ]);
  });

  it('should terminate on a parent cycle', () => {
    const byId = sessionsById([node('a', 'b'), node('b', 'a')]);

    should([...subtreeDepths(byId, 'a')]).deepEqual([
      ['a', 0],
      ['b', 1],
    ]);
  });

  it('should treat a blank parent as none', () => {
    should(parentOf(node('a', '  '))).be.undefined();
    should(parentOf(node('a', ' r '))).equal('r');
  });
});

describe('displayModel', () => {
  it('should prefer the observed model, then the configured one, then the hint', () => {
    should(displayModel({ model: 'm', modelHint: 'h' }, { observedModel: 'o' })).equal('o');
    should(displayModel({ model: 'm', modelHint: 'h' }, {})).equal('m');
    should(displayModel({ modelHint: 'h' }, {})).equal('h');
    should(displayModel({ modelHint: ' ' }, {})).equal('default');
  });
});

describe('SubtreeRowSchema last line', () => {
  const row = (text: string) => ({
    id: 's',
    callsign: 'c',
    depth: 1,
    model: 'm',
    state: 'running',
    status: 'thinking',
    last: { at: '2026-11-03T12:00:00.000Z', source: 'note', text },
  });

  it('should count characters, not UTF-16 units, so a full line with an emoji in it is valid', () => {
    // Arrange: 99 letters + one emoji = 100 characters, 101 UTF-16 units
    const text = `${'a'.repeat(SUBTREE_LAST_LINE_MAX - 1)}🚀`;

    // Act / Assert
    should(text.length).equal(SUBTREE_LAST_LINE_MAX + 1);
    should(lastLineLength(text)).equal(SUBTREE_LAST_LINE_MAX);
    should(SubtreeRowSchema.safeParse(row(text)).success).be.true();
  });

  it('should refuse one character over the limit and an empty line', () => {
    should(SubtreeRowSchema.safeParse(row('a'.repeat(SUBTREE_LAST_LINE_MAX + 1))).success).be.false();
    should(SubtreeRowSchema.safeParse(row('')).success).be.false();
  });
});

describe('ingestEvidence', () => {
  it('should carry the SELECTED model and the send counter, as v4 passed them to analytics', () => {
    should(
      ingestEvidence(
        { model: 'claude-opus-5-5' },
        {
          turn: 6,
          startedAt: '2026-11-01T00:00:00.000Z',
          contextWindow: 200000,
          contextPercent: 41,
          contextTokens: 82000,
        },
      ),
    ).deepEqual({
      selectedModel: 'claude-opus-5-5',
      turns: 6,
      startedAt: '2026-11-01T00:00:00.000Z',
      contextWindow: 200000,
      contextEndPercent: 41,
      contextTokens: 82000,
    });
  });

  it('should say null for what the documents do not state, never a stand-in', () => {
    should(ingestEvidence({}, { turn: 0 })).deepEqual({
      selectedModel: null,
      turns: 0,
      startedAt: null,
      contextWindow: null,
      contextEndPercent: null,
      contextTokens: null,
    });
  });
});

describe('liveRead', () => {
  it('should serve the turns and the context the state document stands on now, and nothing else', () => {
    should(
      liveRead(
        ingestEvidence(
          { model: 'claude-opus-5-5' },
          {
            turn: 6,
            startedAt: '2026-11-01T00:00:00.000Z',
            contextWindow: 200000,
            contextPercent: 41,
            contextTokens: 82000,
          },
        ),
      ),
    ).deepEqual({ turns: 6, contextPercent: 41, contextWindow: 200000, contextTokens: 82000 });
  });

  it('should say null for a context the document does not state, and for a ferret whose documents did not parse', () => {
    should(liveRead(ingestEvidence({}, { turn: 0 }))).deepEqual({
      turns: 0,
      contextPercent: null,
      contextWindow: null,
      contextTokens: null,
    });
    should(liveRead(undefined)).deepEqual({
      turns: null,
      contextPercent: null,
      contextWindow: null,
      contextTokens: null,
    });
  });
});

describe('loginTimeline', () => {
  const at = (minute: number) => `2026-12-20T10:${String(minute).padStart(2, '0')}:00.000Z`;
  const launch = (minute: number, fresh: boolean, login?: string) => ({
    at: at(minute),
    fresh,
    ...(login === undefined ? {} : { login }),
  });

  it('should be one conversation on the current login for a session that never moved and recorded no launch', () => {
    should(loginTimeline({}, 'login-a')).deepEqual({ first: 'login-a', changes: [], transcripts: 1 });
    should(loginTimeline({}, undefined)).deepEqual({ first: undefined, changes: [], transcripts: 1 });
  });

  it('should not name the login of a session that moved before launches were recorded: it cannot be established', () => {
    should(loginTimeline({ moves: [{ from: 'rt-a', to: 'rt-b', at: at(1) }] }, 'login-b')).deepEqual({
      first: undefined,
      changes: [],
      transcripts: 1,
    });
  });

  it('should start on the login of the launch that opened the conversation and change at each launch on another login', () => {
    should(
      loginTimeline(
        { launches: [launch(0, true, 'login-a'), launch(5, false, 'login-b'), launch(9, false, 'login-c')] },
        'login-c',
      ),
    ).deepEqual({
      first: 'login-a',
      changes: [
        { at: at(5), login: 'login-b' },
        { at: at(9), login: 'login-c' },
      ],
      transcripts: 1,
    });
  });

  it('should not change on a launch on the same login: two runtimes on one login, a restart, an ordinary resume', () => {
    should(
      loginTimeline(
        { launches: [launch(0, true, 'login-a'), launch(3, false, 'login-a'), launch(6, false, 'login-a')] },
        'login-a',
      ),
    ).deepEqual({ first: 'login-a', changes: [], transcripts: 1 });
  });

  it('should count every launch that opened a conversation, so a fresh one names a second transcript', () => {
    should(
      loginTimeline({ launches: [launch(0, true, 'login-a'), launch(8, true, 'login-a')] }, 'login-a')?.transcripts,
    ).equal(2);
    should(
      loginTimeline({ launches: [launch(0, true, 'login-a'), launch(8, false, 'login-a')] }, 'login-a')?.transcripts,
    ).equal(1);
  });

  it('should not claim the login before a first launch that only continued an earlier conversation, and count that conversation', () => {
    should(loginTimeline({ launches: [launch(4, false, 'login-b'), launch(8, true, 'login-b')] }, 'login-b')).deepEqual(
      {
        first: undefined,
        changes: [{ at: at(4), login: 'login-b' }],
        transcripts: 2,
      },
    );
  });

  it('should treat a harness with no login as no login, never as another one', () => {
    should(loginTimeline({ launches: [launch(0, true), launch(2, false)] }, undefined)).deepEqual({
      first: undefined,
      changes: [],
      transcripts: 1,
    });
  });

  it('should say nothing for a document that does not parse', () => {
    should(loginTimeline({ launches: 'lots' }, 'login-a')).be.undefined();
    should(loginTimeline(undefined, 'login-a')).be.undefined();
  });
});

describe('withLaunch', () => {
  it('should append one launch, keep the rest of the document, and keep only the newest thousand', () => {
    const config = {
      agent: 'rt',
      launches: Array.from({ length: 1_000 }, (_, n) => ({
        at: `2026-12-20T10:00:00.${String(n).padStart(3, '0')}Z`,
        fresh: false,
      })),
    };
    const next = withLaunch(config, {
      at: '2026-12-21T00:00:00.000Z',
      login: 'login-a',
      fresh: true,
    }) as typeof config & {
      launches: { at: string; login?: string }[];
    };
    should(next.agent).equal('rt');
    should(next.launches).have.length(1_000);
    should(next.launches.at(-1)).deepEqual({ at: '2026-12-21T00:00:00.000Z', login: 'login-a', fresh: true });
    should(next.launches[0]?.at).equal('2026-12-20T10:00:00.001Z');
  });

  it('should remember an earlier conversation across the bound: conversation A, B fresh, then 1 000 resumes still names two', () => {
    let config: unknown = {};
    const at = (n: number) => new Date(Date.UTC(2026, 11, 20, 10, 0, 0) + n * 1_000).toISOString();
    config = withLaunch(config, { at: at(0), login: 'login-a', fresh: true });
    config = withLaunch(config, { at: at(1), login: 'login-a', fresh: true });
    for (let n = 2; n < 1_002; n += 1) config = withLaunch(config, { at: at(n), login: 'login-a', fresh: false });

    should((config as { launches: unknown[] }).launches).have.length(1_000);
    should(loginTimeline(config, 'login-a')?.transcripts).equal(2);
  });

  it('should not invent a second conversation when only resumes of ONE conversation are evicted', () => {
    let config: unknown = {};
    const at = (n: number) => new Date(Date.UTC(2026, 11, 20, 10, 0, 0) + n * 1_000).toISOString();
    config = withLaunch(config, { at: at(0), login: 'login-a', fresh: true });
    for (let n = 1; n < 1_500; n += 1) config = withLaunch(config, { at: at(n), login: 'login-a', fresh: false });

    should((config as { launches: unknown[] }).launches).have.length(1_000);
    should(loginTimeline(config, 'login-a')?.transcripts).equal(1);
  });

  it('should leave a document that is not an object alone', () => {
    should(withLaunch('lots', { at: '2026-12-21T00:00:00.000Z', fresh: true })).equal('lots');
  });
});
