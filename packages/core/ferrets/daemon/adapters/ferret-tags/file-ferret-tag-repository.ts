import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { FerretTagsDocument } from '../../../contract/index.ts';
import type { FerretTagRepository } from '../../lib/ferret-tags/index.ts';

const EMPTY: FerretTagsDocument = { ferrets: {} };

/**
 * The tags of every ferret in one small file, `state/ferrets/tags.json`, written through the kernel store. What was read is
 * kept against the file's identity (one lstat, no read), as the owner's pins are: every fleet read asks for it. A file that is
 * not there is no tags; one that is there and cannot be read REJECTS, so a change never writes over it.
 */
export class StateFerretTagRepository implements FerretTagRepository {
  constructor(
    private readonly state: Pick<StatePort, 'read' | 'write' | 'version'>,
    private readonly file: StateFileDef<string, FerretTagsDocument>,
  ) {}

  private kept: { readonly etag: string; readonly document: Promise<FerretTagsDocument> } | undefined;

  async load(): Promise<FerretTagsDocument> {
    const version = await this.state.version(this.file);
    if (version === undefined) {
      this.kept = undefined;
      return EMPTY;
    }
    if (this.kept?.etag !== version.etag) {
      // The identity was taken before the read: a file that moves in between has another one at the next load.
      const mine = { etag: version.etag, document: this.read() };
      this.kept = mine;
      mine.document.catch(() => {
        if (this.kept === mine) this.kept = undefined;
      });
    }
    return await this.kept.document;
  }

  private async read(): Promise<FerretTagsDocument> {
    const read = await this.state.read(this.file);
    // Its version was seen just before: a file that is there and gives nothing is a damaged one (`onDamaged` narrows it to nothing).
    if (!read.ok || read.value === undefined) throw new Error('the tags file cannot be read');
    return read.value;
  }

  async save(document: FerretTagsDocument): Promise<void> {
    this.kept = undefined;
    await this.state.write(this.file, document);
    this.kept = undefined;
  }
}
