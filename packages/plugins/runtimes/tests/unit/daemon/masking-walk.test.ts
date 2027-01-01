/**
 * THE WALK: one planted fake value is pushed through every registered place that shows settings text, one planted value
 * per FIELD (a command, the arguments, a url, the flags each get their own), and each place must hide it.
 *
 * What turns this file red, exactly:
 *  1. a registered place that shows the planted value;
 *  2. a production file ANYWHERE under packages/ that asks the one rule (`hiddenValue`, `valueSaid`, `shownWords`, `shownLine`,
 *     `writtenWithheld`, `commandWithheld`) and is not registered here;
 *  3. a production file that reaches for a piece of the old rule (`looksSecret`, `unnamedSecretRanges`, `findRawSecrets`, ...)
 *     and is not in the ledger below with its reason: a new place must say why it needs its own rule.
 * One file is left out of the scan on purpose: `packages/core/kernel/host/config/shown-text.ts`. The kernel read mask has its own
 * cutter and is routed through the rule by its own change, which registers it here; until then it is not walked.
 * `shownWords` counts as asking the rule only in a file that imports `command-line.ts`: the name is also std's cutter and an unrelated helper.
 * What it does NOT catch: a new file or a new row that shows a value and asks no rule at all, and a new row in a registered
 * file whose field is not planted here. Contrast values (a model name, a path, a hash, a plain id) stay readable.
 *
 * Fake values only. The rule itself is `hiddenValue` in `@ferretry/std/credential-words`.
 */
import { describe, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { HIDDEN_VALUE_TEXT, hiddenValue } from '@ferretry/std/credential-words';
import { componentChange, draftFromComponent } from '../../../app/features/fleet/components/component-model.ts';
import { deriveAccountChange } from '../../../daemon/lib/service/mutations.ts';
import { reviewCloneSettings } from '../../../daemon/lib/account/clone-settings.ts';
import { resolveProfile } from '../../../daemon/lib/account/layering.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import {
  type CatalogFacts,
  componentCatalog,
  profileCatalog,
  runtimeCatalog,
} from '../../../daemon/lib/service/catalog.ts';
import { resolvedEntries } from '../../../daemon/lib/service/resolved-view.ts';
import { REAL_KITS } from '../../support/real-kits.ts';

/** One planted value and the name it is held under: a key-like run under a plain name, and a sealed field's iv. */
interface Planted {
  readonly kind: string;
  readonly name: string;
  readonly value: string;
}
const RUN: Planted = { kind: 'run', name: 'label', value: 'Zq8Xv3Lm9Pw2Rt7Yb4Nc6Hd1Jf5Kg0Sa' };
const SEALED: Planted = { kind: 'sealed', name: 'iv', value: 'QUJDREVGR0hJSktMTU5P' };
const PLANTED: readonly Planted[] = [RUN, SEALED];

const FACTS: CatalogFacts = {
  format: 'present',
  machineName: 'studio',
  tools: { claude: '/usr/bin/claude', codex: undefined },
  runningSessions: 0,
  userHome: '/home/person',
  acceptsAutoPermissionMode: true,
  kits: REAL_KITS,
};
const model = (components: Record<string, unknown>, profiles: Record<string, unknown> = {}) =>
  parseAccountModel({ version: 1, components, profiles });

/** The Resolved view of one profile, as the text a person reads. */
function resolvedText(
  components: Record<string, unknown>,
  layers: string[],
  settingsBodies: Record<string, Record<string, unknown>> = {},
): string {
  const parsed = model(components, { p: { layers } });
  const result = resolveProfile({ model: parsed, profile: 'p', harness: 'claude', settingsBodies });
  if (!result.ok) throw new Error('expected a resolution');
  return JSON.stringify(resolvedEntries(result.resolved));
}

/** One place that shows settings text: the file that holds it, its name, and what it shows for a planted value. */
interface Place {
  readonly file: string;
  readonly name: string;
  /** The planted kinds this place can hold (a fixed row holds only the one key it overrides). */
  readonly kinds?: readonly string[];
  readonly shown: (planted: Planted) => string;
}

