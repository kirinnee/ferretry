import type { ConfigFilesWriter, ConfigFileDef } from '@ferretry/kernel/contract';
import {
  type GateConfig,
  type LooseningKey,
  looseningKeyOf,
  SETTING_MOVED_SENTENCE,
  type SecuritySettingField,
  type SecuritySettings,
} from '../../../contract/index.ts';
import type { GrantAxisChange } from '../../lib/grants/service.ts';

/** `gate.yaml` could not be saved: nothing was applied. The sentence names why, never a value. */
export class GateConfigNotSaved extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GateConfigNotSaved';
  }
}

/** The setting changed on the machine before the save was written: nothing was written. */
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
 * and with `refuseIfHeld`: a save that no longer fits what is in effect is refused by the kernel, in its own turn.
 */
export class GateConfigWriter {
  constructor(
    private readonly writer: () => ConfigFilesWriter | undefined,
    private readonly target: { readonly plugin: string; readonly def: ConfigFileDef<GateConfig> },
  ) {}

  /**
   * Saves ONLY the axes a permission save really moved, each merged into its capability inside the kernel's own turn
   * (`within: ['grants']`, `deep`): another capability, the other axis of this one, and a change waiting in the file are
   * never written over. `widening` lists the axes Gate has allowed to turn ON for THIS request (the machine itself); the
   * kernel's yes covers those and nothing else.
   */
  async writeGrantChanges(changes: readonly GrantAxisChange[], widening: readonly GrantAxisChange[]): Promise<void> {
    const grants: Record<string, Record<string, boolean>> = {};
    for (const change of changes)
      grants[change.capability] = { ...grants[change.capability], [change.axis]: change.on };
    await this.write(
      { grants },
      ['grants'],
      true,
      widening.map(change => `grants.${change.capability}.${change.axis}` as const),
      () => true,
    );
  }

  /**
   * Saves ONLY the security fields a save really moved (the member unlock is never one of them), merged into the block the
   * file holds. `widening` lists the fields Gate has allowed to loosen for THIS request (the machine itself, or the unlock
   * hours with a claimed fresh passkey); the kernel's yes covers those and nothing else.
   */
  async writeSecurityChanges(
    changed: Partial<SecuritySettings>,
    widening: readonly SecuritySettingField[],
    mayStill: () => boolean,
  ): Promise<void> {
    await this.write(
      { security: changed },
      ['security'],
      false,
      widening.map(field => `security.${field}` as const),
      mayStill,
    );
  }

  private async write(
    patch: Record<string, unknown>,
    within: readonly string[],
    deep: boolean,
    allowed: readonly LooseningKey[],
    mayStill: () => boolean,
  ): Promise<void> {
    const writer = this.writer();
    if (writer === undefined)
      throw new GateConfigNotSaved('this daemon has no config writer for gate.yaml, so nothing was saved');
    // The kernel judges the merged result against what is in effect, in its own turn. Its yes is given ONLY to a sentence
    // about what Gate has really allowed for this request, found by its key; anything else is refused: nothing is written or left waiting.
    const outcome = await writer.write(
      this.target,
      { patch, within, ...(deep ? { deep: true as const } : {}) },
      {
        refuseIfHeld: true,
        ...(allowed.length === 0
          ? {}
          : {
              judge: (sentences: readonly string[]) =>
                mayStill() &&
                sentences.every(sentence => {
                  const key = looseningKeyOf(sentence);
                  return key !== undefined && allowed.includes(key);
                }),
            }),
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
        throw new GateConfigNotSaved('gate.yaml changed while this was being saved; read it again and retry');
      case 'refused':
        if (outcome.reason === 'would_hold') throw new GateSettingMovedMeanwhile();
        throw new GateConfigNotSaved(
          `gate.yaml refused the change (${outcome.reason}${outcome.issues[0] === undefined ? '' : `: ${outcome.issues[0].message}`}), so nothing was saved`,
        );
    }
  }
}
