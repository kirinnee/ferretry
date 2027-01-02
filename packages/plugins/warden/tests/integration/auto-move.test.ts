import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { AskRef } from '@ferretry/core-asks/contract/v2';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import {
  FerretConfigFile,
  FerretStateFile,
  FerretsPort,
  type FerretId,
  type FerretSummary,
  type FerretsApi,
  type MoveOptions,
} from '@ferretry/core-ferrets/contract';
import { host, portConsumer, record } from '../../../../core/ferrets/tests/unit/daemon/ferrets/route-fixture.ts';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { err, ok, type Result } from '@ferretry/std';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { LoginFactsApi } from '../../contract/others.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import type { StopLadderService } from '../../daemon/lib/stop-ladder-service.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { credential, runtime, tool } from '../support/pack.ts';

/**
 * Automatic moves and a failover verdict, over the ports the daemon hands the Warden (D2 #19): a fake fleet whose ferret
 * sits on a login that hit its limit, Logins' and Runtimes' facts, and Accounts' one owner-hold yes or no. Nothing is
 * moved but through Ferrets' own `move`, and never while something of the owner's is open on the ferret.
 */

/** Ferrets that really change login when moved, and say what each move was asked for. */
class MovingFerrets extends FakeFerrets {
  readonly moves: { readonly ferret: string; readonly runtime: string; readonly options: MoveOptions }[] = [];
  refusal: string | undefined;
  refusalCode = 'refused';
  /** The refusal comes after the live pane was let go: everything before it had passed. Else it comes between the two looks. */
  letsGo = false;
  async move(
    ferret: FerretId,
    target: string,
    options: MoveOptions,
  ): Promise<Result<FerretSummary, { code: string; reason: string }>> {
    this.moves.push({ ferret, runtime: target, options });
    const found = await this.get(ferret);
    if (found === undefined) return err({ code: 'not_found', reason: 'no such ferret' });
    await options.lastLook?.('first');
    if (this.letsGo) await options.lastLook?.('last');
    if (this.refusal !== undefined) return err({ code: this.refusalCode, reason: this.refusal });
    return ok(this.add({ ...found, runtime: target }));
  }
}

const LIMITED = 'claude-a-wrapper';
const RUNTIMES = [runtime('claude-a'), runtime('claude-b')];

function world(
  options: {
    readonly held?: boolean | undefined;
    readonly accounts?: boolean;
    /** The runtimes on the machine: the ferret's own, and by default one with room. */
    readonly runtimes?: typeof RUNTIMES;
    /** When the limit resets (epoch ms) as the pane shows it. */
    readonly retryAt?: number;
    readonly config?: Parameters<typeof wardenConfig>[0];
    /** What Logins answers; a function the test can flip to model an outage and its recovery. */
    readonly logins?: () => LoginFactsApi | undefined;
    /** The ferret has a live autonomous lead (`boss`), who is told why it was not moved. */
    readonly lead?: boolean;
    readonly surfaces?:
      | 'viewed'
      | 'page'
      | 'owner-page'
      | 'owner-read-fails'
      | 'terminals-fail'
      | 'browsers-fail'
      | 'terminals-off';
    /** A real, composed Ferrets launch-facts port over session documents. */
    readonly live?: Pick<FerretsApi, 'launchFacts'>;
  } = {},
) {
  const fake = fakeKernel({
    config: wardenConfig(options.config ?? { enabled: true, autoMove: { enabled: true, when: ['rate_limited'] } }),
    start: '2026-11-07T12:00:00.000Z',
  });
  const ferrets = new MovingFerrets();
  if (options.live !== undefined) ferrets.launchFacts = options.live.launchFacts;
  const conversation = fakeConversation();
  if (options.lead === true) ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
  ferrets.add({
    id: ferretId('f1'),
    mode: 'auto',
    state: 'working',
    runtime: LIMITED,
    model: 'exact-model',
    ...(options.lead === true ? { parent: ferretId('boss') } : {}),
  });
  ferrets.setPaneLimits([
    {
      ferret: ferretId('f1'),
      login: 'claude-a-login',
      notice: "You've hit your usage limit",
      spend: false,
      ...(options.retryAt === undefined ? {} : { retryAt: options.retryAt }),
    },
  ]);
  const runtimes = {
    catalog: async () => options.runtimes ?? RUNTIMES,
    tools: async () => [tool('claude', true)],
    resolve: async () => ({ ok: true }),
  } as unknown as RuntimesApi;
  const asked: string[] = [];
  const { store, asks } = wardenAsks();
  let surfaces = options.surfaces;
  let held = options.held;
  const terminals = fakeTerminals();
  const of = terminals.of.bind(terminals);
  terminals.of = async id => {
    if (surfaces === 'terminals-fail') throw new Error('terminals unreadable');
    if (surfaces === 'viewed') return [{ viewers: 1 }] as never;
    return await of(id);
  };
  const mount = () =>
    createWardenSubsystem({
      kernel: fake.kernel,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => undefined,
      runtimes: () => runtimes,
      logins:
        options.logins ??
        (() => ({ list: async () => ({ logins: [credential('claude-a-login'), credential('claude-b-login')] }) })),
      ...(options.surfaces === 'terminals-off' ? {} : { terminals: () => terminals }),
      // The Browsers port as the composed plugin answers: `pagesOf` lists every page, `pagesWithOwner` only the ones the owner has a hand in.
      browsers: () =>
        surfaces === 'page' ||
        surfaces === 'owner-page' ||
        surfaces === 'owner-read-fails' ||
        surfaces === 'browsers-fail'
          ? ({
              pagesOf: async () => {
                if (surfaces === 'browsers-fail') throw new Error('browsers unreadable');
                return [{ id: 'held-page' }];
              },
              pagesWithOwner: async () => {
                if (surfaces === 'browsers-fail' || surfaces === 'owner-read-fails')
                  throw new Error('browsers unreadable');
                return surfaces === 'owner-page' ? [{ id: 'held-page' }] : [];
              },
            } as never)
          : undefined,
      ...(options.accounts === false
        ? {}
        : {
            accounts: () => ({
              ownerHold: (ferret: string) => {
                asked.push(ferret);
                return held === true;
              },
            }),
          }),
    });
  let subsystem = mount();
  return {
    ...fake,
    ferrets,
    conversation,
    asks,
    asked,
    setSurfaces: (next: typeof surfaces) => {
      surfaces = next;
    },
    /** A card of the owner's opens (or closes) on the ferret. */
    setHeld: (next: boolean) => {
      held = next;
    },
    /** The approvals the Warden is waiting on: Move-this-ferret asks, open on the owner's board. */
    proposals: async () =>
      await Promise.all(
        (await findAll(asks, { state: ['open'] }))
          .filter(ask => ask.type === 'permission')
          .map(async ask => ({
            ref: ask.id as AskRef,
            title: ask.title,
            key: String((await asks.show(ask.id))?.raiseKey),
          })),
      ),
    /** The owner answers: as the host's admin token, the only caller whose answer the Warden's apply accepts as theirs. */
    approve: async (ref: AskRef, requestId = 'approve-1') =>
      await store.view('asks').answer(ref, { effect: 'approve' }, { requestId, by: 'host' }),
    /** The owner says No. */
    reject: async (ref: AskRef, requestId = 'reject-1') =>
      await store.view('asks').answer(ref, { effect: 'reject' }, { requestId, by: 'host' }),
    /** What was typed to a ferret. */
    typedTo: async (ferret: string) => (await conversation.sends(ferretId(ferret))).sends.map(send => send.message),
    /** Anyone else answering the same ask. */
    approveAs: async (ref: AskRef, by: string) =>
      await store.view('asks').answer(ref, { effect: 'approve' }, { requestId: `as-${by}`, by }),
    /** A new daemon process: nothing in memory, the same state on disk. */
    restart: () => {
      subsystem = mount();
    },
    /** The stops ladder the composed Warden built (its own look, ack and list). */
    stops: () => (subsystem as unknown as { readonly stops: Pick<StopLadderService, 'tick' | 'ack' | 'list'> }).stops,
    sweep: async () => {
      await subsystem.run(false);
      await new Promise(resolve => setTimeout(resolve, 10));
      return await subsystem.status();
    },
  };
}

