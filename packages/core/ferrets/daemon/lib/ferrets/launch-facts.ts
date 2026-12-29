import { SessionConfigSchema, SessionStateSchema } from '../protocol/session.ts';
import { currentLaunchEffort, currentLaunchModel } from '../session/launch/index.ts';
import { parseSessionId, type SessionId } from '../session-id.ts';
import { FerretIdSchema } from '../../../contract/ids.ts';
import type { FerretId } from '../../../contract/index.ts';
import type { Instant } from '@ferretry/kernel/contract';
import type { FerretsCore } from './core.ts';

/** Read-only session launch settings, shared by the service and its session-file port. */
export interface SessionLaunchReads {
  /** The current exact model and effort; unknown or unreadable means no answer. */
  launchFacts?(ferret: FerretId): Promise<{ readonly model: string; readonly effort?: string } | undefined>;
  /**
   * The ferret's OWN compaction choice recorded in its session config (what the compact-at action edits), or `undefined`
   * when it recorded none or the document is unreadable (the launch then follows the start options, then the login).
   */
  compactAt?(ferret: FerretId): Promise<'auto' | number | undefined>;
  /**
   * The fast mode a (re)launch of this ferret should ask for: the harness's own report when it is newer than the last
   * decision (an owner's live `/fast`), else what the session was launched with (`currentLaunchFast`). `undefined` when
   * neither was ever decided, or the documents are unreadable: the launch then follows the start options.
   */
  launchFast?(ferret: FerretId): Promise<boolean | undefined>;
  /** The effort a relaunch of this ferret should ask for (`relaunchEffort`); `undefined`: the launch follows the start options. */
  launchEffort?(ferret: FerretId): Promise<string | undefined>;
  /** Records that a launch gave the harness this level at `at`, so a later report can be told from an earlier one. */
  effortGiven?(ferret: FerretId, effort: string, at: Instant): Promise<void>;
  /**
   * What the session config says about the runtime this ferret launched as (`agent`, `command[0]`), or `undefined` when
   * the document is missing or is not an object. Rejects when it cannot be read.
   */
  runtimeFacts?(ferret: FerretId): Promise<{ readonly agent?: string; readonly executable?: string } | undefined>;
}

/** Fresh service read, after the daemon's session backfill is ready. */
export async function readLaunchFacts({ ports }: FerretsCore, ferret: FerretId) {
  await ports.ready?.();
  return await ports.session?.launchFacts?.(ferret);
}

/** The documents the move's keep check reads, without a fallback to the registry's start options. */
export async function launchFacts(
  storage: {
    readConfig(id: SessionId): Promise<unknown>;
    readState(id: SessionId): Promise<unknown>;
  },
  ferret: string,
): Promise<{ readonly model: string; readonly effort?: string } | undefined> {
  try {
    // Public ids are path-safe too, but may contain uppercase letters unlike legacy stored ids.
    const publicId = FerretIdSchema.safeParse(ferret);
    const id = publicId.success ? (publicId.data as string as SessionId) : parseSessionId(ferret);
    const config = SessionConfigSchema.safeParse(await storage.readConfig(id));
    const state = SessionStateSchema.safeParse(await storage.readState(id));
    if (!config.success || !state.success) return undefined;
    const model = currentLaunchModel(config.data, state.data, () => true);
    if (model === undefined) return undefined;
    const effort = currentLaunchEffort(config.data, state.data);
    return { model, ...(effort === undefined ? {} : { effort }) };
  } catch {
    return undefined;
  }
}
