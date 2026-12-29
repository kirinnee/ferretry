import { provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import { UL_WORDS_HOOK } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { ulWords } from './words.ts';

/** UL's app half: no page of its own, only the words of a shown text, given to the shell's one door (`ul.words`). */
export default provideToShell(implementApp(manifest, { build: () => ({}) }), {
  hooks: { [UL_WORDS_HOOK]: ({ client }) => ulWords(client) },
});