const launchHosts: Awaited<ReturnType<typeof host>>[] = [];
afterEach(async () => {
  for (const h of launchHosts.splice(0)) await h.stop();
});

/** Real Ferrets daemon -> SessionFiles -> shared currentLaunch helpers -> Warden subsystem. */
async function liveWorld() {
  const h = await host([{ ...record('f1'), runtime: LIMITED, mode: 'auto' }], { plugins: [portConsumer('warden')] });
  launchHosts.push(h);
  const state = h.state('ferrets');
  const config = {
    format: 1,
    id: 'f1',
    incarnation: 'f1-1',
    runtimeGeneration: 1,
    name: 'Current launch facts',
    agent: LIMITED,
    harness: 'claude',
    modelHint: 'exact-model',
    model: 'exact-model',
    launchReasoningEffort: 'low',
    mode: 'auto',
    remoteControl: false,
    harnessFlags: [],
    cwd: '/work/f1',
    createdAt: '2026-11-07T10:00:00.000Z',
    updatedAt: '2026-11-07T10:00:00.000Z',
    turn: 1,
    intervalSeconds: 30,
    timeoutSeconds: 0,
    nudgeAfterSeconds: 0,
    killAfterSeconds: 0,
    directSendMaxChars: 4096,
    resumeMenuChoice: 'full',
    maxSnapshots: 10,
    retry: { transientAttempts: 0, stalledAttempts: 0, waitForQuotaReset: false, allowAccountFailover: false },
  };
  const initial = { format: 1, id: 'f1', status: 'running', turn: 1, lastActivityAt: config.createdAt };
  state.plant(FerretConfigFile, JSON.stringify(config), 'f1');
  state.plant(FerretStateFile, JSON.stringify(initial), 'f1');
  const port = h.provided(FerretsPort, 'warden');
  const choices = (id: string) => [{ id, label: id, efforts: ['low', 'high'], available: true }];
  const w = world({
    live: port,
    runtimes: [
      runtime('claude-a'),
      runtime('claude-b', { catalogId: 'anthropic', choices: choices('exact-model') }),
      runtime('claude-c', { catalogId: 'anthropic', choices: choices('pane-model') }),
    ],
    logins: () => ({ list: async () => ({ logins: ['a', 'b', 'c'].map(id => credential(`claude-${id}-login`)) }) }),
  });
  return {
    ...w,
    port,
    switched: () =>
      state.plant(
        FerretStateFile,
        JSON.stringify({
          ...initial,
          observedModel: 'pane-model',
          observedReasoningEffort: 'high',
          observedModelAt: '2027-01-15T09:00:00.000Z',
        }),
        'f1',
      ),
    unreadable: () => state.plant(FerretStateFile, '{broken', 'f1'),
    restored: () => state.plant(FerretStateFile, JSON.stringify(initial), 'f1'),
  };
}

describe('Warden reads the current launch through the composed Ferrets port', () => {
  it('ranks a newer pane model despite the stale start summary, and carries the picked effort, not the one the pane reports', async () => {
    const w = await liveWorld();
    w.switched();
    should((await w.ferrets.get(ferretId('f1')))?.model).equal('exact-model');
    should(await w.port.launchFacts(ferretId('f1'))).eql({ model: 'pane-model', effort: 'low' });
    await w.sweep();
    const [ask] = await w.proposals();
    should(ask?.title).containEql('claude-c-wrapper');
    await w.approve(ask!.ref);
    should(w.ferrets.moves.map(move => [move.runtime, move.options.keep])).eql([
      ['claude-c-wrapper', { model: 'pane-model', effort: 'low' }],
    ]);
  });

  it('refuses an old approval for the former model, then retries it when the live model is restored', async () => {
    const w = await liveWorld();
    await w.sweep();
    const [ask] = await w.proposals();
    should(ask?.title).containEql('claude-b-wrapper');
    w.switched();
    await w.approve(ask!.ref).catch(() => undefined);
    should(w.ferrets.moves).eql([]);
    should(await w.proposals()).have.length(1);
    w.restored();
    await w.approve(ask!.ref, 'approve-restored');
    should(w.ferrets.moves[0]?.options.keep).eql({ model: 'exact-model', effort: 'low' });
  });

  it('holds an unreadable state without a sticky failure and retries after recovery', async () => {
    const w = await liveWorld();
    w.unreadable();
    await w.sweep();
    should(w.ferrets.moves).eql([]);
    should(await w.proposals()).eql([]);
    w.switched();
    await w.sweep();
    const [ask] = await w.proposals();
    should(ask?.title).containEql('claude-c-wrapper');
    w.unreadable();
    await w.approve(ask!.ref).catch(() => undefined);
    should(w.ferrets.moves).eql([]);
    w.switched();
    await w.approve(ask!.ref, 'approve-readable');
    should(w.ferrets.moves[0]?.options.keep).eql({ model: 'pane-model', effort: 'low' });
  });

  it('names a ready login in the failed-move notice using the live model', async () => {
    const w = await liveWorld();
    w.switched();
    await w.sweep();
    const [ask] = await w.proposals();
    w.ferrets.refusal = 'temporarily unavailable';
    await w.approve(ask!.ref).catch(() => undefined);
    // The pane is now idle: the candidate callback, rather than the mid-turn advice, decides the next action.
    w.ferrets.setState(ferretId('f1'), 'idle');
    await w.sweep();
    const failed = (await daemonNotices(w.asks)).filter(item => item.key === 'warden:auto-move-failed');
    const details = JSON.stringify(await Promise.all(failed.map(item => w.asks.show(item.id as AskRef))));
    should(details).containEql('Switch it now');
    should(details).containEql('fy ferret move f1 -a claude-c-wrapper');
    should(details).not.containEql('when its login resets');
  });
});

