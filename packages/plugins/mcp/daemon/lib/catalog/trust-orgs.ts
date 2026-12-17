/** The organization allowlist as the catalog reads and changes it (`config/mcp-trust.yaml`, docs/mcp-scopes.md › Trust scopes). */
export interface McpTrustOrgs {
  /** The organizations in effect now (a held addition is not among them). */
  effective(): readonly string[];
  /** Whether an edit of the file waits for the owner's confirm. */
  held(): boolean;
  /** Lists the organization (a loosening: `held` when the owner has to confirm it first). */
  add(org: string): Promise<'in-effect' | 'held'>;
  /** Takes the organization out (a tightening: at once). */
  remove(org: string): Promise<void>;
}
