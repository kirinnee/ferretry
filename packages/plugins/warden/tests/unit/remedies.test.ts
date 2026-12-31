import { AGENT_ORIGIN, PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import { describe, it } from 'bun:test';
import should from 'should';
import { askQuestion, wardenAsks } from '../support/asks.ts';
import type {
  FerretId,
  FerretsApi,
  FerretSummary,
  MoveFailure,
  MoveOptions,
  ResumeOptions,
} from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { err, ok, type Result } from '@ferretry/std';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { WARDEN_SWEEP_ORIGIN } from '../../daemon/lib/index.ts';

/** Ferrets' fake with the additives it does not model: the options a resume carries, what it decided, and the move. */
class AdditiveFerrets extends FakeFerrets {
  readonly resumeOptions: Omit<ResumeOptions, 'decided'>[] = [];
  readonly moves: { ferret: FerretId; runtime: string; options?: MoveOptions; caller?: FerretId }[] = [];
  refuseMove: MoveFailure | undefined;

  /** Run just before the resume decides: a start or a stop that lands between the Warden's read and its resume. */
  beforeResume: ((ferret: FerretId) => void) | undefined;

  /**
   * Models Ferrets' `decided` answer as its service gives it: a stopped ferret relaunches, a live one is left running
   * unless the resume asks to replace its pane (`replaceLiveTerminal`), which relaunches it.
   */
  override async resume(ferret: FerretId, message: string | undefined, options: ResumeOptions) {
    const { decided, ...recorded } = options;
    this.resumeOptions.push(recorded);
    this.beforeResume?.(ferret);
    const before = (await this.get(ferret))?.state;
    const resumed = await super.resume(ferret, message, options);
    if (resumed.ok) decided?.(before === 'stopped' || options.replaceLiveTerminal === true ? 'relaunching' : 'running');
    return resumed;
  }

  move: NonNullable<FerretsApi['move']> = async (
    ferret,
    runtime,
    options,
    caller,
  ): Promise<Result<FerretSummary, MoveFailure>> => {
    this.moves.push({
      ferret,
      runtime,
      ...(options === undefined ? {} : { options }),
      ...(caller === undefined ? {} : { caller }),
    });
    const found = await this.get(ferret);
    if (found === undefined || this.refuseMove !== undefined)
      return err(this.refuseMove ?? { code: 'not_found', reason: 'no such ferret' });
    return ok({ ...found, runtime });
  };
}

function subject(
  leadHeld = false,
  chatLead?: (word: { lead: string; message: string; stays?: true | undefined }) => Promise<boolean>,
) {
  const ferrets = new AdditiveFerrets();
  const { asks, store } = wardenAsks();
  const conversation = fakeConversation();
  const acted: string[] = [];
  const undelivered: string[] = [];
  const made = createWardenRemedies({
    launchKey: async (id: string) => await ferrets.handle(id as never),
    nowMs: () => Date.parse('2026-12-20T01:00:00Z'),
    ferrets,
    asks,
    conversation,
    acted: (ferret, action, outcome) => acted.push(`${ferret} ${action} ${outcome}`),
    noticeUndelivered: (ferret, reason) => undelivered.push(`${ferret}: ${reason}`),
    leadHeld: () => leadHeld,
    ...(chatLead === undefined ? {} : { chatLead }),
  });
  return { ferrets, asks, store, acted, undelivered, conversation, ...made };
}

/** Conversation as 5.0 has it: every send refuses until its terminal seam lands. */
const refuseSends = (conversation: ConversationApi): void => {
  (conversation as { send: ConversationApi['send'] }).send = async () =>
    err({ code: 'unavailable', message: 'This needs the ferret’s terminal' } as never);
};

describe('the Warden stops a ferret', () => {
  it('should publish no stop act when a conditional stop returns OK for an already-ended ferret', async () => {
    const { ferrets, stopIf, acted } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    let confirms = 0;
    await stopIf('f1', 'old-pane', 'done', async () => {
      confirms++;
      return true;
    });
    should(confirms).equal(0);
    should(ferrets.stops).eql([]);
    should(acted).eql([]);
  });

  it('should give Ferrets the Warden reason, so the history does not say "stopped by client"', async () => {
    // Arrange
    const { ferrets, remedies } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'working' });

    // Act
    await remedies.stop('f1', 'it is burning time with no progress');

    // Assert
    should(ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: 'it is burning time with no progress' }]);
  });
});

