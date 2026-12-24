import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
export const second = async (asks: Pick<AsksApiV2, 'tell'>): Promise<void> => {
  await asks.tell?.('lead-1', 'hello', 'x');
};