const SERVICE = 'packages/plugins/runtimes/daemon/lib/service';

const PLACES: readonly Place[] = [
  {
    file: `${SERVICE}/catalog.ts`,
    name: 'the conflict sentence, settings values',
    shown: ({ name, value }) => {
      const parsed = model(
        {
          settings: {
            one: { harness: 'claude', file: 'one.json' },
            two: { harness: 'claude', file: 'two.json' },
          },
        },
        { p: { layers: ['settings/one', 'settings/two'] } },
      );
      const found = profileCatalog(parsed, {
        ...FACTS,
        settingsBodies: { one: { [name]: value }, two: { [name]: 'plain' } },
      });
      return found.profiles
        .flatMap(profile => profile.harnesses.flatMap(stack => stack.conflicts.map(c => c.sentence)))
        .join('\n');
    },
  },
  {
    file: `${SERVICE}/catalog.ts`,
    name: 'the conflict sentence, environment values',
    shown: ({ name, value }) => {
      const parsed = model(
        {
          settings: {
            one: { harness: 'claude', file: 'one.json', env: { [name]: value } },
            two: { harness: 'claude', file: 'two.json', env: { [name]: 'plain' } },
          },
        },
        { p: { layers: ['settings/one', 'settings/two'] } },
      );
      const found = profileCatalog(parsed, { ...FACTS, settingsBodies: { one: {}, two: {} } });
      return found.profiles
        .flatMap(profile => profile.harnesses.flatMap(stack => stack.conflicts.map(c => c.sentence)))
        .join('\n');
    },
  },
  {
    file: `${SERVICE}/catalog.ts`,
    name: 'the fixed-layer overridden row',
    kinds: ['run'],
    shown: ({ value }) => {
      const parsed = parseAccountModel({
        version: 1,
        credentials: { 'claude-a': { harness: 'claude', store: 'ferretry' } },
        components: { settings: { s: { harness: 'claude', file: 'components/settings/s.json' } } },
        profiles: { tuned: { layers: ['settings/s'] } },
        runtimes: { 'claude-default': { credential: 'claude-a', profile: 'tuned' } },
      });
      const rows =
        runtimeCatalog(parsed, {
          ...FACTS,
          settingsBodies: { s: { permissions: { defaultMode: value } } },
        }).runtimes.find(runtime => runtime.name === 'claude-default')?.fixedLayer?.overridden ?? [];
      return JSON.stringify(rows);
    },
  },
  {
    file: `${SERVICE}/catalog.ts`,
    name: 'the fixed-layer overridden FLAG row',
    kinds: ['run'],
    shown: ({ value }) => {
      const parsed = parseAccountModel({
        version: 1,
        credentials: { 'claude-a': { harness: 'claude', store: 'ferretry' } },
        components: { settings: { s: { harness: 'claude', flags: ['--permission-mode', value] } } },
        profiles: { tuned: { layers: ['settings/s'] } },
        runtimes: { 'claude-default': { credential: 'claude-a', profile: 'tuned' } },
      });
      const rows =
        runtimeCatalog(parsed, { ...FACTS, settingsBodies: {} }).runtimes.find(
          runtime => runtime.name === 'claude-default',
        )?.fixedLayer?.overridden ?? [];
      // A planted flag row must exist, or this place proves nothing.
      if (rows.length === 0) throw new Error('the overridden flag row was not produced');
      return JSON.stringify(rows);
    },
  },
  {
    file: `${SERVICE}/catalog.ts`,
    name: 'the component detail: environment rows',
    shown: ({ name, value }) => {
      const parsed = model({ mcp: { srv: { command: 'srv', env: { [name.toUpperCase()]: value } } } });
      return JSON.stringify(
        componentCatalog(parsed, FACTS)
          .kinds.flatMap(group => group.components)
          .find(component => component.reference === 'mcp/srv')?.detail,
      );
    },
  },
  ...(
    [
      ['command', (value: string) => ({ command: `srv --note ${value}` })],
      ['arguments', (value: string) => ({ command: 'srv', args: ['-y', value] })],
      ['url', (value: string) => ({ url: `https://example.com/${value}` })],
    ] as const
  ).map(
    ([field, server]): Place => ({
      file: `${SERVICE}/catalog.ts`,
      name: `the component detail: ${field}`,
      kinds: ['run'],
      shown: ({ value }) =>
        JSON.stringify(
          componentCatalog(model({ mcp: { srv: server(value) } }), FACTS)
            .kinds.flatMap(group => group.components)
            .find(component => component.reference === 'mcp/srv')?.detail,
        ),
    }),
  ),
  {
    file: `${SERVICE}/catalog.ts`,
    name: 'the component detail: launch flags',
    kinds: ['run'],
    shown: ({ value }) => {
      const parsed = model({ settings: { base: { harness: 'claude', file: 'base.json', flags: ['--note', value] } } });
      return JSON.stringify(
        componentCatalog(parsed, FACTS)
          .kinds.flatMap(group => group.components)
          .find(component => component.reference === 'settings/base')?.detail,
      );
    },
  },
  {
    file: `${SERVICE}/catalog.ts`,
    name: 'the settings entries of a component',
    shown: ({ name, value }) => {
      const parsed = model({ settings: { base: { harness: 'claude', file: 'base.json' } } });
      return JSON.stringify(
        componentCatalog(parsed, { ...FACTS, settingsBodies: { base: { [name]: value, list: [{ [name]: value }] } } })
          .kinds.flatMap(group => group.components)
          .find(component => component.reference === 'settings/base')?.content,
      );
    },
  },
  {
    file: `${SERVICE}/resolved-view.ts`,
    name: 'the Resolved view: settings and environment',
    shown: ({ name, value }) =>
      resolvedText(
        { settings: { base: { harness: 'claude', file: 'base.json', env: { [name.toUpperCase()]: value } } } },
        ['settings/base'],
        { base: { [name]: value } },
      ),
  },
  {
    file: `${SERVICE}/resolved-view.ts`,
    name: 'the Resolved view: flags',
    kinds: ['run'],
    shown: ({ value }) =>
      resolvedText({ settings: { base: { harness: 'claude', file: 'base.json', flags: ['--note', value] } } }, [
        'settings/base',
      ]),
  },
  ...(
    [
      ['command', (value: string) => ({ command: `srv --note ${value}` })],
      ['arguments', (value: string) => ({ command: 'srv', args: [value] })],
      ['url', (value: string) => ({ url: `https://example.com/${value}` })],
    ] as const
  ).map(
    ([field, server]): Place => ({
      file: `${SERVICE}/resolved-view.ts`,
      name: `the Resolved view: the MCP line, ${field}`,
      kinds: ['run'],
      shown: ({ value }) => resolvedText({ mcp: { srv: server(value) } }, ['mcp/srv']),
    }),
  ),
  {
    file: 'packages/plugins/runtimes/daemon/lib/account/clone-settings.ts',
    name: 'the copy review: settings rows',
    shown: ({ name, value }) => {
      const analysis = {
        files: [
          {
            input: { path: 'warden.yaml', mineExists: true, mine: '', theirs: '' },
            rows: [{ key: name, outcome: 'theirs', choice: 'take', mine: 'plain', theirs: value }],
            theirsDigests: {},
            root: {},
          },
        ],
        fingerprint: 'walk',
      } as unknown as Parameters<typeof reviewCloneSettings>[0];
      return JSON.stringify(reviewCloneSettings(analysis));
    },
  },
];