describe('the Warden interrupts a ferret', () => {
  it('R4: refuses a permission dialog that appears during the queued confirmation despite a working record', async () => {
    const { ferrets, remedies, acted } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'working' });
    let dialog = false,
      keys = 0;
    Object.assign(ferrets, {
      harness: async () => ({
        observe: async () =>
          ok({
            alive: true,
            dead: false,
            activeWork: true,
            promptReady: false,
            ...(dialog ? { blockingPrompt: 'permission dialog' } : {}),
          }),
        form: {
          keyOnly: async (_key: string, only: { confirm: () => Promise<boolean> }) => {
            if (!(await only.confirm())) return err({ refused: 'confirmation_declined', reason: 'blocked' });
            keys++;
            return ok(undefined);
          },
        },
      }),
    });
    should(
      await remedies.interrupt('f1', {
        launch: '%old',
        confirm: async () => {
          dialog = true;
          return true;
        },
      }),
    ).eql({ pressed: false });
    should(keys).equal(0);
    should(acted).eql([]);
  });
  it('presses only the captured launch through keyOnly, with a final confirmation', async () => {
    const { ferrets, remedies, conversation, acted } = subject();
    let keys = 0,
      confirmed = 0,
      ordinary = 0;
    conversation.interrupt = async () => {
      ordinary++;
      return ok({ pressed: true });
    };
    Object.assign(ferrets, {
      harness: async () => ({
        observe: async () => ok({ alive: true, dead: false, activeWork: true, promptReady: false }),
        form: {
          keyOnly: async (
            key: string,
            only: { launch: string; confirm: () => Promise<boolean>; refuseOverPrompt?: true },
          ) => {
            should(key).equal('Escape');
            should(only.launch).equal('%old');
            should(only.refuseOverPrompt).equal(true);
            should(await only.confirm()).equal(true);
            keys++;
            return ok(undefined);
          },
        },
      }),
    });
    should(
      await remedies.interrupt('f1', {
        launch: '%old',
        confirm: async () => {
          confirmed++;
          return true;
        },
      }),
    ).eql({ pressed: true });
    should(keys).equal(1);
    should(confirmed).equal(1);
    should(ordinary).equal(0);
    should(acted).eql(['f1 interrupt done']);
  });
  it.each([
    'question',
    'startup',
    'compacting',
    'draft',
    'typing',
    'idle',
    'dead',
    'gone',
    'refused',
    'missing',
    'throw',
    'caller',
    'ask',
  ] as const)('R4: withholds a queued Escape when the immediate pane or question check says %s', async mode => {
    const { ferrets, remedies, acted, store } = subject();
    let keys = 0,
      reads = 0;
    if (mode === 'ask') await askQuestion(store, 'f1');
    Object.assign(ferrets, {
      harness: async () => ({
        ...(mode === 'missing'
          ? {}
          : {
              observe: async () => {
                reads++;
                if (mode === 'throw') throw Error('unreadable screen');
                if (mode === 'refused') return err({ refused: 'no_pane' });
                return ok({
                  alive: mode !== 'gone',
                  dead: mode === 'dead',
                  activeWork: mode !== 'idle',
                  promptReady: false,
                  ...(mode === 'question' ? { blockingPrompt: 'a structured question' } : {}),
                  ...(mode === 'startup' ? { startupParked: true } : {}),
                  ...(mode === 'compacting' ? { compacting: true } : {}),
                  ...(mode === 'draft' ? { draft: 'a person is typing' } : {}),
                  ...(mode === 'typing' ? { typing: true } : {}),
                });
              },
            }),
        form: {
          keyOnly: async (_key: string, only: { confirm: () => Promise<boolean> }) => {
            if (!(await only.confirm())) return err({ refused: 'confirmation_declined', reason: 'blocked' });
            keys++;
            return ok(undefined);
          },
        },
      }),
    });
    should(await remedies.interrupt('f1', { launch: '%old', confirm: async () => mode !== 'caller' })).eql({
      pressed: false,
    });
    should(keys).equal(0);
    should(acted).eql([]);
    if (mode === 'caller' || mode === 'ask') should(reads).equal(0);
  });
  it('withholds Escape when keyOnly is absent or declines, without ordinary fallback', async () => {
    for (const mode of ['absent', 'declined']) {
      const { ferrets, remedies, conversation, acted } = subject();
      let ordinary = 0;
      conversation.interrupt = async () => {
        ordinary++;
        return ok({ pressed: true });
      };
      if (mode === 'declined')
        Object.assign(ferrets, {
          harness: async () => ({ form: { keyOnly: async () => err({ refused: 'launch_changed', reason: 'moved' }) } }),
        });
      should(await remedies.interrupt('f1', { launch: '%old', confirm: async () => true })).eql({ pressed: false });
      should(ordinary).equal(0);
      should(acted).eql([]);
    }
  });
  it('records an uncertain keyOnly exception without falling back', async () => {
    const { ferrets, remedies, acted } = subject();
    Object.assign(ferrets, {
      harness: async () => ({
        form: {
          keyOnly: async () => {
            throw Error('key receipt lost');
          },
        },
      }),
    });
    await should(remedies.interrupt('f1', { launch: '%old', confirm: async () => true })).be.rejectedWith(
      /key receipt lost/u,
    );
    should(acted).eql(['f1 interrupt failed']);
  });
});

