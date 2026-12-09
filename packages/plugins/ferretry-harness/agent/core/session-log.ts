/**
 * One session's history in motion: every event is numbered and written to the journal FIRST, then folded into the model's view,
 * then (when it has one) sent to the runner as a `session/update`. That order is the whole reliability story: nothing the chat
 * saw can be missing from the journal, and a resume re-sends exactly the updates the runner did not record.
 */
import type { Conversation } from './conversation.ts';
import type { EventBody, JournalEvent } from './events.ts';
import type { JournalWriter } from './journal.ts';
import { updateOf } from './updates.ts';

export class SessionLog {
  constructor(
    readonly sessionId: string,
    private readonly journal: JournalWriter,
    readonly conversation: Conversation,
    private readonly notify: (update: Record<string, unknown>) => void,
  ) {}

  /** The seq the NEXT event will get (a call id is minted from it). */
  get nextSeq(): number {
    return this.journal.lastSeq + 1;
  }

  /** Journal, fold, then send. `sync` forces the journal to disk first (tool boundaries, model responses, turn ends). */
  emit(body: EventBody, sync = false): JournalEvent {
    const event = this.journal.append(body, sync);
    this.conversation.apply(event);
    this.send(event);
    return event;
  }

  /** Like `emit` but sends nothing: a resume's closing events go out with the replay, after the runner knows the session. */
  record(body: EventBody, sync = true): JournalEvent {
    const event = this.journal.append(body, sync);
    this.conversation.apply(event);
    return event;
  }

  send(event: JournalEvent): void {
    const update = updateOf(event);
    if (update !== undefined) this.notify(update);
  }

  close(): void {
    this.journal.close();
  }
}