describe('the warden moving a ferret whose login hit its limit', () => {
  it('should run remedies even when the committed-answer feed is unavailable and retry the drain later', async () => {
    const w = world({ held: false });
    const answers = w.asks.answers.bind(w.asks);
    w.asks.answers = async () => {
      throw new Error('answer feed unavailable');
    };
    await w.sweep();
    should(await w.proposals()).have.length(1);
    w.asks.answers = answers;
    const [asked] = await w.proposals();
    await w.reject(asked!.ref);
    await w.sweep();
    const notices = await daemonNotices(w.asks);
    // The owner's own No is no news to them: no card of its own, and the ferret is NOT put on the owner's list of ferrets that could not
    // be moved (the lead alone hears it; the ferret's own Activity says why it stands).
    should(notices.some(notice => notice.title.includes('was not moved'))).equal(false);
    should(JSON.stringify(await Promise.all(notices.map(n => w.asks.show(n.id as AskRef))))).not.containEql(
      'warden:auto-move-failed',
    );
  });
  it('should PROPOSE moving a ferret over its quota to a login that has room, and move nothing until the owner approves', async () => {
    // Arrange
    const w = world({ held: false });

    // Act
    const status = await w.sweep();
    await w.sweep();
    const asked = await w.proposals();

    // Assert: one approval, asked once however many sweeps see the limit; the ferret is still on its own login.
    should(w.ferrets.moves).eql([]);
    should(asked).have.length(1);
    should(asked[0]?.title).containEql('claude-b-wrapper');
    should(asked[0]?.key).startWith('warden-move.f1.claude-a-wrapper.claude-b-wrapper.rate_limited.');
    should(status.actions.some(action => action.outcome === 'held' && action.actor === 'auto')).equal(true);
    should(status.actions.some(action => action.outcome === 'done')).equal(false);
  });

  it('should move it, as the Warden, through Ferrets’ own move and never forced, once the owner approves', async () => {
    // Arrange
    const w = world({ held: false });
    await w.sweep();
    const [asked] = await w.proposals();

    // Act
    await w.approve(asked!.ref);

    // Assert
    should(w.ferrets.moves.map(move => [move.ferret, move.runtime])).eql([['f1', 'claude-b-wrapper']]);
    should(w.ferrets.moves[0]?.options.actor).equal('warden');
    should(w.ferrets.moves[0]?.options.forceInflight).be.undefined();
    // The exact model rides with the move, for Ferrets to hold under its own lock (nothing is substituted).
    should(w.ferrets.moves[0]?.options.keep).eql({ model: 'exact-model' });
    should(w.ferrets.moves[0]?.options.model).equal('exact-model');
  });

  it('should tell the lead once why it was only proposed, and again when the owner says No', async () => {
    // Arrange
    const w = world({ held: false, lead: true });

    // Act
    await w.sweep();
    await w.sweep();
    const [asked] = await w.proposals();
    await w.reject(asked!.ref);
    await w.sweep();

    // Assert
    const typed = await w.typedTo('boss');
    should(typed).have.length(2);
    should(typed[0]).containEql('was not moved from claude-a-wrapper to claude-b-wrapper');
    should(typed[0]).containEql('claude-b-wrapper has no fresh reading');
    should(typed[0]).not.containEql('`fy ferret move f1 -a claude-b-wrapper`');
    should(typed[1]).containEql('The owner said No');
    should(w.ferrets.moves).eql([]);
  });

  it('should commit No while the lead inbox is stalled, then hand only No to its next lead after restart', async () => {
    const w = world({ held: false, lead: true });
    w.ferrets.add({ id: ferretId('top'), mode: 'auto', state: 'working' });
    const boss = await w.ferrets.get(ferretId('boss'));
    if (boss === undefined) throw new Error('missing boss');
    w.ferrets.add({ ...boss, parent: ferretId('top') });
    const send = w.conversation.send.bind(w.conversation);
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    w.conversation.send = async (...args) => {
      entered();
      await held;
      return await send(...args);
    };
    await w.sweep();
    await started;
    const [asked] = await w.proposals();
    await w.reject(asked!.ref);
    should((await w.asks.show(asked!.ref))?.state).equal('answered');
    release();
    w.restart(); // no in-memory apply notification is required
    await w.ferrets.stop(ferretId('boss'), 'polite', 'done');
    await w.sweep();
    await w.sweep();
    const next = await w.typedTo('top');
    should(next).have.length(1);
    should(next[0]).containEql('The owner said No');
    should(next[0]).not.containEql('fy ferret move f1 -a claude-b-wrapper');
  });

  it('should tell nobody when the ferret has no lead and the owner already holds the approval', async () => {
    // Arrange
    const w = world({ held: false });

    // Act
    await w.sweep();
    const [asked] = await w.proposals();
    await w.reject(asked!.ref);

    // Assert
    should(await w.typedTo('boss')).eql([]);
    should(await w.typedTo('f1')).eql([]);
  });

  it('should record the owner’s No, move nothing, and not ask again on the next sweeps', async () => {
    // Arrange
    const w = world({ held: false });
    await w.sweep();
    const [asked] = await w.proposals();

    // Act
    await w.reject(asked!.ref);
    await w.sweep();
    await w.sweep();

    // Assert
    should(w.ferrets.moves).eql([]);
    should(await w.proposals()).eql([]);
  });

  it('should refuse an approval from anyone but the owner, and leave the ferret where it is', async () => {
    // Arrange
    const w = world({ held: false });
    await w.sweep();
    const [asked] = await w.proposals();

    // Act
    const refused = await w.approveAs(asked!.ref, 'some-ferret').then(
      () => undefined,
      (error: Error) => error,
    );

    // Assert
    should(refused).be.instanceOf(Error);
    should(w.ferrets.moves).eql([]);
  });

  it('should not move a ferret the owner has something open on, and say why', async () => {
    // Arrange: an input card, a phone approval, a plan or a copied secret — Accounts answers one yes.
    const w = world({ held: true });

    // Act
    const status = await w.sweep();

    // Assert
    should(w.asked).containEql('f1');
    should(w.ferrets.moves).eql([]);
    const held = status.actions.find(action => action.outcome === 'held');
    should(held?.detail).containEql('something of the owner');
    should(held?.detail).containEql('Not moved');
  });

  it('should move nothing when Accounts cannot say, because a hold that cannot be checked is a hold', async () => {
    // Arrange
    const w = world({ accounts: false });

    // Act
    await w.sweep();

    // Assert
    should(w.ferrets.moves).eql([]);
  });

  describe('with background jobs the agent left running', () => {
    const JOB = { pid: 4242, command: 'bun run dev', age: '3m' };
    const worldWithJobs = (forceStopBackground: boolean) => {
      const w = world({
        held: false,
        config: { enabled: true, autoMove: { enabled: true, when: ['rate_limited'], forceStopBackground } },
      });
      return w;
    };
    const approveFirst = async (w: ReturnType<typeof world>) => {
      await w.sweep();
      const [asked] = await w.proposals();
      return await w.approve(asked!.ref).then(
        () => undefined,
        (error: Error) => error,
      );
    };

    it('should take the Yes, not move it, and stop nothing, when the owner has not allowed stopping jobs, naming the jobs', async () => {
      const w = worldWithJobs(false);
      w.ferrets.setBackgroundJobs(ferretId('f1'), [JOB]);

      const refusal = await approveFirst(w);
      const status = await w.sweep();

      // The Yes is kept and answered, not refused: the row names the jobs and says when it moves
      should(refusal).be.undefined();
      const row = status.actions.find(action => action.detail.includes('Your Yes is taken'));
      should(row?.detail).containEql('pid 4242 (bun)');
      should(row?.detail).containEql('as soon as its background jobs end (at most 60 minutes)');
      should(w.ferrets.moves).eql([]);
    });

    it('should move it once without a second Yes when the jobs have ended', async () => {
      const w = worldWithJobs(false);
      w.ferrets.setBackgroundJobs(ferretId('f1'), [JOB]);
      await approveFirst(w);
      await w.sweep();
      should(w.ferrets.moves).eql([]);

      w.ferrets.setBackgroundJobs(ferretId('f1'), []);
      await w.sweep();
      await w.sweep();

      should(w.ferrets.moves).have.length(1);
    });

    it('should stop no job for a move the owner approved, also with force-stop on: the Yes waits', async () => {
      const w = worldWithJobs(true);
      w.ferrets.setBackgroundJobs(ferretId('f1'), [JOB]);

      const refusal = await approveFirst(w);
      const status = await w.sweep();

      should(refusal).be.undefined();
      should(status.actions.some(action => action.detail.includes('pid 4242 (bun)'))).be.true();
      should(w.ferrets.moves).eql([]);
      should(await w.ferrets.backgroundJobs(ferretId('f1'))).eql([JOB]);
    });

    it("should reach the move's own gate when the job read is rejected: its decision (here: go) controls the result", async () => {
      const w = worldWithJobs(true);
      w.ferrets.unreadableJobs = new Error('the pane could not be read');

      const refusal = await approveFirst(w);

      should(refusal).be.undefined();
      should(w.ferrets.moves).have.length(1);
    });

    it("should reach the move's own gate when the job read is rejected: its refusal (here: no) controls the result", async () => {
      const w = worldWithJobs(true);
      w.ferrets.unreadableJobs = new Error('the pane could not be read');
      w.ferrets.refusal = 'its safety check refused: a tool call is still running';

      const refusal = await approveFirst(w);

      should(refusal?.message).containEql('a tool call is still running');
      should(refusal?.message).not.containEql('could not be read');
    });

    it("should reach the move's own gate when Ferrets publishes no job read at all", async () => {
      const w = worldWithJobs(true);
      (w.ferrets as { backgroundJobs?: unknown }).backgroundJobs = undefined;

      const refusal = await approveFirst(w);

      should(refusal).be.undefined();
      should(w.ferrets.moves).have.length(1);
    });

    it('should move a ferret with no jobs exactly as before', async () => {
      const w = worldWithJobs(true);

      const refusal = await approveFirst(w);

      should(refusal).be.undefined();
      should(w.ferrets.moves).have.length(1);
    });
  });

  it("should say Ferrets' own refusal when the approved move does not take, and never force it", async () => {
    // Arrange: a background job in flight is the move's own refusal.
    const w = world({ held: false });
    w.ferrets.refusal = 'its background jobs are still running';
    await w.sweep();
    const [asked] = await w.proposals();

    // Act
    const refusal = await w.approve(asked!.ref).then(
      () => undefined,
      (error: Error) => error,
    );
    await w.sweep();

    // Assert: the answer is refused with Ferrets' words, the ask stays open for another try, and the sweep never moves it by itself.
    should(refusal?.message).containEql('its background jobs are still running');
    should(w.ferrets.moves.length).equal(1);
    should(w.ferrets.moves[0]?.options.forceInflight).be.undefined();
  });

  it('should propose by default when warden.yaml writes nothing about moving, and not when it says false', async () => {
    // Arrange: a warden.yaml that names neither autoMove nor anything else, and one that switches moving off.
    const absent = world({ config: { enabled: true } });
    const off = world({ config: { enabled: true, autoMove: { enabled: false } } });

    // Act
    await absent.sweep();
    await off.sweep();

    // Assert
    should((await absent.proposals()).map(ask => ask.title)).have.length(1);
    should(absent.ferrets.moves).eql([]);
    should(await off.proposals()).eql([]);
    should(off.ferrets.moves).eql([]);
  });
});

