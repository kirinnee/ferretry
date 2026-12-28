/**
 * WHAT THE OWNER DID WITH NOTICES, told to their machine: he saw the ones that only tell, or pressed one Got it for all the older ones. Each is named
 * with the version of the words he had before him, so one that was reworded meanwhile stays.
 */

import { type AskRow, type NoticesAct, NoticesActedSchema, NOTICES_ACT_MAX } from '../../contract/index.ts';
import { agendaCall } from './agenda-call.ts';
import type { AgendaRuntime } from './agenda-runtime.ts';

/** The notices as the machine wants them named; a row with no version (an older computer) cannot be. */
export const namedNotices = (rows: readonly AskRow[]): NoticesAct['asks'] =>
  rows
    .flatMap(({ id, version }) => (version === undefined ? [] : [{ id, version }]))
    .slice(0, NOTICES_ACT_MAX) as NoticesAct['asks'];

/** Sends one act and answers the ids that need nothing more. The lists are read again after, so each row stands where it belongs now. */
export const actOnNotices = async (runtime: AgendaRuntime, act: NoticesAct): Promise<ReadonlySet<string>> => {
  const answer = await agendaCall(runtime.client, 'POST /v1/agenda/notices', { body: act });
  const { done } = NoticesActedSchema.parse(answer);
  if (done.length > 0) runtime.refresh();
  return new Set<string>(done);
};

/**
 * The notices one screen showed, kept until it is LEFT and then sent once: a row must not vanish under the eye that reads it. What the machine
 * refuses (a device that may not answer) or does not hear is not said and not kept: the notice is simply not seen yet.
 */
export class SeenNotices {
  readonly #shown = new Map<string, number>();
  constructor(private readonly runtime: AgendaRuntime) {}

  show(id: string, version: number): void {
    this.#shown.set(id, version);
  }

  left(): void {
    if (this.#shown.size === 0) return;
    const asks = [...this.#shown].slice(0, NOTICES_ACT_MAX).map(([id, version]) => ({ id, version }));
    this.#shown.clear();
    void actOnNotices(this.runtime, { act: 'seen', asks: asks as NoticesAct['asks'] }).catch(() => undefined);
  }
}
