import { SessionModes, type SessionModeKeySchema } from '../contract/kernel.ts';
import type { SessionMode } from '../contract/session.ts';
import type { z } from 'zod';
import type { HookEngine } from './hooks.ts';

/** The session modes a boot reads: every key the `session.modes` hook names. */
export type SessionModeKey = z.infer<typeof SessionModeKeySchema>;

/** The modes whose providers are checked at every serving change; a provider that went away ends the sessions it verified. */
export const SESSION_MODE_KEYS = [
  'device',
  'pair',
  'member',
  'guest',
  'link',
] as const satisfies readonly SessionModeKey[];

/** The mode a provider answers for now, or `undefined` when it is off, failed or absent (an unknown kind: the one refusal). */
export function liveMode(hooks: HookEngine, mode: SessionModeKey): SessionMode | undefined {
  const provided = hooks.provider(SessionModes, mode);
  return provided === 'unavailable' ? undefined : provided;
}

/** Whether a provider was bound for this mode and is now off or failed (not merely absent). */
export const modeDown = (hooks: HookEngine, mode: SessionModeKey): boolean =>
  hooks.provider(SessionModes, mode) === 'unavailable';
