import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { FULL_DEVICE_GRANTS, LIMITED_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import {
  ADMIN,
  admit,
  carried,
  declaredRoute,
  FERRET_TOKEN,
  local,
  type RequestOptions,
  WARDEN,
  world,
} from '../../../../core/gate/tests/unit/daemon/support.ts';
import { previewRoutes } from '../../daemon/lib/routes.ts';

/**
 * WHO PRESSES "UPDATE NOW", through the REAL Gate into the REAL handler. The press asks for the grant and no passkey, and the Gate tells the
 * handler nothing of the grants at such a door, so what the grant alone would let in is settled by the handler, from who called. A standing
 * written by hand would hide that: every one here is what the Gate gave.
 */
test('only a paired device that holds the grant, locked or not, and the owner at the computer start it', async () => {
  const route = await declaredRoute('POST /v1/update-door');
  const w = world();
  w.enrol('full', FULL_DEVICE_GRANTS);
  w.enrol('locked', FULL_DEVICE_GRANTS, false);
  w.enrol('limited', LIMITED_DEVICE_GRANTS);
  w.enrolWorker('worker');
  let started = 0;
  const door = { door: 1, can: 'press', way: 'installer', behind: true, running: true, last: null } as const;
  const handler = previewRoutes(
    {
      door: async () => door,
      start: async () => {
        started += 1;
        return door;
      },
    },
    async () => true,
  )['POST /v1/update-door'];
  const press = async (options: RequestOptions): Promise<string> => {
    const { decision, call } = admit(w, route, options);
    if (decision.outcome !== 'admitted') return 'refused by the Gate';
    const before = started;
    const answered = await handler({ request: call, params: new Map(), ...decision.standing } as CallContext).then(
      answer => answer.status,
      (error: { status?: number }) => error.status,
    );
    return `${String(answered)}, ${started === before ? 'nothing started' : 'started'}`;
  };
  const CONNECTOR = { kind: 'delegated', by: 'connector', grant: 'cg_abcdefghij' } as const;
  const said: Record<string, string> = {};
  for (const [who, options] of Object.entries({
    'a full device': { device: 'full' },
    'a locked full device': { device: 'locked' },
    'the owner at the computer': { bearer: ADMIN, arrival: local() },
    'a connector': { arrival: CONNECTOR },
    'the admin token by relay': { bearer: ADMIN, arrival: carried('relay') },
    'a limited device': { device: 'limited' },
    'a worker': { device: 'worker' },
    'a ferret': { bearer: FERRET_TOKEN, arrival: local(true) },
    'the Warden': { bearer: WARDEN, arrival: local(true) },
  } satisfies Record<string, RequestOptions>))
    said[who] = await press(options);
  expect(said).toEqual({
    'a full device': '202, started',
    'a locked full device': '202, started',
    'the owner at the computer': '202, started',
    'a connector': '403, nothing started',
    'the admin token by relay': '403, nothing started',
    'a limited device': 'refused by the Gate',
    'a worker': 'refused by the Gate',
    'a ferret': 'refused by the Gate',
    'the Warden': 'refused by the Gate',
  });
});
