import { randomUUID } from 'node:crypto';
import type { McpLaunchSubject } from '../launch-parts.ts';
import { credentialDigest } from './digest.ts';
import { MCP_WRAPPER_ATTEMPT_MAX_MS } from '../../../contract/wrapper.ts';

/** A committed launch, proved from Ferrets' durable launch record and its current runner handle. */
export interface WrapperLaunch {
  readonly id: string;
  readonly subject?: McpLaunchSubject;
  readonly launchId?: string;
  readonly launchedAt?: number;
}

const wrapperSubject = (subject: McpLaunchSubject): string =>
  credentialDigest(JSON.stringify([subject.ferret, subject.harness, subject.runtime, subject.folder]));

/** Preparing a launch grants no right to replace the running one. Only its later durable commit can do that. */
export class WrapperLaunches {
  private readonly pending = new Map<
    string,
    {
      readonly attempt: string;
      readonly previous?: string;
      readonly subject: string;
      readonly at: number;
      complete: boolean;
      servers: ReadonlySet<string>;
    }
  >();

  private readonly proved = new Map<
    string,
    { readonly attempt: string; readonly launchId: string; readonly servers: ReadonlySet<string> }
  >();

  prepare(subject: McpLaunchSubject, previous: string | undefined, at: number): string {
    const attempt = randomUUID();
    this.pending.set(subject.ferret, {
      attempt,
      ...(previous === undefined ? {} : { previous }),
      subject: wrapperSubject(subject),
      at,
      complete: false,
      servers: new Set(),
    });
    return attempt;
  }

  prepared(ferret: string, attempt: string, servers: ReadonlySet<string> = new Set()): void {
    const pending = this.pending.get(ferret);
    if (pending?.attempt === attempt) {
      pending.complete = true;
      pending.servers = new Set(servers);
    }
  }

  /** Superseded, removed and timed-out preparations no longer hold a credential open. */
  active(now: number): ReadonlyMap<string, string> {
    const active = new Map<string, string>();
    for (const [ferret, pending] of this.pending) {
      if (now - pending.at >= MCP_WRAPPER_ATTEMPT_MAX_MS) this.pending.delete(ferret);
      else active.set(ferret, pending.attempt);
    }
    return active;
  }

  abandon(ferret: string): void {
    this.pending.delete(ferret);
    this.proved.delete(ferret);
  }

  commit(
    launch: WrapperLaunch,
  ): { readonly attempt: string; readonly launchId: string; readonly servers: ReadonlySet<string> } | undefined {
    const pending = this.pending.get(launch.id);
    if (
      pending === undefined ||
      !pending.complete ||
      launch.launchId === undefined ||
      launch.launchId === pending.previous ||
      launch.launchedAt === undefined ||
      launch.launchedAt < pending.at ||
      launch.subject === undefined ||
      wrapperSubject(launch.subject) !== pending.subject
    )
      return undefined;
    this.pending.delete(launch.id);
    return { attempt: pending.attempt, launchId: launch.launchId, servers: pending.servers };
  }

  /** The helper save is independent of grant promotion and unfinished preparation expiry. */
  promotion(
    launch: WrapperLaunch,
  ): { readonly attempt: string; readonly launchId: string; readonly servers: ReadonlySet<string> } | undefined {
    const fresh = this.commit(launch);
    if (fresh !== undefined) this.proved.set(launch.id, fresh);
    const proved = this.proved.get(launch.id);
    return proved?.launchId === launch.launchId ? proved : undefined;
  }

  /** Clear only the receipt whose helper bindings were actually saved. */
  acknowledged(ferret: string, attempt: string, launchId: string): void {
    const proved = this.proved.get(ferret);
    if (proved?.attempt === attempt && proved.launchId === launchId) this.proved.delete(ferret);
  }

  stopped(ferret: string): void {
    this.proved.delete(ferret);
  }
}
