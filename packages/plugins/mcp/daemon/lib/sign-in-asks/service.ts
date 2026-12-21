import { createHash } from 'node:crypto';
import type { McpSignInAsksFile } from '../../../contract/index.ts';

export const SIGN_IN_ASK_PREFIX = 'mcp.sign-in:';

/** Derived from current configuration and sign-in storage on every pass; never carried by a launch or callback. */
export interface SignInNeed {
  readonly server: string;
  readonly generation: string;
  readonly reason: 'refused' | 'no-token';
}

export interface SignInAskRow {
  readonly key: string;
  readonly id: string;
  /** The owner answered, dismissed, or snoozed this exact generation. */
  readonly suppressed: boolean;
}

export interface SignInAskPorts {
  readonly desired: () => Promise<readonly SignInNeed[]>;
  readonly read: () => Promise<McpSignInAsksFile>;
  readonly write: (file: McpSignInAsksFile) => Promise<void>;
  readonly raise: (request: {
    readonly key: string;
    readonly server: string;
    readonly title: string;
    readonly why: string;
    readonly howToResolve: string;
  }) => Promise<string | undefined>;
  readonly close: (id: string, note: string) => Promise<boolean>;
  /** Every open request under our prefix, including accepted raises whose id was never saved. */
  readonly open: () => Promise<readonly SignInAskRow[] | undefined>;
  /** undefined = unavailable; null = absent. Includes closed and snoozed requests for suppression. */
  readonly recover: (key: string) => Promise<SignInAskRow | null | undefined>;
  readonly nameOf: (server: string) => string;
}

const keyOf = (need: SignInNeed): string =>
  `${SIGN_IN_ASK_PREFIX}${createHash('sha256')
    .update(JSON.stringify([need.server, need.generation]))
    .digest('hex')}`;

/** One level-triggered reconciliation lane. A failed call changes no desired state: the next pass reads it afresh. */
export class SignInAsks {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly ports: SignInAskPorts) {}

  reconcile(): Promise<void> {
    const run = this.queue.then(() => this.pass());
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async pass(): Promise<void> {
    const desired = new Map((await this.ports.desired()).map(need => [keyOf(need), need]));
    const file = await this.ports.read();
    const found = await this.ports.open();
    if (found === undefined) return;
    const open = { ...file.open, ...Object.fromEntries(found.map(row => [row.key, row.id])) };
    const suppressed = new Set(file.suppressed);
    for (const [key, id] of Object.entries(open)) {
      if (desired.has(key)) continue;
      if (await this.ports.close(id, 'This sign-in request is no longer needed.')) delete open[key];
    }
    for (const [key, need] of desired) {
      if (suppressed.has(key)) continue;
      const known = await this.ports.recover(key);
      if (known === undefined) continue;
      if (known?.suppressed === true) {
        suppressed.add(key);
        delete open[key];
        continue;
      }
      if (known !== null) {
        open[key] = known.id;
        continue;
      }
      const name = this.ports.nameOf(need.server).replace(/\s+/gu, ' ').slice(0, 120);
      const id = await this.ports.raise({
        key,
        server: need.server,
        title: `Sign in again: ${name}`,
        why:
          need.reason === 'refused'
            ? `${name} refused to renew its sign-in, so your ferrets cannot use it until you sign in again. Other tools keep working.`
            : `A ferret needs ${name}, but no sign-in is held for it. Other tools work; this one waits for you.`,
        howToResolve: `Open Settings › Sign-ins and use Sign in beside ${name}. This request closes by itself when the sign-in finishes. Not now is fine: it will not be raised again for this sign-in.`,
      });
      if (id !== undefined) open[key] = id;
    }
    const next: McpSignInAsksFile = { format: 1, open, suppressed: [...suppressed] };
    if (JSON.stringify(next) !== JSON.stringify(file)) await this.ports.write(next);
  }
}
