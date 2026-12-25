import { PROSE_WORDS_HOOK, provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { proseWords } from './words.ts';

/** UL's app half: no page of its own, only the words of a shown text (`prose.words`). */
export default provideToShell(implementApp(manifest, { build: () => ({}) }), {
  hooks: { [PROSE_WORDS_HOOK]: ({ client }) => proseWords(client) },
});
