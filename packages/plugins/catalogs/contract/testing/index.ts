/** `@ferretry/plugin-catalogs/contract/testing` (§7.8): the contract's fake and the conformance suite. */
import { describe, expect, test } from 'bun:test';
import {
  type CatalogInstallSummary,
  CatalogInstallSummarySchema,
  type CatalogsApi,
  type CatalogApprovedPart,
  CatalogApprovedPartSchema,
  CatalogPartKindSchema,
  type CatalogPartProvider,
} from '../index.ts';

/** An in-memory `CatalogsApi` over a fixed set of installs. */
export function fakeCatalogs(
  installs: readonly CatalogInstallSummary[] = [],
  approved: readonly CatalogApprovedPart[] = [],
  providers: readonly CatalogPartProvider[] = [],
): CatalogsApi {
  const all = installs.map(install => CatalogInstallSummarySchema.parse(install));
  const parts = approved.map(part => CatalogApprovedPartSchema.parse(part));
  const api: CatalogsApi = {
    installs: async () => [...all],
    approvedParts: async kind => {
      const key = CatalogPartKindSchema.parse(kind);
      return structuredClone(parts.filter(entry => entry.part.kind === key));
    },
  };
  for (const provider of providers) provider.approvedReader?.(() => api.approvedParts(provider.kind));
  return api;
}

/** What every `CatalogsApi` keeps. */
export function catalogsConformance(name: string, make: () => CatalogsApi): void {
  describe(`CatalogsApi conformance: ${name}`, () => {
    test('every install is pinned by digest and parses as the wire view', async () => {
      for (const install of await make().installs())
        expect(CatalogInstallSummarySchema.safeParse(install).success).toBe(true);
    });
    test('approved parts carry a pinned committed install and only the requested kind', async () => {
      for (const entry of await make().approvedParts('harness')) {
        expect(CatalogApprovedPartSchema.safeParse(entry).success).toBe(true);
        expect(entry.part.kind).toBe('harness');
      }
    });
  });
}
