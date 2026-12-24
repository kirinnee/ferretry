/** The owner reads the exact amount, then allows another run or takes one ferret out. */
import { manifestFragment, route } from '@ferretry/kernel/manifest';
import { configure, configured, READ, TEXT } from '../shared.ts';

export default manifestFragment({
  routes: [
    route('GET /v1/rounds/money-stops/:key', {
      minimum: 'operator',
      caller: 'any',
      capability: configure,
      noStore: true,
      audit: READ,
      guard: TEXT,
    }),
    route('GET /v1/rounds/:task/money', {
      minimum: 'operator',
      caller: 'any',
      capability: configure,
      noStore: true,
      audit: READ,
      guard: TEXT,
    }),
    route('POST /v1/rounds/:task/money/allow', {
      minimum: 'operator',
      caller: 'any',
      capability: configure,
      noStore: true,
      audit: configured,
      guard: TEXT,
      naturallyIdempotent: 'a cleared hold stays cleared; a fresh proof is claimed before every lift',
    }),
    route('POST /v1/rounds/:task/money/detach', {
      minimum: 'operator',
      caller: 'any',
      capability: configure,
      noStore: true,
      audit: configured,
      guard: TEXT,
      naturallyIdempotent: 'a detached membership stays detached; a fresh proof is claimed before every detach',
    }),
  ],
});