describe('the Warden restarts a ferret (today’s authorizeResume under the automatic policy)', () => {
  it('should be ONE resume that replaces the live pane, with no stop of its own', async () => {
    // Arrange
    const { ferrets, remedies, acted } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'working' });

    // Act
    await remedies.restart('f1', undefined, AGENT_ORIGIN);

    // Assert
    should(ferrets.stops).eql([]);
    should(ferrets.resumes).eql([{ ferret: 'f1' }]);
    should(ferrets.resumeOptions).eql([
      { origin: AGENT_ORIGIN, automatic: true, actor: 'warden', replaceLiveTerminal: true },
    ]);
    should(acted).eql(['f1 restart done']);
  });

  it('should carry the message as the relaunch’s own turn, never typed a second time', async () => {
    // Arrange
    const { ferrets, remedies, conversation } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'working' });
    const sent: unknown[] = [];
    (conversation as { send: ConversationApi['send'] }).send = async (...args) => {
      sent.push(args);
      return err({ code: 'unavailable', message: 'unused' } as never);
    };

    // Act
    await remedies.restart('f1', 'you were stuck', AGENT_ORIGIN);

    // Assert
    should(ferrets.resumes).eql([{ ferret: 'f1', message: 'you were stuck' }]);
    should(sent).eql([]);
  });

  it('should leave a plain resume without the flag', async () => {
    // Arrange
    const { ferrets, remedies } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });

    // Act
    await remedies.resume('f1', undefined, AGENT_ORIGIN);

    // Assert
    should(ferrets.resumeOptions).eql([{ origin: AGENT_ORIGIN, automatic: true, actor: 'warden' }]);
  });

  it('should refuse a live ferret holding an unanswered question of its own, and stop nothing', async () => {
    // Arrange
    const { ferrets, store, remedies, acted } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'idle' });
    await askQuestion(store, 'f1');

    // Act
    const refused = await remedies.restart('f1', undefined, AGENT_ORIGIN).catch((error: Error) => error);

    // Assert
    should(refused).be.an.Error();
    should((refused as Error).message).equal(
      'answer or abandon the pending question on f1 before resuming this live session',
    );
    should(ferrets.stops).eql([]);
    should(ferrets.resumes).eql([]);
    should(acted).eql(['f1 restart failed']);
  });

  it('should refuse when a live ferret shares its label and checkout (the automatic-recovery dedupe scope)', async () => {
    // Arrange
    const { ferrets, remedies } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'working', label: 'batch-7', folder: '/work/repo' });
    ferrets.add({ id: ferretId('f2'), state: 'working', label: 'batch-7', folder: '/work/repo/' });

    // Act
    const refused = await remedies.restart('f1', undefined, AGENT_ORIGIN).catch((error: Error) => error);

    // Assert
    should((refused as Error).message).startWith('automatic revive suppressed for session f1: live session f2');
    should(ferrets.stops).eql([]);
  });

  it('should not dedupe against a ferret that is stopped, or one with no label', async () => {
    // Arrange
    const { ferrets, remedies } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'working', label: 'batch-7', folder: '/work/repo' });
    ferrets.add({ id: ferretId('f2'), state: 'stopped', label: 'batch-7', folder: '/work/repo' });
    ferrets.add({ id: ferretId('f3'), state: 'working', folder: '/work/repo' });

    // Act
    await remedies.restart('f1', undefined, AGENT_ORIGIN);

    // Assert
    should(ferrets.resumes).eql([{ ferret: 'f1' }]);
  });
});

