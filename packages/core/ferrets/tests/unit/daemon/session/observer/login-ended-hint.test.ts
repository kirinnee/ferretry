import { describe, it } from 'bun:test';
import should from 'should';
import {
  type ObservationStorage,
  recordTurnChange,
} from '../../../../../daemon/adapters/session/observer/session-observation-applier.ts';
import { stepTurn } from '../../../../../daemon/lib/session/observer/turn.ts';
import { PacedTurnWatcher } from '../../../../../daemon/lib/session/observer/turn-watch.ts';
import {
  isLoginEndedHint,
  limitPatch,
  observeTurn,
  transcriptLoginEnded,
} from '../../../../../daemon/lib/session/peers/turn.ts';
import type { TranscriptEvent } from '../../../../../daemon/lib/session/peers/transcript.ts';
import { LOGIN_ENDED_CODE } from '../../../../../contract/index.ts';
import { FakeLoginKind } from '../../../../../contract/testing/index.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';

const AT = '2026-10-30T10:00:00.000Z';
const ID = parseSessionId('ended-1');

const dialog = (kind: 'login-ended' | 'usage-limit' | 'other', body: string) => ({
  id: '0123456789abcdef',
  harness: 'claude' as const,
  selected: 1,
  kind,
  title: 'Login',
  body,
  options: [{ number: 1, label: 'Continue', grantsTrust: false }],
});

function memory(initial: Record<string, unknown>) {
  const state = { value: initial };
  const storage = {
    async updateState(_id: unknown, update: (raw: unknown) => unknown) {
      state.value = update(state.value) as Record<string, unknown>;
      return state.value;
    },
    async append() {},
  } as unknown as ObservationStorage;
  return { state, storage };
}

describe('the login-ended dialog is a hint, never a status', () => {
  it('should call the hint once and leave the status alone', async () => {
    const { state, storage } = memory({ id: 'ended-1', status: 'running', turn: 1, turnState: 'working' });
    const hinted: string[] = [];
    const written = await recordTurnChange(
      storage,
      ID,
      { from: 'working', to: 'working', loginEndedHint: true } as never,
      AT,
      false,
      id => hinted.push(String(id)),
    );
    should(written).be.true();
    should(hinted).eql(['ended-1']);
    should(state.value.status).equal('running');
  });

  it('should not hint for a change that carries no hint (a usage-limit dialog, a dialog that merely quotes the words)', async () => {
    const { storage } = memory({ id: 'ended-1', status: 'running', turn: 1, turnState: 'working' });
    const hinted: string[] = [];
    for (const shown of [dialog('usage-limit', "You've hit your limit"), dialog('other', 'reached its time limit')]) {
      await recordTurnChange(
        storage,
        ID,
        { from: 'working', to: 'needs-input', confirmed: true, dialog: shown } as never,
        AT,
        false,
        id => hinted.push(String(id)),
      );
    }
    should(hinted).eql([]);
  });

  it('should survive a hint that throws', async () => {
    const { storage } = memory({ id: 'ended-1', status: 'running', turn: 1, turnState: 'working' });
    const written = await recordTurnChange(
      storage,
      ID,
      { from: 'working', to: 'working', loginEndedHint: true } as never,
      AT,
      false,
      () => {
        throw new Error('boom');
      },
    );
    should(written).be.true();
  });

  it('should recognise only the login-ended kind', () => {
    should(isLoginEndedHint(dialog('login-ended', ''))).be.true();
    should(isLoginEndedHint(dialog('usage-limit', ''))).be.false();
    should(isLoginEndedHint(undefined)).be.false();
  });

  it('should keep a login_ended session login_ended under a usage-limit dialog and a release', () => {
    const limited = dialog('usage-limit', "You've hit your org's monthly spend limit");
    should(
      limitPatch({ status: 'login_ended', quota: undefined, harnessDialog: undefined }, limited, 0),
    ).be.undefined();
    should(
      limitPatch(
        { status: 'login_ended', quota: { atLimit: true, limitNotice: 'x' }, harnessDialog: limited },
        undefined,
        0,
      ),
    ).be.undefined();
  });

  it('should not rewrite a login_ended session to rate_limited when the limit dialog is recorded', async () => {
    const { state, storage } = memory({ id: 'ended-1', status: 'login_ended', turn: 1, turnState: 'working' });
    await recordTurnChange(
      storage,
      ID,
      {
        from: 'working',
        to: 'needs-input',
        confirmed: true,
        dialog: dialog('usage-limit', "You've hit your limit"),
      } as never,
      AT,
    );
    should(state.value.status).equal('login_ended');
  });

  it('should not map a login-ended pane dialog to needs-input, and carry the hint instead', () => {
    const evidence = (shown: ReturnType<typeof dialog> | undefined) => ({
      state: { status: 'running' as const, turn: 2 },
      transcript: 'working' as const,
      pane: { working: true, atPrompt: false, ...(shown === undefined ? {} : { dialog: shown }) },
    });
    const ended = observeTurn(evidence(dialog('login-ended', 'Please run /login')) as never);
    should(ended).containEql({ state: 'working', loginEndedHint: true });
    should(ended?.state).not.equal('needs-input');
    // Another dialog kind still maps as today.
    should(observeTurn(evidence(dialog('other', 'Trust this folder?')) as never)).containEql({
      state: 'needs-input',
      confirmed: true,
    });
    should(observeTurn(evidence(dialog('usage-limit', "You've hit your limit")) as never)?.state).equal('needs-input');
    should(observeTurn(evidence(undefined) as never)).not.have.property('loginEndedHint');
  });

  it('should hint once per appearance, change no turn state and record no dialog', () => {
    const facts = { status: 'running' as const, turn: 2, turnState: 'working' as const };
    const look = (shown: ReturnType<typeof dialog> | undefined) =>
      ({
        transcript: undefined,
        pane: { working: true, atPrompt: false, ...(shown === undefined ? {} : { dialog: shown }) },
      }) as never;
    const first = stepTurn(facts, undefined, look(dialog('login-ended', 'x')));
    should(first.change).containEql({ from: 'working', to: 'working', loginEndedHint: true });
    should(first.change?.dialog).be.undefined();
    // Still on screen next look: no second hint.
    should(stepTurn(facts, first.observation, look(dialog('login-ended', 'x'))).change).be.undefined();
    // Gone, then back: a new appearance hints again.
    const gone = stepTurn(facts, first.observation, look(undefined));
    should(stepTurn(facts, gone.observation, look(dialog('login-ended', 'x'))).change?.loginEndedHint).be.true();
  });
});

