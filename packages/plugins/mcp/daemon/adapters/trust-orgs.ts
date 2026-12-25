import type { ConfigPort } from '@ferretry/kernel/contract';
import { MCP_TRUST_FILE, orgLoosening, orgLooseningBefore } from '../../contract/index.ts';
import type { McpTrustOrgs } from '../lib/catalog/trust-orgs.ts';

/**
 * The organization allowlist through the kernel's config port: the file is human-editable, a write edits only the changed
 * key, and the kernel holds a loosening (a new organization) for the owner while the tighter version stays in effect.
 */
export class ConfigTrustOrgs implements McpTrustOrgs {
  constructor(private readonly config: Pick<ConfigPort, 'file' | 'fileState' | 'write'>) {}

  effective(): readonly string[] {
    return this.config.file(MCP_TRUST_FILE)?.orgs ?? [];
  }

  held(org: string): boolean {
    const status = this.config.fileState(MCP_TRUST_FILE);
    const sentences = [orgLoosening(org), orgLooseningBefore(org)].map(text => text.toLowerCase());
    return status.state === 'held' && status.sentences.some(held => sentences.includes(held.toLowerCase()));
  }

  async add(org: string): Promise<'in-effect' | 'held'> {
    return await this.#write([...this.#others(org), org]);
  }

  async remove(org: string): Promise<void> {
    await this.#write(this.#others(org));
  }

  #others(org: string): readonly string[] {
    return this.effective().filter(entry => entry.toLowerCase() !== org.toLowerCase());
  }

  async #write(orgs: readonly string[]): Promise<'in-effect' | 'held'> {
    const outcome = await this.config.write(MCP_TRUST_FILE, undefined, { patch: { orgs } });
    if (outcome.kind === 'written') return 'in-effect';
    if (outcome.kind === 'held') return 'held';
    throw new Error(
      outcome.kind === 'conflict'
        ? 'config/mcp-trust.yaml changed while it was being written. Try again.'
        : `config/mcp-trust.yaml was refused: ${outcome.issues.map(issue => issue.message).join(' ')}`,
    );
  }
}
