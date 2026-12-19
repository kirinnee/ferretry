import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { AskRow, AsksApiV2, RaiseInput } from '@ferretry/core-asks/contract/v2';

/** One machine's agenda for the tool tests: Create's port (`port`) and the owner's hand on it (`answerAs`, `dismiss`). */
export class AgendaWorld {
  readonly store = new StubAsksV2Store();
  /** What Create raised, as it left Create (the owner reads these words). */
  readonly raised: RaiseInput[] = [];
  /** Set to make the agenda refuse every raise. */
  refuse = false;
  readonly port: AsksApiV2;
  readonly #agenda = this.store.view('agenda');
  readonly #create = this.store.view('create');
  #n = 0;

  constructor() {
    this.port = new Proxy(this.#create, {
      get: (target, key) => {
        if (key === 'raise')
          return async (input: RaiseInput, meta: never) => {
            if (this.refuse) throw new Error('the board is full');
            this.raised.push(input);
            return await target.raise(input, meta);
          };
        return ((target as never)[key] as () => unknown).bind(target);
      },
    });
  }

  /** The asks waiting on the owner. */
  async open(): Promise<readonly AskRow[]> {
    return (await this.#create.find({ state: ['open'] })).rows;
  }

  async answerAs(id: string, decision: 'approve' | 'reject'): Promise<void> {
    await this.#agenda.answer(id as never, { effect: decision }, { requestId: `owner-${this.#n++}`, by: 'host' });
  }

  async dismiss(id: string): Promise<void> {
    await this.#agenda.close(id as never, { reason: 'dismissed' }, { requestId: `owner-${this.#n++}`, by: 'host' });
  }
}
