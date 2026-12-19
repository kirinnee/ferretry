import { describe, expect, test } from 'bun:test';
import { KERNEL_REFUSALS } from '../../../contract/index.ts';
import { NoEffectError } from '../../../contract/http.ts';
import { StoreUpgradingError } from '../../../host/state/errors.ts';
import { failureResponse } from '../../../host/responses.ts';

describe('`store_upgrading`: the retryable answer while a saved file is upgraded (CORE-76)', () => {
  const error = new StoreUpgradingError('state/board/cards/c1.jsonl', 42);

  test('it did nothing, so an idempotent route keeps no receipt for it (a NoEffectError)', () => {
    expect(error).toBeInstanceOf(NoEffectError);
    expect(error.file).toBe('state/board/cards/c1.jsonl');
    expect(error.percent).toBe(42);
  });

  test('the answer is 503 with `retry-after`, names the file and says how far it is', () => {
    const response = failureResponse(error);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('2');
    const body = JSON.parse(response.body) as Record<string, unknown>;
    expect(body.code).toBe(KERNEL_REFUSALS.storeUpgrading.code);
    expect(body).toMatchObject({ file: 'state/board/cards/c1.jsonl', percent: 42 });
    expect(String(body.error)).toContain('42%');
  });

  test('another refusal gets no `retry-after`', () => {
    expect(failureResponse(new NoEffectError(409, 'no')).headers.has('retry-after')).toBe(false);
  });
});
