import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { SecretStoreError } from '../seal.ts';
import { type SignInWaysDocument, SignInWaysDocumentSchema } from './document.ts';

/** The ways' one document, read and written whole. A file that cannot be used raises; it is never read as empty. */
export interface SignInWaysStore {
  read(): Promise<SignInWaysDocument>;
  write(document: SignInWaysDocument): Promise<void>;
}

/**
 * The ways through the kernel's state port (`state/accounts/sign-in-ways.json`, `0600`): addresses, kinds and dates, never a
 * value. DAMAGED IS NOT EMPTY, as for the other Accounts files: a file the kernel reads as damaged, or one that does not
 * parse, raises, and only a home that never kept a way answers the empty document. No part of the file reaches an error.
 */
export class StateSignInWaysStore implements SignInWaysStore {
  constructor(
    private readonly state: Pick<StatePort, 'read' | 'write'>,
    private readonly file: StateFileDef,
  ) {}

  async read(): Promise<SignInWaysDocument> {
    const read = await this.state.read(this.file);
    if (!read.ok) throw new SecretStoreError('unreadable', read.error.sentence);
    if (read.value === undefined) return { ways: [] };
    const parsed = SignInWaysDocumentSchema.safeParse(read.value);
    if (!parsed.success) throw new SecretStoreError('unreadable', 'sign-in-ways.json is not a list this daemon writes');
    return parsed.data;
  }

  async write(document: SignInWaysDocument): Promise<void> {
    await this.state.write(this.file, document);
  }
}
