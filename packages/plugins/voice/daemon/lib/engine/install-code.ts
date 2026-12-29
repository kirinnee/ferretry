import { VoiceEngineError, type VoiceEngineFailureCode } from '../../../contract/index.ts';

/** The code an Install ends with on this error; a download that failed when it is none of ours, or only a refusal to be used right now. */
export const installCodeOf = (error: unknown): VoiceEngineFailureCode =>
  error instanceof VoiceEngineError && error.code !== 'not_ready' && error.code !== 'too_slow'
    ? error.code
    : 'download_failed';