describe('the auto-revive resume', () => {
  it('should answer a refusal as ok false, never a throw', async () => {
    // Arrange
    const { ferrets, resume } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped', label: 'b', folder: '/w' });
    ferrets.add({ id: ferretId('f2'), state: 'working', label: 'b', folder: '/w' });

    // Act
    const refused = await resume('f1', 'carry on', AGENT_ORIGIN);
    const unknown = await resume('nobody', 'carry on', AGENT_ORIGIN);

    // Assert
    should(refused.ok).be.false();
    should(unknown).eql({ ok: false, reason: 'no ferret nobody to resume' });
    should(ferrets.resumes).eql([]);
  });

  it('should resume a stopped ferret with its turn even when it has a question open (its pane is gone)', async () => {
    // Arrange
    const { ferrets, store, resume } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    await askQuestion(store, 'f1');

    // Act
    const revived = await resume('f1', 'carry on', AGENT_ORIGIN);

    // Assert
    should(revived).eql({ ok: true });
    should(ferrets.resumes).eql([{ ferret: 'f1', message: 'carry on' }]);
  });
});

/** Every send the Warden asked Conversation for, refused as 5.0 still refuses them. */
const recordRefusedSends = (conversation: ConversationApi): string[] => {
  const asked: string[] = [];
  (conversation as { send: ConversationApi['send'] }).send = async ferret => {
    asked.push(ferret);
    return err({ code: 'unavailable', message: 'This needs the ferret’s terminal' } as never);
  };
  return asked;
};

describe('M2 a Warden resume hands its message over once: as the relaunch’s turn, or said to a running ferret', () => {
  it('M2 should give a stopped ferret the message as its relaunch’s turn, never say it again, and journal no false "not delivered"', async () => {
    // Arrange
    const { ferrets, conversation, undelivered, resume } = subject();
    const asked = recordRefusedSends(conversation);
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });

    // Act
    const revived = await resume('f1', 'carry on', AGENT_ORIGIN);

    // Assert: Ferrets writes it as the turn and types its pointer; nothing is sent a second time.
    should(revived).eql({ ok: true });
    should(ferrets.resumes).eql([{ ferret: 'f1', message: 'carry on' }]);
    should(asked).eql([]);
    should(undelivered).eql([]);
  });

  it('M2 should report a resume and a restart done with nothing said again, and journal a refused notice only for a running ferret', async () => {
    // Arrange
    const { ferrets, conversation, acted, undelivered, remedies } = subject();
    const asked = recordRefusedSends(conversation);
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.add({ id: ferretId('f2'), state: 'working' });
    ferrets.add({ id: ferretId('f3'), state: 'working' });

    // Act: a resume of a stopped ferret and a restart both relaunch; a resume of a running one relaunches nothing.
    await remedies.resume('f1', 'carry on', AGENT_ORIGIN);
    await remedies.restart('f2', 'carry on', AGENT_ORIGIN);
    await remedies.resume('f3', 'carry on', AGENT_ORIGIN);

    // Assert
    should(acted).eql(['f1 resume done', 'f2 restart done', 'f3 resume done']);
    should(asked).eql(['f3']);
    should(undelivered).have.length(1);
    should(undelivered[0]).startWith('f3: ');
  });

  it('should answer a revive of a running ferret as ok, saying it could not be told why when the notice is refused', async () => {
    // Arrange
    const { ferrets, conversation, undelivered, resume } = subject();
    refuseSends(conversation);
    ferrets.add({ id: ferretId('f1'), state: 'working' });

    // Act
    const revived = await resume('f1', 'carry on', AGENT_ORIGIN);

    // Assert
    should(revived.ok).be.true();
    should((revived as { caveat?: string }).caveat).startWith('It could not be told why');
    should((revived as { doubt?: string }).doubt).equal('not_told');
    should(undelivered).have.length(1);
  });
});

