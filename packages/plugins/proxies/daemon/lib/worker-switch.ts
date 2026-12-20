import type { AuditDraft } from '@ferretry/core-gate/contract';
import type { Log } from '@ferretry/kernel/contract';
import type { RemoteOpen, RemoteProcess, RemotesApi } from '@ferretry/plugin-remotes/contract';
import {
  type MachineSwitch,
  type PoolEntry,
  type ProxyResolution,
  WORKER_SWITCH_SCOPES,
  WORKER_SWITCH_SENT,
  WORKER_SWITCH_VERSION,
  type WorkerSwitch,
  WorkerSwitchSentDetailSchema,
  workerApprovalMatches,
} from '../../contract/index.ts';

export interface WorkerSwitchPorts {
  readonly remotes: () => Pick<RemotesApi, 'linked' | 'open' | 'retireProxy'> | undefined;
  readonly machine: () => MachineSwitch;
  readonly entry: (name: string) => PoolEntry | undefined;
  readonly resolve: (name: string) => Promise<ProxyResolution | undefined>;
  /** Gate's audit, when there is one: a sign-in is never sent to another machine without it. */
  readonly audit: () => ((draft: AuditDraft) => Promise<void>) | undefined;
  readonly log: Log;
}

interface Held {
  readonly channel: RemoteProcess;
  /** The text it was opened with: a sign-in is held in memory a second time, so it is compared and never logged. */
  readonly source: string;
  readonly linkToken?: object;
}

const scope = [...WORKER_SWITCH_SCOPES];

/**
 * THE WORKER PROXY SWITCH, daemon half (docs/proxies.md, "Worker machines"): while `machine.via` names a proxy, every linked worker
 * that offers `proxy` holds one `proxy` channel whose launch text says which, so the browser profiles it runs go through that proxy.
 * The channel IS the switch: closing it (switch off, a different proxy, the link dropping) takes the switch off that machine.
 *
 * It fails closed on the daemon's side: a proxy it cannot hand over (a secret missing, no way to record the sign-in's sending) is
 * pushed as `blocked`, which makes the worker refuse inherited browsers even with `onDown: direct`. Every changed policy
 * first closes admission and retires the old policy on its exact link, before resolving or auditing a replacement.
 */
export class WorkerSwitchPusher {
  readonly #held = new Map<string, Held>();
  /** One counter per worker: a push that finds it moved on while it waited was superseded and takes nothing. */
  readonly #turn = new Map<string, number>();
  #generation = 0;
  #closed = false;

  constructor(private readonly ports: WorkerSwitchPorts) {}

