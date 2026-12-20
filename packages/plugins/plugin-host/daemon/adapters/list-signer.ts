import type { IdentitySigner } from '@ferretry/kernel/contract';
import type { ListSigner } from '../lib/ports.ts';

/** Signs the plugin list with the daemon's identity, through the catalog signer's `plugin-list` kind (the kernel keeps the key). */
export class IdentityListSigner implements ListSigner {
  constructor(private readonly signer: IdentitySigner) {}

  async sign(canonical: Uint8Array): Promise<{ readonly publicKey: string; readonly signature: string }> {
    const signed = await this.signer.signRegistry({ kind: 'plugin-list', canonical });
    return { publicKey: signed.publicKey, signature: signed.signature };
  }
}
