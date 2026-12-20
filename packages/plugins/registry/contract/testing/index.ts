/** `@ferretry/plugin-registry/contract/testing` (§7.8): the contract's fake and the conformance suite. */
import { describe, expect, test } from 'bun:test';
import {
  type RegistryInstallSummary,
  RegistryInstallSummarySchema,
  type RegistryApi,
  type RegistryApprovedPart,
  RegistryApprovedPartSchema,
  RegistryPartKindSchema,
  type RegistryPartProvider,
} from '../index.ts';

/** An in-memory `RegistryApi` over a fixed set of installs. */
export function fakeRegistry(
  installs: readonly RegistryInstallSummary[] = [],
  approved: readonly RegistryApprovedPart[] = [],
  providers: readonly RegistryPartProvider[] = [],
): RegistryApi {
  const all = installs.map(install => RegistryInstallSummarySchema.parse(install));
  const parts = approved.map(part => RegistryApprovedPartSchema.parse(part));
  const api: RegistryApi = {
    installs: async () => [...all],
    approvedParts: async kind => {
      const key = RegistryPartKindSchema.parse(kind);
      return structuredClone(parts.filter(entry => entry.part.kind === key));
    },
  };
  for (const provider of providers) provider.approvedReader?.(() => api.approvedParts(provider.kind));
  return api;
}

/** What every `RegistryApi` keeps. */
export function registriesConformance(name: string, make: () => RegistryApi): void {
  describe(`RegistryApi conformance: ${name}`, () => {
    test('every install is pinned by digest and parses as the wire view', async () => {
      for (const install of await make().installs())
        expect(RegistryInstallSummarySchema.safeParse(install).success).toBe(true);
    });
    test('approved parts carry a pinned committed install and only the requested kind', async () => {
      for (const entry of await make().approvedParts('harness')) {
        expect(RegistryApprovedPartSchema.safeParse(entry).success).toBe(true);
        expect(entry.part.kind).toBe('harness');
      }
    });
  });
}
