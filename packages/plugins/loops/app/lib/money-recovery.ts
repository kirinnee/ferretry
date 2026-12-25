/** The card and the repeatable daemon walk use these same calls, with the server's plan and one identity per press. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { MoneyConsent } from '../../contract/money.ts';
import type { MoneyContinuation, MoneyRecoveryRun } from '../../contract/money-recovery.ts';
import { holdRequest } from './hold-request.ts';

type Client = Pick<PluginClient, 'call'>;
export interface MoneyPress {
  readonly id: string;
  readonly task: string;
  readonly consent: MoneyConsent;
  readonly continuation: MoneyContinuation;
  readonly words: string;
  allowed: boolean;
}
export function moneyPress(run: MoneyRecoveryRun, words: string, id = crypto.randomUUID()): MoneyPress {
  if (run.money === undefined || run.continuation === undefined)
    throw new Error('Read the current money choice again.');
  return {
    id,
    task: run.task,
    consent: { generation: run.money.generation, version: run.money.version, amountUsd: run.money.amountUsd },
    continuation: run.continuation,
    words,
    allowed: run.state === 'allowed',
  };
}

export async function continueMoneyRun(
  client: Client,
  press: MoneyPress,
  allowed: () => void | Promise<void> = () => {},
): Promise<'started' | 'lead'> {
  if (!press.allowed) {
    await client.call('POST /v1/rounds/:task/money/allow', {
      params: { task: press.task },
      body: press.consent,
      headers: { 'x-fy-request-id': `${press.id}:allow` },
    });
    press.allowed = true;
    await allowed();
  }
  const headers = { 'x-fy-request-id': `${press.id}:continue` };
  if (press.continuation.kind === 'hold') {
    await client.call('POST /v1/board/tasks/:taskId/hold', {
      params: { taskId: press.task },
      body: holdRequest(press.continuation.ask, 'more-rounds', press.words),
      headers,
    });
    return 'lead';
  }
  const result = await client.call<{ state?: string; generation?: number }>('POST /v1/rounds/:task/start', {
    params: { task: press.task },
    body: press.continuation.request,
    headers,
  });
  if (result.state !== 'active' || result.generation === undefined || result.generation <= press.consent.generation)
    throw new Error('The start did not confirm that rounds are active. Read the task again.');
  return 'started';
}
