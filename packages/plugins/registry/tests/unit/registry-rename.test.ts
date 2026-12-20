import { describe, expect, test } from 'bun:test';
import { renameCode, renameWords } from '../../../../../scripts/local/rename-registry.ts';

// Build the retired spellings at runtime so the mechanical pass cannot rewrite its own inputs.
const word = 'cat' + 'alog';
const cap = 'Cat' + 'alog';
const plural = `${word}s`;
const oldPackage = `@ferretry/plugin-${plural}`;

describe('registry rename invariants', () => {
  test('keeps guarantee owner words, override ids and worker annotations aligned', () => {
    const file = 'scripts/rebuild/guarantees.ts';
    const input = `const words = [[/\\b${cap}s\\b/, '${plural}']];
const OWNER_OVERRIDE = { G66: { owner: '${plural}' } };
const worker = 'worker:${plural}-link-store';`;
    const actual = renameCode(file, input, false, new Set());
    expect(actual).toContain("[[/\\bRegistry\\b/, 'registry']]");
    expect(actual).toContain("G66: { owner: 'registry' }");
    expect(actual).toContain("'worker:registries-link-store'");
    expect(renameCode(file, actual, false, new Set())).toBe(actual);
  });

  test('moves shell screen map keys, command ids and sharing addresses together', () => {
    const file = 'packages/app/tests/unit/shell/hand-off.test.tsx';
    const input = `const screens = { '${plural}.join': { plugin: '${plural}' } };
const command = 'screen-${plural}.sharing-shared';
const path = '/d/d1/sharing/${plural}';`;
    const actual = renameCode(file, input, false, new Set());
    expect(actual).toContain("'registry.join': { plugin: 'registry' }");
    expect(actual).toContain("'screen-registry.sharing-shared'");
    expect(actual).toContain("'/d/d1/sharing/registries'");
    expect(renameCode(file, actual, false, new Set())).toBe(actual);
  });

  test('finds the singular owner in an already renamed join-arrival fixture', () => {
    const file = 'packages/app/tests/unit/shell/registries-join-arrival.test.tsx';
    const input = "const join = entries.find(entry => entry.id === 'registries');";
    expect(renameCode(file, input, false, new Set())).toContain("entry.id === 'registry'");
    const originalFile = `packages/app/tests/unit/shell/${plural}-join-arrival.test.tsx`;
    const original = `const join = entries.find(entry => entry.id === '${plural}');`;
    expect(renameCode(originalFile, original, true, new Set())).toContain("entry.id === 'registry'");
  });

  test('moves the CLI default table and bare invocation to the same verb', () => {
    const file = 'packages/cli/tests/unit/group-default.test.ts';
    const input = `const defaults = { ${word}: '${word} ls' }; bare('${word}', '${word} ls');`;
    expect(renameCode(file, input, false, new Set())).toBe(
      "const defaults = { registry: 'registry ls' }; bare('registry', 'registry ls');",
    );
  });

  test('keeps the vault fixture owner aligned with its caller', () => {
    const file = 'packages/core/vault/tests/unit/daemon/per-needer.test.ts';
    const input = `world({ ${plural}: { secretNamePicker: true } }); of('${plural}');`;
    expect(renameCode(file, input, false, new Set())).toBe(
      "world({ registry: { secretNamePicker: true } }); of('registry');",
    );
  });

  test('changes the live config expectation without changing a historical input name', () => {
    const input = `const path = '${plural}.yaml';`;
    expect(
      renameCode('packages/core/kernel/tests/unit/host-config/agent-reach-table.test.ts', input, false, new Set()),
    ).toBe("const path = 'registries.yaml';");
    expect(renameCode('migration/v4-to-v5/src/v4/paths.ts', input, false, new Set())).toBe(input);
  });

  test('compares signer method names in their new order without changing signed bytes', () => {
    const file = 'packages/core/kernel/tests/unit/host-session/signer.test.ts';
    const input = `expect(Object.keys(signer).sort()).toEqual(['sign', 'sign${cap}', 'signLinkStoreRequest']);
const domain = 'ferretry-${word}-manifest-v1';`;
    const names = new Set([`sign${cap}`]);
    const actual = renameCode(file, input, false, names);
    expect(actual).toContain("toEqual(['sign', 'signRegistry', 'signLinkStoreRequest'].sort())");
    expect(actual).toContain(`'ferretry-${word}-manifest-v1'`);
    expect(renameCode(file, actual, false, names)).toBe(actual);
  });

  test('moves words and addresses without changing code symbols, imports or protocol labels', () => {
    // Arrange
    const input = `import { ${cap}Api } from './${plural}.ts';
const model = 'éléphant';
const message = 'Add to ${word}';
const path = '/v1/${plural}';
const format = 'ferretry-${word}-manifest-v1';
const ${word}Id = 'one';`;
    // Act
    const actual = renameWords('view.tsx', input, true);
    // Assert
    expect(actual).toContain("'Add to registry'");
    expect(actual).toContain("'/v1/registries'");
    expect(actual).toContain(`import { ${cap}Api } from './${plural}.ts'`);
    expect(actual).toContain(`const ${word}Id = 'one'`);
    expect(actual).toContain(`'ferretry-${word}-manifest-v1'`);
  });

  test('keeps model and MCP inventory terminology in other documents', () => {
    // Arrange
    const input = `The model ${word} is cached. A shared ${word} is signed. Use \`fy ${word} ls\`.`;
    // Act
    const actual = renameWords('docs/other.md', input, false);
    // Assert
    expect(actual).toBe(`The model ${word} is cached. A shared registry is signed. Use \`fy registry ls\`.`);
  });

  test('renames an owning symbol while keeping a foreign model symbol and wire bytes', () => {
    // Arrange
    const input = `import { Model${cap}Schema } from '@ferretry/plugin-logins/contract';
export const ${cap}Items = Model${cap}Schema;
const label = 'ferretry-${word}-manifest-v1';
const format = 'ferretry-${word}-item';`;
    // Act
    const actual = renameCode('contract.ts', input, true, new Set());
    // Assert
    expect(actual).toContain(`import { Model${cap}Schema }`);
    expect(actual).toContain(`export const RegistryItems = Model${cap}Schema`);
    expect(actual).toContain(`'ferretry-${word}-manifest-v1'`);
    expect(actual).toContain(`'ferretry-${word}-item'`);
  });

  test('limits a consumer edit to imported registry symbols and the package reference', () => {
    // Arrange
    const input = `import { ${cap}ItemRefusal } from '${oldPackage}/contract';
const ${word} = model${cap};
throw new ${cap}ItemRefusal('refused', 'No.');`;
    // Act
    const actual = renameCode('consumer.ts', input, false, new Set([`${cap}ItemRefusal`]));
    // Assert
    expect(actual).toContain("from '@ferretry/plugin-registry/contract'");
    expect(actual).toContain('new RegistryItemRefusal');
    expect(actual).toContain(`const ${word} = model${cap}`);
  });

  test('uses the singular plugin identity, plural list fields, and is idempotent', () => {
    // Arrange
    const input = `const manifest = { id: '${plural}', title: '${cap}s' };
const statePort = { pluginId: '${plural}' };
export const ${cap}sPort = definePort<${cap}sApi>('${plural}');
const data = { ${plural}: [] };`;
    // Act
    const actual = renameCode('packages/plugins/example/manifest.ts', input, true, new Set());
    // Assert
    expect(actual).toContain("id: 'registry'");
    expect(actual).toContain("pluginId: 'registry'");
    expect(actual).toContain("title: 'Registry'");
    expect(actual).toContain("definePort<RegistryApi>('registry')");
    expect(actual).toContain('registries: []');
    expect(renameCode('packages/plugins/example/manifest.ts', actual, true, new Set())).toBe(actual);
  });

  test('preserves model inventory keys, indexed-access methods and local model ids', () => {
    // Arrange
    const input = `type Inventory = Pick<ModelSources, '${plural}'>;
type LoginList = ReturnType<Store['${word}']>;
const ${word}Id = source.${plural}[id];`;
    // Act
    const actual = renameCode('packages/plugins/runtimes/daemon/lib/models/registry.ts', input, false, new Set());
    // Assert
    expect(actual).toBe(input);
  });

  test('keeps the harness runtime model inventory indexed-access key', () => {
    // Arrange
    const input = `type Models = HarnessRuntimeSwitch['${plural}'];`;
    // Act
    const actual = renameCode(
      'packages/core/ferrets/daemon/lib/session/runtime-control/ferret-control.ts',
      input,
      false,
      new Set(),
    );
    // Assert
    expect(actual).toBe(input);
  });

  test('keeps independent model aliases, local names and refusal vocabulary', () => {
    // Arrange
    const input = `import type { RuntimeModelChoice as ${cap}Choice } from '@ferretry/core-ferrets/contract';
export type ${cap}RefusalCode = 'refused';
const with${cap}: ${cap}Choice | undefined = undefined;`;
    // Act
    const actual = renameCode(
      'packages/plugins/runtimes/daemon/lib/models.ts',
      input,
      false,
      new Set([`${cap}Choice`, `${cap}RefusalCode`, `with${cap}`]),
    );
    // Assert
    expect(actual).toBe(input);
  });

  test('keeps foreign inventory imports in a consumer outside the inventory owner', () => {
    // Arrange
    const input = `import type { ${cap}RefusalCode } from '@ferretry/plugin-runtimes/contract';
const code: ${cap}RefusalCode = 'refused';`;
    // Act
    const actual = renameCode('consumer.ts', input, false, new Set([`${cap}RefusalCode`]));
    // Assert
    expect(actual).toBe(input);
  });

  test('keeps the MCP inventory entry type under its independent owner', () => {
    // Arrange
    const input = `export interface ${cap}Entry { readonly key: string }`;
    // Act
    const actual = renameCode(
      `packages/plugins/mcp/daemon/lib/${word}/merge.ts`,
      input,
      false,
      new Set([`${cap}Entry`]),
    );
    // Assert
    expect(actual).toBe(input);
  });

  test('keeps an MCP inventory import while moving a shared registry import in the same consumer', () => {
    // Arrange
    const input = `import type { ${cap}Entry } from './lib/${word}/merge.ts';
import type { ${cap}InstallSummary } from '${oldPackage}/contract';`;
    // Act
    const actual = renameCode(
      'packages/plugins/mcp/daemon/index.ts',
      input,
      false,
      new Set([`${cap}Entry`, `${cap}InstallSummary`]),
    );
    // Assert
    expect(actual).toContain(`import type { ${cap}Entry } from './lib/${word}/merge.ts'`);
    expect(actual).toContain("import type { RegistryInstallSummary } from '@ferretry/plugin-registry/contract'");
  });

  test('uses the singular shell identity and keeps the plural inventory route', () => {
    // Arrange
    const input = `const join = handOffs.ref<string>('${plural}', 'join');
const value = handOffs.peek(join, '${plural}');
const page = '/d/alpha/${plural}/add-skills/f1';
const screen = '${plural}.join';
const inventory = '/v1/${plural}';`;
    // Act
    const actual = renameCode('view.ts', renameWords('view.ts', input, true), true, new Set());
    // Assert
    expect(actual).toContain("ref<string>('registry', 'join')");
    expect(actual).toContain("peek(join, 'registry')");
    expect(actual).toContain("'/d/alpha/registry/add-skills/f1'");
    expect(actual).toContain("'registry.join'");
    expect(actual).toContain("'/v1/registries'");
  });

  test('preserves protocol domain validation regexes through both rename phases', () => {
    // Arrange
    const input = `const labels = /^ferretry-(member|${word}|link)-[a-z-]+-v1$/u;`;
    // Act
    const actual = renameCode('contract.ts', renameWords('contract.ts', input, true), true, new Set());
    // Assert
    expect(actual).toBe(input);
  });

  test('preserves a signing prefix in a template as well as a complete literal', () => {
    // Arrange
    const input = `const label = \`ferretry-${word}-\${kind}-v1\`;`;
    // Act
    const actual = renameCode('contract.ts', input, true, new Set());
    // Assert
    expect(actual).toBe(input);
  });

  test('preserves sealing AAD and every signed domain label during an owning rename', () => {
    // Arrange
    const input = `const seal = '${word}-link:';
const prefix = \`ferretry-${word}-\${kind}-v1\`;
const labels = ['ferretry-${word}-manifest-v1', 'ferretry-${word}-item', 'ferretry-${word}-link-v1'];`;
    // Act
    const actual = renameCode('contract.ts', renameWords('contract.ts', input, true), true, new Set());
    // Assert
    expect(actual).toBe(input);
  });

  test('keeps converter input paths, JSON keys and provenance accesses in the v4 vocabulary', () => {
    // Arrange
    const input = `const file = 'state/${word}-installs.json';
const prefs = 'state/${word}-install-prefs.json';
const pattern = 'state/${plural}, ${word}-install*.json';
const provenance = { ${word}Id: 'one', ${word}Name: 'Mine' };
const source = install.provenance.${word}Id;
const summary = { ${plural}: [] };`;
    // Act
    const actual = renameCode('migration/v4-to-v5/tests/unit/inputs.test.ts', input, false, new Set());
    // Assert
    expect(actual).toBe(input);
  });

  test('moves install provenance fields without changing adjacent model inventory fields', () => {
    // Arrange
    const input = `const ${word}Id = models[0].id;
const installedFrom = { ${word}Id };
const item = { installedFrom: { ${word}Id: 'one', ${word}Name: 'Mine' } };
const source = item.installedFrom.${word}Id;
export const ${cap}ProvenanceSchema = z.strictObject({ ${word}Id: z.string() });`;
    // Act
    const actual = renameCode('consumer.ts', input, false, new Set([`${cap}ProvenanceSchema`]));
    // Assert
    expect(actual).toContain(`const ${word}Id = models[0].id`);
    expect(actual).toContain(`const installedFrom = { registryId: ${word}Id }`);
    expect(actual).toContain("installedFrom: { registryId: 'one', registryName: 'Mine' }");
    expect(actual).toContain('item.installedFrom.registryId');
    expect(actual).toContain('RegistryProvenanceSchema = z.strictObject({ registryId: z.string() })');
  });
});
