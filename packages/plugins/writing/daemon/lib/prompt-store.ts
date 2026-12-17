import type { ConfigPort } from '@ferretry/kernel/contract';
import {
  isDefaultWritingPrompt,
  WRITING_CONFIG,
  type WritingDocument,
  type WritingFile,
  writingPromptFromFile,
} from '../../contract/index.ts';

/** What a save of the prompt came to. A conflict and a refusal carry the words the caller says aloud. */
export type PromptWrite =
  | { readonly kind: 'written'; readonly document: WritingDocument }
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

  /** The prompt, whether it is the built-in one, the etag a write must name, and what is wrong with the file. */
  async document(): Promise<WritingDocument> {
    const file = this.config.file(WRITING_CONFIG) as WritingFile | undefined;
    const state = this.config.fileState(WRITING_CONFIG);
    return {
      text: writingPromptFromFile(file),
      isDefault: isDefaultWritingPrompt(file),
      etag: await this.config.etag(WRITING_CONFIG),
      problems: state.state === 'invalid' ? [...state.sentences] : [],
    };
  }

  /**
   * Replaces the prompt with `text`, only if the file still has `etag`. Blank text removes the key, so the default
   * stands again.
   */
  async write(text: string, etag: string): Promise<PromptWrite> {
    const outcome = await this.config.writeAsOwner(
      WRITING_CONFIG,
      undefined,
      { patch: { prompt: text.trim() === '' ? undefined : text } },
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
      case 'held':
        return { kind: 'written', document: await this.document() };
    }
  }
}
