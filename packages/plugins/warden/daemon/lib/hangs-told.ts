/**
 * ONE HANG IS ONE LETTER: which ferrets that hang somebody was already told of. Two looks find the same hang (the sweep sees it frozen,
 * the stuck ladder gets no answer), each under a key of its own, and the ladder goes on after the first letter; so the mark stands on the
 * FERRET, on disk, and the next step is no second letter. It goes when the hang is over: one that comes again is a new one.
 */
export interface HangsToldPorts {
  readonly memory: {
    read(): Promise<Readonly<Record<string, readonly string[]>>>;
    write(told: Readonly<Record<string, readonly string[]>>): Promise<void>;
  };
  /** Whether the case of the ferret still stands. Throws when that cannot be read: then it does. */
  stands(ferret: string): Promise<boolean>;
  nowIso(): string;
}

export class HangsTold {
  /** One change of the memory at a time. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly ports: HangsToldPorts) {}

  async told(ferret: string): Promise<boolean> {
    return Object.hasOwn(await this.ports.memory.read(), ferret);
  }

  async mark(ferret: string): Promise<void> {
    await this.change(told => (Object.hasOwn(told, ferret) ? told : { ...told, [ferret]: [this.ports.nowIso()] }));
  }

  /** Forgets every hang that is over. With none marked it is one read. */
  async look(): Promise<void> {
    const over = new Set<string>();
    for (const ferret of Object.keys(await this.ports.memory.read()))
      if (!(await this.ports.stands(ferret).catch(() => true))) over.add(ferret);
    if (over.size > 0)
      await this.change(told => Object.fromEntries(Object.entries(told).filter(([ferret]) => !over.has(ferret))));
  }

  private async change(
    edit: (told: Readonly<Record<string, readonly string[]>>) => Readonly<Record<string, readonly string[]>>,
  ): Promise<void> {
    const changed = this.chain.then(async () => {
      const before = await this.ports.memory.read();
      const next = edit(before);
      if (next !== before) await this.ports.memory.write(next);
    });
    this.chain = changed.catch(() => undefined);
    await changed;
  }
}