describe('a move before the limit that Ferrets refuses', () => {
  it('should be told to nobody while the ferret was not touched, and as ever once its pane was let go', async () => {
    for (const letsGo of [false, true]) {
      // Arrange: it rests on a login at 96 percent, and another one has room.
      const at = (id: string, usedPercent: number) =>
        credential(id, {
          allowAutoMove: true,
          usage: {
            at: '2026-11-07T12:00:00.000Z',
            fiveHour: { usedPercent, resetsAt: '2026-11-07T15:00:00.000Z' },
            weekly: {},
          },
        });
      const w = world({
        logins: () => ({ list: async () => ({ logins: [at('claude-a-login', 96), at('claude-b-login', 10)] }) }),
      });
      w.ferrets.setPaneLimits([]);
      w.ferrets.setState(ferretId('f1'), 'idle');
      w.ferrets.refusal = 'it started 1 helper that may still be running';
      w.ferrets.letsGo = letsGo;

      // Act
      const status = await w.sweep();

      // Assert
      should(w.ferrets.moves).have.length(1);
      should(status.actions.map(action => action.outcome)).eql(letsGo ? ['failed'] : []);
      if (!letsGo) should(await daemonNotices(w.asks)).eql([]);
    }
  });
});

describe('the jobs of a ferret whose move would be refused, through the composed Warden', () => {
  const JOB = { pid: 4242, command: 'bun run dev', age: '3m' };
  const SENTENCE = 'the conversation is too large to copy to the other Claude account. Nothing was changed.';
  const allowed = (id: string, usedPercent: number) =>
    credential(id, {
      allowAutoMove: true,
      usage: { at: '2026-11-07T12:00:00.000Z', fiveHour: { usedPercent }, weekly: {} },
    });
  const atItsLimit = async (refused: string | undefined) => {
    const w = world({
      held: false,
      config: {
        enabled: true,
        autoMove: { enabled: true, when: ['rate_limited'], forceStopBackground: true, waitMinutes: 1 },
      },
      logins: () => ({
        list: async () => ({ logins: [allowed('claude-a-login', 100), allowed('claude-b-login', 10)] }),
      }),
    });
    w.ferrets.setBackgroundJobs(ferretId('f1'), [JOB]);
    w.ferrets.refusedBefore = refused;
    w.ferrets.refusal = refused;
    w.ferrets.refusalCode = 'unresumable';
    await w.sweep();
    await w.clock.advance(61_000);
    return { w, status: await w.sweep() };
  };

  it('should go on when Ferrets says the move cannot be made, and end when it can', async () => {
    const refused = await atItsLimit(SENTENCE);
    should(await refused.w.ferrets.backgroundJobs(ferretId('f1'))).eql([JOB]);
    should(JSON.stringify(refused.status.actions)).containEql('too large to copy');

    const goes = await atItsLimit(undefined);
    should(await goes.w.ferrets.backgroundJobs(ferretId('f1'))).eql([]);
    should(goes.w.ferrets.moves).have.length(1);
  });
});

