import { describe, it } from 'bun:test';
import should from 'should';
import type { HarnessTailRecord } from '../../../../../contract/index.ts';
import { eventOfRecord } from '../../../../../daemon/adapters/session/live/harness-transcript.ts';
import { stepTurn, type TurnFacts, type TurnLook } from '../../../../../daemon/lib/session/observer/index.ts';
import { limitPatch } from '../../../../../daemon/lib/session/peers/turn.ts';
import { promptOf } from '../../../../../daemon/lib/ferrets/prompt.ts';
import { livePaneLimits } from '../../../../../daemon/lib/ferrets/pane-limits.ts';

/**
 * Claude Code 2.1.353 at its subscription limit writes a synthetic assistant record with the top-level field
 * `apiError: "usage_limit_reached"`; Claude's tail (`plugins/claude-code`, its own rows read the real files) says it as the
 * turn's end and an error record by code: `usage_limit_reached` for the whole login, `usage_limit_model` for ONE model.
 * These rows are what Ferrets does with that tail: the ferret is recorded `rate_limited`, the login is marked only for the
 * first, and the limit ends by itself when the ferret works again. No time is carried (step 1), so none is guessed.
 */

const AT = '2026-12-24T22:01:26.288Z' as HarnessTailRecord['at'];
const WHOLE = 'usage_limit_reached';
const ONE_MODEL = 'usage_limit_model';
const NOTICE = 'The login hit its 5-hour usage limit';

/** The tail of the turn the harness ended on its limit: the user's words, the harness's own line, the boundary, the error. */
const tail = (code: string, notice: string): readonly HarnessTailRecord[] => [
  { kind: 'message', role: 'user', at: AT },
  { kind: 'message', role: 'assistant', at: AT, inputSource: 'harness' },
  { kind: 'turn', state: 'completed', at: AT },
  { kind: 'error', at: AT, code, notice },
];

const look = (records: readonly HarnessTailRecord[]): TurnLook => ({
  transcript: records.map(record => eventOfRecord('claude', record)),
  pane: undefined,
});

function endTurn(facts: TurnFacts, at: TurnLook) {
  const first = stepTurn(facts, undefined, at);
  return stepTurn(facts, first.observation, at);
}

const WORKING: TurnFacts = { status: 'running', turn: 1, turnState: 'working' };

function judged(records: readonly HarnessTailRecord[], dialog?: typeof OPUS_DIALOG) {
  const step = endTurn(WORKING, look(records));
  const patch = limitPatch({ status: 'running' }, dialog, 0, { limit: step.change?.limit, to: step.change?.to });
  return { step, patch };
}

/** Claude's `/rate-limit-options` dialog, as its pane reader reads the real Opus screen (the reader's own row reads the file). */
const OPUS_DIALOG = {
  id: '0123456789abcdef',
  harness: 'claude' as const,
  kind: 'usage-limit' as const,
  title: 'What do you want to do?',
  body: "You've hit your Opus limit · resets 11:16pm (UTC)",
  selected: 1,
  options: [
    { number: 1, label: 'Stop and wait for limit to reset', grantsTrust: false },
    { number: 2, label: 'Wait here, then continue automatically at 11:16pm', grantsTrust: false },
    { number: 3, label: 'Upgrade your plan', grantsTrust: false },
  ],
};

