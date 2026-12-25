import { AgendaWordsHook } from '@ferretry/core-asks/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { LaunchParts } from '@ferretry/core-ferrets/contract';
import { definePlugin, route, verb } from '@ferretry/kernel/manifest';
import { WORDS } from './contract/state.ts';

const WORDS_GUARD = { none: 'a word and what it means, as a ferret or the owner wrote it; never a secret' } as const;

/**
 * UL (ubiquitous language): what the uncommon words of a text mean, shown where the word stands. A word lives in a NAMESPACE (an item, a
 * topic, a project); the nearest one wins. This plugin keeps the words and gives them to the shell's one door (`prose.words`), so no page
 * knows it: switched off, every text is plain and no ferret is told about it (docs/ul.md).
 */
export default definePlugin({
  id: 'ul',
  title: 'UL',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['instruction', 'command', 'view'],

  // Whose item it is: only the ferret that raised it, or the owner, says what its words mean.
  needs: { asks: AsksPortV2 },

  actions: {
    routes: [
      route('GET /v1/ul/words/:kind/:id', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read' },
        guard: WORDS_GUARD,
      }),
      route('PUT /v1/ul/words/:kind/:id', {
        minimum: 'operator',
        caller: 'any',
        naturallyIdempotent: 'a word is set to its meaning or taken out by its name: a repeat writes the same words',
        noStore: true,
        audit: { skip: 'the meaning of a word on an item; the words themselves are the record' },
        guard: WORDS_GUARD,
      }),
    ],
    cli: [
      verb('ul show', {
        summary: 'print the words explained on an item, and what each means',
        args: [{ name: 'item', help: 'the item (A12)' }],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('ul set', {
        summary: 'explain words on an item: each use of the word in its text then shows the meaning',
        args: [
          { name: 'item', help: 'the item (A12)' },
          { name: 'words...', help: '"WORD=meaning", or "WORD|other name=meaning"' },
        ],
      }),
      verb('ul remove', {
        summary: 'take words off an item',
        args: [
          { name: 'item', help: 'the item (A12)' },
          { name: 'words...', help: 'the words to take off' },
        ],
      }),
    ],
  },

  data: { state: [WORDS] },

  hooks: {
    takes: [{ hook: LaunchParts }, { hook: AgendaWordsHook, key: 'ul' }],
  },
});
