import { audit, cap } from '@ferretry/core-gate/contract';
import { FerretsPort, LaunchParts } from '@ferretry/core-ferrets/contract';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { definePlugin, route, settingsTab, verb } from '@ferretry/kernel/manifest';
import { WRITING_CONFIG } from './contract/index.ts';

const fleetConfigure = cap('fleet', 'configure');
const configured = audit('fleet.configured');

/** The prompt is the owner's own words about style: no pane, page or vault text, no secret. */
const PROMPT_TEXT = { none: 'the owner’s own writing prompt; no pane, page or vault text' } as const;

/**
 * Writing: the ONE prompt the owner owns for every writer of task titles and specs, agenda asks and topic pages
 * (`writing.yaml`, docs/writing-prompt.md). It starts from the site style, is edited in Settings › Writing, with
 * `fy writing set` or by hand, and rides into every ferret's launch. Board and Asks ship the line that says "follow
 * it"; this plugin ships the prompt, so a style change is made once.
 */
export default definePlugin({
  id: 'writing',
  title: 'Writing',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['instruction', 'command', 'view'],

  // Running ferrets: who is running (Ferrets) and the queued message that tells each the new prompt (Conversation).
  needs: { conversation: ConversationPort, ferrets: FerretsPort },

  actions: {
    routes: [
      // Every ferret reads it (`fy writing`), so any credential this daemon issued may.
      route('GET /v1/writing', {
        minimum: 'authenticated',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read' },
        guard: PROMPT_TEXT,
      }),
      route('PUT /v1/writing', {
        minimum: 'operator',
        caller: 'person',
        capability: fleetConfigure,
        naturallyIdempotent:
          'a whole-prompt save names the etag it read: a repeat finds the file moved (409) or writes the same text',
        noStore: true,
        audit: configured,
        guard: PROMPT_TEXT,
      }),
    ],
    cli: [
      verb('writing', {
        summary: 'print the writing prompt every ferret follows for titles, tasks, agendas and topic pages',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('writing set', {
        summary:
          'replace the writing prompt with the text of a file (- reads stdin); an empty file restores the default',
        args: [{ name: 'file', help: 'a text file, or - for stdin' }],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('writing reset', {
        summary: 'go back to the built-in writing prompt',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
    ],
  },

  ui: {
    settings: [settingsTab('writing', { icon: 'scroll-text', group: 'agent-settings', label: 'Writing', order: 45 })],
  },

  data: {
    config: [WRITING_CONFIG],
  },

  hooks: {
    takes: [{ hook: LaunchParts }],
  },
});
