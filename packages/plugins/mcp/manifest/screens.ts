import { route } from '@ferretry/kernel/manifest';
import { audit, cap } from '@ferretry/core-gate/contract';

/** Reads can start a server, exactly like Check. Approval uses the server switch's configure/passkey gate. */
export const screenRouteDescriptors = [
  route('POST /v1/mcp/screens/read', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('terminal', 'use'),
    noStore: true,
    audit: { skip: 'reads inert screen bytes into a short-lived review; nothing is approved' },
    guard: { none: 'screen source checked against the check secrets before being returned for full review' },
    naturallyIdempotent: 'a read creates only an expiring snapshot, never an approval or a persistent change',
  }),
  route('POST /v1/mcp/screens/approve', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('fleet', 'configure'),
    noStore: true,
    audit: audit('fleet.configured:mcp-screens-approved'),
    guard: { none: 'server name and screen count only' },
    naturallyIdempotent: 'a reviewed snapshot is consumed once; a repeat refuses without writing',
  }),
];