describe('a Logins outage while a ferret sits on a limit', () => {
  const both = { list: async () => ({ logins: [credential('claude-a-login'), credential('claude-b-login')] }) };
  const down: LoginFactsApi = {
    list: async () => {
      throw new Error('logins is down');
    },
  };
  const outageItems = async (w: ReturnType<typeof world>) =>
    (await daemonNotices(w.asks)).filter(item => item.key === 'warden:auto-move-failed');

  it('C-110 holds without proposing and lists it once, then proposes the same ferret’s move on the sweep after Logins is back', async () => {
    // Arrange
    let logins: LoginFactsApi | undefined = down;
    const w = world({ held: false, logins: () => logins });

    // Act
    const first = await w.sweep();
    const second = await w.sweep();
    const listed = await outageItems(w);
    const during = await w.proposals();
    logins = both;
    const recovered = await w.sweep();

    // Assert: a hold, never an error; one record, not one per sweep; nothing asked until the facts exist.
    should(during).eql([]);
    should(first.actions.filter(action => action.outcome === 'held')).have.length(1);
    should(first.actions.some(action => action.outcome === 'failed')).equal(false);
    should(first.actions[0]?.detail).containEql('the logins could not be read');
    should(second.actions.filter(action => action.outcome === 'held' || action.outcome === 'failed')).have.length(1);
    should(listed).have.length(1);
    should(await w.proposals()).have.length(1);
    should(w.ferrets.moves).eql([]);
    should(recovered.actions.some(action => action.outcome === 'held' && action.actor === 'auto')).equal(true);
    should(await outageItems(w)).have.length(0);
  });

  it('C-110 still proposes it after Logins recovers when the daemon restarted in between, with one notice in all', async () => {
    // Arrange
    let logins: LoginFactsApi | undefined = down;
    const w = world({ held: false, logins: () => logins });

    // Act
    await w.sweep();
    w.restart();
    await w.sweep();
    const listed = await outageItems(w);
    w.restart();
    logins = both;
    await w.sweep();
    w.restart();
    await w.sweep();

    // Assert: asked once, not again by the restarted daemon.
    should(listed).have.length(1);
    should(await w.proposals()).have.length(1);
    should(w.ferrets.moves).eql([]);
  });

  it('never moves on unknown facts: an absent Logins holds too, and moves nothing', async () => {
    // Arrange
    const w = world({ held: false, logins: () => undefined });

    // Act
    await w.sweep();
    await w.sweep();

    // Assert
    should(w.ferrets.moves).eql([]);
  });
});