  /** Every linked worker that offers `proxy` is brought in line; one that no longer links or offers it is forgotten. */
  async syncAll(): Promise<void> {
    this.#generation += 1;
    const linked = this.ports.remotes()?.linked() ?? [];
    const live = new Set(linked.map(worker => worker.id));
    for (const id of [...this.#held.keys()]) if (!live.has(id)) this.#drop(id);
    await Promise.all(linked.map(async worker => await this.sync(worker)));
  }

  async sync(worker: {
    readonly id: string;
    readonly name?: string;
    readonly capabilities: readonly string[];
    readonly linkToken?: object;
  }): Promise<void> {
    if (this.#closed) return;
    if (!worker.capabilities.includes('proxy')) return;
    const snapshot = () => JSON.stringify([this.ports.machine(), this.ports.entry(this.ports.machine().via)]);
    const machine = snapshot();
    const held = this.#held.get(worker.id);
    if (held?.source === machine && held.linkToken === worker.linkToken) return;
    const turn = (this.#turn.get(worker.id) ?? 0) + 1;
    this.#turn.set(worker.id, turn);
    const generation = this.#generation;
    const current = () =>
      !this.#closed && generation === this.#generation && this.#turn.get(worker.id) === turn && snapshot() === machine;
    // This call synchronously closes daemon admission; its acknowledgment proves the worker dropped the old policy too.
    const previousEnded = this.ports.remotes()?.retireProxy?.(worker.id, worker.linkToken);
    this.#drop(worker.id);
    try {
      await previousEnded;
      if (!current()) return;
      const wanted = await this.#switch(worker, turn);
      if (!current()) return;
      const { text, signsIn } = wanted;
      const audit = this.ports.audit();
      const remotes = this.ports.remotes();
      if (remotes === undefined) return;
      const opened: RemoteOpen = await remotes.open(worker.id, 'proxy', text, {
        byId: true,
        ...(worker.linkToken === undefined ? {} : { linkToken: worker.linkToken }),
        current,
        ...(signsIn && audit !== undefined
          ? {
              before: async (id: string) => {
                if (!current() || !this.#approved(id)) throw new Error('approval changed');
                await audit({
                  event: WORKER_SWITCH_SENT,
                  actor: { kind: 'host' },
                  outcome: 'succeeded',
                  detail: WorkerSwitchSentDetailSchema.parse({ worker: id, proxy: this.ports.machine().via }),
                });
                if (!current() || !this.#approved(id)) throw new Error('approval changed');
              },
            }
          : {}),
      });
      if (!opened.ok) {
        if (this.#turn.get(worker.id) === turn) this.#drop(worker.id);
        this.ports.log.warn('a worker would not take the proxy switch', { worker: worker.id, why: 'refused' });
        return;
      }
      const { process: channel } = opened;
      if (!current()) {
        channel.close();
        return;
      }
      const old = this.#held.get(worker.id);
      const mine: Held = {
        channel,
        source: machine,
        ...(worker.linkToken === undefined ? {} : { linkToken: worker.linkToken }),
      };
      this.#held.set(worker.id, mine);
      old?.channel.close();
      void channel.ended.then(() => {
        if (this.#held.get(worker.id) === mine) this.#held.delete(worker.id);
      });
    } catch (reason) {
      if (this.#turn.get(worker.id) === turn) this.#drop(worker.id);
      this.ports.log.warn('the proxy switch could not be pushed to a worker', {
        worker: worker.id,
        why: reason instanceof Error ? reason.name : 'unknown',
      });
    }
  }

  /** Lets every held switch go (the daemon is stopping). */
  close(): void {
    this.#closed = true;
    this.#generation += 1;
    for (const id of [...this.#held.keys()]) this.#drop(id);
  }

  #drop(id: string): void {
    const held = this.#held.get(id);
    this.#held.delete(id);
    held?.channel.close();
  }

  #approved(worker: string): boolean {
    const { via, workerApprovals } = this.ports.machine();
    return (workerApprovals ?? []).some(approval =>
      workerApprovalMatches(approval, worker, via, this.ports.entry(via)),
    );
  }

  /** Every link receives an explicit policy. Resolution and audit problems never imply direct traffic. */
  async #switch(
    worker: {
      readonly id: string;
      readonly name?: string;
    },
    generation: number,
  ): Promise<{ readonly text: string; readonly signsIn: boolean }> {
    const machine = this.ports.machine();
    const common = { v: WORKER_SWITCH_VERSION, generation, scope } satisfies Pick<
      WorkerSwitch,
      'v' | 'generation' | 'scope'
    >;
    if (machine.via === 'off')
      return { signsIn: false, text: JSON.stringify({ ...common, state: 'off' } satisfies WorkerSwitch) };
    if (!this.#approved(worker.id))
      return {
        signsIn: false,
        text: JSON.stringify({
          ...common,
          state: 'not-approved',
          name: machine.via,
          scope,
          blocked: `${worker.name ?? worker.id} is not approved to use the sign-in of ${machine.via}. Choose that proxy for this worker in Settings › Proxies, then confirm with your passkey.`,
        } satisfies WorkerSwitch),
      };
    const unavailable = (sentence: string) => ({
      signsIn: false,
      text: JSON.stringify({
        ...common,
        state: 'blocked',
        name: machine.via,
        scope,
        blocked: sentence,
      } satisfies WorkerSwitch),
    });
    const found = await this.ports.resolve(machine.via);
    if (found === undefined)
      return unavailable(`The proxy "${machine.via}" is not in the pool, so this machine's browsers did not start.`);
    if (!found.ok)
      return unavailable(
        `The proxy "${machine.via}" cannot be used: it needs the secret ${found.unusable.secret}, which is not set. This machine's browsers did not start.`,
      );
    const { proxy } = found;
    if (proxy.credentials !== undefined && this.ports.audit() === undefined)
      return unavailable(
        'The proxy sign-in cannot be recorded, so it was not sent to this machine and its browsers did not start.',
      );
    const on = {
      ...common,
      state: 'configured',
      name: proxy.name,
      url: proxy.url,
      onDown: machine.onDown,
      scope,
      ...(proxy.credentials === undefined
        ? {}
        : {
            credentials: {
              username: proxy.credentials.username.reveal(),
              password: proxy.credentials.password.reveal(),
            },
          }),
    } satisfies WorkerSwitch;
    return { signsIn: proxy.credentials !== undefined, text: JSON.stringify(on) };
  }
}