/** Every production file that uses a piece of the old rule, and why it is not a place that shows a value beside its name. */
const PIECE_LEDGER: Readonly<Record<string, string>> = {
  'packages/core/ferrets/daemon/lib/ferrets/top-level-start.ts':
    'a ferret’s brief for a top-level ferret: refuses one that holds a secret, before the owner is shown it',
  'packages/core/ferrets/daemon/lib/session/filesystem/redacted-diff.ts':
    'the Files page diff: file bodies, own reading (hide)',
  'packages/core/ferrets/daemon/lib/session/filesystem/redacted-file.ts':
    'the Files page: file bodies, own reading (hide)',
  'packages/core/kernel/host/bypass/words.ts':
    'registered: a refused call as the owner sees it (asks hiddenValue besides the line rule)',
  'packages/core/kernel/host/config/check.ts': 'the write rule: refuses a file that holds a raw secret',
  'packages/core/kernel/host/config/ferret-ask-settings.ts':
    'a ferret’s ask: refuses a long text that holds a secret (each of its lines is judged as a setting too)',
  'packages/core/kernel/host/config/ferret-undo.ts':
    'the Undo after a yes: a file that holds a raw secret is never kept, so no Undo is offered',
  'packages/core/kernel/host/config/held-requests.ts':
    'registered: a held sentence (asks hiddenValue besides the line rule)',
  'packages/core/kernel/host/config/held-for-agents.ts':
    'registered: a held program sentence (asks hiddenValue besides the line rule)',
  'packages/core/kernel/host/config/index.ts': 'the kernel config port: exports the write rule',
  'packages/core/kernel/host/config/shown-text.ts': 'the kernel read mask: its own cutter (its own change)',
  'packages/core/kernel/host/data-plugins.ts': 'the write rule on a plugin data file',
  'packages/core/vault/contract/lib/command-line.ts': 'the vault command line: names a secret, shows no value',
  'packages/plugins/claude-code/daemon/features/host-import/drop-secrets.ts':
    'import: drops a secret from what is read, shows nothing',
  'packages/plugins/codex/daemon/features/host-import/drop-secrets.ts':
    'import: drops a secret from what is read, shows nothing',
  'packages/plugins/git-accounts/daemon/features/backup/files.ts': 'a backup refuses a file that holds a secret',
  'packages/plugins/logins/contract/secret-shape.ts': 'the logins write rule (the file refusal), not a display',
  'packages/plugins/logins/daemon/features/host-import/env-plan.ts':
    'import: a secret in an environment becomes a reference',
  'packages/plugins/logins/daemon/lib/kinds.ts': 'the logins write rule on a credential file',
  'packages/plugins/logins/daemon/lib/profile-templates.ts': 'the logins write rule on a template',
  'packages/plugins/mcp/contract/raw-secret.ts': 'the MCP write rule (the file refusal), not a display',
  'packages/plugins/mcp/contract/rules.ts': 'the MCP write rule',
  'packages/plugins/mcp/contract/wire.ts': 'the MCP wire schema refuses a raw secret',
  'packages/plugins/mcp/daemon/lib/adopt/suspects.ts': 'adopt: names the variables a person must move into secrets',
  'packages/plugins/onboarding/daemon/lib/mcp-list.ts': 'onboarding: names suspects, shows no value',
  'packages/plugins/projects/contract/settings-copy.ts': 'the project settings copy refuses a secret',
  'packages/plugins/runtimes/app/features/fleet/setup/export-settings-model.ts':
    'export: leaves out a file that holds a secret',
  'packages/plugins/runtimes/daemon/lib/account/import.ts': 'import: a secret in an environment becomes a reference',
  'packages/plugins/runtimes/daemon/lib/account/materialise.ts': 'materialise: decides what a file may hold',
  'packages/plugins/runtimes/daemon/lib/service/catalog.ts':
    'registered: its rows ask hiddenValue; the rest cuts instruction and hook text',
  'packages/plugins/runtimes/daemon/lib/service/command-line.ts': 'the owner of the command-line wrappers of the rule',
  'packages/plugins/runtimes/daemon/lib/service/hooks-document-net.ts': 'the hooks document net (text, not a row)',
  'packages/plugins/runtimes/daemon/lib/service/install-output.ts': 'install output: cuts credential lines from a log',
  'packages/plugins/runtimes/daemon/lib/service/mutations.ts':
    'the write path: refuses a secret and keeps hidden words',
  'packages/plugins/runtimes/daemon/lib/service/text-lines-net.ts': 'the line net for hook and instruction text',
  'packages/plugins/skills/daemon/lib/profile-component-source.ts':
    'a copy to another machine: leaves out a skill file that holds a key, shows no value',
  'packages/plugins/worker-access/daemon/lib/words.ts':
    'registered: the words of a command for a worker computer (asks hiddenValue besides the line rule)',
};

