import type { McpLaunchSubject } from '../launch-parts.ts';
import { credentialDigest } from './digest.ts';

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
  private serial = 0;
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

  prepare(subject: McpLaunchSubject, previous: string | undefined, at: number): string {
    const attempt = String(++this.serial);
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
}
