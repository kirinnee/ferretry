/** Every settings file this build has is sorted: written by a ferret's tools, only asked about, or never. A new file or key is sorted on purpose. */
import { describe, it } from 'bun:test';
import { ASKABLE_SETTINGS, mayAskSetting, settingsFileTitle } from '@ferretry/kernel/contract';
import should from 'should';
import { z } from 'zod';
import { registry } from '../../src/generated/commands.ts';

/** Nobody asks for these: who gets in, keys and addresses, what starts a program, and what starts ferrets by itself. */
const NEVER_FILES = [
  'connections.yaml',
  'connector.yaml',
  'endpoints',
  'gate.yaml',
  'git-accounts.yaml',
  'harness-antigravity.yaml',
  'harness-copilot.yaml',
  'harness-dsh.yaml',
  'harness-ferretry.yaml',
  'harness-kiro.yaml',
  'harness-opencode.yaml',
  'host.yaml',
  'loop-projects',
  'loops',
  'mcp-trust.yaml',
  'mcp-wrappers.yaml',
  'plugins.yaml',
  'proxies.yaml',
  'pulls.yaml',
  'registries.yaml',
  'shells',
  'tool-installs',
  'updates.yaml',
  'vault-limits',
  'vault.yaml',
  'warden-dialogs.yaml',
];
/** And of the files that are only asked about, these settings: a program by the back door, folders, no more questions, ferrets by themselves, deleting, and one project that only its number tells. */
const NEVER_KEYS: Readonly<Record<string, readonly string[]>> = {
  'terminals.yaml': ['environment.*'],
  'board.yaml': [
    'projectRoots',
    'work.capacity.projects.*.maxRunning',
    'work.capacity.projects.*.usdPerDay',
    'work.dispatch',
  ],
  'create.yaml': ['limits.askAboveUsd'],
  // One project: its runtime may be asked for (the card shows the project by its name); merging, browsing and the rest never.
  projects: ['browser.homeProfile', 'browser.secure', 'consent.merge', 'repos.order', 'setup.completedAt'],
  'retention.yaml': ['format', 'kinds.*.deleteAfter'],
};
/** Their keys are read as they are; the rest have plain names. */
const NO_NAMES = ['layout.yaml', 'layouts', 'themes'];

interface Def {
  readonly file?: string;
  readonly collection?: string;
  readonly schema: z.ZodType;
  readonly names?: Readonly<Record<string, string>>;
}
interface Json {
  readonly properties?: Readonly<Record<string, Json>>;
  readonly additionalProperties?: Json | boolean;
}
const manifests = await Promise.all([registry.kernel, ...registry.plugins].map(entry => entry.manifest()));
const defs = manifests.flatMap(manifest => (manifest.data?.config ?? []) as unknown as readonly Def[]);
const nameOf = (def: Def): string => def.file ?? def.collection ?? '';
const pathOf = (def: Def): string => def.file ?? `${String(def.collection)}/one.yaml`;

/** Every setting a file can hold, by its keys; `*`: any name. */
function keysOf(node: Json, at: readonly string[] = []): readonly (readonly string[])[] {
  const inside = [
    ...Object.entries(node.properties ?? {}),
    ...(typeof node.additionalProperties === 'object' ? [['*', node.additionalProperties] as const] : []),
  ];
  return inside.length === 0 ? [at] : inside.flatMap(([name, each]) => keysOf(each, [...at, name]));
}
const allKeys = (def: Def) =>
  keysOf(z.toJSONSchema(def.schema, { io: 'input', unrepresentable: 'any', reused: 'inline' }) as Json);

describe('the settings a ferret may ask for', () => {
  it('sorts every file: a new one is never askable until somebody decides', () => {
    const only = Object.keys(ASKABLE_SETTINGS);
    const left = defs.filter(def => !only.includes(nameOf(def)) && settingsFileTitle(pathOf(def)) === pathOf(def));
    should(left.map(nameOf).sort()).eql(NEVER_FILES);
    for (const name of only) should(defs.map(nameOf)).containEql(name);
    for (const def of left) should(only).not.containEql(nameOf(def));
  });

  for (const def of defs.filter(each => Object.hasOwn(ASKABLE_SETTINGS, nameOf(each))))
    it(`sorts every setting of ${nameOf(def)}, each with a plain name`, () => {
      const never = NEVER_KEYS[nameOf(def)] ?? [];
      const may = (key: readonly string[]) => mayAskSetting(pathOf(def), key, 'any');
      const keys = allKeys(def);
      should(
        keys
          .filter(key => !may(key))
          .map(key => key.join('.'))
          .sort(),
      ).eql([...never].sort());
      should(may(['brand-new'])).equal(false);
      if (NO_NAMES.includes(nameOf(def))) return;
      const named = Object.keys(def.names ?? {});
      for (const key of keys.filter(may)) should(named).containEql(key.join('.'));
    });
});
