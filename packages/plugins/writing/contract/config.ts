import { defineConfig, neverLoosens } from '@ferretry/kernel/contract';
import { WritingFileSchema } from './prompt.ts';

/**
 * `writing.yaml`: the one prompt the owner owns, in a `prompt:` block. Words cannot widen authority or spend, so no edit
 * of it is ever held; a broken file keeps its last good version in effect (docs/config-files.md).
 */
export const WRITING_CONFIG = defineConfig({
  file: 'writing.yaml',
  schema: WritingFileSchema,
  axis: 'configure',
  loosens: neverLoosens,
});
