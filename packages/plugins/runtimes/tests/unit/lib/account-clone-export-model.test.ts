import { describe, expect, it } from 'bun:test';
import { exportedModel } from '../../../daemon/lib/account/clone-export-model.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';

/** A company's own login: Ferretry made its runtime, on the built-in profile, which starts what Claude Code starts with here. */
const MODEL = parseAccountModel({
  version: 1,
  credentials: {
    company: { harness: 'claude', store: 'environment', env: { ANTHROPIC_BASE_URL: 'https://ai.example.test' } },
    mine: { harness: 'claude', store: 'ferretry' },
  },
  components: {
    modelSets: { 'ferretry-claude': { models: ['claude-opus-5-6'], default: 'claude-opus-5-6' } },
  },
  profiles: { 'ferretry-claude': { layers: ['modelSets/ferretry-claude'] }, plain: { layers: [] } },
  runtimes: {
    company: { credential: 'company', profile: 'ferretry-claude' },
    saved: { credential: 'mine', profile: 'ferretry-claude' },
    bare: { credential: 'mine', profile: 'plain' },
  },
});
const OWN = 'ferretry-claude-pinned-claude-opus-5-6';

describe('the model a machine hands to another', () => {
  it('puts a runtime Ferretry made on a profile named after the model it starts, and touches no other', () => {
    const sent = exportedModel({
      model: MODEL,
      derivedRuntimes: new Set(['company', 'bare']),
      derivedProfiles: new Set(['ferretry-claude', 'plain']),
    });

    expect(sent.runtimes.company?.profile).toBe(OWN);
    expect(sent.profiles[OWN]?.layers).toContain(`modelSets/${OWN}`);
    expect(sent.components.modelSets[OWN]).toEqual({ models: ['claude-opus-5-6'], default: 'claude-opus-5-6' });
    // One the owner saved stands where the owner put it; one whose profile names no model has nothing to be named after.
    expect(sent.runtimes.saved).toEqual(MODEL.runtimes.saved as never);
    expect(sent.runtimes.bare).toEqual(MODEL.runtimes.bare as never);
  });

  it('hands over nothing of a profile that a copy brought here under that name', () => {
    const brought = { layers: ['mcp/notes'], clonedFromKey: 'abcdefghijklmnopqrstuvwxyz' };
    const sent = exportedModel({
      model: { ...MODEL, profiles: { ...MODEL.profiles, [OWN]: brought } } as never,
      derivedRuntimes: new Set(['company']),
      derivedProfiles: new Set(['ferretry-claude']),
    });

    expect(sent.runtimes.company?.profile).toBe(`${OWN}-own`);
    expect(sent.profiles[`${OWN}-own`]?.layers).not.toContain('mcp/notes');
  });

  it('leaves one that is on its own profile, and everything when it is not known what Ferretry made', () => {
    const once = { derivedRuntimes: new Set(['company']), derivedProfiles: new Set(['ferretry-claude', OWN]) };
    const sent = exportedModel({ model: MODEL, ...once });

    expect(exportedModel({ model: sent, ...once })).toEqual(sent);
    expect(exportedModel({ model: MODEL })).toEqual(MODEL);
  });
});
