import { route } from '@ferretry/kernel/manifest';
import { USE, SKIP_UNRECORDED, GUARD_NONE } from '../contract/index.ts';

const read = {
  naturallyIdempotent: 'only holds a bounded caller-bound review; applying it is a separate person act',
  minimum: 'operator',
  caller: 'any',
  noStore: true,
  audit: SKIP_UNRECORDED,
  guard: GUARD_NONE,
} as const;
export const publicInstallRoutesDeclaration = [
  route('POST /v1/registry/public/open', { ...read, capability: USE.fleet }),
  route('POST /v1/registry-installs/machine/public-preview', { ...read, capability: USE.fleet }),
  route('POST /v1/registry-installs/project/public-preview', { ...read, capability: USE.filesystem }),
  route('POST /v1/registry-installs/runtime/public-preview', { ...read, capability: USE.fleet }),
];
