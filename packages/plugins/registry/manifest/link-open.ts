import { route } from '@ferretry/kernel/manifest';
import { USE, SKIP_UNRECORDED, GUARD_NONE } from '../contract/index.ts';

const read = {
  naturallyIdempotent: 'only holds a bounded caller-bound signed copy; installation is a separate person act',
  minimum: 'operator',
  caller: 'person',
  noStore: true,
  audit: SKIP_UNRECORDED,
  guard: GUARD_NONE,
} as const;
export const linkOpenRoutesDeclaration = [
  route('GET /v1/registry/links/ready', { ...read, capability: USE.fleet }),
  route('POST /v1/registry/links/open', { ...read, capability: USE.fleet }),
  route('POST /v1/registry/links/resume', { ...read, capability: USE.fleet }),
  route('POST /v1/registry-installs/machine/link-preview', { ...read, capability: USE.fleet }),
  route('POST /v1/registry-installs/project/link-preview', { ...read, capability: USE.filesystem }),
  route('POST /v1/registry-installs/runtime/link-preview', { ...read, capability: USE.fleet }),
];