describe('the warden waiting for a limit to reset, with nowhere to move to', () => {
  const RESET = Date.parse('2026-11-07T13:00:00.000Z');
  /** Only the ferret's own login: nothing has room. */
  const alone = { runtimes: [runtime('claude-a')] };

  it('should say when it will resume (Pacific), keep it where it is, and resume it once Ferrets stops showing the limit', async () => {
    // Arrange: Jev and investigations are off (the defaults), so only the rule can act.
    const w = world({ ...alone, retryAt: RESET, held: false });

    // Act
    const waiting = await w.sweep();
    await w.clock.advance(2 * 3_600_000);
    // The reset has passed: Ferrets stops publishing the row, and the prompt still carries the limit with its past reset.
    w.ferrets.setPaneLimits([]);
    w.ferrets.setPrompt(ferretId('f1'), {
      limit: { notice: "You've hit your usage limit", spend: false, retryAt: RESET },
    });
    const resumed = await w.sweep();
    const again = await w.sweep();

    // Assert
    should(w.ferrets.moves).eql([]);
    should(waiting.actions.find(action => action.outcome === 'held')?.detail).match(
      /resumes on its own at Sat, Nov 7, 5:00\sAM PST\.$/,
    );
    should(w.ferrets.resumes).have.length(1);
    should(w.ferrets.resumes[0]?.ferret).equal('f1');
    should(w.ferrets.resumes[0]?.message).match(/the usage limit on claude-a-wrapper has reset/);
    should(resumed.actions.some(action => action.action === 'resume' && action.actor === 'auto')).equal(true);
    should(again.actions.filter(action => action.action === 'resume')).have.length(1);
  });

  it('should not resume it while the limit is still published, and not at all once the ferret is off the limit', async () => {
    // Arrange
    const w = world({ ...alone, retryAt: RESET, held: false });

    // Act
    await w.sweep();
    await w.clock.advance(30 * 60_000);
    await w.sweep();
    // It carried on by itself before the reset (no row, no limit on its prompt).
    w.ferrets.setPaneLimits([]);
    await w.clock.advance(2 * 3_600_000);
    await w.sweep();

    // Assert
    should(w.ferrets.resumes).eql([]);
  });

  it('should see no limit, and move or resume nothing, when Ferrets cannot say what the panes show', async () => {
    // Arrange
    const w = world({ ...alone, retryAt: RESET, held: false });
    w.ferrets.paneLimits = async () => {
      throw new Error('the session documents are unreadable');
    };

    // Act
    await w.sweep();

    // Assert
    should(w.ferrets.moves).eql([]);
    should(w.ferrets.resumes).eql([]);
  });

  it('should leave a ferret waiting when its prompt cannot be read, and try nothing', async () => {
    // Arrange
    const w = world({ ...alone, retryAt: RESET, held: false });
    w.ferrets.prompt = async () => {
      throw new Error('the state document is unreadable');
    };

    // Act
    await w.sweep();
    await w.clock.advance(2 * 3_600_000);
    w.ferrets.setPaneLimits([]);
    await w.sweep();

    // Assert
    should(w.ferrets.resumes).eql([]);
  });
});

describe('owner-held surfaces protecting moves', () => {
  for (const surfaces of ['viewed', 'terminals-fail', 'terminals-off'] as const) {
    it(`should leave the ferret and its requests untouched with ${surfaces}`, async () => {
      const w = world({ held: false, surfaces });
      await w.sweep();
      await w.sweep();
      should(w.ferrets.moves).be.empty();
      should(await w.proposals()).be.empty();
    });
  }

  it('should re-check a terminal taken by the owner before applying an earlier move approval', async () => {
    const w = world({ held: false });
    await w.sweep();
    const [proposal] = await w.proposals();
    should.exist(proposal);
    w.setSurfaces('viewed');
    const answer = await w.approve(proposal!.ref).then(
      () => undefined,
      error => error,
    );
    should(answer).be.instanceOf(Error);
    should(w.ferrets.moves).be.empty();
    should(await w.proposals()).have.length(1);
    w.setSurfaces(undefined);
    await w.approve(proposal!.ref, 'approve-after-release');
    should(w.ferrets.moves).have.length(1);
  });
});

describe('composed move effort eligibility and typed preflight recovery', () => {
  const exact = (efforts: readonly string[]) => ({
    catalogId: 'anthropic',
    choices: [{ id: 'exact-model', label: 'Exact', available: true, efforts }],
  });
  const readyLogins = (at = '2026-11-07T12:00:00.000Z') => ({
    list: async () => ({
      logins: ['a', 'b', 'c'].map(id =>
        credential('claude-' + id + '-login', {
          allowAutoMove: true,
          usage: { at, fiveHour: { usedPercent: 5 }, weekly: {} },
        }),
      ),
    }),
  });

  it('passes live effort to ranking, final gate and failure-notice candidates through the real subsystem', async () => {
    const w = world({
      runtimes: [runtime('claude-a'), runtime('claude-b', exact(['low'])), runtime('claude-c', exact(['high']))],
      logins: readyLogins,
      live: { launchFacts: async () => ({ model: 'exact-model', effort: 'high' }) },
    });
    w.ferrets.refusal = 'temporary';
    await w.sweep();
    should(w.ferrets.moves.map(m => m.runtime)).eql(['claude-c-wrapper']);
    should(w.ferrets.moves[0]?.options.keep).eql({ model: 'exact-model', effort: 'high' });
    w.ferrets.setState(ferretId('f1'), 'idle');
    await w.sweep();
    const notices = (await daemonNotices(w.asks)).filter(item => item.key === 'warden:auto-move-failed');
    const details = JSON.stringify(await Promise.all(notices.map(item => w.asks.show(item.id as AskRef))));
    should(details).containEql('fy ferret move f1 -a claude-c-wrapper');
    should(details).not.containEql('fy ferret move f1 -a claude-b-wrapper');
  });

  for (const code of ['keep_changed', 'unusable']) {
    it('preserves typed ' + code + ' across the core port and retries after the normal pause', async () => {
      let readAt = '2026-11-07T12:00:00.000Z';
      const w = world({
        runtimes: [runtime('claude-a'), runtime('claude-b', exact(['high']))],
        logins: () => readyLogins(readAt),
        live: { launchFacts: async () => ({ model: 'exact-model', effort: 'high' }) },
      });
      w.ferrets.refusal = 'preflight documents changed';
      w.ferrets.refusalCode = code;
      await w.sweep();
      w.ferrets.refusal = undefined;
      await w.sweep();
      should(w.ferrets.moves).have.length(1);
      w.restart();
      await w.clock.advance(10 * 60_000);
      readAt = '2026-11-07T12:10:00.000Z';
      await w.sweep();
      should(w.ferrets.moves).have.length(2);
      should((await w.ferrets.get(ferretId('f1')))?.runtime).equal('claude-b-wrapper');
    });
  }

  for (const lead of [true, false]) {
    it('tells the ' + (lead ? 'lead' : 'owner quietly') + ' once after three unreadable looks', async () => {
      let readable = false;
      const w = world({ lead, live: { launchFacts: async () => (readable ? { model: 'exact-model' } : undefined) } });
      await w.sweep();
      await w.sweep();
      should(await w.typedTo('boss')).eql([]);
      const before = JSON.stringify(
        await Promise.all((await daemonNotices(w.asks)).map(n => w.asks.show(n.id as AskRef))),
      );
      should(before).not.containEql('three checks');
      w.restart();
      await w.sweep();
      await w.sweep();
      if (lead) {
        should((await w.typedTo('boss')).filter(line => line.includes('three checks'))).have.length(1);
      } else {
        const notices = await Promise.all((await daemonNotices(w.asks)).map(n => w.asks.show(n.id as AskRef)));
        const reports = notices.filter(n => JSON.stringify(n).includes('three checks'));
        should(reports).have.length(1);
        should(JSON.stringify(reports[0])).not.containEql('"ping":true');
      }
      readable = true;
      await w.sweep();
      should(await w.proposals()).have.length(1);
    });
  }
});

