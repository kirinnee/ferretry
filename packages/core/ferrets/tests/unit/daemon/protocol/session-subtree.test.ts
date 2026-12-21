import { describe, it } from 'bun:test';
import should from 'should';
import type { SessionView } from '../../../../daemon/lib/protocol/session.ts';
import {
  displayModel,
  ingestEvidence,
  liveRead,
  lastLineLength,
  loginTimeline,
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

  it('should start on the login the ferret has when it never moved, with no change after it', () => {
    should(loginTimeline({}, 'login-a')).deepEqual({ first: 'login-a', changes: [] });
    should(loginTimeline({}, undefined)).deepEqual({ first: undefined, changes: [] });
  });

  it('should name the LOGIN each runtime spent, never the runtime: from the first entry, then each change', () => {
    should(
      loginTimeline(
        {
          moves: [
            { from: 'rt-a', to: 'rt-b', at: at(1), fromLogin: 'login-a', toLogin: 'login-b' },
            { from: 'rt-b', to: 'rt-c', at: at(2), fromLogin: 'login-b', toLogin: 'login-c' },
          ],
        },
        'login-c',
      ),
    ).deepEqual({
      first: 'login-a',
      changes: [
        { at: at(1), login: 'login-b' },
        { at: at(2), login: 'login-c' },
      ],
    });
  });

  it('should drop an entry that stays on the same login: two runtimes on one login, and a restart onto itself', () => {
    should(
      loginTimeline(
        {
          moves: [
            { from: 'rt-a', to: 'rt-twin', at: at(1), fromLogin: 'login-a', toLogin: 'login-a' },
            { from: 'rt-twin', to: 'rt-twin', at: at(2), fromLogin: 'login-a', toLogin: 'login-a' },
            { from: 'rt-twin', to: 'rt-b', at: at(3), fromLogin: 'login-a', toLogin: 'login-b' },
          ],
        },
        'login-b',
      ),
    ).deepEqual({ first: 'login-a', changes: [{ at: at(3), login: 'login-b' }] });
  });

  it('should put history written before logins were recorded in the unknown bucket, never name a runtime as a login', () => {
    should(
      loginTimeline(
        {
          moves: [
            { from: 'rt-a', to: 'rt-b', at: at(1) },
            { from: 'rt-b', to: 'rt-b', at: at(2) },
            { from: 'rt-b', to: 'rt-c', at: at(3), fromLogin: 'login-b', toLogin: 'login-c' },
          ],
        },
        'login-c',
      ),
    ).deepEqual({ first: undefined, changes: [{ at: at(3), login: 'login-c' }] });
  });

  it('should say nothing for a document that does not parse', () => {
    should(loginTimeline({ moves: 'lots' }, 'login-a')).be.undefined();
    should(loginTimeline(undefined, 'login-a')).be.undefined();
  });
});