describe('a Claude 2.1.353 turn that ended on its subscription limit', () => {
  it('should be recorded rate limited for the whole login, with our sentence and no time guessed', () => {
    // Act
    const { step, patch } = judged(tail(WHOLE, NOTICE));

    // Assert
    should(step.change?.limit?.notice).equal(NOTICE);
    should(step.change?.limit?.retryAt).be.undefined();
    should(patch?.status).equal('rate_limited');
    should(patch?.quota?.limitNotice).equal(NOTICE);
    should(patch?.quota?.retryAt).be.undefined();
  });

  it('should publish the limit of the login for the move, for the pane limits and for Packs', async () => {
    // Arrange
    const { patch } = judged(tail(WHOLE, NOTICE));
    const state = { id: 's', turn: 1, status: 'rate_limited' as const, quota: patch?.quota, harnessDialog: undefined };

    // Act
    const live = await livePaneLimits({
      sessions: () => [{ id: 'f1', status: 'rate_limited' }],
      readState: async () => state,
      record: () => ({ id: 'f1', state: 'working', login: 'login-a', runtime: 'claude-a' }) as never,
      nowMs: () => 0,
    });

    // Assert: one row for the login, without a time (the Warden's move and Packs read exactly this)
    should(live).eql([{ ferret: 'f1', runtime: 'claude-a', login: 'login-a', notice: NOTICE, spend: false }]);
    should(promptOf(state, text => text).limit).eql({ notice: NOTICE, spend: false });
  });

  it('should limit the ferret but NOT the login for a limit of one model', async () => {
    // Act
    const { patch } = judged(tail(ONE_MODEL, 'The login hit its weekly Sonnet limit'));
    const state = { id: 's', turn: 1, status: 'rate_limited' as const, quota: patch?.quota, harnessDialog: undefined };

    // Assert: the ferret waits, and no reader that marks a login spent has words to start from
    should(patch?.status).equal('rate_limited');
    should(patch?.quota?.limitNotice).be.undefined();
    should(patch?.quota?.atLimit).equal(true);
    should(promptOf(state, text => text).limit).be.undefined();
    should(
      await livePaneLimits({
        sessions: () => [{ id: 'f1', status: 'rate_limited' }],
        readState: async () => state,
        record: () => ({ id: 'f1', state: 'working', login: 'login-a' }) as never,
        nowMs: () => 0,
      }),
    ).eql([]);
  });

  it('should keep the login free for the Opus window although Claude draws its limit dialog for it', async () => {
    // Arrange: the pane shows the dialog and the transcript says one model, in the same look
    const { step, patch } = judged(tail(ONE_MODEL, 'The login hit its weekly Opus limit'), OPUS_DIALOG);
    const state = {
      id: 's',
      turn: 1,
      status: 'rate_limited' as const,
      quota: patch?.quota,
      harnessDialog: OPUS_DIALOG,
    };

    // Assert: the transcript's one-model scope wins over the dialog, from the prompt and from the live pane limits
    should(step.change?.limit?.scope).equal('model');
    should(patch?.status).equal('rate_limited');
    should(patch?.quota?.limitNotice).be.undefined();
    should(promptOf(state, text => text).limit).be.undefined();
    should(
      await livePaneLimits({
        sessions: () => [{ id: 'f1', status: 'rate_limited' }],
        readState: async () => state,
        record: () => ({ id: 'f1', state: 'working', login: 'login-a' }) as never,
        nowMs: () => 0,
      }),
    ).eql([]);
  });

  it('should still read the Opus dialog as the login’s limit when no transcript line says one model', () => {
    // Act: the old way, untouched (a spend or usage limit that only the dialog announces)
    const patch = limitPatch({ status: 'running' }, OPUS_DIALOG, 0, undefined);

    // Assert
    should(patch?.status).equal('rate_limited');
    should(patch?.quota?.limitNotice).containEql('Opus limit');
  });

  it('should end by itself when the ferret works again, whatever the limit was', () => {
    for (const [code, notice] of [
      [WHOLE, NOTICE],
      [ONE_MODEL, 'The login hit its weekly Opus limit'],
    ] as const) {
      // Arrange
      const limited = judged(tail(code, notice));
      should(limited.patch?.status).equal('rate_limited');

      // Act: its next turn is seen working
      const released = limitPatch({ status: 'rate_limited', quota: limited.patch?.quota }, undefined, 0, {
        limit: undefined,
        to: 'working',
      });

      // Assert
      should(released).deepEqual({ status: 'running', quota: undefined });
    }
  });

  it('should end when a send moved it to running and its next turn proves no limit', () => {
    // Arrange: a send left the one-model signature on a running session
    const limited = judged(tail(ONE_MODEL, 'The login hit its weekly Sonnet limit'));

    // Act
    const released = limitPatch({ status: 'running', quota: limited.patch?.quota }, undefined, 0, undefined);

    // Assert
    should(released).deepEqual({ status: 'running', quota: undefined });
  });
});

describe('Claude going on by itself after the reset', () => {
  it('should read its own continuation as a turn at work: the limit is gone and the ferret is running again, nothing typed', () => {
    // Arrange: limited, then the harness's own continuation line and the model at work
    const records: readonly HarnessTailRecord[] = [
      ...tail(WHOLE, NOTICE),
      { kind: 'message', role: 'user', at: AT, inputSource: 'harness' },
      { kind: 'work', at: AT },
    ];
    const limited = judged(tail(WHOLE, NOTICE));

    // Act
    const step = endTurn({ status: 'rate_limited', turn: 1, turnState: 'your-turn' }, look(records));
    const patch = limitPatch({ status: 'rate_limited', quota: limited.patch?.quota }, undefined, 0, {
      limit: step.change?.limit,
      to: step.change?.to ?? 'working',
    });

    // Assert: this module's own release ends the limit and clears its quota; no message, key or resume is part of it
    should(step.change?.limit).be.undefined();
    should(patch).deepEqual({ status: 'running', quota: undefined });
  });
});

describe('a turn that did not end on a limit', () => {
  it('should carry no limit when the error code is not a limit code', () => {
    // Act
    const { step, patch } = judged(tail('overloaded_error', 'Overloaded'));

    // Assert
    should(step.change?.limit).be.undefined();
    should(patch?.status).not.equal('rate_limited');
  });

  it('should release the limit once a later turn goes on', () => {
    // Arrange: the limit, then Claude goes on by itself (its own user line, origin auto-continuation) and answers
    const later: readonly HarnessTailRecord[] = [
      ...tail(WHOLE, NOTICE),
      { kind: 'message', role: 'user', at: AT, inputSource: 'harness' },
      { kind: 'message', role: 'assistant', at: AT },
      { kind: 'turn', state: 'completed', at: AT },
    ];

    // Act
    const { step } = judged(later);

    // Assert
    should(step.change?.limit).be.undefined();
  });
});
