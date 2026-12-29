import type { FerretTagsDocument } from '../../../contract/index.ts';

/** Who changes a ferret's tags, from the admitted call alone: the host, a device, or an agent (naming its ferret when it has one). */
export type TagSetter =
  | { readonly by: 'host' }
  | { readonly by: 'device'; readonly device: string }
  | { readonly by: 'agent'; readonly ferret?: string };

/** What a reader is told of one ferret's tags: the words, and which of them an agent set. */
export interface FerretTagMarks {
  readonly tags: string[];
  readonly tagsByAgents?: string[];
}

/** Where the tags of every ferret are kept. */
export interface FerretTagRepository {
  /** What is stored, the same object while the file has not moved. It REJECTS when the file is there and cannot be read. */
  load(): Promise<FerretTagsDocument>;
  save(document: FerretTagsDocument): Promise<void>;
}

export type FerretTagErrorCode = 'full' | 'owner' | 'unreadable';

export class FerretTagError extends Error {
  constructor(
    readonly code: FerretTagErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'FerretTagError';
  }
}
