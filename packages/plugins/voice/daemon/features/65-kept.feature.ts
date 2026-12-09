import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { auditActorOf, deviceKeyOf, mayUseFleet, sentRecorder } from '../lib/stream/accept.ts';
import { keptRoutes } from '../lib/stream/kept.ts';
import { type VoiceFeature, built } from './types.ts';

/**
 * KEPT WORDS: a turn cancelled because the phone went silent at send time is kept for ten minutes, offered back with Send /
 * Drop, and never auto-sent. The routes that send or drop it, against the stream's registry.
 */
export default {
  id: 'kept',
  register: f => {
    const { kernel, gate } = f;
    const { registry, send, resolveFerret, fleetUseGranted, log } = built(f.late.stream, 'voice stream');
    return {
      routes: keptRoutes({
        registry,
        clock: kernel.clock,
        send,
        resolveFerret,
        mayChat: call => mayUseFleet((call as { readonly governance?: CallerGovernance }).governance, fleetUseGranted),
        deviceOf: call => deviceKeyOf(call as Parameters<typeof deviceKeyOf>[0]),
        recordSent: (call, ferretId) =>
          sentRecorder(
            { audit: async draft => await gate.audit(draft), log },
            auditActorOf(call as Parameters<typeof auditActorOf>[0]),
            'kept',
          )(ferretId),
        log,
      }),
    };
  },
} satisfies VoiceFeature;
