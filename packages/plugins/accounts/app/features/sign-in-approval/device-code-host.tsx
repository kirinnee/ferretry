/**
 * Fetches the device-code card an ask points at from the daemon and keeps it fresh (W3-2). The request is read by its id from
 * `/v1/device-codes`, never from the ask's text (which holds no code); a daemon that no longer lists it draws nothing, and
 * the ask is a plain notice.
 */
import { useEffect, useState } from 'react';
import type { DeviceCode } from '../../../contract/routes/index.ts';
import { type AccountsClient, dismissDeviceCode, listDeviceCodes } from '../accounts/accounts-api.ts';
import { DeviceCodeCard } from './device-code-card.tsx';

const POLL_MS = 2_000;

export interface DeviceCodeHostProps {
  readonly client: AccountsClient;
  readonly requestId: string;
  /** The ferret the ask is about: a request is read only when it is that ferret's. */
  readonly ferret: string;
}

export function DeviceCodeHost({ client, requestId, ferret }: DeviceCodeHostProps) {
  const [found, setFound] = useState<DeviceCode | null>(null);

  useEffect(() => {
    setFound(null);
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      try {
        const { requests } = await listDeviceCodes(client, { quiet: true });
        const request = requests.find(each => each.id === requestId && each.ferret === ferret);
        if (!current) return;
        setFound(request ?? null);
        if (request?.state === 'waiting') timer = setTimeout(() => void read(), POLL_MS);
      } catch {
        if (current) timer = setTimeout(() => void read(), POLL_MS * 3);
      }
    };
    void read();
    return () => {
      current = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, requestId, ferret]);

  if (found === null) return null;
  return (
    <DeviceCodeCard
      request={found}
      onDismiss={async () => {
        await dismissDeviceCode(client, found);
        setFound({ ...found, state: 'dismissed' });
      }}
    />
  );
}
