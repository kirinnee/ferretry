import { clipAtWord, ferretInTitle } from '@ferretry/core-asks/contract/v2';
import type { AuditActor } from '@ferretry/core-gate/contract';
import type { Cancel, FerretId } from '@ferretry/kernel/contract';
import { allowsKnown, type YesAllows } from '@ferretry/plugin-remotes/contract';
import {
  type Answered,
  type AnswerRequest,
  type AskAnswer,
  type AskRequest,
  type CommandsAnswer,
  EMPTY_LEDGER,
  type Ledger,
  type MineAnswer,
  NO_LASTS_MS,
  type PressAnswer,
  type ReachesAnswer,
  type RunAnswer,
  type RunRequest,
  type RunsAnswer,
  allowsDoing,
  allowsNamed,
  allowsTold,
  noPagesTold,
  calledOf,
  clockTime,
  comingBackTold,
  commandLine,
  itselfTold,
  spanWords,
  typedFor,
  wantsTo,
  type ViewAnswer,
  WORKER_AUDIT,
  type WorkerCard,
  type WorkerSays,
  wordsSeen,
} from '../../contract/index.ts';
import type { CommandLog } from './log.ts';
import type { WorkerAccessPorts } from './ports.ts';
import { Run, type Runs } from './runs.ts';
import { holdsPlace, writtenWords } from './words.ts';

type Grant = Ledger['grants'][number];
type Waiting = Ledger['asks'][number];
type Proof = Parameters<WorkerAccessPorts['commands']['reaches']>[1]['proof'];
type EndedBy = 'owner' | 'time' | 'ferret' | 'device' | 'unseen' | 'worker' | 'restart';

/** How often what may have been missed is looked at again: an end that was not heard, a question that was closed elsewhere. */
const LOOK_EVERY_MS = 60_000;
const COMMANDS_PAGE = 50;
const SIGN_LENGTH = 4;

const ENDED: Readonly<Record<EndedBy, string>> = {
  owner: 'The owner ended it.',
  time: 'Its time was over.',
  ferret: 'The ferret it was given to has ended.',
  device: 'The device the yes came from was taken away.',
  unseen: 'It could not be seen whether the device the yes came from is still paired.',
  worker: 'The worker computer was taken away.',
  restart: 'The worker on that computer was started again.',
};

const refused = (sentence: string) => ({ kind: 'refused', sentence }) as const;
const notTaken = ({ kind, sentence }: { readonly kind: 'denied' | 'away' | 'lost'; readonly sentence: string }) =>
  ({ ...refused(sentence), ...(kind === 'denied' ? { byWorker: true as const } : {}) }) as const;
const line = wordsSeen;

const TITLE_MAX = 50;
const oneMore = (grant: Grant, what: YesAllows): Grant =>
  what === 'run'
    ? { ...grant, commands: grant.commands + 1 }
    : { ...grant, others: { ...grant.others, [what]: (grant.others[what] ?? 0) + 1 } };
/** The title of the question: shorter words when the name does not fit whole, and only then a cut name, never a cut sign. */
const titleOf = (ferret: string, { name, sign, can }: WorkerCard): string => {
  const said = (does: string, computer: string): string => `${ferret} ${does} ${calledOf({ name: computer, sign })}`;
  const whole = said(wantsTo(can), name);
  if (whole.length <= TITLE_MAX) return whole;
  return said('asks for', clipAtWord(name, Math.max(1, TITLE_MAX - said('asks for', '').length)));
};

/**
 * WHO MAY RUN COMMANDS ON WHICH WORKER, as this side knows it.
 *
 * THE WORKER HOLDS THE GRANT and makes it from the owner's own signature. What is kept here is a note: with it, each command is asked the one
 * thing the worker can not know, whether the ferret that sends it is the one the owner said yes to or one that ferret started. A note the
 * worker knows nothing of opens nothing, and a note taken out ends the grant there.
 */
export class WorkerAccess {
  #ledger: Ledger = EMPTY_LEDGER;
  /** When each grant ends by the clock that only runs forward. */
  readonly #forwardEnd = new Map<string, number>();
  #turn: Promise<unknown> = Promise.resolve();
  #written: Promise<unknown> = Promise.resolve();
  #clock: Cancel = () => undefined;
  readonly #onEnd = new Set<(grant: Pick<Grant, 'worker' | 'ferret'>, because: string) => void>();

