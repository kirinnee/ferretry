import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { mayUseFleet } from '../lib/stream/accept.ts';
import { enterVoiceChat } from '../lib/stream/entry.ts';
import { entryRoutes } from '../routes/entry.ts';
import { type VoiceFeature, built } from './types.ts';

/** THE ENTRY: a phone's own voice mode asks the machine to tell the ferret once, against the same claim the stream uses. */
export default {
  id: 'entry',
  register: f => {
    const { kernel } = f;
    const { registry, send, resolveFerret, fleetUseGranted, log } = built(f.late.stream, 'voice stream');
    return {
      routes: entryRoutes((body, call) =>
        enterVoiceChat(
          {
            registry,
            clock: kernel.clock,
            send,
            resolveFerret,
            log,
            mayChat: () =>
              mayUseFleet((call as { readonly governance?: CallerGovernance }).governance, fleetUseGranted),
          },
          body,
        ),
      ),
    };
  },
} satisfies VoiceFeature;
