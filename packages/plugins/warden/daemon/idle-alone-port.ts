/**
 * The cheap reads of `idle-alone.ts`, from Conversation (its queue and the tail of its transcript log) and from the agenda (what the
 * ferret raised). Every one THROWS when it cannot be made, and the sweep reads that as "do nothing for this ferret".
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { WardenIdleAlonePort } from './lib/idle-alone-run.ts';

/** How many of the newest transcript events are read: the last event matters, the few before it are bookkeeping. */
const IDLE_ALONE_TAIL_EVENTS = 8;

/** A log record header: `[12:00:00] role/kind: ` (the time is absent when the record has none). */
const HEADER = /^(?:\[\d\d:\d\d:\d\d\] )?[A-Za-z-]+\/([a-z-]+): /u;
/** Kinds that are bookkeeping around a turn's end, never what the turn ended on. */
const BOOKKEEPING = new Set(['usage', 'settings', 'attachment', 'turn']);

/**
 * Whether the newest record of a rendered transcript log, past the bookkeeping, is an error of the service: the turn was cut off.
 * An error met before any other record is the newest turn's (the boundary's own error is written right after it).
 */
export function logEndsInError(log: string): boolean {
  const kinds = log
    .split('\n')
    .map(line => HEADER.exec(line)?.[1])
    .filter((kind): kind is string => kind !== undefined);
  for (let index = kinds.length - 1; index >= 0; index -= 1) {
    const kind = kinds[index] as string;
    if (BOOKKEEPING.has(kind)) continue;
    return kind === 'error';
  }
  return false;
}

/** The ferrets the core was handed at this start (StateBootRecovery, bound late by the shared context): none while it is not bound. */
function broughtBackOf(late: Readonly<Record<string, unknown>>): ReadonlySet<string> {
  const recovery = late['bootRecovery'] as { readonly broughtBack?: () => ReadonlySet<string> } | undefined;
  return recovery?.broughtBack?.() ?? new Set();
}

export function conversationIdleAlone(
  conversation: Pick<ConversationApi, 'queue' | 'transcriptLog'>,
  agenda: { readonly feed: (ferret: string) => Promise<{ readonly items: readonly unknown[] } | undefined> },
  ferrets: { readonly bootId?: () => Promise<string | undefined> },
  late: Readonly<Record<string, unknown>>,
): WardenIdleAlonePort {
  return {
    restart: async () => ({ bootId: await ferrets.bootId?.(), broughtBack: broughtBackOf(late) }),
    // The queue also lists what was DELIVERED: only a message still waiting (queued, or being typed) is "on its way".
    queued: async ferret =>
      (await conversation.queue(ferret as FerretId)).messages.filter(
        message => message.state === 'queued' || message.state === 'typing',
      ).length,
    openItems: async ferret => {
      const board = await agenda.feed(ferret);
      if (board === undefined) throw new Error('the agenda could not be read');
      return board.items.length;
    },
    endedInError: async ferret => {
      if (conversation.transcriptLog === undefined) throw new Error('no transcript log');
      const tail = await conversation.transcriptLog(ferret as FerretId, { limit: IDLE_ALONE_TAIL_EVENTS });
      if (!tail.ok) throw new Error('the transcript could not be read');
      return logEndsInError(tail.value.log);
    },
  };
}
