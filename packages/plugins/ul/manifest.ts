import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { definePlugin, route, verb } from '@ferretry/kernel/manifest';
import { UlWordsChanged } from './contract/events.ts';
import { UlSpaces } from './contract/spaces.ts';
import { WORDS } from './contract/state.ts';

const WORDS_GUARD = { none: 'a word and what it means, as a ferret or the owner wrote it; never a secret' } as const;
const WHERE = { name: 'where', help: 'an item (^A12) or a topic (T12)' } as const;

/**
 * UL (ubiquitous language): what the uncommon words of a text mean, shown where the word stands. A word lives in a NAMESPACE
 * (`{ kind, id }`: an item, a topic, a project); a read walks the namespaces nearest first and the nearest that names a word keeps it.
 * This plugin keeps the words and gives them to the shell's one door (the app hook `ul.words`), so no page knows it: switched off,
 * every text is plain, nothing is read, no ferret is told about it (docs/ul.md).
 */
export default definePlugin({
  id: 'ul',
  title: 'UL',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['instruction', 'command', 'view'],

  // Asks: whose item or topic it is (only the ferret that raised it, or the owner, says what its words mean). Ferrets: a chat's folder.
  needs: { asks: AsksPortV2, ferrets: FerretsPort },
  // Optional: with a plugin off, the namespace it names is simply not read. An item works with all three off.
  uses: { projects: ProjectsPort, board: BoardPort },

  // Each text is said only while the plugin it speaks of runs, and only to a lead.
  instructions: [
    { id: 'ul-item', text: 'instructions/item.md', when: { role: 'lead', background: false, withPlugin: 'agenda' } },
    { id: 'ul-topic', text: 'instructions/topic.md', when: { role: 'lead', withPlugin: 'topics' } },
    { id: 'ul-project', text: 'instructions/project.md', when: { role: 'lead' } },
  ],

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
        audit: { skip: 'the meaning of a word on an item or topic; the words themselves are the record' },
        guard: WORDS_GUARD,
      }),
    ],
    cli: [
      verb('ul show', {
        summary: 'print the words explained where an item or topic stands, and what each means',
        args: [WHERE],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('ul set', {
        summary: 'explain words on an item or topic: each use of the word in its text then shows the meaning',
        args: [WHERE, { name: 'words...', help: '"WORD=meaning", or "WORD|other name=meaning"' }],
      }),
      verb('ul remove', {
        summary: 'take words off an item or topic',
        args: [WHERE, { name: 'words...', help: 'the words to take off' }],
      }),
    ],
  },

  // The parts of a project: a plugin that knows them contributes their names here (docs/ul.md), and nobody is named by UL.
  hooks: { offers: [{ hook: UlSpaces }] },

  // `publishes`: after a write landed, so that open pages read the text again.
  data: { state: [WORDS], publishes: [UlWordsChanged] },

  // A project's words are the UL.yaml of its repository, read through the Kernel's own no-link reader, at these places and no other.
  permissions: {
    roots: ['project-files'],
    projectFiles: ['UL.yaml', 'docs/UL.yaml', 'docs/standards/UL.yaml', 'docs/domain/UL.yaml'],
  },
});