/** The edit that keeps a hidden word reads the words by the same rule as the views: its own test is below. */
const KEEP_PATH_FILE = `${SERVICE}/mutations.ts`;

/** Places in other packages: their own test pushes the planted value through (the file must exist and say so). */
const OUTSIDE: readonly { readonly file: string; readonly test: string }[] = [
  {
    file: 'packages/plugins/logins/daemon/lib/provider-probe/environment-view.ts',
    test: 'packages/plugins/logins/tests/unit/provider-probe/environment-view.test.ts',
  },
  {
    file: 'packages/core/kernel/host/bypass/words.ts',
    test: 'packages/core/kernel/tests/unit/host/bypass/bypass.test.ts',
  },
  {
    file: 'packages/core/kernel/host/config/held-requests.ts',
    test: 'packages/core/kernel/tests/unit/host-config/held-requests.test.ts',
  },
  {
    file: 'packages/core/kernel/host/config/held-for-agents.ts',
    test: 'packages/core/kernel/tests/unit/host-config/held-for-agents.test.ts',
  },
  {
    file: 'packages/plugins/worker-access/daemon/lib/words.ts',
    test: 'packages/plugins/worker-access/tests/unit/words.test.ts',
  },
];

describe('the settings masking rule: every place that shows settings text hides the planted value', () => {
  for (const place of PLACES) {
    for (const planted of PLANTED) {
      if (place.kinds !== undefined && !place.kinds.includes(planted.kind)) continue;
      it(`${place.name} applies the settings masking rule (${planted.kind})`, () => {
        // Act
        const text = place.shown(planted);

        // Assert
        should(text).not.containEql(planted.value);
      });
    }
  }

  it('the walk itself shows a plain value readable (it can fail)', () => {
    // Arrange
    const plain: Planted = { kind: 'plain', name: 'label', value: 'plain-word' };

    // Act + Assert
    should(PLACES[0]?.shown(plain)).containEql('plain-word');
  });
});

