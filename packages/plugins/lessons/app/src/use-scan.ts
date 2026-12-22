/**
 * The newest scan on one daemon, kept fresh while somebody is looking: read on mount, then every `pollMs` ONLY while that
 * scan is running. Starting and cancelling go through here so the hub's inline bar and the dialog's progress are the same
 * fact. A daemon that cannot say keeps the last answer; the hub's own reads report the failure.
 */
import { useRead } from '@ferretry/app';
import { useCallback } from 'react';
import type { LessonsScanProgress, LessonsScanRequest } from '../../contract/index.ts';
import type { LessonsConnection } from './api.ts';

const SCAN_POLL_MS = 2_000;

export interface LessonsScanControl {
  readonly scan: LessonsScanProgress | null;
  /** Starts a scan; throws with the daemon's refusal (`409 scan_running` included). */
  readonly start: (request: LessonsScanRequest) => Promise<LessonsScanProgress>;
  readonly cancel: () => Promise<void>;
}

export function useLessonsScan({ api }: LessonsConnection, pollMs: number = SCAN_POLL_MS): LessonsScanControl {
  const { value, set } = useRead(call => api.scan(call), [api], {
    every: view => (view?.scan?.state === 'running' ? pollMs : undefined),
  });

  const start = useCallback(
    async (request: LessonsScanRequest) => {
      const started = await api.startScan({ body: request });
      set(() => ({ scan: started }));
      return started;
    },
    [api, set],
  );
  const cancel = useCallback(async () => {
    const cancelled = await api.cancelScan();
    set(() => ({ scan: cancelled }));
  }, [api, set]);

  return { scan: value?.scan ?? null, start, cancel };
}
