import { route } from '@ferretry/kernel/manifest';
import { GUARD_NONE, SKIP_UNRECORDED, USE } from '../contract/policy.ts';

export const githubRoutesDeclaration = [
  route('POST /v1/registry/github/resolve', {
    naturallyIdempotent: 'reads the commit a mutable GitHub name points at; writes no file',
    minimum: 'operator',
    caller: 'any',
    capability: USE.fleet,
    noStore: true,
    audit: SKIP_UNRECORDED,
    guard: GUARD_NONE,
  }),
  route('POST /v1/registry/github/list', {
    naturallyIdempotent: 'reads a public list at one immutable GitHub commit; writes no file',
    minimum: 'operator',
    caller: 'any',
    capability: USE.fleet,
    noStore: true,
    audit: SKIP_UNRECORDED,
    guard: GUARD_NONE,
  }),
  route('POST /v1/registry/github/read', {
    naturallyIdempotent: 'reads exact text files at one immutable GitHub commit; writes no file',
    minimum: 'operator',
    caller: 'any',
    capability: USE.fleet,
    noStore: true,
    audit: SKIP_UNRECORDED,
    guard: GUARD_NONE,
  }),
];
