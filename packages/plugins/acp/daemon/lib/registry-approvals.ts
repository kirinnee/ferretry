import type { RegistryApprovedPart } from '@ferretry/plugin-registry/contract';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';

export class AcpApprovalNotReady extends LaunchRefusal {
  constructor() {
    super('Registry approval is not ready; try again.');
  }
}

/** Receives a kind-scoped reader from the registry. Missing authority never becomes an approval. */
export class AcpRegistryApprovals {
  #reader: (() => Promise<readonly RegistryApprovedPart[]>) | undefined;
  #resolve: () => void = () => undefined;
  readonly #wired = new Promise<void>(resolve => {
    this.#resolve = resolve;
  });
  constructor(
    private readonly clock: Pick<Clock, 'after'>,
    private readonly waitMs = 2000,
  ) {}
  bind(read: () => Promise<readonly RegistryApprovedPart[]>): void {
    this.#reader = read;
    this.#resolve();
  }
  isBound(): boolean {
    return this.#reader !== undefined;
  }
  async read(): Promise<readonly RegistryApprovedPart[]> {
    if (this.#reader === undefined) {
      let cancel: () => void = () => undefined;
      const timeout = new Promise<void>(resolve => {
        cancel = this.clock.after(milliseconds(this.waitMs), resolve);
      });
      try {
        await Promise.race([this.#wired, timeout]);
      } finally {
        cancel();
      }
    }
    const reader = this.#reader;
    if (reader === undefined) throw new AcpApprovalNotReady();
    try {
      const approved = await reader();
      return this.#reader === reader ? approved : [];
    } catch {
      return [];
    }
  }
}