describe('a ferret at its limit that no login can take: the stops ladder, on the composed Warden', () => {
  const STEP = 10 * 60_000;
  const RESET = Date.parse('2026-11-07T12:00:00.000Z') + 5 * 60 * 60_000;

  /**
   * f1 (limited, no other login) under boss, under top. Boss is a ready autonomous lead; top is the ferret a person drives unless said
   * otherwise: the one that hears the line "for your information", alone.
   */
  async function limitWorld(top: 'auto' | 'interactive' = 'interactive') {
    const w = world({
      lead: true,
      runtimes: [runtime('claude-a')],
      retryAt: RESET,
      config: { enabled: true, autoMove: { enabled: true, when: ['rate_limited'] } },
    });
    w.ferrets.add({ id: ferretId('top'), mode: top, state: 'working' });
    const boss = await w.ferrets.get(ferretId('boss'));
    if (boss === undefined) throw new Error('missing boss');
    w.ferrets.add({ ...boss, parent: ferretId('top') });
    const items = async () => (await daemonNotices(w.asks)).map(item => String(item.key));
    const look = async (ms: number) => {
      await w.clock.advance(ms);
      await w.stops().tick();
    };
    return { w, items, look };
  }

  it('should ask the lead, tell the ferret a person drives above it once at the same time, ask it next, raise ONE item only when nobody took it, and nothing before', async () => {
    const { w, items, look } = await limitWorld();

    await w.sweep();
    // Sam hears nothing of his own: no quiet-list notice, no approval, while the ladder has the stop.
    should(await items()).eql([]);
    should(await w.proposals()).eql([]);
    await look(61_000);
    should(await w.typedTo('boss')).have.length(1);
    should((await w.typedTo('boss'))[0])
      .containEql('stands still')
      .and.containEql('fy warden ack');
    // The ferret a person drives hears it once at the same time, "for your information, no answer needed": a line, not the question.
    should(await w.typedTo('top')).have.length(1);
    should((await w.typedTo('top'))[0])
      .containEql('no answer is needed')
      .and.not.containEql('fy warden ack');
    should(await items()).eql([]);

    // Later looks add no second line for the same limit.
    await look(STEP / 2);
    should(await w.typedTo('top')).have.length(1);
    await look(STEP / 2);
    should(await w.typedTo('top')).have.length(2);
    should((await w.typedTo('top'))[1]).containEql('fy warden ack');
    should(await items()).eql([]);

    await look(STEP * 2);
    const waiting = await items();
    should(waiting).have.length(1);
    should(waiting[0]).containEql('stops');
    should((await w.stops().list()).map(stop => stop.state)).eql(['needs-owner']);
  });

  it('should tell nobody above the lead when no ferret a person drives is above: the lead that is asked has the question and is not told twice', async () => {
    const { w, look } = await limitWorld('auto');
    await w.sweep();
    await look(61_000);
    should(await w.typedTo('boss')).have.length(1);
    should((await w.typedTo('boss'))[0]).containEql('fy warden ack');
    // top is an automatic lead further up: it hears nothing at the same time, and no line climbs to it later
    should(await w.typedTo('top')).eql([]);
    await look(STEP);
    const above = await w.typedTo('top');
    should(above.filter(line => line.includes('no answer is needed'))).eql([]);
    should(await w.typedTo('boss')).have.length(1);
  });

  it('should raise nothing when the lead takes it over', async () => {
    const { w, items, look } = await limitWorld();
    await w.sweep();
    await look(61_000);
    const taken = await w
      .stops()
      .ack({ numbers: [1], outcome: 'handled', words: 'I wait for the reset' }, { kind: 'ferret', id: 'boss' });
    should(taken.taken).eql([1]);

    await look(STEP * 4);

    should(await items()).eql([]);
    // only the one line of information, never the question
    should(await w.typedTo('top')).have.length(1);
    should((await w.stops().list()).map(stop => stop.state)).eql(['acked']);
  });

  it('should settle the stop when the limit is over, so a working ferret never climbs to the owner', async () => {
    const { w, items, look } = await limitWorld();
    await w.sweep();
    await look(61_000);

    // The limit reset: Ferrets no longer shows it.
    w.ferrets.setPaneLimits([]);
    await w.sweep();
    await look(STEP * 4);

    should(await items()).eql([]);
    should((await w.stops().list()).map(stop => stop.state)).eql(['settled']);
    // the one line of information, never the question
    should(await w.typedTo('top')).have.length(1);
  });
});

const marked = () => ({
  list: async () => ({
    logins: ['a', 'b', 'c'].map(id =>
      credential('claude-' + id + '-login', {
        allowAutoMove: true,
        usage: { at: '2026-11-07T12:00:00.000Z', fiveHour: { usedPercent: 5 }, weekly: {} },
      }),
    ),
  }),
});
const markedRuntimes = () => {
  const only = (efforts: readonly string[]) => ({
    catalogId: 'anthropic',
    choices: [{ id: 'exact-model', label: 'Exact', available: true, efforts }],
  });
  return [runtime('claude-a'), runtime('claude-b', only(['low'])), runtime('claude-c', only(['high']))];
};
const markedWorld = (surfaces: 'page' | 'owner-page' | 'owner-read-fails') =>
  world({
    runtimes: markedRuntimes(),
    logins: marked,
    surfaces,
    live: { launchFacts: async () => ({ model: 'exact-model', effort: 'high' }) },
  });

