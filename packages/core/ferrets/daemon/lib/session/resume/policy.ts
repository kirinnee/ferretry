import { SCRIPT_FEATURE, type ScriptName } from '../../../../contract/index.ts';
import type { QueueAuthor } from '../../protocol/session.ts';
import { turnFileInstruction } from '../../protocol/turn-handoff.ts';
import type { SessionResumeSettings } from './settings.ts';
import { type ResumeActor, type ResumeTarget, TERMINAL_RESUME_STATUSES } from './types.ts';

/** True for a session that will never run again on its own. */
export function isTerminalForResume(target: ResumeTarget): boolean {
  return TERMINAL_RESUME_STATUSES.has(target.status);
}

/** The document a revived agent reads for its new turn. */
export function resumeTurnDocument(prompt: string, settings: SessionResumeSettings): string {
  const reminder = settings.turnProtocolReminder.trim();
  return reminder === '' ? `${prompt}\n` : `${prompt}\n\n${reminder}\n`;
}

/** What is typed into the replacement terminal so the agent picks the new turn up. */
export function resumeTurnInstruction(turnFile: string): string {
  return turnFileInstruction(turnFile);
}

/**
 * Who a relaunch's turn is from, by who asked for it: the Warden's resume is Ferretry's Warden, the daemon's
 * own restart is Ferretry's, an operator's is the owner's, a peer's is a ferret's. Metadata for the app's
 * sender chip, so Ferretry's words are never drawn as the owner's; the turn opens with the line that says so.
 * A script's words are the script's, whoever's terminal it ran in.
 */
export function resumeTurnAuthor(actor: ResumeActor, script?: ScriptName): QueueAuthor | undefined {
  if (script !== undefined) return { kind: 'owner', feature: SCRIPT_FEATURE, ...script };
  switch (actor) {
    case 'warden':
      return { kind: 'ferretry', feature: 'Warden' };
    case 'daemon':
      return { kind: 'ferretry', feature: 'Restart' };
    case 'admin-cli':
    case 'admin-ui':
    case 'device':
      return { kind: 'owner' };
    case 'peer':
      return { kind: 'ferret' };
    case 'unknown':
      return undefined;
  }
}
