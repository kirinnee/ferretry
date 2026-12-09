import { inspect } from 'node:util';

/**
 * The ferret's own Ferretry credential (`fys_…`), held in memory only. It exists so the key-renewal call can present it; it is
 * never written, logged or placed in an environment, and every way of printing the holder says `[credential]`.
 */
export class OwnCredential {
  readonly #value: string | undefined;

  constructor(value: string | undefined) {
    this.#value = value;
  }

  get present(): boolean {
    return this.#value !== undefined;
  }

  /** The bearer, for the one caller that presents it. */
  reveal(): string | undefined {
    return this.#value;
  }

  toString(): string {
    return '[credential]';
  }

  toJSON(): string {
    return '[credential]';
  }

  [inspect.custom](): string {
    return '[credential]';
  }
}
