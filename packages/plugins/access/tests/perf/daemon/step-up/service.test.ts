import { describe, it } from 'bun:test';
import { callProblems, describeCalls, P99_CALLS } from '@ferretry/std/testing/gaps';
import should from 'should';
import { PasskeysChangedSignal } from '../../../../daemon/lib/step-up/index.ts';
import { after, fixture, phone } from '../../../support/daemon/step-up-fixture.ts';

// The speed half of the passkeys-changed signal in `tests/unit/daemon/step-up/service.test.ts`: a listener that never
// settles holds the removal for its own bound (20 ms) and not past 2 s. The unit file proves the removal still answers,
// every listener hears it and the hung one is reported. The removal spends the device, so each of the 101 calls gets a
// fresh fixture (built outside the clock) and the p99 is held to the bound.
const BOUND_MS = 2_000;

describe('the passkeys-changed signal', () => {
  it('should answer the removal within 2 s on a listener that hangs', async () => {
    const durations: number[] = [];
    for (let call = 0; call < P99_CALLS; call += 1) {
      const signal = new PasskeysChangedSignal(after, () => undefined, 20);
      const { service } = fixture({ passkeysChanged: signal });
      signal.subscribe(() => new Promise<void>(() => undefined));
      signal.subscribe(() => undefined);

      const startedAt = performance.now();
      await service.forgetDevice(phone.deviceId);
      durations.push(performance.now() - startedAt);
    }

    console.info(describeCalls(durations, BOUND_MS));
    should(callProblems(durations, BOUND_MS)).deepEqual([]);
  });
});
