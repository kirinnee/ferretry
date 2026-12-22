import { afterEach, describe, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { windowOf } from '@ferretry/core-ferrets/contract';
import { checkedBuiltInModelCatalogs, checkedBuiltInPresets } from '../../../daemon/lib/built-ins.ts';
import { PRESET_ENV_NAMES } from '../../../contract/preset-env-names.ts';
import manifest from '../../../manifest.ts';
import { builtInsFresh, builtInsText, parsedBuiltIns, presetEnvNames } from '../../../scripts/built-ins.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function written(text: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'logins-built-ins-'));
  folders.push(folder);
  const file = join(folder, 'built-ins.json');
  writeFileSync(file, text);
  return file;
}

describe('this build’s catalogs, parsed when built-ins.json is written', () => {
  it('should hold exactly what parsing the shipped files gives now (run scripts/built-ins.ts when this fails)', () => {
    // Act
    const parsed = parsedBuiltIns();

    // Assert — a catalog changed without regenerating, or a value JSON cannot carry, would differ here.
    should(builtInsFresh()).be.true();
    should(checkedBuiltInModelCatalogs()).eql(parsed.models);
    should(checkedBuiltInPresets()).eql(parsed.presets);
    should(Object.keys(parsed.models).length).be.above(0);
    should(parsed.presets.length).be.above(0);
  });

  it('should call a file stale when one value differs, it does not parse or it is missing', () => {
    // Arrange
    const parsed = parsedBuiltIns();
    const [first, ...rest] = parsed.presets;
    const changed = { ...parsed, presets: [{ ...first, label: `${String(first?.label)} (edited)` }, ...rest] };

    // Act / Assert
    should(builtInsFresh(written(builtInsText(parsed)))).be.true();
    should(builtInsFresh(written(builtInsText(changed as typeof parsed)))).be.false();
    should(builtInsFresh(written('{ "models": '))).be.false();
    should(builtInsFresh(join(tmpdir(), 'logins-built-ins-none', 'built-ins.json'))).be.false();
  });

  it('should write the shell variable names the presets declare, sorted and once, and call a stale list stale', () => {
    // Arrange
    const parsed = parsedBuiltIns();
    const names = presetEnvNames(parsed.presets);
    const realBuiltIns = join(import.meta.dir, '..', '..', '..', 'daemon', 'lib', 'built-ins.json');

    // Assert — the checked-in list is exactly what the YAML declares: no name is hand-copied, none is missing.
    should(PRESET_ENV_NAMES).eql(names);
    should(names).eql([...new Set(names)].sort());
    should(names).containEql('ZAI_API_KEY').and.containEql('ANTHROPIC_BASE_URL');
    // A `PREFIX_*` detect family is declared as the family, spelled as the preset wrote it; an exact detect name is not added.
    should(names).containEql('ZAI_*').and.containEql('LITELLM_*').and.not.containEql('AWS_PROFILE');
    should(builtInsFresh(realBuiltIns, written(`${JSON.stringify(names)}\n`))).be.true();
    should(builtInsFresh(realBuiltIns, written(JSON.stringify([...names, 'SMUGGLED_TOKEN'])))).be.false();
    should(builtInsFresh(realBuiltIns, join(tmpdir(), 'logins-built-ins-none', 'names.json'))).be.false();
  });

  it('should declare exactly that list as the shell variables the fy half may read', () => {
    should(manifest.permissions.cliEnvReads).eql(PRESET_ENV_NAMES);
  });

  it('should compare values, not formatting', () => {
    // Arrange — the same values on one line, as a formatter might never write them.
    const file = written(`${JSON.stringify(parsedBuiltIns())}\n`);

    // Act / Assert
    should(builtInsFresh(file)).be.true();
  });
});

describe('the newest models this machine can use', () => {
  const catalogs = checkedBuiltInModelCatalogs();
  const ids = (catalog: string, half: 'claude' | 'codex') =>
    (catalogs[catalog]?.[half]?.models ?? []).map(model => model.id);

  it('should list GLM-5.4, Fable 5.2 and GPT-6.2 Sol, and keep the older ones', () => {
    should(ids('zai', 'claude')).containDeep(['glm-5.4', 'glm-5.3', 'glm-5.3-flash']);
    should(ids('anthropic', 'claude')).containDeep([
      'claude-fable-5-2',
      'claude-opus-5-6',
      'claude-opus-5-5',
      'claude-sonnet-5-6',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
    ]);
    should(ids('openai', 'codex')).containDeep(['gpt-6.2-sol', 'gpt-6.1-sol']);
  });

  it('should not list a Codex model above the window Codex reports: gpt-6.x-sol is 500,000, 475,000 usable', () => {
    const sols = (catalogs.openai?.codex?.models ?? []).filter(model => /^gpt-6\.[12]-sol$/u.test(model.id));
    should(sols.map(model => model.id).sort()).eql(['gpt-6.1-sol', 'gpt-6.2-sol']);
    for (const model of sols) {
      should(model.context).equal(500_000);
      should(windowOf({ harness: 'codex', ...(model.context === undefined ? {} : { listed: model.context }) })).eql({
        full: 500_000,
        usable: 475_000,
        source: 'list',
      });
    }
  });

  it('should default to the newest stable model, and every default and tier slot names a model in its own list', () => {
    const defaultOf = (catalog: string, half: 'claude' | 'codex') =>
      catalogs[catalog]?.[half]?.models.filter(model => model.default).map(model => model.id);
    should(defaultOf('zai', 'claude')).eql(['glm-5.4']);
    should(defaultOf('openai', 'codex')).eql(['gpt-6.2-sol']);
    // Opus 5.6 is the Opus slot and the default; Sonnet 5.6 is listed but the Sonnet slot stays on 5.5.
    should(defaultOf('anthropic', 'claude')).eql(['claude-opus-5-6']);
    // Bedrock's US profiles follow; Mantle lists no 5.6 id, so it stays on 5.5.
    should(defaultOf('amazon-bedrock', 'claude')).eql(['us.anthropic.claude-opus-5-6']);
    should(defaultOf('bedrock-mantle', 'claude')).eql(['anthropic.claude-opus-5-5']);
    should(catalogs.anthropic?.claude?.tiers).containEql({
      opus: 'claude-opus-5-6',
      sonnet: 'claude-sonnet-5-5',
      haiku: 'claude-haiku-5-5',
    });
    should(catalogs.zai?.claude?.tiers).containEql({ opus: 'glm-5.4', sonnet: 'glm-5.4', haiku: 'glm-5.3-flash' });
    for (const [id, catalog] of Object.entries(catalogs)) {
      for (const half of ['claude', 'codex'] as const) {
        const known = ids(id, half).map(model => model.replace(/\[1m\]$/, ''));
        const slots = half === 'claude' ? Object.values(catalog.claude?.tiers ?? {}) : [];
        for (const slot of slots) should(known).containEql(String(slot).replace(/\[1m\]$/, ''));
      }
    }
  });
});
