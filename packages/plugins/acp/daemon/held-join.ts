import type { FerretId } from '@ferretry/kernel/contract';
import type { HeldPipe } from '@ferretry/plugin-terminals/contract';
import { milliseconds } from '@ferretry/std';
import type { AcpRun, RunJournal } from '../contract/index.ts';
import { type HeldLine, HeldAgentChild, RunSteps } from './adapters/held-agent.ts';
import type { ChildEvents } from './adapters/child.ts';
import { endBlind, endThen, ferretOfHandle, liveOfRun, otherFormat, SAID, SIGN_WAIT_MS } from './held-runs.ts';
import { AskDesk, type AskDeskPorts } from './lib/ask-desk.ts';
import type { AcpDeps, Live } from './runner.ts';

/** What the join needs of the runner it joins for: the runner's own pieces, handed over as functions. */
export interface JoinHost {
  readonly events: (live: Live) => ChildEvents;
  readonly askPorts: (live: () => Live) => AskDeskPorts;
  readonly commitFailed: (ferret: FerretId, error?: unknown) => void;
  readonly stepEnd: (live: Live, line: HeldLine) => Promise<void>;
  /** The joined agent is the ferret's live one from here: the runner's lists hold it. */
  readonly register: (live: Live) => void;
  readonly resumePrompt: (live: Live, keeper: HeldAgentChild, id: number) => Promise<void>;
  readonly unsure: (live: Live) => void;
  readonly startPrompt: (live: Live, text: string) => void;
}

/**
 * THE BOOT'S JOIN of every held run, and what every door of the runner waits for: each ferret's doors wait for that ferret's own
 * join and for no other's. A join that failed is never "gone": the ferret stays in `stuck` until its agent is proved ended.
 */
export class HeldJoins {
  readonly #joins = new Map<FerretId, Promise<void>>();
  #booted: Promise<void> | undefined;
  /** Ferrets whose held agent could not be proved gone, with the run as it was (when it could be read). */
  readonly stuck = new Map<FerretId, AcpRun | undefined>();
  /** The runs could not be listed: nobody is called gone and nothing is started until they can be. */
  unlisted = false;

  constructor(
    private readonly deps: AcpDeps,
    private readonly host: JoinHost,
  ) {}

