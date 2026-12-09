import type { AskSummary } from './index.ts';
import { agendaAskBuzzTag, askBuzzPath, buzzBody, buzzTitle, type BuzzWords } from './v2/buzz-words.ts';

// The helpers Agenda uses live in contract/v2 (no v1 import); this file keeps the v1-shaped ask buzz until A1 deletes it.
export {
  AGENDA_PUSH_BODY_LENGTH,
  agendaAskBuzzTag,
  askBuzzPath,
  buzzBody,
  buzzTitle,
  oneLine,
  type BuzzWords,
} from './v2/buzz-words.ts';

/** An ask as the buzz reads it: the summary Asks gives, plus the one flag a notice may carry (`--buzz`). */
export type BuzzableAsk = AskSummary & { readonly blocking?: boolean };

/** The ledger key of an ask's own buzz: at most one per ask (a notice's `--buzz`, a card's ask). */
export const askBuzzKey = (ferret: string, ask: string): string => `ask:${ferret}:${ask}`;

/** The moments an ask buzzes the phone by itself: a card's ask, and a notice that asked for it. Everything else waits for the stop. */
export type AskBuzzKind = 'card-ask' | 'notice';

/** Which moment an ask's own buzz is, or `undefined` when the ask makes none. */
export function askBuzzKind(ask: BuzzableAsk): AskBuzzKind | undefined {
  if (ask.state !== 'open') return undefined;
  if (ask.source === 'card') return 'card-ask';
  if (ask.kind === 'notice' && ask.blocking === true) return 'notice';
  return undefined;
}

/** What the one buzz for an ask says: its subject as title and body, a tap opens the ask. */
export function askBuzzWords(ask: BuzzableAsk): BuzzWords {
  const ferret = ask.ferret ?? '';
  return {
    tag: agendaAskBuzzTag(ferret, ask.id),
    title: buzzTitle(ask.subject),
    body: buzzBody(ask.subject),
    url: askBuzzPath(ferret, ask.id),
  };
}
