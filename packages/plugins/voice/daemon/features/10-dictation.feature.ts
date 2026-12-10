import { DEFAULT_VOICE_CONFIG, VOICE_CONFIG } from '../../contract/index.ts';
import { dictationRoutes } from '../routes/dictation.ts';
import { type CleanupSettings, DEFAULT_CLEANUP_SETTINGS } from '../lib/stt/enhancement.ts';
import { SttEnhancementService } from '../lib/stt/enhancer.ts';
import type { VoiceFeature } from './types.ts';

/**
 * DICTATION CLEAN-UP: the enhancer (`POST /v1/stt/enhance`) and the settings read. It holds no credential: the provider key is
 * spent only through the Vault's outbound holder; the cleanup settings are `voice.yaml`, read per call so an edit takes
 * effect at once; one log line per call carries sizes and reasons only, because the report type has no field a
 * transcript could ride in.
 */
export default {
  id: 'dictation',
  register: f => {
    const { kernel } = f;
    const log = kernel.log.child('stt');
    const cleanup = (): CleanupSettings => kernel.config.file(VOICE_CONFIG)?.postProcessing ?? DEFAULT_CLEANUP_SETTINGS;
    const enhancement = new SttEnhancementService(f.authorizer, f.stopwatch, {
      cleanup,
      report: report => log.info('stt.enhance', { ...report }),
    });
    return {
      routes: dictationRoutes(enhancement),
      port: {
        enhance: async input => await enhancement.enhance(input),
        settings: () =>
          kernel.config.file(VOICE_CONFIG) ?? { ...DEFAULT_VOICE_CONFIG, postProcessing: DEFAULT_CLEANUP_SETTINGS },
      },
    };
  },
} satisfies VoiceFeature;
