/** One daemon-minted page lifetime. Worker-local page ids may repeat; this token never does. */
export class PageLifetime {
  readonly id = crypto.randomUUID();
  #live = true;

  get live(): boolean {
    return this.#live;
  }

  end(): void {
    this.#live = false;
  }
}
