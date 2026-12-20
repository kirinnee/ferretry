import type { ConfigPort } from '@ferretry/kernel/contract';
import {
  isDefaultWritingPrompt,
  WRITING_CONFIG,
  type WritingDocument,
  type WritingFile,
  writingPromptFromFile,
} from '../../contract/index.ts';

/**
 * What a save of the prompt came to. `written`: the new prompt is in effect. `held`: the file now holds the new words
 * but the kernel keeps the old prompt in effect until the owner confirms (the document says so in `held`). A conflict
 * and a refusal carry the words the caller says aloud.
 */
export type PromptWrite =
  | { readonly kind: 'written'; readonly document: WritingDocument }
  | { readonly kind: 'held'; readonly document: WritingDocument }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'refused'; readonly why: string };

/**
 * The writing prompt, read from and written to `writing.yaml` through the kernel's config port, the one writer: the
 * file is the source of truth, a broken file keeps its last good version in effect, and a save edits only the
 * `prompt` key so the owner's comments survive. Stateless: every read asks the port, so a hand edit is live at once.
 */
export class PromptStore {
  constructor(private readonly config: ConfigPort) {}

  /** The prompt in effect now (the built-in one when the file is absent or its `prompt` is blank). */
  text(): string {
    return writingPromptFromFile(this.config.file(WRITING_CONFIG) as WritingFile | undefined);
  }

  /**
   * The prompt, whether it is the built-in one, the etag a write must name, what is wrong with the file and what is
   * held. ONE coherent snapshot: the etag is asked FIRST, because it reloads the disk when the disk has moved, and the
   * text and state are read after it, so they are never older than the etag they travel with. (Read the other way
   * round, a hand edit not yet reloaded shows its old text under the NEW etag, and a save over it would pass.)
   */
  async document(): Promise<WritingDocument> {
    const etag = await this.config.etag(WRITING_CONFIG);
    const file = this.config.file(WRITING_CONFIG) as WritingFile | undefined;
    const state = this.config.fileState(WRITING_CONFIG);
    return {
      text: writingPromptFromFile(file),
      isDefault: isDefaultWritingPrompt(file),
      etag,
      problems: state.state === 'invalid' ? [...state.sentences] : [],
      held: state.state === 'held' ? [...state.sentences] : [],
    };
  }

  /**
   * Replaces the prompt with `text`, only if the file still has `etag`. Blank text writes a blank `prompt`, which
   * already means the built-in one: the key stays, so the comments around it stay too (removing the last key would
   * take its comment with it).
   */
  async write(text: string, etag: string): Promise<PromptWrite> {
    const outcome = await this.config.writeAsOwner(
      WRITING_CONFIG,
      undefined,
      { patch: { prompt: text.trim() === '' ? '' : text } },
      { ifMatch: etag },
    );
    switch (outcome.kind) {
      case 'conflict':
        return { kind: 'conflict' };
      case 'refused': {
        const why = outcome.issues.map(issue => issue.message).join('; ');
        return { kind: 'refused', why: why === '' ? outcome.reason : why };
      }
      case 'written':
        return { kind: 'written', document: await this.document() };
      case 'held':
        return { kind: 'held', document: await this.document() };
    }
  }
}