  /** A door of the runner: waits for the boot's join of THAT ferret (a handle names it), never for another's. */
  async ready(whose: string | undefined): Promise<void> {
    if (this.#booted === undefined) return;
    await this.#booted;
    const ferret =
      whose === undefined
        ? undefined
        : this.#joins.has(whose as FerretId)
          ? (whose as FerretId)
          : ferretOfHandle(whose);
    if (ferret !== undefined) await this.#joins.get(ferret);
  }

  /** Boot: every run on the disk is joined. */
  boot(): void {
    const journals = this.deps.held?.journals;
    if (journals === undefined) return;
    const listed = (): Promise<void> =>
      journals.list().then(
        ferrets => {
          this.unlisted = false;
          for (const ferret of ferrets)
            this.#joins.set(
              ferret,
              this.#join(ferret).catch(() => {
                // A join that broke is never "gone": nothing is started beside the agent until it is proved ended.
                this.stuck.set(ferret, undefined);
              }),
            );
        },
        () => {
          // The run folder cannot be read: not "no runs". Asked again in a moment.
          this.unlisted = true;
          this.deps.clock.after(milliseconds(5_000), () => void listed());
        },
      );
    this.#booted = listed();
  }

  async #join(ferret: FerretId): Promise<void> {
    const held = this.deps.held;
    if (held === undefined) return;
    const opened = await held.journals.open(ferret).catch(() => ({ kind: 'unreadable' }) as const);
    if (opened.kind === 'none') return;
    if (opened.kind !== 'open')
      return this.#ended(ferret, undefined, await endBlind(this.deps, ferret, SAID[opened.kind]));
    const { journal, secrets } = opened;
    const run = journal.run;
    const found = await held
      .pipes()
      ?.reattach(ferret, { generation: run.generation, offset: run.place })
      .catch(() => undefined);
    if (found === undefined || !found.ok) {
      this.stuck.set(ferret, run);
      return;
    }
    const target = found.value;
    if (target === undefined)
      return this.#ended(ferret, run, await endThen(this.deps, ferret, journal, SAID.gone, false));
    if (target.kind === 'other-format') return this.#ended(ferret, run, await otherFormat(this.deps, ferret, journal));
    if (target.kind === 'erased')
      return this.#ended(ferret, run, await endThen(this.deps, ferret, journal, SAID.erased, true));
    await this.#adopt(ferret, journal, secrets, target);
  }

  /** A join that could not prove the agent gone leaves nothing to start beside it. */
  #ended(ferret: FerretId, run: AcpRun | undefined, result: 'ended' | 'stuck'): void {
    if (result === 'stuck') this.stuck.set(ferret, run);
  }

  /** The agent is there and is ours to read again: its door is open from here. */
  async #adopt(ferret: FerretId, journal: RunJournal, secrets: readonly string[], pipe: HeldPipe): Promise<void> {
    const { clock } = this.deps;
    const run = journal.run;
    if (pipe.pid !== run.pid || pipe.start !== run.start) {
      // Another agent than the run names: this one is ended first, proved; not proved = nothing more happens to it.
      const stopped = await pipe.stop().catch(() => undefined);
      if (stopped?.ok !== true) {
        this.stuck.set(ferret, run);
        return;
      }
      return this.#ended(ferret, run, await endThen(this.deps, ferret, journal, SAID.unreadable, false));
    }
    const toolIds = await this.deps.transcripts.toolIds(ferret).catch(() => undefined);
    if (toolIds === undefined) {
      await pipe.detach().catch(() => undefined);
      this.stuck.set(ferret, run);
      return;
    }
    const life = run.life + 1;
    const steps = new RunSteps(error => this.host.commitFailed(ferret, error));
    steps.attach(journal);
    // The new life is on the disk before any number of it is used.
    steps.change(current => ({ ...current, life }));
    await steps.commit();
    let live!: Live;
    live = liveOfRun(
      run,
      steps,
      secrets,
      toolIds.correlate,
      await this.deps.transcripts.highSeq(run.transcript),
      new AskDesk(
        this.host.askPorts(() => live),
        run.asks,
      ),
    );
    const keeper = new HeldAgentChild(pipe, this.host.events(live), clock, life, run.place);
    live.keeper = keeper;
    live.child = keeper;
    // Nothing is read until the join is whole. The end of the open prompt may lie in the output already: read before anybody waits for its
    // number, it is an answer of an earlier life and dropped, and the ferret would work for ever.
    keeper.hold();
    try {
      keeper.steps(
        line => this.host.stepEnd(live, line),
        () => live.steps?.gather(true),
      );
      this.host.register(live);
      await this.deps.ends?.began(ferret, { pid: pipe.pid }).catch(() => undefined);
      this.deps.log.info('a held ACP agent was joined', { ferret, life });
      // A question whose answer was on its way when the daemon went: the card says so, and nothing is sent by itself.
      live.desk.reopen();
      // A question of an app call that was open over the restart: the call died with the old daemon, nobody waits for its card.
      live.desk.extensionEnded();
      if (run.prompt !== undefined) {
        const running = this.host.resumePrompt(live, keeper, run.prompt.id).finally(() => {
          if (live.prompting === running) live.prompting = undefined;
        });
        live.prompting = running;
        clock.after(milliseconds(this.deps.held?.signWaitMs ?? SIGN_WAIT_MS), () => this.host.unsure(live));
      } else {
        const next = live.queue.shift();
        if (next !== undefined) this.host.startPrompt(live, next);
      }
    } finally {
      // Also after a throw: the end of the agent is heard behind the same door.
      keeper.release();
    }
  }
}
