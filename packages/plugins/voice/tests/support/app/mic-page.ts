import type { MicEnvironment } from '../../../app/lib/stream/mic-source.ts';

/** The page side of a microphone environment for a suite that never looks at it: always visible, nothing to wait for. */
export const quietPage: Pick<MicEnvironment, 'visible' | 'onVisibility' | 'now' | 'repeat'> = {
  visible: () => true,
  onVisibility: () => () => undefined,
  now: () => 0,
  repeat: () => () => undefined,
};
