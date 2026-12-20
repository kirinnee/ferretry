import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { SignInStopNotifier } from '../../lib/sign-in-stop/service.ts';

/** The send id of the words about one stop: one tell per stop, however often it is asked (Asks dedupes by it). */
export const signInStopTellSendId = (ferret: string, stopId: string): string => `sign-in-stop-${ferret}-${stopId}`;

/**
 * Tells the ferret the owner stopped a sign-in (or did not answer in time), through Asks (`AsksApiV2.tell`: the same delivery an
 * owner's answer uses). Total: a ferret that cannot be told is simply not told. The words are the service's own and carry no
 * account and no page text.
 */
export class AsksSignInStopNotifier implements SignInStopNotifier {
  constructor(private readonly asks: Pick<AsksApiV2, 'tell'>) {}

  async tell(ferret: string, stopId: string, message: string): Promise<void> {
    await this.asks.tell?.(ferret, message, signInStopTellSendId(ferret, stopId)).catch(() => undefined);
  }
}
