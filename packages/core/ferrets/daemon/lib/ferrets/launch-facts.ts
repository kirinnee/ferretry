import { SessionConfigSchema, SessionStateSchema } from '../protocol/session.ts';
import { currentLaunchEffort, currentLaunchModel } from '../session/launch/index.ts';
import type { SessionId } from '../session-id.ts';

/** The documents the move's keep check reads, without a fallback to the registry's start options. */
export async function launchFacts(
  storage: {
    readConfig(id: SessionId): Promise<unknown>;
    readState(id: SessionId): Promise<unknown>;
  },
  id: SessionId,
): Promise<{ readonly model: string; readonly effort?: string } | undefined> {
  try {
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