describe('m2 the Warden hands its notice over by what Ferrets did, never by its own earlier read', () => {
  it('m2 should say the notice when the ferret was started between the Warden’s read and its resume (no drop)', async () => {
    // Arrange: stopped when the Warden looks, started by someone else before Ferrets decides.
    const { ferrets, conversation, undelivered, resume } = subject();
    const asked = recordRefusedSends(conversation);
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.beforeResume = ferret => ferrets.setState(ferret, 'working');

    // Act
    const revived = await resume('f1', 'carry on', AGENT_ORIGIN);

    // Assert: Ferrets left it running (no turn carried the words), so the Warden says them, once.
    should(revived.ok).be.true();
    should(asked).eql(['f1']);
    should(undelivered).have.length(1);
  });

  it('m2 should not say the notice again when the ferret was stopped between the Warden’s read and its resume (no double)', async () => {
    // Arrange: running when the Warden looks, stopped before Ferrets decides, so the resume relaunches it.
    const { ferrets, conversation, undelivered, remedies } = subject();
    const asked = recordRefusedSends(conversation);
    ferrets.add({ id: ferretId('f1'), state: 'working' });
    ferrets.beforeResume = ferret => ferrets.setState(ferret, 'stopped');

    // Act
    await remedies.resume('f1', 'carry on', AGENT_ORIGIN);

    // Assert: the relaunch’s turn carried the words; nothing is said a second time, nothing is journalled.
    should(ferrets.resumes).eql([{ ferret: 'f1', message: 'carry on' }]);
    should(asked).eql([]);
    should(undelivered).eql([]);
  });
});

describe('a resume Ferrets did not answer cleanly', () => {
  it('should count a revive as done when Ferrets threw instead of answering (whether it started cannot be told)', async () => {
    // Arrange
    const { ferrets, resume } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.resume = async () => await Promise.reject(new Error('the runner went away'));

    // Act
    const revived = await resume('f1', 'carry on', AGENT_ORIGIN);

    // Assert: fail closed — counted as a revive
    should(revived.ok).be.true();
    should((revived as { caveat?: string }).caveat).containEql('counts as a revive');
    should((revived as { doubt?: string }).doubt).equal('start_unknown');
  });

  it('should answer ok false, never a revive, when Ferrets answered 503 helper_admission_unavailable (Packs gave no answer: nothing was written or launched)', async () => {
    // Arrange: the 503 is thrown from start.decide, before the relaunch is committed (no `decided` is told).
    const { ferrets, resume, acted } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.resume = async () =>
      await Promise.reject(
        Object.assign(new Error('Packs did not answer for this helper, so it is not started'), {
          name: 'ApiError',
          status: 503,
          code: 'helper_admission_unavailable',
        }),
      );

    // Act
    const refused = await resume('f1', 'carry on', AGENT_ORIGIN);

    // Assert: not counted (no cooldown, no crash_repeat, no breaker); the sentence is Ferrets' own.
    should(refused).eql({ ok: false, reason: 'Packs did not answer for this helper, so it is not started' });
    should(acted).eql([]);
  });

  it('should still count a revive for any other 503, whose code does not say nothing started', async () => {
    // Arrange
    const { ferrets, resume } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.resume = async () =>
      await Promise.reject(Object.assign(new Error('busy'), { status: 503, code: 'unavailable' }));

    // Act
    const revived = await resume('f1', 'carry on', AGENT_ORIGIN);

    // Assert
    should(revived.ok).be.true();
    should((revived as { caveat?: string }).caveat).containEql('counts as a revive');
  });

  it('should answer ok false when Ferrets itself refused the resume (nothing started)', async () => {
    // Arrange
    const { ferrets, resume } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.resume = async () => err({ code: 'failed', reason: 'no login' } as never);

    // Act
    const refused = await resume('f1', 'carry on', AGENT_ORIGIN);

    // Assert
    should(refused).eql({ ok: false, reason: 'revive refused: no login' });
  });

  it('should count a revive when Ferrets relaunched the ferret and then answered no (its turn’s pointer did not land)', async () => {
    // Arrange: Ferrets commits the relaunch (says `relaunching`), then the pointer to the turn does not reach the pane.
    const { ferrets, resume, acted } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.resume = async (_ferret, _message, options) => {
      options?.decided?.('relaunching');
      return err({ code: 'failed', reason: 'the turn could not be handed over' } as never);
    };

    // Act
    const revived = await resume('f1', 'carry on', AGENT_ORIGIN);

    // Assert: counted (cooldown, crash_repeat and the breaker see it), with the reason in its caveat; nothing said.
    should(revived.ok).be.true();
    should((revived as { caveat?: string }).caveat).containEql('counts as a revive');
    should((revived as { caveat?: string }).caveat).containEql('the turn could not be handed over');
    should(acted).eql([]);
  });

  it('should not count a revive Ferrets refused before it decided anything, nor one it answered no while running', async () => {
    // Arrange: one refusal with no decision told, one after `running` (nothing relaunched).
    const { ferrets, resume } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.add({ id: ferretId('f2'), state: 'stopped' });
    ferrets.resume = async (ferret, _message, options) => {
      if (ferret === ferretId('f2')) options?.decided?.('running');
      return err({ code: 'refused', reason: 'not now' } as never);
    };

    // Act
    const before = await resume('f1', 'carry on', AGENT_ORIGIN);
    const running = await resume('f2', 'carry on', AGENT_ORIGIN);

    // Assert: nothing started, so neither is a revive.
    should(before).eql({ ok: false, reason: 'revive refused: not now' });
    should(running).eql({ ok: false, reason: 'revive refused: not now' });
  });

  it('should record a resume and a restart that relaunched and then failed as failed remedies', async () => {
    // Arrange: one stopped ferret to resume, one working ferret to restart (stop, then the same resume).
    const { ferrets, remedies, acted } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.add({ id: ferretId('f2'), state: 'working' });
    ferrets.resume = async (_ferret, _message, options) => {
      options?.decided?.('relaunching');
      return err({ code: 'failed', reason: 'the turn could not be handed over' } as never);
    };

    // Act
    const resumed = await remedies.resume('f1', 'carry on', AGENT_ORIGIN).catch((error: unknown) => error);
    const restarted = await remedies.restart('f2', 'carry on', AGENT_ORIGIN).catch((error: unknown) => error);

    // Assert: the remedy rows stay `failed` (more honest than today's `done`), with the relaunch named in the error.
    should((resumed as Error).message).eql(
      'resume relaunched the ferret, then failed: the turn could not be handed over',
    );
    should((restarted as Error).message).eql(
      'restart relaunched the ferret, then failed: the turn could not be handed over',
    );
    should(acted).eql(['f1 resume failed', 'f2 restart failed']);
  });
});

