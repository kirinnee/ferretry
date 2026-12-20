import { audit, cap } from '@ferretry/core-gate/contract';
import { route } from '@ferretry/kernel/manifest';

/** Stored servers: what each would run, and who gets it. */
export const storedRouteDescriptors = [
  route('GET /v1/mcp/stored', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('fleet', 'use'),
    noStore: true,
    audit: { skip: 'a read; nothing is written' },
    guard: {
      none: 'programs, arguments and addresses with each key replaced by its name, variable names and non-secret values',
    },
  }),
  route('POST /v1/mcp/stored/:name/use', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('fleet', 'configure'),
    noStore: true,
    // Who gets a stored server was changed (turned off as much as on): its name only.
    audit: audit('fleet.configured:mcp-stored-use'),
    guard: { none: 'the server name and profile names; no value' },
    naturallyIdempotent: 'sets who gets one server: asking again for the same changes nothing',
  }),
];