describe('the settings masking rule: what stays readable', () => {
  const readable: readonly (readonly [string, string])[] = [
    ['model', 'claude-opus-5-5'],
    ['cwd', '/home/someone/project/src'],
    ['id', 'runtime-3'],
    ['url', 'https://example.com/docs'],
  ];
  for (const [name, value] of readable) {
    it(`a ${name} value stays readable in the Resolved view and the settings entries`, () => {
      // Act
      const resolved = resolvedText(
        { settings: { base: { harness: 'claude', file: 'base.json' } } },
        ['settings/base'],
        {
          base: { [name]: value },
        },
      );
      const parsed = model({ settings: { base: { harness: 'claude', file: 'base.json' } } });
      const entries = JSON.stringify(
        componentCatalog(parsed, { ...FACTS, settingsBodies: { base: { [name]: value } } })
          .kinds.flatMap(group => group.components)
          .find(component => component.reference === 'settings/base')?.content,
      );

      // Assert
      should(resolved).containEql(value);
      should(entries).containEql(value);
      should(hiddenValue(name, value)).be.false();
    });
  }
});

describe('the settings masking rule: the edit that keeps a hidden word', () => {
  const FACTS_KEEP: CatalogFacts = FACTS;
  const modelOf = () =>
    parseAccountModel({
      version: 1,
      components: { mcp: { gh: { command: 'npx', args: ['-y', RUN.value, 'plain'] } } },
      profiles: { p: { layers: ['mcp/gh'] } },
    });
  const viewOf = (parsed: ReturnType<typeof modelOf>) => {
    const found = componentCatalog(parsed, FACTS_KEEP)
      .kinds.flatMap(group => group.components)
      .find(component => component.reference === 'mcp/gh');
    if (found === undefined) throw new Error('no component');
    return found;
  };
  const derive = (parsed: ReturnType<typeof modelOf>, change: object) =>
    deriveAccountChange(parsed, change as Parameters<typeof deriveAccountChange>[1], {
      machineName: 'studio',
      runningSessions: 0,
      kits: REAL_KITS,
    });

  it('a hidden word is sent back as keep and the form holds no value', () => {
    // Arrange
    const parsed = modelOf();

    // Act
    const sent = componentChange(draftFromComponent(viewOf(parsed)), false);

    // Assert
    should(JSON.stringify(sent)).not.containEql(RUN.value);
    should(sent).containDeep({ component: { args: ['-y', { keep: true, at: 1 }, 'plain'] } });
  });

  it('saving keeps the stored value and writes no masked text', () => {
    // Arrange
    const parsed = modelOf();
    const sent = componentChange(draftFromComponent(viewOf(parsed)), false);

    // Act
    const saved = derive(parsed, sent).model.components.mcp.gh?.args;

    // Assert
    should(saved).deepEqual(['-y', RUN.value, 'plain']);
    should(JSON.stringify(saved)).not.containEql(HIDDEN_VALUE_TEXT);
  });
});

