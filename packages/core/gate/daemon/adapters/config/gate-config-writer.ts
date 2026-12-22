import type { ConfigFilesWriter, ConfigFileDef } from '@ferretry/kernel/contract';
import { type GateConfig, SETTING_MOVED_SENTENCE, type SecuritySettings } from '../../../contract/index.ts';
import type { GrantAxisChange } from '../../lib/grants/service.ts';

/** `gate.yaml` could not be saved: nothing was applied. The sentence names why, never a value. */
export class GateConfigNotSaved extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GateConfigNotSaved';
  }
}

/** The setting moved on the machine between the page's reading and the save, and the save would now be wider than what is in effect: nothing was written. */
export class GateSettingMovedMeanwhile extends GateConfigNotSaved {
  constructor() {
    super(SETTING_MOVED_SENTENCE);
    this.name = 'GateSettingMovedMeanwhile';
  }
}

/**
 * Writes one top-level block of `gate.yaml` through the kernel's ONE config writer (`kernel.configFiles`, Gate's
 * alone): only that key is edited, comments survive, a raw secret is refused and the last good version is kept.
 *
 * `confirmed` (`confirmedLoosening`) is said ONLY when Gate has already allowed a widening for this very request: the
 * machine itself, or `unlockValidityHours` with a claimed fresh passkey (G46, G111–G116). Every other save goes without it
 * and with `refuseIfHeld`, so what would now be wider than what is in effect is refused by the kernel, in its own turn.
 */
export class GateConfigWriter {
  constructor(
    private readonly writer: () => ConfigFilesWriter | undefined,
    private readonly target: { readonly plugin: string; readonly def: ConfigFileDef<GateConfig> },
  ) {}

  /**
   * Saves ONLY the axes a permission save really moved, each merged into its capability inside the kernel's own turn
   * (`within: ['grants']`, `deep`): another capability, the other axis of this one, and a change waiting in the file are
   * never written over. `confirmed` is Gate's yes to a widening for THIS request (the machine itself), never anything else.
   */
  async writeGrantChanges(changes: readonly GrantAxisChange[], confirmed: boolean): Promise<void> {
    const grants: Record<string, Record<string, boolean>> = {};
    for (const change of changes)
      grants[change.capability] = { ...grants[change.capability], [change.axis]: change.on };
    await this.write({ grants }, ['grants'], true, confirmed);
  }

  /**
   * Saves ONLY the security fields a save really moved (the member unlock is never one of them), merged into the block the
   * file holds. A file with NO `security` block cannot take a merge (a block holds every field, so the schema would refuse
   * the fragment): then the block in effect (the product's own values) is written whole with the changes in it, pinned to the
   * file that was read, so a file that moved meanwhile is refused as moved rather than written over.
   */
  async writeSecurityChanges(
    changed: Partial<SecuritySettings>,
    confirmed: boolean,
    inEffect: () => GateConfig['security'] | undefined,
  ): Promise<void> {
    const read = await this.writer()?.read(this.target);
    const written: unknown = read?.written;
    const holdsBlock =
      typeof written === 'object' &&
      written !== null &&
      typeof (written as { security?: unknown }).security === 'object';
    if (holdsBlock) return await this.write({ security: changed }, ['security'], false, confirmed);
    const current = inEffect();
    if (current === undefined) throw new GateConfigNotSaved('gate.yaml could not be read, so nothing was saved');
    await this.write({ security: { ...current, ...changed } }, ['security'], false, confirmed, read?.etag);
  }

  private async write(
    patch: Record<string, unknown>,
    within: readonly string[],
    deep: boolean,
    confirmed: boolean,
    ifMatch?: string,
  ): Promise<void> {
    const writer = this.writer();
    if (writer === undefined)
      throw new GateConfigNotSaved('this daemon has no config writer for gate.yaml, so nothing was saved');
    // Said ONLY when Gate has really allowed a widening for this request. Otherwise the kernel judges the merged result
    // against what is in effect, in its own turn, and REFUSES what would now be wider: nothing is written or left waiting.
    const outcome = await writer.write(
      this.target,
      { patch, within, ...(deep ? { deep: true as const } : {}) },
      {
        ...(confirmed ? { confirmedLoosening: true } : { refuseIfHeld: true as const }),
        ...(ifMatch === undefined ? {} : { ifMatch }),
      },
    );
    switch (outcome.kind) {
      case 'written':
        return;
      case 'held':
        throw new GateConfigNotSaved(
          'gate.yaml was saved but waits for the owner to confirm it, so nothing changed yet',
        );
      case 'conflict':
        if (ifMatch !== undefined) throw new GateSettingMovedMeanwhile();
        throw new GateConfigNotSaved('gate.yaml changed while this was being saved; read it again and retry');
      case 'refused':
        if (outcome.reason === 'would_hold') throw new GateSettingMovedMeanwhile();
        throw new GateConfigNotSaved(
          `gate.yaml refused the change (${outcome.reason}${outcome.issues[0] === undefined ? '' : `: ${outcome.issues[0].message}`}), so nothing was saved`,
        );
    }
  }
}
