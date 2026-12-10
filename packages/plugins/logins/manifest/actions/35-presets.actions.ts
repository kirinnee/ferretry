/** The provider presets an environment sign-in can be made from. */
import { route, verb } from '@ferretry/kernel/manifest';
import { cap } from '@ferretry/core-gate/contract';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    route('GET /v1/logins/presets', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'use'),
      audit: { skip: 'a read' },
      guard: { none: 'a preset names secrets only by the name they are suggested to be kept under' },
    }),
  ],
  cli: [
    verb('login presets', {
      summary: 'the provider presets an environment sign-in can be made from',
      args: [],
      options: [{ flag: '--json', help: 'print the answer as JSON' }],
    }),
  ],
});
