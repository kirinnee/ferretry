import { describe, expect, test } from 'bun:test';
import { McpTrustConfigSchema, mcpTrustLoosens, orgLoosening, orgLooseningBefore } from '../../contract/index.ts';
import manifest from '../../manifest.ts';

/** `config/mcp-trust.yaml`: the organizations whose every repository the person trusts. */

describe('the organization allowlist file', () => {
  test('is a list of GitHub organization names and nothing else: a stray key or a name that is not one is refused', () => {
    expect(McpTrustConfigSchema.safeParse({ orgs: ['liftoff', 'Kirinnee', 'a-b'] }).success).toBe(true);
    expect(McpTrustConfigSchema.safeParse({}).success).toBe(true);
    for (const bad of [
      { orgs: ['-bad'] },
      { orgs: ['has space'] },
      { orgs: ['a'.repeat(40)] },
      { orgs: [''] },
      { other: 1 },
    ])
      expect(McpTrustConfigSchema.safeParse(bad).success).toBe(false);
  });

  test('adding an organization is a loosening that waits for the owner; removing one, or changing nothing, is not', () => {
    expect(mcpTrustLoosens({}, { orgs: ['liftoff'] })).toEqual([
      'every repository of the GitHub organization liftoff, now and later, may run the MCP servers approved in one of them and load its own skills, agents and commands into Claude ferrets',
    ]);
    expect(mcpTrustLoosens({ orgs: ['a'] }, { orgs: ['a', 'B'] })).toHaveLength(1);
    expect(mcpTrustLoosens({ orgs: ['Liftoff'] }, { orgs: ['liftoff'] })).toEqual([]);
    expect(mcpTrustLoosens({ orgs: ['a', 'b'] }, { orgs: ['a'] })).toEqual([]);
    expect(mcpTrustLoosens(undefined, {})).toEqual([]);
  });

  test('the sentence says ALL the yes does: now and later, the servers AND its own skills, agents and commands', () => {
    const said = orgLoosening('liftoff');
    for (const part of ['liftoff', 'now and later', 'MCP servers', 'skills', 'agents', 'commands', 'Claude ferrets'])
      expect(said).toContain(part);
    expect(orgLoosening('liftoff')).not.toBe(orgLooseningBefore('liftoff'));
  });

  test('is declared by the manifest as a file of its own, never inside config/mcp/ (every file there is one server)', () => {
    const declared = manifest.data.config.find(def => def.shape === 'file');
    expect(declared).toMatchObject({ file: 'mcp-trust.yaml', axis: 'configure' });
  });
});
