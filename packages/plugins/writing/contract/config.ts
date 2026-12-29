import { defineConfig, neverLoosens } from '@ferretry/kernel/contract';
import { WritingFileSchema, writingPromptFromFile } from './prompt.ts';

/**
 * `writing.yaml`: the one prompt the owner owns, in a `prompt:` block. Words cannot widen authority or spend, so an
 * edit is held only for a `${secret:NAME}` reference it adds (the kernel's own rule, which the prompt cannot opt out
 * of); a broken file keeps its last good version in effect (docs/config-files.md).
 */
export const WRITING_CONFIG = defineConfig({
  file: 'writing.yaml',
  schema: WritingFileSchema,
  axis: 'configure',
  loosens: neverLoosens,
  names: { prompt: 'What every ferret is told about writing' },
  inForce: written => ({ prompt: writingPromptFromFile(written) }),
});