describe('the Warden’s resumes are automatic and its own (ResumeOptions.automatic, ResumeOptions.actor)', () => {
  it('M2 should mark a resume, a restart and a revive as automated recovery by the Warden, so its turn is from the Warden', async () => {
    // Arrange
    const { ferrets, remedies, resume } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.add({ id: ferretId('f2'), state: 'working' });
    ferrets.add({ id: ferretId('f3'), state: 'stopped' });

    // Act
    await remedies.resume('f1', undefined, AGENT_ORIGIN);
    await remedies.restart('f2', undefined, AGENT_ORIGIN);
    await resume('f3', 'carry on', AGENT_ORIGIN);

    // Assert
    should(ferrets.resumeOptions).eql([
      { origin: AGENT_ORIGIN, automatic: true, actor: 'warden' },
      { origin: AGENT_ORIGIN, automatic: true, actor: 'warden', replaceLiveTerminal: true },
      { origin: AGENT_ORIGIN, automatic: true, actor: 'warden' },
    ]);
  });

  it('should run every resume as the origin of whatever asked for it: a person asks as a person, the sweep as an agent', async () => {
    // Arrange
    const { ferrets, remedies, resume } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'stopped' });
    ferrets.add({ id: ferretId('f2'), state: 'working' });
    ferrets.add({ id: ferretId('f3'), state: 'stopped' });

    // Act
    await remedies.resume('f1', undefined, PERSON_ORIGIN);
    await remedies.restart('f2', undefined, PERSON_ORIGIN);
    await resume('f3', 'carry on', WARDEN_SWEEP_ORIGIN);

    // Assert
    should(ferrets.resumeOptions.map(options => options.origin)).eql([PERSON_ORIGIN, PERSON_ORIGIN, AGENT_ORIGIN]);
    should(WARDEN_SWEEP_ORIGIN).eql({ kind: 'agent' });
  });
});

