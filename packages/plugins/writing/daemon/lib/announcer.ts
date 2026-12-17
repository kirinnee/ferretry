/** The ferrets that are running and a way to hand each a message; the adapter owns how. */
export interface PromptAnnouncerPort {
  /** The ids of the ferrets running now. */
  running(): Promise<readonly string[]>;
  /** Queues `message` for one ferret without interrupting it. */
  tell(ferretId: string, message: string): Promise<void>;
}

/** How a telling went: how many ferrets were told, and who could not be (a ferret that failed never fails a save). */
export interface Announced {
  readonly told: number;
  readonly failed: readonly { readonly ferretId: string; readonly reason: string }[];
}

/**
 * Tells every running ferret the new writing prompt, so an edit is live on its NEXT write instead of waiting for its
 * next launch. Best effort per ferret: the prompt is already saved, so one ferret that cannot be reached is reported
 * (the caller logs it) and the rest are still told.
 */
export class PromptAnnouncer {
  constructor(
    private readonly port: PromptAnnouncerPort,
    private readonly message: (prompt: string) => string,
  ) {}

  async announce(prompt: string): Promise<Announced> {
    const ids = await this.port.running();
    const text = this.message(prompt);
    const settled = await Promise.allSettled(ids.map(async id => await this.port.tell(id, text)));
    const failed = settled.flatMap((result, at) =>
      result.status === 'rejected'
        ? [
            {
              ferretId: ids[at] as string,
              reason: result.reason instanceof Error ? result.reason.message : String(result.reason),
            },
          ]
        : [],
    );
    return { told: ids.length - failed.length, failed };
  }
}
