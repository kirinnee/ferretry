import type { FerretsApi, FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { WardenSendOnly } from '../../contract/port.ts';
import { SessionSendError } from '../../contract/lib/send/errors.ts';

/** Final bounded proof for a one-shot send. Late reads cannot revive an expired authorization. */
export async function confirmSendOnly(
  ferrets: FerretsApi,
  clock: Clock,
  id: FerretId,
  only: WardenSendOnly,
): Promise<void> {
  let live = true;
  let cancel = (): void => {};
  const proof = async (): Promise<boolean> => {
    if (clock.nowMs() >= only.expiresAt || !(await only.confirm())) return false;
    const found = await ferrets.get(id);
    const prompt = await ferrets.prompt?.(id);
    const launch = await ferrets.handle(id);
    return (
      live &&
      clock.nowMs() < only.expiresAt &&
      launch === only.launch &&
      found?.mode === 'auto' &&
      found.state === 'idle' &&
      found.finishedAt === undefined &&
      found.waiting === undefined &&
      (found.working === undefined || Date.parse(found.working.until) <= clock.nowMs()) &&
      prompt?.turnState === 'your-turn' &&
      Date.parse(prompt.turnStateAt ?? '') === only.endedAt &&
      prompt.permissionRequest === undefined &&
      prompt.dialog === undefined &&
      (await only.confirm()) &&
      live &&
      clock.nowMs() < only.expiresAt
    );
  };
  const bound = new Promise<boolean>(resolve => {
    cancel = clock.after(milliseconds(2_000), () => {
      live = false;
      resolve(false);
    });
  });
  try {
    if (!(await Promise.race([proof().catch(() => false), bound])))
      throw new SessionSendError('refused', 'the conditional Warden send is stale or could not be proved safe');
  } finally {
    live = false;
    cancel();
  }
}