describe('D2 #19 every word the Warden types is Conversation’s warden caller, never the owner or a ferret', () => {
  const callers = (conversation: ConversationApi): { ferret: string; caller: unknown; label: unknown }[] => {
    const seen: { ferret: string; caller: unknown; label: unknown }[] = [];
    (conversation as { send: ConversationApi['send'] }).send = async (ferret, caller, request) => {
      seen.push({ ferret, caller, label: request.label });
      return { ok: true, value: { ferret, disposition: 'sent' } } as never;
    };
    return seen;
  };

  it('says what Mailbox did with a reflex nudge: delivered, queued with its send, or not at all', async () => {
    const { ferrets, conversation, remedies, acted } = subject();
    ferrets.add({ id: ferretId('f1'), state: 'working' });
    const sends = [
      { fate: 'delivered' as const, disposition: 'delivered' as const, sendId: 's1' },
      { fate: 'queued' as const, disposition: 'queued' as const, sendId: 's2' },
      { disposition: 'delivered' as const },
      { disposition: 'queued' as const },
    ];
    const answers: unknown[] = [];
    for (const send of sends) {
      (conversation as { send: ConversationApi['send'] }).send = async ferret => ok({ ferret, ...send });
      answers.push(await remedies.nudgeReceipt?.('f1', 'are you stuck?'));
    }
    (conversation as { send: ConversationApi['send'] }).send = async () =>
      err({ code: 'unavailable', message: 'no' } as never);
    const refused = remedies.nudgeReceipt?.('f1', 'are you stuck?');
    should(answers).eql([
      { delivered: true, sendId: 's1' },
      { delivered: false, sendId: 's2' },
      { delivered: true },
      { delivered: false },
    ]);
    await should(refused).be.rejected();
    should(acted.at(-1)).equal('f1 nudge failed');
  });

  it('D2 #19 a nudge is sent as the warden caller', async () => {
    const { ferrets, conversation, remedies } = subject();
    const seen = callers(conversation);
    ferrets.add({ id: ferretId('f1'), state: 'working' });
    await remedies.nudge('f1', 'are you stuck?');
    should(seen).eql([{ ferret: 'f1', caller: { kind: 'warden' }, label: 'action' }]);
  });

  it('uses live-lead delivery for a courtesy and refuses an owner-held surface', async () => {
    for (const held of [false, true]) {
      const { conversation, remedies } = subject(held);
      const seen = callers(conversation);
      if (held) await should(remedies.nudge('f1', 'notice', 'live-lead')).be.rejected();
      else await remedies.nudge('f1', 'notice', 'live-lead');
      should(seen).eql(
        held ? [] : [{ ferret: 'f1', caller: { kind: 'warden', delivery: 'live-lead' }, label: 'action' }],
      );
    }
  });

  it('keeps a word for a lead the owner chats with, also while its screen is held, and sends every other one', async () => {
    const kept: string[] = [];
    const { conversation, remedies } = subject(true, async ({ lead, message, stays }) => {
      if (lead !== 'chat') return false;
      kept.push(stays === true ? `${message}, for this lead alone` : message);
      return true;
    });
    const seen = callers(conversation);
    await remedies.nudge('chat', 'one', 'live-lead');
    await remedies.nudge('chat', 'two', 'lead');
    await remedies.nudge('chat', 'stuck work', 'lead-only');
    should(kept).eql(['one', 'two', 'stuck work, for this lead alone']);
    should(seen).eql([]);
    // To a lead that works alone a plain word is ordinary; what is about the ferret itself never waits here.
    await remedies.nudge('f1', 'three', 'lead');
    await remedies.nudge('chat', 'four');
    should(seen.map(({ ferret, caller }) => [ferret, caller])).eql([
      ['f1', { kind: 'warden' }],
      ['chat', { kind: 'warden' }],
    ]);
  });

  it('D2 #19 the notice of a revive of a running ferret is sent as the warden caller', async () => {
    const { ferrets, conversation, resume } = subject();
    const seen = callers(conversation);
    ferrets.add({ id: ferretId('f1'), state: 'working' });
    await resume('f1', 'carry on', AGENT_ORIGIN);
    should(seen.map(entry => entry.caller)).eql([{ kind: 'warden' }]);
  });
});