  constructor(
    private readonly ports: WorkerAccessPorts,
    private readonly log: CommandLog,
    readonly runs: Runs,
  ) {
    this.onEnd((grant, because) => {
      for (const run of this.runs.all())
        if (run.worker.id === grant.worker && run.grant === grant.ferret) run.endsBecause(because);
    });
  }

  /** For each kind of thing that runs under a yes: told when one is over, before the worker is. It may be told twice. */
  onEnd(listener: (grant: Pick<Grant, 'worker' | 'ferret'>, because: string) => void): Cancel {
    this.#onEnd.add(listener);
    return () => this.#onEnd.delete(listener);
  }

  /** Before any worker links: what it is told first is whose grants still run. What is asked for meanwhile waits for it. */
  async start(): Promise<void> {
    const gone = await this.#inTurn(async () => {
      const ledger = await this.ports.ledger.read();
      const over = await this.#goneMeanwhile(ledger.grants);
      this.#ledger = { ...ledger, grants: ledger.grants.filter(grant => !over.has(grant)) };
      for (const grant of this.#ledger.grants)
        this.#forwardEnd.set(this.#key(grant), this.ports.forwardMs() + grant.until - this.ports.nowMs());
      this.ports.commands.grantsOn(worker =>
        this.#ledger.grants
          .filter(grant => grant.worker === worker && this.#leftMs(grant) > 0)
          .map(grant => grant.ferret),
      );
      this.ports.commands.onOver((worker, ferret) => void this.#workerEnded(worker, ferret));
      return over;
    });
    this.#look();
    // They count no more already. The start of the daemon does not wait for what is written and told of it.
    if (gone.size > 0)
      void this.#inTurn(async () => {
        for (const [grant, by] of gone) await this.#end(grant, by);
      });
  }

  /**
   * The yeses whose phone or whose worker was taken away while nobody here listened: an older version of this program ran then, or this part
   * was off. When the list can not be read, each yes that came from a phone ends; one given at the machine itself came from none.
   */
  async #goneMeanwhile(grants: readonly Grant[]): Promise<ReadonlyMap<Grant, EndedBy>> {
    if (grants.length === 0) return new Map();
    const paired = await this.ports.paired().catch(error => {
      this.ports.warn(`the paired devices could not be looked at, so the yeses they gave end: ${String(error)}`);
      return undefined;
    });
    const gone = new Map<Grant, EndedBy>();
    for (const grant of grants)
      if (paired?.has(grant.worker) === false) gone.set(grant, 'worker');
      else if (grant.by !== undefined && paired?.has(grant.by) !== true)
        gone.set(grant, paired === undefined ? 'unseen' : 'device');
    return gone;
  }

  // ─── a ferret's side ───────────────────────────────────────────────────────────────────────────────────────────────

  mine(ferret: FerretId): MineAnswer {
    return {
      comingBack: this.#comingBack().map(({ name }) => name),
      workers: this.#linked().map(card => {
        const grant = this.#grantFor(ferret, card.id);
        if (grant !== undefined) return { ...card, stands: 'may' as const, at: grant.until };
        if (this.#waiting(ferret, card.id) !== undefined) return { ...card, stands: 'asked' as const };
        const no = this.#noFor(ferret, card.id);
        return no === undefined
          ? { ...card, stands: 'not-asked' as const }
          : { ...card, stands: 'no' as const, at: no.at };
      }),
    };
  }

  async ask(ferret: FerretId, request: AskRequest): Promise<AskAnswer> {
    return await this.#inTurn(async () => {
      const card = this.#find(request.worker);
      if ('sentence' in card) return card;
      // All a yes there can allow is covered, by its own or by one of a ferret above it, and enough is left. A ferret that needs much longer asks,
      // and a yes then sets the new end.
      const grants = card.can.map(each => this.#grantFor(ferret, card.id, each));
      const until = Math.min(...grants.map(grant => grant?.until ?? 0));
      if (grants.every(grant => grant !== undefined && this.#leftMs(grant) * 2 >= request.minutes * 60_000))
        return { kind: 'may', worker: card, until };
      const open = this.#waiting(ferret, card.id);
      if (open !== undefined) return { kind: 'asked', worker: card, ask: open.ask };
      const no = this.#noFor(ferret, card.id);
      if (no !== undefined)
        return refused(
          `The owner said no to commands on ${card.name} at ${clockTime(no.at)}. Do it another way, or ask again after ${clockTime(no.at + NO_LASTS_MS)}.`,
        );
      const why = line(request.why);
      const name = ferretInTitle(await this.ports.ferrets.name(ferret));
      const ask = await this.ports.asks.raise({
        ferret,
        once: this.ports.once(),
        title: titleOf(name, card),
        // One line of a notice. All of it stands below, and on the request in the app.
        why: clipAtWord(
          `For ${spanWords(request.minutes)}, as the user ${card.user} there. ${name} writes: ${why}`,
          160,
        ),
        context: [
          [`The computer: ${calledOf(card)}, where commands run as the user ${card.user}.`, itselfTold(card)]
            .filter(each => each !== undefined)
            .join(' '),
          card.reaches === ''
            ? 'You have not written what it reaches.'
            : `What it reaches, in your words: ${card.reaches}`,
          ...(allowsTold(card.can).length === 0 ? [] : [`A yes allows: ${allowsTold(card.can).join(' ')}`]),
          `For how long: ${spanWords(request.minutes)}`,
          `${name} writes: ${why}`,
        ].join('\n'),
        howToResolve:
          'Say yes with the passkey for worker computers, or no. If there are no buttons here, reload the page to answer this.',
      });
      await this.#save({
        ...this.#ledger,
        asks: [
          ...this.#ledger.asks,
          { ask, ferret, worker: card, minutes: request.minutes, why, askedAt: this.ports.nowMs() },
        ],
      });
      return { kind: 'asked', worker: card, ask };
    });
  }

  async run(ferret: FerretId, request: RunRequest): Promise<RunAnswer> {
    const known = this.runs.get(request.id);
    // The same id from the same ferret is its own second try.
    if (known !== undefined)
      return known.ferret === ferret
        ? { kind: 'running', run: known.id, worker: known.worker.name }
        : refused('That run belongs to another ferret.');
    const under = this.under(ferret, request.worker, 'run');
    if ('sentence' in under) return under;
    const { worker, grant } = under;
    const { name } = worker;
    const command = writtenWords(request.argv);
    const run = new Run(
      request.id,
      ferret,
      grant.ferret,
      { id: worker.id, name },
      commandLine(command),
      this.ports.nowMs(),
      request.keep === true,
      { after: this.ports.after, redaction: this.ports.redaction },
    );
    // From here on a second try finds this one.
    this.runs.add(run);
    const not = async (sentence: string): Promise<RunAnswer> => {
      this.runs.drop(run);
      return refused(sentence);
    };
    if (holdsPlace([...request.argv, request.dir ?? '']))
      return await not('No stored secret goes to a worker computer, so ${secret:…} is not filled in there.');
    const names = await this.secretsIn([...request.argv, request.dir ?? '']);
    if (names === undefined) return await not('The stored secrets could not be read, so nothing was sent.');
    if (names.length > 0)
      return await not(
        `That command holds the stored secret ${names.join(', ')}. No stored secret goes to a worker computer.`,
      );
    try {
      await this.log.add(worker.id, {
        format: 2,
        line: 'sent',
        run: run.id,
        at: run.at,
        ferret,
        ferretName: await this.ports.ferrets.name(ferret),
        grant: grant.ferret,
        command,
        ...(request.dir === undefined ? {} : { dir: request.dir }),
      });
    } catch (error) {
      this.ports.warn(`a command for a worker could not be written down: ${String(error)}`);
      return await not('The command could not be written down, so it was not sent.');
    }
    const sent = this.ports.commands.run(
      worker.id,
      {
        id: run.id,
        ferret: grant.ferret,
        argv: request.argv,
        ...(request.dir === undefined ? {} : { dir: request.dir }),
      },
      { output: (fd, bytes) => run.output(fd, bytes) },
      // The last look, with nothing between it and the sending.
      () => this.still(ferret, worker.id, 'run'),
    );
    run.runs(sent, end => {
      this.runs.over(run);
      void this.log
        .add(worker.id, { format: 2, line: 'over', run: run.id, at: this.ports.nowMs(), end })
        .catch(error => this.ports.warn(`the end of a command could not be written down: ${String(error)}`));
    });
    this.counted(grant, 'run');
    return { kind: 'running', run: run.id, worker: name };
  }

  /** The computer a ferret means and the grant its `what` goes under there, or why there is none. */
  under(
    ferret: FerretId,
    reference: string,
    what: YesAllows,
  ): { readonly worker: WorkerCard; readonly grant: Pick<Grant, 'ferret' | 'worker'> } | ReturnType<typeof refused> {
    const worker = this.#find(reference);
    if ('sentence' in worker) return worker;
    const grant = this.#grantFor(ferret, worker.id, what);
    return grant === undefined ? refused(this.#noGrant(ferret, worker, what)) : { worker, grant };
  }

  /** One more was sent under it: the line at its end in the security log says how many. */
  counted(grant: Pick<Grant, 'ferret' | 'worker'>, what: YesAllows): void {
    void this.#inTurn(async () => {
      await this.#save({
        ...this.#ledger,
        grants: this.#ledger.grants.map(each => (this.#key(each) === this.#key(grant) ? oneMore(each, what) : each)),
      });
    });
  }

  /** The last look, with nothing between it and the sending. */
  still(ferret: FerretId, worker: string, what: YesAllows): boolean {
    return this.#grantFor(ferret, worker, what) !== undefined;
  }

  /** A run that `ferret` may read or stop: its own, or one of a ferret it started. */
  runOf(ferret: FerretId, id: string): Run | undefined {
    const run = this.runs.get(id);
    return run !== undefined && this.ports.ferrets.belongs(ferret, run.ferret) ? run : undefined;
  }

  runsOf(ferret: FerretId): RunsAnswer {
    return {
      runs: this.runs
        .all()
        .filter(run => this.ports.ferrets.belongs(ferret, run.ferret))
        .map(run => ({
          run: run.id,
          worker: run.worker.name,
          command: run.command,
          at: run.at,
          over: run.end !== undefined,
        })),
    };
  }

  // ─── the owner's side ──────────────────────────────────────────────────────────────────────────────────────────────

  async view(): Promise<ViewAnswer> {
    const workers = this.#linked();
    const names = new Map<string, string>();
    for (const { ferret } of [...this.#ledger.asks, ...this.#ledger.grants])
      if (!names.has(ferret)) names.set(ferret, await this.ports.ferrets.name(ferret));
    return {
      workers,
      noPages: Object.fromEntries(
        workers.flatMap(({ id }) => {
          const why = this.#noPages(id);
          return why === undefined ? [] : [[id, why]];
        }),
      ),
      asks: this.#ledger.asks.map(({ worker, ...ask }) => {
        const now = workers.find(({ id }) => id === worker.id);
        return {
          ...ask,
          ferretName: names.get(ask.ferret) as string,
          worker: now ?? worker,
          connected: now !== undefined,
        };
      }),
      grants: this.#ledger.grants
        .filter(grant => this.#leftMs(grant) > 0)
        .map(({ by: _by, commands: _commands, others: _others, ...grant }) => ({
          ...grant,
          ferretName: names.get(grant.ferret) as string,
        })),
    };
  }

  async commandsOn(worker: string, before?: string): Promise<CommandsAnswer> {
    return await this.log.rows(worker, COMMANDS_PAGE, before);
  }

  /** A press on a card: the worker draws a number for it. */
  async askPress(ask: string, press: string): Promise<PressAnswer> {
    const open = this.#ledger.asks.find(each => each.ask === ask);
    return open === undefined ? refused('This was answered already.') : await this.workerPress(open.worker.id, press);
  }

  async workerPress(worker: string, press: string): Promise<PressAnswer> {
    const said = await this.ports.commands.number(worker, press);
    if (said.kind !== 'ok') return refused(said.sentence);
    const { number, name, user, reaches } = said;
    // As the worker says them, sign for sign: these are the words the page shows and has signed.
    return { kind: 'number', number, worker: { id: worker, name, user, reaches } as WorkerSays };
  }

  async answer(ask: string, answer: AnswerRequest, actor: AuditActor): Promise<Answered> {
    return await this.#inTurn(async () => {
      const open = this.#ledger.asks.find(each => each.ask === ask);
      if (open === undefined) return { kind: 'gone' };
      if (answer.say === 'no') {
        await this.#no(open, actor);
        await this.ports.asks.close(ask, 'refused', 'You said no.');
        return { kind: 'no' };
      }
      const { press, minutes, proof, allows } = answer;
      const { ferret, why, worker } = open;
      const said = await this.ports.commands.yes(worker.id, {
        press,
        ferret,
        minutes,
        why,
        proof,
        ...(allows === undefined ? {} : { allows }),
      });
      if (said.kind !== 'ok') {
        // No answer came: it may hold one all the same, and this side knows nothing of it.
        if (said.kind === 'lost' && this.#grantOf(ferret, worker.id) === undefined)
          this.ports.commands.over(worker.id, ferret);
        return notTaken(said);
      }
      const now = this.ports.nowMs();
      const lasts = Math.min(said.leftMs, minutes * 60_000);
      const older = this.#grantOf(ferret, worker.id);
      const grant: Grant = {
        ferret,
        worker: worker.id,
        workerName: worker.name,
        why,
        allows: [...(allows ?? (['run'] as const))],
        others: older?.others ?? {},
        since: older?.since ?? now,
        until: now + lasts,
        commands: older?.commands ?? 0,
        ...(actor.kind === 'device' && actor.deviceId !== undefined
          ? { by: actor.deviceId as Grant['by'] & string }
          : {}),
      };
      this.#forwardEnd.set(this.#key(grant), this.ports.forwardMs() + lasts);
      await this.#save({
        ...this.#ledger,
        asks: this.#ledger.asks.filter(each => each !== open),
        grants: [...this.#ledger.grants.filter(each => each !== older), grant],
        nos: this.#ledger.nos.filter(no => no.ferret !== ferret || no.worker !== worker.id),
      });
      this.#look();
      await this.#secure({
        event: WORKER_AUDIT.allowed,
        actor,
        subject: worker.name,
        outcome: 'succeeded',
        detail: { ferret, worker: worker.id, minutes, allows: allowsNamed(grant.allows) },
      });
      await this.ports.asks.close(ask, 'approved', `You said yes, until ${clockTime(grant.until)}.`);
      await this.#tell(
        ferret,
        `The owner said yes: you, and the ferrets you start, may ${allowsDoing(grant.allows)} on ${line(worker.name)} until ${clockTime(grant.until)}. ` +
          `fy remote run ${typedFor(worker)} -- <command>`,
      );
      return { kind: 'allowed', until: grant.until };
    });
  }

  async reaches(
    worker: string,
    change: { readonly press: string; readonly next: string; readonly proof: Proof },
  ): Promise<ReachesAnswer> {
    const said = await this.ports.commands.reaches(worker, change);
    if (said.kind !== 'ok') return notTaken(said);
    this.ports.changed();
    return { kind: 'kept' };
  }

  /** The owner takes a yes back. It needs no passkey: it only takes away. */
  async endFor(worker: string, ferret: string, actor: AuditActor): Promise<boolean> {
    // What runs there ends now. Only the paper waits its turn, behind a yes that may still be on its way.
    const now = this.#grantOf(ferret, worker);
    if (now !== undefined) this.#endThere(now, 'owner');
    return await this.#inTurn(async () => {
      const grant = this.#grantOf(ferret, worker);
      if (grant === undefined) return false;
      // Once more, for what came in between: a yes, a command, or a link that was away when the word above was sent.
      this.#endThere(grant, 'owner');
      await this.#takeOff(grant, 'owner', actor);
      return true;
    });
  }

  // ─── what ends it ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** A paired device was taken away: a worker with all it had, or a phone with the yeses it gave. */
  async deviceGone(device: string): Promise<void> {
    const by = (grant: Grant): EndedBy | undefined =>
      grant.worker === device ? 'worker' : grant.by === device ? 'device' : undefined;
    this.#endNow(by);
    await this.#inTurn(async () => {
      for (const grant of this.#ledger.grants) {
        const ended = by(grant);
        if (ended !== undefined) await this.#end(grant, ended);
      }
      for (const ask of this.#ledger.asks)
        if (ask.worker.id === device) await this.#withdraw(ask, 'That computer was taken away.');
    });
  }

  async ferretChanged(ferret: string): Promise<void> {
    const concerned = [...this.#ledger.asks, ...this.#ledger.grants].some(each => each.ferret === ferret);
    if (!concerned) return;
    // Its crash, a restart and a move onto another login are no end: it comes back and goes on.
    if ((await this.ports.ferrets.stands(ferret as FerretId)) === 'here') return;
    this.#endNow(grant => (grant.ferret === ferret ? 'ferret' : undefined));
    await this.#inTurn(async () => {
      for (const grant of this.#ledger.grants) if (grant.ferret === ferret) await this.#end(grant, 'ferret');
      for (const ask of this.#ledger.asks)
        if (ask.ferret === ferret) await this.#withdraw(ask, 'The ferret that asked has ended.');
    });
  }

  /** Some question changed: one of ours that is closed there, and not by us, was put away without a yes. */
  async asksChanged(ask?: string): Promise<void> {
    for (const open of this.#ledger.asks) {
      if (ask !== undefined && ask !== open.ask) continue;
      if (await this.ports.asks.open(open.ask)) continue;
      await this.#inTurn(async () => {
        if (this.#ledger.asks.includes(open)) await this.#no(open);
      });
    }
  }

  async #workerEnded(worker: string, ferret: string): Promise<void> {
    // The one it speaks of is the one that stands NOW: a yes that is being taken while this waits its turn is a newer one.
    const until = this.#grantOf(ferret, worker)?.until;
    if (until === undefined) return;
    await this.#inTurn(async () => {
      const held = this.#grantOf(ferret, worker);
      const grant = held?.until === until ? held : undefined;
      // The worker's clock may be a moment ahead of this one.
      if (grant !== undefined) await this.#end(grant, this.#leftMs(grant) > 5_000 ? 'restart' : 'time');
    });
  }

  /** Ends what is over now, and wakes again when the next one is. */
  #look(): void {
    this.#clock();
    const next = Math.min(LOOK_EVERY_MS, ...this.#ledger.grants.map(grant => Math.max(0, this.#leftMs(grant))));
    this.#clock = this.ports.after(next, () => {
      void (async () => {
        await this.#inTurn(async () => {
          for (const grant of this.#ledger.grants) if (this.#leftMs(grant) <= 0) await this.#end(grant, 'time');
        });
        for (const ferret of new Set([...this.#ledger.asks, ...this.#ledger.grants].map(each => each.ferret)))
          await this.ferretChanged(ferret);
        await this.asksChanged();
      })()
        .catch(error => this.ports.warn(`the grants on worker computers could not be looked at: ${String(error)}`))
        .finally(() => this.#look());
    });
  }

  /** What runs there ends now. Only the paper waits its turn, behind a yes that may still be on its way. */
  #endNow(why: (grant: Grant) => EndedBy | undefined): void {
    for (const grant of this.#ledger.grants) {
      const by = why(grant);
      if (by !== undefined) this.#endThere(grant, by);
    }
  }

  #endThere(grant: Grant, by: EndedBy): void {
    for (const told of this.#onEnd)
      try {
        told(grant, ENDED[by]);
      } catch (error) {
        // The worker is told in any case: what ends there ends everything here, too.
        this.ports.warn(`something under a yes for a worker could not be told of its end: ${String(error)}`);
      }
    this.ports.commands.over(grant.worker, grant.ferret);
  }

  async #end(grant: Grant, by: EndedBy): Promise<void> {
    // First what runs there, then the paper. Away, the worker hears at its next link that this one is not named any more.
    this.#endThere(grant, by);
    await this.#takeOff(grant, by);
  }

  async #takeOff(grant: Grant, by: EndedBy, actor?: AuditActor): Promise<void> {
    const key = this.#key(grant);
    this.#ledger = { ...this.#ledger, grants: this.#ledger.grants.filter(each => this.#key(each) !== key) };
    this.#forwardEnd.delete(key);
    await this.#save(this.#ledger);
    await this.#secure({
      event: WORKER_AUDIT.ended,
      ...(actor === undefined ? {} : { actor }),
      subject: grant.workerName,
      outcome: 'succeeded',
      detail: {
        ferret: grant.ferret,
        worker: grant.worker,
        commands: grant.commands,
        ...(grant.others.terminal === undefined ? {} : { terminals: grant.others.terminal }),
        ...(grant.others.page === undefined ? {} : { pages: grant.others.page }),
        reason: ENDED[by],
      },
    });
    if (by !== 'time' && by !== 'ferret')
      await this.#tell(
        grant.ferret,
        `You may not ${allowsDoing(grant.allows)} on ${line(grant.workerName)} any more. ${ENDED[by]}${by === 'restart' ? ' Ask anew if you still need it.' : ''}`,
      );
  }

  async #no(ask: Waiting, actor?: AuditActor): Promise<void> {
    const at = this.ports.nowMs();
    await this.#save({
      ...this.#ledger,
      asks: this.#ledger.asks.filter(each => each !== ask),
      nos: [
        ...this.#ledger.nos.filter(no => no.at + NO_LASTS_MS > at),
        { ferret: ask.ferret, worker: ask.worker.id, at },
      ],
    });
    await this.#secure({
      event: WORKER_AUDIT.refused,
      ...(actor === undefined ? {} : { actor }),
      subject: ask.worker.name,
      outcome: 'refused',
      detail: { ferret: ask.ferret, worker: ask.worker.id },
    });
    await this.#tell(
      ask.ferret,
      `The owner said no to commands on ${line(ask.worker.name)}. Do it another way, or say what you can not do.`,
    );
  }

  async #withdraw(ask: Waiting, note: string): Promise<void> {
    await this.#save({ ...this.#ledger, asks: this.#ledger.asks.filter(each => each !== ask) });
    await this.ports.asks.close(ask.ask, 'withdrawn', note);
  }

  // ─── small things ──────────────────────────────────────────────────────────────────────────────────────────────────

  readonly #key = (grant: Pick<Grant, 'ferret' | 'worker'>): string => `${grant.worker} ${grant.ferret}`;

  /** By the earlier of two clocks: one can be put back, the other stands still while the computer sleeps. */
  #leftMs(grant: Grant): number {
    const forward = this.#forwardEnd.get(this.#key(grant)) ?? 0;
    return Math.min(grant.until - this.ports.nowMs(), forward - this.ports.forwardMs());
  }

  #grantOf(ferret: string, worker: string): Grant | undefined {
    return this.#ledger.grants.find(grant => grant.ferret === ferret && grant.worker === worker);
  }

  /** The grant a ferret runs under on a worker: its own, or that of a ferret above it. Asked at every command; the longest one counts. With `what`, only one that covers it. */
  #grantFor(ferret: FerretId, worker: string, what?: YesAllows): Grant | undefined {
    return this.#ledger.grants
      .filter(
        grant =>
          grant.worker === worker &&
          (what === undefined || grant.allows.includes(what)) &&
          this.#leftMs(grant) > 0 &&
          this.ports.ferrets.belongs(grant.ferret, ferret),
      )
      .sort((a, b) => b.until - a.until)[0];
  }

  #waiting(ferret: FerretId, worker: string): Waiting | undefined {
    return this.#ledger.asks.find(ask => ask.ferret === ferret && ask.worker.id === worker);
  }

  /** A No stands for the ferret that asked and for the ones it started. */
  #noFor(ferret: FerretId, worker: string): Ledger['nos'][number] | undefined {
    return this.#ledger.nos.find(
      no =>
        no.worker === worker &&
        no.at + NO_LASTS_MS > this.ports.nowMs() &&
        this.ports.ferrets.belongs(no.ferret, ferret),
    );
  }

  #noGrant(ferret: FerretId, { id: worker, name, can }: WorkerCard, what: YesAllows): string {
    const noPages = what === 'page' ? this.#noPages(worker) : undefined;
    if (!can.includes(what) && noPages !== undefined) return `${name}: ${noPages}`;
    if (!can.includes(what))
      return `The worker on ${name} takes no ${allowsNamed([what])} yet: it has to be updated there, and started again.`;
    if (this.#waiting(ferret, worker) !== undefined)
      return `The owner has not answered yet whether you may run commands on ${name}. You are told when they have.`;
    const no = this.#noFor(ferret, worker);
    if (no !== undefined) return `The owner said no to commands on ${name} at ${clockTime(no.at)}.`;
    const may =
      what === 'run'
        ? `You may not run commands on ${name}.`
        : `The owner's yes for ${name} covers no ${allowsNamed([what])}.`;
    return `${may} Ask the owner: fy remote ask ${name} --for 4h --why "<what you need it for>"`;
  }

  /**
   * The connected computers, each under the name it was ADDED with. A name is text a worker chooses, so by what one calls itself today nobody
   * finds it: one in wrong hands would be asked under the name of another. One that was not added is none.
   */
  #known(): readonly { readonly card: WorkerCard; readonly relay: boolean }[] {
    const known = this.ports.commands.workers().flatMap(({ id, name: itself, user, reaches, relay, can }) => {
      const name = this.ports.addedAs(id);
      return name === undefined
        ? []
        : [
            {
              id,
              name: line(name),
              itself: line(itself),
              user: line(user),
              reaches: line(reaches),
              // Commands are what every worker here takes; of the rest, what this version knows.
              can: [...allowsKnown(['run', ...can])],
              relay,
            },
          ];
    });
    const names = ({ name, itself }: Pick<WorkerCard, 'name' | 'itself'>) => [name.toLowerCase(), itself.toLowerCase()];
    return known.map(({ relay, ...worker }) => {
      const twin = known.some(
        other => other.id !== worker.id && names(other).some(name => names(worker).includes(name)),
      );
      const id = worker.id as WorkerCard['id'];
      return { relay, card: { ...worker, id, ...(twin ? { sign: id.slice(-SIGN_LENGTH) } : {}) } };
    });
  }

  #noPages(worker: string): string | undefined {
    return noPagesTold(this.ports.commands.workers().find(({ id }) => id === worker)?.can ?? []);
  }

  #linked(): WorkerCard[] {
    return this.#known()
      .filter(({ relay }) => relay)
      .map(({ card }) => card);
  }

  #comingBack(): readonly { readonly id: string; readonly name: string }[] {
    return this.ports.commands.comingBack().flatMap(({ id }) => {
      const name = this.ports.addedAs(id);
      return name === undefined ? [] : [{ id, name: line(name) }];
    });
  }

  /** A linked worker by its device id, or by the name it was added under when exactly one has it. */
  #find(reference: string): WorkerCard | ReturnType<typeof refused> {
    const linked = this.#linked();
    const wanted = reference.trim().toLowerCase();
    const meant = ({ id, name }: { readonly id: string; readonly name: string }): boolean =>
      id === reference || name.toLowerCase() === wanted;
    const [found, ...more] = linked.filter(meant);
    if (found !== undefined && more.length === 0) return found;
    if (found !== undefined)
      return refused(
        `More than one computer is called ${reference}. Name it by its id: ${[found, ...more].map(({ id }) => id).join(', ')}.`,
      );
    if (this.#known().some(({ card, relay }) => !relay && meant(card)))
      return refused(`${reference} did not come through the relay, and commands are sent on no other link.`);
    const back = this.#comingBack().find(meant);
    if (back !== undefined) return refused(comingBackTold(back.name));
    if (linked.length === 0) return refused('No worker computer that takes commands is connected.');
    // Said by name, or the ferret guesses: the one it has in mind may be this one or another.
    const only = linked.filter(({ itself }) => itself.toLowerCase() === wanted).map(({ name }) => name);
    return refused(
      `No worker computer called ${reference} is connected.${only.length === 0 ? '' : ` ${only.join(', ')} only calls itself so today.`} Connected: ${linked.map(({ name }) => name).join(', ')}.`,
    );
  }

  /** The names of the stored secrets that stand in these words; `undefined` when that can not be said. */
  async secretsIn(words: readonly string[]): Promise<readonly string[] | undefined> {
    try {
      return await this.ports.redaction(
        async scope => await scope.secretNamesIn?.(new TextEncoder().encode(words.join('\n'))),
      );
    } catch {
      return undefined;
    }
  }

  async #tell(ferret: string, text: string): Promise<void> {
    await this.ports.asks
      .tell(ferret as FerretId, text, this.ports.once())
      .catch(error => this.ports.warn(`a ferret could not be told about its worker computer: ${String(error)}`));
  }

  async #secure(entry: Parameters<WorkerAccessPorts['security']>[0]): Promise<void> {
    await this.ports
      .security({ ...entry, subject: clipAtWord(line(entry.subject), 160) || 'a worker computer' })
      .catch(error => this.ports.warn(`the security log could not be written: ${String(error)}`));
  }

  /** What is in memory counts at once; the file follows in order. A file that can not be written is said and changes nothing that runs. */
  async #save(ledger: Ledger): Promise<void> {
    this.#ledger = ledger;
    this.#written = this.#written
      .then(() => this.ports.ledger.write(ledger))
      .catch(error => {
        this.ports.warn(`the grants on worker computers could not be written: ${String(error)}`);
      });
    await this.#written;
    this.ports.changed();
  }

  /** One change at a time, so two presses never make two grants or two questions. */
  async #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#turn.then(work, work);
    this.#turn = mine.catch(() => undefined);
    return await mine;
  }
}
