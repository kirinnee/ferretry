import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretChanged, FerretsPort, LaunchParts } from '@ferretry/core-ferrets/contract';
import { definePlugin, route, verb } from '@ferretry/kernel/manifest';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { PullsPort } from '@ferretry/plugin-pulls/contract';
import { TerminalsPort } from '@ferretry/plugin-terminals/contract';
import { MAP_STATE } from './contract/state.ts';

const READ = {
  minimum: 'operator',
  caller: 'any',
  noStore: true,
  audit: { skip: 'a read' },
  guard: { none: 'titles, states and a ferret’s own words out of Ferretry’s records, each saved secret masked' },
} as const;
const WRITE = {
  minimum: 'operator',
  caller: 'any',
  noStore: true,
  audit: { skip: 'a ferret’s own word on its own map, which nothing else reads' },
  guard: { none: 'one plain line of a ferret about its own work' },
} as const;

/**
 * map: everything a ferret holds, one line each, built from Ferretry's records whenever it is asked for. After a compaction a ferret reads it in
 * place of reading everything again (docs/map.md). Off: nobody asks for it, and a ferret reads what it read before.
 */
export default definePlugin({
  id: 'map',
  title: 'Map',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command'],

  // Its rules, items and topics; who it is, whom it leads and where it stands.
  needs: { asks: AsksPortV2, ferrets: FerretsPort },
  // Each has lines of its own; with one of them off those lines are not there.
  uses: { board: BoardPort, conversation: ConversationPort, terminals: TerminalsPort, pulls: PullsPort },

  actions: {
    routes: [
      route('GET /v1/map/:ferret', READ),
      route('GET /v1/map/:ferret/parts/:part', READ),
      route('PUT /v1/map/:ferret/steps/:id', {
        ...WRITE,
        naturallyIdempotent: 'the next step of a thing is set to these words: a repeat writes the same',
      }),
      route('POST /v1/map/:ferret/notes', {
        ...WRITE,
        naturallyIdempotent: 'the same words while that note is open are that note: a repeat answers its number',
      }),
      route('POST /v1/map/:ferret/done/:id', {
        ...WRITE,
        naturallyIdempotent: 'a closed thing stays closed: a repeat is told that there is none',
      }),
    ],
    cli: [
      verb('map [ferret]', {
        summary: 'everything you hold, one line each, out of Ferretry’s records: what you read after a compaction',
        args: [{ name: 'ferret', help: 'a helper of yours instead of you', optional: true }],
        options: [
          {
            flag: '--part <number>',
            help: 'one part of the map that a compaction is handed; nothing when there is none',
          },
        ],
      }),
      verb('map next', {
        summary: 'say the next step of a thing on your map in one line ("" takes it away)',
        args: [
          { name: 'id', help: 'a task (F12), a topic (T4), an item (A7), a job or a helper, by its name' },
          { name: 'step', help: 'one line, at most 120 letters' },
        ],
      }),
      verb('map add', {
        summary: 'put a promise or a note of your own on your map, where it stays until you close it',
        args: [{ name: 'note', help: 'one line, at most 200 letters' }],
      }),
      verb('map done', {
        summary: 'close a note (N3), say that you owe a ferret no reply, or put away a helper that ended',
        args: [{ name: 'id', help: 'N3, or the name of a ferret' }],
      }),
    ],
  },

  // A map full of "not set" says little, and a topic holds no next step of its own.
  instructions: [{ id: 'map', text: 'instructions/map.md', when: { role: 'lead' } }],

  data: { state: [MAP_STATE] },
  hooks: { takes: [{ hook: LaunchParts }, { hook: FerretChanged }] },
});