describe('a browser page and the owner’s Approve, on the composed Warden', () => {
  it('should ask, and move on the Approve, when the ferret has a page it never handed to anyone', async () => {
    const w = world({ held: false, surfaces: 'page' });
    await w.sweep();
    const [proposal] = await w.proposals();
    should.exist(proposal);
    await w.approve(proposal!.ref);
    should(w.ferrets.moves).have.length(1);
  });

  it('should move on the Approve when the page was opened AFTER the question was asked', async () => {
    const w = world({ held: false });
    await w.sweep();
    const [proposal] = await w.proposals();
    should.exist(proposal);
    w.setSurfaces('page');
    await w.approve(proposal!.ref);
    should(w.ferrets.moves).have.length(1);
  });

  it('should ask about an unmarked pair although a page stands with the owner, and move it on the Approve', async () => {
    const w = world({ held: false, surfaces: 'owner-page' });
    await w.sweep();
    const [proposal] = await w.proposals();
    should.exist(proposal);
    should(w.ferrets.moves).be.empty();
    await w.approve(proposal!.ref);
    should(w.ferrets.moves).have.length(1);
  });

  it('should never move a marked pair by itself while a page stands with the owner, ask nothing, and move it once it is given back', async () => {
    const w = markedWorld('owner-page');
    await w.sweep();
    await w.sweep();
    should(w.ferrets.moves).be.empty();
    should(await w.proposals()).be.empty();
    w.setSurfaces('page');
    // Inside the thirty seconds a login's reading counts as fresh: a later look would make it a question, not a move.
    await w.clock.advance(5_000);
    await w.sweep();
    should(w.ferrets.moves).have.length(1);
    should(await w.proposals()).be.empty();
  });

  it('should ask about an unmarked pair when the Browsers read fails (the Approve asks nothing of pages), and never move it before the Approve', async () => {
    const w = world({ held: false, surfaces: 'browsers-fail' });
    await w.sweep();
    await w.sweep();
    should(w.ferrets.moves).be.empty();
    should(await w.proposals()).have.length(1);
  });

  it('should hold a marked pair, move nothing and ask nothing, when the Browsers read fails', async () => {
    const w = markedWorld('owner-read-fails');
    await w.sweep();
    await w.sweep();
    should(w.ferrets.moves).be.empty();
    should(await w.proposals()).be.empty();
  });

  it('should refuse the Approve with a card on a ferret that also has a page with the owner, in plain words, and keep the question open', async () => {
    const w = world({ held: false, surfaces: 'owner-page' });
    await w.sweep();
    const [proposal] = await w.proposals();
    should.exist(proposal);
    w.setHeld(true);
    const answer = await w.approve(proposal!.ref).then(
      () => undefined,
      error => error,
    );
    should(answer).be.instanceOf(Error);
    should(String((answer as Error).message)).containEql('Not moved yet:');
    should(String((answer as Error).message)).containEql('press Approve again');
    should(String((answer as Error).message)).not.containEql('cannot be proved');
    should(w.ferrets.moves).be.empty();
    should(await w.proposals()).have.length(1);
    w.setHeld(false);
    await w.approve(proposal!.ref, 'approve-after-card');
    should(w.ferrets.moves).have.length(1);
  });

  it('should refuse the Approve with a terminal in view on a ferret that also has a page, and keep the question open', async () => {
    const w = world({ held: false, surfaces: 'page' });
    await w.sweep();
    const [proposal] = await w.proposals();
    should.exist(proposal);
    w.setSurfaces('viewed');
    const answer = await w.approve(proposal!.ref).then(
      () => undefined,
      error => error,
    );
    should(answer).be.instanceOf(Error);
    should(String((answer as Error).message)).containEql('Not moved yet:');
    should(w.ferrets.moves).be.empty();
    should(await w.proposals()).have.length(1);
  });
});

describe('nobody presses: a login at its limit, and the other login has only an old number', () => {
  const NOW = '2026-11-07T12:00:00.000Z';
  const OLD = '2026-11-07T11:31:00.000Z';
  /** Logins as the daemon hands it over: the other login's row, and the one read it does when the Warden asks for a number. */
  const loginsWith = (other: { readonly allowAutoMove?: true; readonly usedPercent: number }, answer?: number) => {
    let read = false;
    const observed: string[][] = [];
    return {
      observed,
      api: () => ({
        list: async () => ({
          logins: [
            credential('claude-a-login', { allowAutoMove: true }),
            credential('claude-b-login', {
              ...(other.allowAutoMove === true ? { allowAutoMove: true as const } : {}),
              usage: {
                at: read && answer !== undefined ? NOW : OLD,
                fiveHour: { usedPercent: read && answer !== undefined ? answer : other.usedPercent },
                weekly: {},
              },
            }),
          ],
        }),
        observeForMove: async (ids: readonly string[]) => {
          observed.push([...ids]);
          read = true;
        },
      }),
    };
  };

  it('should read the old number anew and move the ferret by itself, with no question', async () => {
    // Arrange: 96% used, read 29 minutes ago (at most 4% could be left); the new read says 10%.
    const logins = loginsWith({ allowAutoMove: true, usedPercent: 96 }, 10);
    const w = world({ logins: logins.api });

    // Act
    await w.sweep();

    // Assert
    should(logins.observed.flat()).eql(['claude-b-login']);
    should(w.ferrets.moves.map(move => [move.ferret, move.runtime])).eql([['f1', 'claude-b-wrapper']]);
    should(await w.proposals()).eql([]);
  });

  it('should move the ferret by itself when the read brings no number at all: a login nobody took out counts as usable until it is full', async () => {
    // Arrange: the read is made and answers nothing new
    const logins = loginsWith({ allowAutoMove: true, usedPercent: 50 });
    const w = world({ logins: logins.api });

    // Act
    await w.sweep();

    // Assert
    should(logins.observed.length).be.above(0);
    should(w.ferrets.moves.map(move => [move.ferret, move.runtime])).eql([['f1', 'claude-b-wrapper']]);
    should(await w.proposals()).eql([]);
  });

  it('should still ask the person when the other login is not marked, and move nothing', async () => {
    // Arrange
    const logins = loginsWith({ usedPercent: 10 }, 10);
    const w = world({ logins: logins.api });

    // Act
    await w.sweep();

    // Assert
    should(w.ferrets.moves).eql([]);
    should(await w.proposals()).have.length(1);
  });
});
