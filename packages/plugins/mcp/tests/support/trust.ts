/** Test doubles for the catalog's trust seams: what git says about a folder, the organization allowlist and the clock. */
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../contract/index.ts';
import { McpCatalog, type McpCatalogDeps, type McpTrustChoice } from '../../daemon/lib/catalog/service.ts';
import type { PlaceOnly } from '../../daemon/lib/catalog/repo-files.ts';
import { type RepoFacts, repoIdentity } from '../../daemon/lib/catalog/repo-identity.ts';
import { grantIdOf } from '../../daemon/lib/catalog/trust.ts';
import type { McpTrustOrgs } from '../../daemon/lib/catalog/trust-orgs.ts';

export const NOW = '2026-12-17T00:00:00.000Z';

/** Every folder is its own repository with no origin (known by its folder alone). */
const localFacts = async (root: string): Promise<RepoFacts> => ({ common: root.replace(/\/+$/u, '') });

/** An allowlist in memory. `holdAdds`: a new organization waits for the owner (not in effect) instead of landing. */
export class FakeOrgs implements McpTrustOrgs {
  readonly entries: string[];
  readonly pending: string[] = [];
  holdAdds = false;

  constructor(initial: readonly string[] = []) {
    this.entries = [...initial];
  }

  effective(): readonly string[] {
    return this.entries;
  }

  held(org: string): boolean {
    return this.pending.includes(org);
  }

  async add(org: string): Promise<'in-effect' | 'held'> {
    if (this.holdAdds) {
      this.pending.push(org);
      return 'held';
    }
    this.entries.push(org);
    return 'in-effect';
  }

  async remove(org: string): Promise<void> {
    this.entries.splice(0, this.entries.length, ...this.entries.filter(entry => entry !== org));
  }

  /** The owner confirms every held addition. */
  confirm(): void {
    this.entries.push(...this.pending.splice(0));
  }
}

/** The deps every catalog needs for trust, with folders that are plain, origin-less repositories. */
export const trustDeps = (): Pick<McpCatalogDeps, 'facts' | 'orgs' | 'now'> => ({
  facts: localFacts,
  orgs: new FakeOrgs(),
  now: () => NOW,
});

/** A catalog whose `approve` goes into the repository scope, riding off, unless the test says otherwise. */
export class RepoApprovingCatalog extends McpCatalog {
  override async approve(
    root: string,
    name: string,
    digest: string,
    choice: McpTrustChoice = {},
    placeOnly: PlaceOnly = () => false,
  ) {
    return await super.approve(
      root,
      name,
      digest,
      { scope: choice.scope ?? 'repo', rides: choice.rides ?? false },
      placeOnly,
    );
  }
}

/** The document after the person approved these servers (name → digest) of each folder, every branch of it. */
export async function repoApproved(
  roots: readonly string[],
  servers: Readonly<Record<string, string>>,
): Promise<McpCatalogStateFile> {
  const grants: McpCatalogStateFile['grants'] = {};
  for (const root of roots) {
    const via = repoIdentity(await localFacts(root));
    grants[grantIdOf('repo', via, true)] = { scope: 'repo', repo: via.key, rides: true, via, servers, at: NOW };
  }
  return { ...EMPTY_MCP_CATALOG_STATE, grants };
}
