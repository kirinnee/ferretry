import type { ConversationStageSource } from '@ferretry/core-ferrets/contract';
import {
  CODEX_LAUNCH_RECORD_KEY,
  LaunchRecords,
  LinkKept,
  SearchSources,
  TranscriptParsers,
} from '../../contract/index.ts';
import { openingAttachmentsSource } from '../attachments/adapters/opening-attachments.ts';
import { buildReading } from '../reading.ts';
import type { ConversationFeature } from './types.ts';

/**
 * Part b of Conversation's daemon half: the transcript reader, links, attachments and work search, built over
 * the same ports. The questions feature reads a Codex ferret's question from its transcript, and the queue feature
 * hands the Mailbox its stored originals, both through `f.late.reading`.
 */
export default {
  id: 'reading',
  register: f => {
    const b = buildReading({
      kernel: f.kernel,
      ferrets: f.ferrets,
      asks: f.asks,
      codexLaunch: async ferret => {
        // No provider (the Codex plugin is off) is no record: a pane call is then never pending.
        const source = f.hooks.provider(LaunchRecords, CODEX_LAUNCH_RECORD_KEY);
        return source === 'unavailable' ? undefined : await source.recordedLaunch(ferret);
      },
      onKept: (ferret, link) => f.kernel.events.publish(LinkKept, { ferret, link }),
      workSources: () => f.hooks.contributions(SearchSources).map(contribution => contribution.item),
      // The parsers harness plugins declare for their own transcript formats, asked on the first read (all plugins are built by then).
      parsers: () => f.hooks.contributions(TranscriptParsers).map(contribution => contribution.item),
    });
    f.late.reading = b;
    return {
      routes: b.routes,
      port: b.api,
      tools: { search_work: b.tools.search_work },
      // The `guard: 'secrets'` routes that already build their answer inside their own redaction read (the transcript reads
      // and the work search), or serve bytes no mask may touch (a transcript image). Every other such route is masked.
      scrubsItsOwnBody: [
        'GET /v1/ferrets/:ferretId/logs',
        'GET /v1/ferrets/:ferretId/messages',
        'GET /v1/ferrets/:ferretId/transcript-images/:handle',
        'GET /v1/search',
        'POST /v1/search/related',
      ],
      hooks: () => ({
        // The files a start was given (`fy start -f`): decoded, bounded and worded here, written and appended by Ferrets.
        // The one provider of this security-path hook (`takers: ['conversation']`), under its one key.
        'opening.attachments:opening': openingAttachmentsSource(),
        // A start that names a past conversation: its transcript staged into the harness's pool through the index's own
        // copy-on-link. The one provider of this security-path hook (`takers: ['conversation']`).
        'conversation.stage:conversation': { stage: b.stage } satisfies ConversationStageSource,
      }),
      stop: () => b.stop(),
    };
  },
} satisfies ConversationFeature;
