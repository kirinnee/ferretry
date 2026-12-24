import { createHash } from 'node:crypto';
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import type { McpSignInAsksFile } from '../../../contract/index.ts';

export const SIGN_IN_ASK_PREFIX = 'mcp.sign-in:';

/** The most of a server's name the title takes ("Sign in again: " is 15 of the 50). */
const NAME_IN_TITLE = 30;

/** Derived from current configuration and sign-in storage on every pass; never carried by a launch or callback. */
export interface SignInNeed {
  readonly server: string;
  readonly generation: string;
  readonly reason: 'refused' | 'no-token';
  /** Kept open only: its binding could not be proven this pass. It is never raised, and keeping it withdraws nothing. */
  readonly unproven?: true;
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

const digest = (value: string): string => createHash('sha256').update(value).digest('base64url');
const serverOf = (need: SignInNeed): string => digest(need.server);
const keyOf = (need: SignInNeed, sequences: Readonly<Record<string, number>>): string =>
  `${SIGN_IN_ASK_PREFIX}${serverOf(need)}:${digest(JSON.stringify([need.reason, need.generation]))}:${sequences[serverOf(need)] ?? 0}`;
const identityOf = (key: string): { server: string; seq: number } | undefined => {
  const match = /^mcp\.sign-in:([A-Za-z0-9_-]{43}):[A-Za-z0-9_-]{43}:(\d+)$/u.exec(key);
  return match === null ? undefined : { server: match[1]!, seq: Number(match[2]) };
};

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
    const needs = await this.ports.desired();
    const file = await this.ports.read();
    const found = await this.ports.open();
    if (found === undefined) return;
    const open = { ...file.open, ...Object.fromEntries(found.map(row => [row.key, row.id])) };
    const suppressed = new Set(file.suppressed);
    const sequences = { ...file.sequences };
    // A closed or snoozed request belongs to its owner. Never treat their dismissal as an automatic withdrawal.
    for (const row of found) if (row.suppressed) suppressed.add(row.key);
    for (const key of Object.keys(file.open)) {
      if (found.some(row => row.key === key)) continue;
      const known = await this.ports.recover(key);
      if (known === undefined) return;
      if (known?.suppressed) suppressed.add(key);
      delete open[key];
    }
    let desired = new Map(needs.map(need => [keyOf(need, sequences), need]));
    for (const row of found) {
      if (desired.has(row.key) || suppressed.has(row.key)) continue;
      const old = identityOf(row.key);
      if (old !== undefined && (sequences[old.server] ?? 0) <= old.seq) sequences[old.server] = old.seq + 1;
    }
    // Persist the next identity BEFORE close. A crash or a failed close converges on the next pass.
    const staged: McpSignInAsksFile = {
      format: 1,
      open: { ...open },
      suppressed: [...suppressed],
      sequences: { ...sequences },
    };
    if (
      JSON.stringify(sequences) !== JSON.stringify(file.sequences ?? {}) ||
      JSON.stringify([...suppressed]) !== JSON.stringify(file.suppressed)
    )
      await this.ports.write(staged);
    desired = new Map(needs.map(need => [keyOf(need, sequences), need]));
    for (const row of found) {
      if (desired.has(row.key)) continue;
      if (await this.ports.close(row.id, 'This sign-in request is no longer needed.')) delete open[row.key];
    }
    for (const [key, need] of desired) {
      if (suppressed.has(key) || need.unproven === true) continue;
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
      const name = clipAtWord(this.ports.nameOf(need.server), 120);
      // A title and a first line take a name cut at a word; the details say it whole.
      const short = clipAtWord(name, NAME_IN_TITLE);
      const id = await this.ports.raise({
        key,
        server: need.server,
        title: `Sign in again: ${short}`,
        why:
          need.reason === 'refused'
            ? `${short} refused to renew its sign-in. Sign in again; your other tools keep working.`
            : `${short} has no sign-in held, so your ferrets cannot use it. Your other tools keep working.`,
        howToResolve: `Open Settings › Sign-ins and use Sign in beside ${name}. This request closes by itself when the sign-in finishes. Not now is fine: it will not be raised again for this sign-in.`,
      });
      if (id !== undefined) open[key] = id;
    }
    const next: McpSignInAsksFile = { format: 1, open, suppressed: [...suppressed], sequences };
    if (JSON.stringify(next) !== JSON.stringify(file)) await this.ports.write(next);
  }
}