/** The production source files under `root` (never tests, generated files or dependencies). */
function sourcesUnder(root: string): readonly string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === 'tests' || entry === 'generated') continue;
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/u.test(entry)) found.push(path);
    }
  };
  walk(root);
  return found;
}

describe('the settings masking rule: a place cannot be added without being walked', () => {
  const repo = join(import.meta.dir, '../../../../../..');
  const ASKS_ANYWHERE = /\b(?:hiddenValue|valueSaid|shownLine|writtenWithheld|commandWithheld)\(/u;
  /** `shownWords` is also the name of std's cutter and of one unrelated helper: it asks the rule only through command-line.ts. */
  const asksRule = (source: string): boolean =>
    ASKS_ANYWHERE.test(source) || (/\bshownWords\(/u.test(source) && source.includes("/command-line.ts'"));
  /** The owners of the rule and of its command-line wrappers: they define it, they are not places that show text. */
  const OWNERS = new Set([
    `${SERVICE}/command-line.ts`,
    // The kernel's own read mask has its own cutter; the sibling kernel change registers it where it is routed.
    'packages/core/kernel/host/config/shown-text.ts',
  ]);
  const productionFiles = (): readonly string[] =>
    sourcesUnder(join(repo, 'packages'))
      .map(path => path.slice(repo.length + 1))
      .filter(path => !path.startsWith('packages/std/src/credential-words/'));

  it('every production file that asks the rule is registered in the walk', () => {
    // Arrange
    const registered = new Set([
      ...PLACES.map(place => place.file),
      ...OUTSIDE.map(outside => outside.file),
      KEEP_PATH_FILE,
    ]);

    // Act
    const asking = productionFiles()
      .filter(path => !OWNERS.has(path) && asksRule(readFileSync(join(repo, path), 'utf8')))
      .toSorted();

    // Assert — a file that asks the rule and is not registered, or one registered that no longer asks it.
    should(asking.filter(path => !registered.has(path))).deepEqual([]);
    should([...registered].filter(path => !asking.includes(path)).toSorted()).deepEqual([]);
  });

  it('every production file that uses a piece of the old rule is in the ledger, with its reason', () => {
    // Arrange
    const pieces =
      /\b(?:looksSecret|looksSecretShown|secretNamed|namedSecret|unnamedSecretRanges|unnamedRanges|findRawSecrets|findFlagSecrets|valueMayHoldCredential|rawTextHoldsSecret|looksLikeRawSecret)\b/u;

    // Act
    const using = productionFiles()
      .filter(path => pieces.test(readFileSync(join(repo, path), 'utf8')))
      .toSorted();

    // Assert — a new file that reaches for a piece says why here, or asks `hiddenValue` instead.
    should(using).deepEqual(Object.keys(PIECE_LEDGER).toSorted());
  });

  it('the places in other packages have a test that walks the planted value', () => {
    for (const outside of OUTSIDE) {
      should(existsSync(join(repo, outside.test))).be.true();
      should(readFileSync(join(repo, outside.test), 'utf8')).containEql('masking-walk');
    }
  });

  it('no second copy of the old rules is left in the production sources', () => {
    const old = /\b(?:valueWithheld|componentSecret|listSecret)\b/u;
    should(productionFiles().filter(path => old.test(readFileSync(join(repo, path), 'utf8')))).deepEqual([]);
  });
});
