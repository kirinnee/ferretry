/**
 * The session document's half of an owner's cut-off (`credentialRevoked`, and the erased `capabilityHash`), as Ferrets'
 * service reads and writes it. The OTHER half is the token directory's (`tokens.json`). A person cutting a ferret off
 * has ONE intention, so a cut-off is written to both and read from both: a ferret is cut off when EITHER says so.
 */
export interface SessionCutOffMark {
  isCutOff(id: string): Promise<boolean>;
  cutOff(id: string): Promise<void>;
  restore(id: string): Promise<void>;
}
