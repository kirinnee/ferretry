/**
 * WHY A NEW PAIRING CODE WOULD BE USELESS, said to the person making it BEFORE it is made. The redeemer is always given
 * the one answer a wrong code gets, so a stranger learns nothing; only somebody who may make codes reads this.
 */
export type PairingMintBlock =
  | {
      readonly kind: 'devices';
      readonly most: number;
      /** The device nobody has used for longest, by the name it was paired under: the one to remove first. */
      readonly unusedLongest?: string;
    }
  | { readonly kind: 'hour'; readonly most: number; readonly retryInMs: number };

/** The sentence the person reads (and `fy pair` prints) when no code is made. Short and plain; no clock zone to get wrong. */
export function mintBlockSentence(block: PairingMintBlock): string {
  if (block.kind === 'devices')
    return `This computer has ${String(block.most)} devices, the most it can hold. Remove one first: Settings › Devices, or the device revoke command at the machine.${
      block.unusedLongest === undefined ? '' : ` The one unused longest is “${block.unusedLongest}”.`
    }`;
  const minutes = Math.max(1, Math.ceil(block.retryInMs / 60_000));
  return `${String(block.most)} devices were added in the last hour, the most this computer takes. Try again in ${String(minutes)} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}
