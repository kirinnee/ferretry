/**
 * E0: a ready row BY ITSELF for the agents outside the account model. Derived at read time from the logins and the installed
 * agents; the person's file wins; a login Claude Code or Codex takes is left to `deriveRuntimes`; a machine sign-in derives nothing.
 */
import { describe, expect, it } from 'bun:test';
import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { RuntimeFile } from '../../../contract/index.ts';
import { deriveGenericRuntimes, type GenericAgent } from '../../../daemon/lib/account/derived-generic.ts';

const kiro: GenericAgent = { key: 'kiro', installed: true, machine: false };
const opencode: GenericAgent = { key: 'opencode', installed: true, machine: false };
const agy: GenericAgent = { key: 'antigravity', installed: true, machine: true };
const nothing = new Map<string, RuntimeFile>();
const login = (id: string, harnesses: readonly string[], more: Record<string, unknown> = {}) =>
  sampleLogin(id, { harnesses: harnesses as HarnessKey[], ...more });
const derive = (logins: ReturnType<typeof login>[], extra: Partial<Parameters<typeof deriveGenericRuntimes>[0]> = {}) =>
  deriveGenericRuntimes({ logins, agents: [kiro, opencode, agy], explicit: nothing, withoutRuntime: [], ...extra })
    .rows;

