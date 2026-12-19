/**
 * The state of Settings › Plugins for one machine, kept OUTSIDE the screen. A restart changes what the machine runs, and the
 * app may redraw its views while it does: a banner held in a component would vanish at the moment it matters. One store per
 * machine lives as long as the page, and the screen reads it.
 */
import { type Action, FRESH, step, type SwitchState } from './switch.ts';

export class PluginsSession {
  #state: SwitchState = FRESH;
  readonly #listeners = new Set<() => void>();

  readonly get = (): SwitchState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly dispatch = (action: Action): void => {
    const next = step(this.#state, action);
    if (next === this.#state) return;
    this.#state = next;
    for (const listener of [...this.#listeners]) listener();
  };
}

const sessions = new Map<string, PluginsSession>();

/** The store for one machine, made on first ask. */
export function sessionFor(machine: string): PluginsSession {
  let session = sessions.get(machine);
  if (session === undefined) {
    session = new PluginsSession();
    sessions.set(machine, session);
  }
  return session;
}
