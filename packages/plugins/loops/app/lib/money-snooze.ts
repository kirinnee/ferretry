import type { PluginClient } from '@ferretry/kernel/manifest';

/** The device's next 9 AM, after the Usage day turns when that boundary applies. */
export function moneySnoozeAt(now: number, dayTurnsAt?: number): number {
  const anchor = Math.max(now, dayTurnsAt ?? now);
  const next = new Date(anchor);
  next.setHours(9, 0, 0, 0);
  if (next.getTime() <= anchor) next.setDate(next.getDate() + 1);
  return next.getTime();
}

/** The existing Agenda put-away act changes no money or run state. */
export const leaveMoneyStopped = async (
  client: Pick<PluginClient, 'call'>,
  ask: string,
  until: number,
  id: string = crypto.randomUUID(),
): Promise<void> => {
  await client.call('POST /v1/machine/agenda', {
    body: { action: 'snooze', id: ask, until: new Date(until).toISOString() },
    headers: { 'x-fy-request-id': id },
  });
};
