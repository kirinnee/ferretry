import type { FerretId } from '@ferretry/kernel/contract';
import type { VaultApi } from '@ferretry/core-vault/contract';
import type { DeviceCodeLooks, TerminalLook } from '../../lib/device-codes/service.ts';

/**
 * WHAT A DEVICE CODE LOOKS AT, through the Vault (the same reach the phone approval has): the ferret's terminal screen and the
 * program the kernel proved in front of it. A Vault that offers no such look answers nothing, so no request is raised.
 */
export class VaultTerminalLooks implements DeviceCodeLooks {
  constructor(private readonly vault: () => Pick<VaultApi, 'terminalLook'>) {}

  async look(ferret: string, key: string): Promise<TerminalLook | undefined> {
    return await this.vault().terminalLook?.(ferret as FerretId, key);
  }
}
