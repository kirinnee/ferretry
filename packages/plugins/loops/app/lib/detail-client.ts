import type { PluginClient } from '@ferretry/kernel/manifest';
import { RoundDetailSchema, type RoundDetail } from '../../contract/index.ts';

/** Polling covers quiet watch checks too: Loops currently publishes only watch-start, not every store change. */
export interface DetailTimer {
  every(callback: () => void, milliseconds: number): () => void;
}
export interface DetailState {
  readonly detail: RoundDetail | null;
  readonly error: string | null;
}

/** One in-flight read at a time; unmount/subject changes fence late answers and release the interval. */
export const followDetail = (
  client: Pick<PluginClient, 'call'>,
  task: string,
  timer: DetailTimer,
  changed: (state: DetailState) => void,
): (() => void) => {
  let live = true;
  let reading = false;
  const read = async (): Promise<void> => {
    if (reading) return;
    reading = true;
    try {
      const detail = RoundDetailSchema.parse(
        await client.call<unknown>('GET /v1/rounds/:task/detail', { params: { task } }),
      );
      if (live) changed({ detail, error: null });
    } catch (error) {
      if (live) changed({ detail: null, error: String(error) });
    } finally {
      reading = false;
    }
  };
  void read();
  const stop = timer.every(read, 15_000);
  return () => {
    live = false;
    stop();
  };
};
