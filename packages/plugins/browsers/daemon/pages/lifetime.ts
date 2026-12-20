/** One daemon-minted page lifetime. Worker-local page ids may repeat; this token never does. */
export class PageLifetime {
  readonly id = crypto.randomUUID();
  #live = true;

  /**
   * @param worker The remote worker (its machine's name) the page's browser runs on; absent for a page on this machine.
   *   The daemon sets it where it knows the identity is a remote one, so an input request can say where the value is typed.
   */
  constructor(readonly worker?: string) {}

  get live(): boolean {
    return this.#live;
  }

  end(): void {
    this.#live = false;
  }
}
