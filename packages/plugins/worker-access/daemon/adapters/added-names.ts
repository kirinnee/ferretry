import type { AccessApi } from '@ferretry/plugin-access/contract';

/**
 * The name each paired computer was added under. Kept at hand, so that a command waits for no read between its coming and its place in the list
 * of runs. Access names a device once: the names are read at the start and when a device comes or goes, and once more for one not known here.
 */
export class AddedNames {
  #names: ReadonlyMap<string, string> = new Map();
  #reading: Promise<void> | undefined;

  constructor(
    private readonly access: Pick<AccessApi, 'devices'>,
    private readonly tell: { readonly learned: () => void; readonly warn: (line: string) => void },
  ) {}

  /** `undefined`: it was not added, or is not known here yet. */
  readonly of = (device: string): string | undefined => {
    const name = this.#names.get(device);
    if (name === undefined)
      void this.read().then(() => {
        if (this.#names.has(device)) this.tell.learned();
      });
    return name;
  };

  /** Never rejects: what could not be read stays as it was. */
  async read(): Promise<void> {
    this.#reading ??= this.access
      .devices()
      .then(
        devices => {
          this.#names = new Map(devices.map(({ id, name }) => [id, name]));
        },
        error => this.tell.warn(`the names of the paired computers could not be read: ${String(error)}`),
      )
      .finally(() => {
        this.#reading = undefined;
      });
    await this.#reading;
  }
}