describe('a hint is never lost for the whole appearance (L1)', () => {
  it('should raise the hint again on the next look when the write that carried it missed', async () => {
    let now = Date.parse(AT);
    const recorded: boolean[] = [];
    const answers = [false, true];
    const watcher = new PacedTurnWatcher({
      sessions: async () => [{ id: ID, state: { status: 'running', turn: 2, turnState: 'working' } }],
      transcript: async () => undefined,
      pane: async () =>
        ({ working: true, atPrompt: false, frame: 'x', dialog: dialog('login-ended', 'Please run /login') }) as never,
      record: async (_id, change) => {
        const written = answers.shift() ?? true;
        if (change.loginEndedHint === true) recorded.push(written);
        return written;
      },
      clock: { now: () => new Date(now).toISOString() } as never,
      yieldToLoop: async () => undefined,
    });
    await watcher.tick();
    now += 10_000;
    await watcher.tick();
    now += 10_000;
    await watcher.tick();
    // The first write missed, so the next look hints again; once it lands, the still-showing dialog hints no more.
    should(recorded).eql([false, true]);
  });
});

describe('a Codex turn that failed because its sign-in ended (the transcript tail, no dialog)', () => {
  const event = (kind: 'turn' | 'error', fields: object): TranscriptEvent =>
    ({ harness: 'codex', role: 'system', timestamp: AT, kind, ...fields }) as TranscriptEvent;
  const turn = (state: 'started' | 'completed') => event('turn', { state });
  const failed = (code: string, message = 'Your access token could not be refreshed. Please sign in again.') => [
    turn('started'),
    turn('completed'),
    event('error', { error: { message, code, recoverable: false } }),
  ];
  const facts = { status: 'running' as const, turn: 3, turnState: 'working' as const };
  const look = (events: readonly TranscriptEvent[]) => ({ transcript: events, pane: undefined }) as never;

  /** Every look the watcher would make, each change recorded the way the daemon does, the hint going to the kind. */
  async function hintsFor(events: readonly TranscriptEvent[][]): Promise<{ hints: string[]; status: unknown }> {
    const kind = new FakeLoginKind('openai');
    const { state, storage } = memory({ id: 'ended-1', status: 'running', turn: 3, turnState: 'working' });
    let previous: ReturnType<typeof stepTurn>['observation'];
    for (const tail of events) {
      const step = stepTurn(facts, previous, look(tail));
      previous = step.observation;
      if (step.change !== undefined)
        await recordTurnChange(storage, ID, step.change, AT, false, () => kind.hintEnded('codex-x'));
    }
    return { hints: [...kind.hinted], status: state.value.status };
  }

  it('should read only the newest turn failing with the login-ended code', () => {
    should(transcriptLoginEnded(failed(LOGIN_ENDED_CODE))).be.true();
    should(transcriptLoginEnded(failed('usage_limit_exceeded'))).be.false();
    should(transcriptLoginEnded(failed('other', 'unexpected status 502 Bad Gateway'))).be.false();
    should(transcriptLoginEnded([turn('started'), turn('completed')])).be.false();
    // A later turn (started again, or a message) means the failure is no longer the newest.
    should(transcriptLoginEnded([...failed(LOGIN_ENDED_CODE), turn('started')])).be.false();
    should(transcriptLoginEnded([])).be.false();
  });

  it('should hint exactly once for one failed turn, however many looks it stays the newest, and change no status', async () => {
    const tail = failed(LOGIN_ENDED_CODE);
    const seen = await hintsFor([tail, tail, tail]);
    should(seen.hints).eql(['codex-x']);
    should(seen.status).equal('running');
  });

  it('should hint again for a later failed turn, after one that did not fail that way', async () => {
    const seen = await hintsFor([failed(LOGIN_ENDED_CODE), [turn('started')], failed(LOGIN_ENDED_CODE)]);
    should(seen.hints).eql(['codex-x', 'codex-x']);
  });

  it('should not hint for a usage-limit tail or a 502 tail', async () => {
    should((await hintsFor([failed('usage_limit_exceeded'), failed('usage_limit_exceeded')])).hints).eql([]);
    should((await hintsFor([failed('other', 'unexpected status 502 Bad Gateway')])).hints).eql([]);
  });
});
