import { KERNEL_REFUSALS, NoEffectError, type StateDamage } from '../../contract/index.ts';

/**
 * A subsystem answers `store_damaged`, naming the file, and never as if the file were empty (§9.3). Thrown by the
 * calls that cannot return a result (`write`, `append`, `lines`, `sqlite`); `read` and `update` return the damage.
 */
export class StoreDamagedError extends Error {
  constructor(readonly damage: StateDamage) {
    super(damage.sentence);
    this.name = 'StoreDamagedError';
  }
}

/** A plugin asked for a file it did not declare, or named a file wrongly: a bug in the half, refused at once. */
export class UndeclaredStateFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UndeclaredStateFileError';
  }
}

/**
 * One file is being upgraded to this release's format (CORE-76): the call did NOTHING, so it is a {@link NoEffectError}
 * (an idempotent route keeps no receipt; the same request id may be sent again). `percent` is how far the upgrade is,
 * 0 to 99; the file is whole at its old format until it ends, and never read as two shapes.
 */
export class StoreUpgradingError extends NoEffectError {
  constructor(
    readonly file: string,
    readonly percent: number,
    readonly retryAfterSeconds = 2,
  ) {
    super(
      KERNEL_REFUSALS.storeUpgrading.status,
      `${file} is being upgraded to this version's format (${percent}%), so this call did nothing. Try again in a moment.`,
      KERNEL_REFUSALS.storeUpgrading.code,
      undefined,
      { file, percent, retryAfterSeconds },
    );
    this.name = 'StoreUpgradingError';
  }
}
