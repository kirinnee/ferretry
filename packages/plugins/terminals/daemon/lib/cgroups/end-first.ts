import { END_ORDER } from '@ferretry/std';
import type { CgroupCommandPort } from './ports.ts';
import { END_ORDER_PROGRAM } from './scope.ts';

/**
 * PUTS A PROGRAM IN THE END ORDER (docs/ferret-limits.md, "Who is ended first"): `choom` (util-linux, the package `ionice` is in)
 * writes the program's own number and becomes it, so everything it starts inherits the number. That needs no sudo, no systemd and
 * no cgroup, and it is not a limit: it holds with limits switched off too, because it only says who goes first when memory runs out.
 *
 * PROVEN BEFORE IT IS USED, like every wrapper: a `choom` that is missing or refuses would end every ferret before it began. Only a
 * yes is kept; a no is asked again after a while, because a probe on a busy computer can run into its time limit.
 */
export const endOrderPrefix = (number: number): readonly string[] => [END_ORDER_PROGRAM, '-n', String(number), '--'];

const ASK_AGAIN_MS = 30_000;

export interface EndOrderPorts {
  readonly platform: string;
  readonly commands: CgroupCommandPort;
  readonly now: () => number;
}

export class EndOrder {
  /** One proof for each number: a container started with a number of its own allows 800 and refuses 500, which lies below it. */
  private readonly proofs = new Map<number, Proof>();

  constructor(private readonly ports: EndOrderPorts) {}

  /** What goes before a ferret's command. */
  async ferret(): Promise<readonly string[]> {
    return await this.prefix(END_ORDER.ferret);
  }

  /** What goes before the shell of a terminal a person opened. */
  async person(): Promise<readonly string[]> {
    return await this.prefix(END_ORDER.person);
  }

  private async prefix(number: number): Promise<readonly string[]> {
    if (this.ports.platform !== 'linux') return [];
    let proof = this.proofs.get(number);
    if (proof === undefined) {
      proof = new Proof(endOrderPrefix(number), this.ports);
      this.proofs.set(number, proof);
    }
    return (await proof.works()) ? endOrderPrefix(number) : [];
  }
}

/** Whether one prefix works here, asked around `true`. */
class Proof {
  private proven = false;
  private refusedAt: number | undefined;
  private asking: Promise<boolean> | undefined;

  constructor(
    private readonly wrap: readonly string[],
    private readonly ports: EndOrderPorts,
  ) {}

  async works(): Promise<boolean> {
    if (this.proven) return true;
    if (this.refusedAt !== undefined && this.ports.now() - this.refusedAt < ASK_AGAIN_MS) return false;
    // Starts that come together share one question.
    this.asking ??= this.ports.commands
      .execute([...this.wrap, 'true'])
      .then(
        result => result.code === 0,
        () => false,
      )
      .then(works => {
        this.proven = works;
        this.refusedAt = works ? undefined : this.ports.now();
        return works;
      })
      .finally(() => {
        this.asking = undefined;
      });
    return await this.asking;
  }
}

/** What {@link raiseRunningFerrets} needs: the panes that are proved to be a ferret's, their processes, and one write. */
export interface RunningFerretPorts {
  readonly panes: () => Promise<{
    readonly panes: readonly { readonly sessionId: string; readonly pid: number }[];
    /** Set when the panes could not be read at all. */
    readonly incomplete?: string;
  }>;
  readonly exempt: (ferret: string) => Promise<boolean>;
  /** Every process under one, by number; empty when it could not be read. */
  readonly under: (pid: number) => Promise<readonly number[]>;
  readonly raise: (pid: number, number: number) => Promise<void>;
}

/**
 * Ferrets that ran before this daemon (an update keeps them) started without a number. The same user may give it from outside, so
 * they are not left behind until their next start. Answers whether the look was whole; if not, the caller looks again later.
 */
export async function raiseRunningFerrets(ports: RunningFerretPorts): Promise<boolean> {
  const live = await ports.panes();
  if (live.incomplete !== undefined) return false;
  for (const { sessionId, pid } of live.panes) {
    if (await ports.exempt(sessionId)) continue;
    // The pane first: what it starts from now on inherits the number.
    await ports.raise(pid, END_ORDER.ferret);
    for (const child of await ports.under(pid)) await ports.raise(child, END_ORDER.ferret);
  }
  return true;
}