describe('deriveGenericRuntimes', () => {
  it('gives a ready row to a login only another agent takes, named by the login id', () => {
    const rows = derive([login('kiro-key', ['kiro'])]);
    expect([...rows.keys()]).toEqual(['kiro-key']);
    expect(rows.get('kiro-key')).toEqual({ harness: 'kiro', login: 'kiro-key', profile: 'plain-kiro' });
  });

  it('gives ONE row to a key several agents take: the first it is offered for that is installed', () => {
    const both = login('open-key', ['kiro', 'opencode']);
    expect(derive([both]).get('open-key')?.harness).toBe('kiro');
    expect(derive([both], { agents: [{ ...kiro, installed: false }, opencode] }).get('open-key')?.harness).toBe(
      'opencode',
    );
    expect(
      derive([login('open-key', ['kiro', 'opencode'], { offeredFor: ['opencode'] })]).get('open-key')?.harness,
    ).toBe('opencode');
    expect(derive([both]).size).toBe(1);
  });

  it('gives nothing when no agent the login is offered for is installed', () => {
    expect(derive([login('kiro-key', ['kiro'])], { agents: [{ ...kiro, installed: false }] }).size).toBe(0);
    expect(derive([login('kiro-key', ['kiro'])], { agents: [] }).size).toBe(0);
  });

  it('leaves a login Claude Code or Codex takes, and that one of them is installed for, to the account side', () => {
    expect(derive([login('glm', ['claude-code', 'opencode'])]).size).toBe(0);
    expect(derive([login('glm', ['claude-code', 'opencode'])], { installedKinds: ['claude-code'] }).size).toBe(0);
    expect(derive([login('openai', ['codex'])], { installedKinds: ['codex'] }).size).toBe(0);
  });

  it('gives a key Claude Code takes ONE row under the first installed other agent when neither Claude Code nor Codex is installed', () => {
    const glm = login('glm', ['claude-code', 'codex', 'opencode']);
    const rows = derive([glm], { installedKinds: [] });
    expect([...rows.keys()]).toEqual(['glm']);
    expect(rows.get('glm')?.harness).toBe('opencode');
    // The maker's own agent is the only one it is offered for: no row from another agent.
    const own = login('anthropic', ['claude-code', 'opencode'], { offeredFor: ['claude-code'] });
    expect(derive([own], { installedKinds: [] }).size).toBe(0);
  });

  it('keeps a row on the agent it stands on when Claude Code is installed later', () => {
    const glm = login('glm', ['claude-code', 'opencode']);
    const base = { logins: [glm], agents: [opencode], explicit: nothing, withoutRuntime: [] };
    const first = deriveGenericRuntimes({ ...base, installedKinds: [] });
    expect(first.stood.get('glm')).toBe('opencode');
    const later = deriveGenericRuntimes({ ...base, installedKinds: ['claude-code'], stands: first.stood });
    expect(later.rows.get('glm')?.harness).toBe('opencode');
    // Without the standing, Claude Code is the account side's and the row is not here.
    expect(deriveGenericRuntimes({ ...base, installedKinds: ['claude-code'] }).rows.size).toBe(0);
  });

  it("never derives for a machine sign-in's agent", () => {
    expect(derive([login('agy-key', ['antigravity'])]).size).toBe(0);
  });

  it("keeps the person's own file: a login a runtime already names gets no second row", () => {
    const explicit = new Map<string, RuntimeFile>([
      ['mine', { harness: 'kiro', login: 'kiro-key', profile: 'p' } as RuntimeFile],
    ]);
    expect(derive([login('kiro-key', ['kiro'])], { explicit }).size).toBe(0);
  });

  it('keeps a removed login without a row, and a signed-out one too', () => {
    expect(derive([login('kiro-key', ['kiro'])], { withoutRuntime: ['kiro-key'] }).size).toBe(0);
    const out = login('kiro-key', ['kiro'], {
      status: {
        word: 'needs_sign_in',
        label: 'Needs sign-in',
        reason: 'access_current',
        explanation: 'x',
        lastCheckInconclusive: false,
      },
    });
    expect(derive([out]).size).toBe(0);
  });

  it('names a row after its login unless an explicit runtime holds the name, then by a suffix of the id alone', () => {
    const taken = new Map<string, RuntimeFile>([
      ['kiro-key', { harness: 'kiro', login: 'other', profile: 'p' } as RuntimeFile],
    ]);
    const rows = derive([login('kiro-key', ['kiro'])], { explicit: taken });
    expect(rows.size).toBe(1);
    expect([...rows.keys()][0]).not.toBe('kiro-key');
    expect([...rows.keys()][0]?.startsWith('kiro-key-')).toBe(true);
  });

  it('gives two keys two rows', () => {
    expect([...derive([login('a', ['kiro']), login('b', ['kiro'])]).keys()].sort()).toEqual(['a', 'b']);
  });

  describe("a maker's coding plan", () => {
    // Only what the plan rules read (the preset and the plain address) is given: a whole login environment is not the point here.
    const plan = () =>
      ({
        ...login('glm-plan', ['claude-code', 'codex', 'opencode', 'ferretry-free']),
        environment: {
          preset: { id: 'zai-glm' },
          variables: [{ name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: 'https://api.z.ai/api/anthropic' }],
        },
      }) as unknown as ReturnType<typeof login>;
    const free: GenericAgent = { key: 'ferretry-free', installed: true, machine: false };
    it('gets no row by itself on an agent its plan does not list', () => {
      expect(derive([plan()], { agents: [free], installedKinds: [] }).size).toBe(0);
    });
    it('gets ONE row on an agent its plan lists when only that one of its agents is installed', () => {
      const rows = derive([plan()], { agents: [free, opencode], installedKinds: [] });
      expect([...rows.values()].map(file => file.harness)).toEqual(['opencode']);
    });
    it('gets none when none of its listed agents is installed', () => {
      expect(derive([plan()], { agents: [free, kiro], installedKinds: [] }).size).toBe(0);
    });
  });

  describe('a row that stands, and a runtime of Claude Code or Codex added on the same login', () => {
    const glm = login('glm', ['claude-code', 'codex', 'opencode']);
    const base = { logins: [glm], agents: [opencode], withoutRuntime: [] as string[] };
    const first = deriveGenericRuntimes({ ...base, explicit: nothing, installedKinds: [] });
    const claudeFile = (login: string) =>
      new Map<string, RuntimeFile>([['claude-glm', { harness: 'claude-code', login, profile: 'p' } as RuntimeFile]]);

    it('stays on its agent when a Claude Code runtime is added on the login, with Claude Code installed', () => {
      const after = deriveGenericRuntimes({
        ...base,
        explicit: claudeFile('glm'),
        installedKinds: ['claude-code'],
        stands: first.stood,
      });
      expect(after.rows.get('glm')?.harness).toBe('opencode');
      expect(after.stood.get('glm')).toBe('opencode');
    });
    it('stays when a Codex runtime is added', () => {
      const codex = new Map<string, RuntimeFile>([
        ['codex-glm', { harness: 'codex', login: 'glm', profile: 'p' } as RuntimeFile],
      ]);
      expect(
        deriveGenericRuntimes({ ...base, explicit: codex, installedKinds: ['codex'], stands: first.stood }).rows.get(
          'glm',
        )?.harness,
      ).toBe('opencode');
    });
    it("is the person's own file once a runtime of its OWN agent names the login", () => {
      const own = new Map<string, RuntimeFile>([
        ['mine', { harness: 'opencode', login: 'glm', profile: 'p' } as RuntimeFile],
      ]);
      expect(deriveGenericRuntimes({ ...base, explicit: own, installedKinds: [], stands: first.stood }).rows.size).toBe(
        0,
      );
    });
    it('is still ONE row when Claude Code is installed and nothing is added', () => {
      const after = deriveGenericRuntimes({
        ...base,
        explicit: nothing,
        installedKinds: ['claude-code'],
        stands: first.stood,
      });
      expect([...after.rows.keys()]).toEqual(['glm']);
    });
    it('a login with NO row yet is covered by a Claude Code file that names it, as before', () => {
      expect(deriveGenericRuntimes({ ...base, explicit: claudeFile('glm'), installedKinds: [] }).rows.size).toBe(0);
    });
  });
});
