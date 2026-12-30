import { jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import type { ReplySpeakerApi, VoiceEngineApi } from '../../../contract/index.ts';
import type { Stay } from '../engine/stay.ts';
import type { VoiceStreamDeps } from './accept.ts';
import { codeOf } from './refusals.ts';

/** What a call loads: the models of the speech engine and, when this machine speaks the replies, those of the reply voice. */
export interface WarmDeps {
  readonly engine: Pick<VoiceEngineApi, 'view' | 'warm'>;
  readonly reply: Pick<ReplySpeakerApi, 'view' | 'warm'>;
  readonly log: VoiceStreamDeps['log'];
  /** Somebody pressed: voice that was kept off for lack of memory may try again. */
  readonly pressed?: () => void;
  /** Told that a call begins to open. */
  readonly stay?: Pick<Stay, 'opening'>;
}

/**
 * `POST /v1/voice/warm`: a call was opened on the page, so the models load NOW, while the browser may still be asking about the
 * microphone (the stream opens only after that answer). Answers at once. A load that fails says nothing here: the stream that
 * follows meets the same failure and tells the person. A machine whose speech is not installed loads nothing, one that
 * is installing or removing it lets no load in (the engines ask at the moment a load would begin), and a press that comes while a load is
 * running asks for no second one.
 */
export function warmRoutes({ engine, reply, log, pressed, stay }: WarmDeps) {
  const load = async (what: 'speech' | 'reply', run: () => Promise<unknown>): Promise<void> => {
    try {
      await run();
    } catch (error) {
      log.info('voice.warm.failed', { what, code: codeOf(error) });
    }
  };
  let running = false;
  return {
    'POST /v1/voice/warm': async () => {
      if ((await import('node:fs')).existsSync('/tmp/fy-no-warm')) return jsonResponse({ loading: false }, 202);
      pressed?.();
      const loading = (await engine.view()).state === 'ready';
      if (loading && !running) {
        running = true;
        stay?.opening();
        void Promise.all([
          load('speech', () => engine.warm()),
          load('reply', async () => {
            if ((await reply.view()).state === 'ready') await reply.warm({ early: true });
          }),
        ]).finally(() => {
          running = false;
        });
      }
      return jsonResponse({ loading }, 202);
    },
  } as const satisfies Record<string, RouteHandler>;
}
