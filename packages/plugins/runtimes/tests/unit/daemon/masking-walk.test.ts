/**
 * THE WALK: one planted fake value is pushed through every place that shows settings text, and each place must hide it.
 * Every place is registered below BY NAME and BY FILE. A second test scans the production sources for every file that
 * asks the one masking rule and fails when a file is not registered, so a new place without the rule (or a registered place
 * that stopped asking it) turns this file red. Contrast values (a model name, a path, a hash, a plain id) stay readable.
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
  {
    file: `${SERVICE}/catalog.ts`,
    name: 'the component detail: arguments, command and url',
    kinds: ['run'],
    shown: ({ value }) => {
      const parsed = model({
        mcp: {
          args: { command: `srv --note ${value}`, args: ['-y', value] },
          link: { url: `https://example.com/${value}` },
        },
      });
      return JSON.stringify(
        componentCatalog(parsed, FACTS)
          .kinds.flatMap(group => group.components)
          .filter(component => component.reference.startsWith('mcp/'))
          .map(component => component.detail),
      );
    },
  },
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
    name: 'the Resolved view: flags and the MCP line',
    kinds: ['run'],
    shown: ({ value }) =>
      resolvedText(
        {
          settings: { base: { harness: 'claude', file: 'base.json', flags: ['--note', value] } },
          mcp: {
            args: { command: `srv --note ${value}`, args: [value] },
            link: { url: `https://example.com/${value}` },
          },
        },
        ['settings/base', 'mcp/args', 'mcp/link'],
      ),
  },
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

/** The edit that keeps a hidden word reads the words by the same rule as the views: its own test is below. */
const KEEP_PATH_FILE = `${SERVICE}/mutations.ts`;

/** Places in other packages: their own test pushes the planted value through (the file must exist and say so). */
const OUTSIDE: readonly { readonly file: string; readonly test: string }[] = [
  {
    file: 'packages/plugins/logins/daemon/lib/provider-probe/environment-view.ts',
    test: 'packages/plugins/logins/tests/unit/provider-probe/environment-view.test.ts',
  },
  {
    file: 'packages/core/kernel/host/config/held-requests.ts',
    test: 'packages/core/kernel/tests/unit/host-config/held-requests.test.ts',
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
  const ASKS = /\b(?:hiddenValue|valueSaid|shownWords|shownLine|writtenWithheld|commandWithheld)\(/u;
  /** The owners of the rule and of its command-line wrappers: they define it, they are not places that show text. */
  const OWNERS = new Set([
    `${SERVICE}/command-line.ts`,
    // The kernel's own read mask has its own cutter; the sibling kernel change registers it where it is routed.
    'packages/core/kernel/host/config/shown-text.ts',
  ]);

  it('every production file that asks the rule is registered in the walk', () => {
    // Arrange
    const roots = [
      'packages/plugins/runtimes/daemon',
      'packages/plugins/logins/daemon',
      'packages/core/kernel/host/config',
    ];
    const registered = new Set([
      ...PLACES.map(place => place.file),
      ...OUTSIDE.map(outside => outside.file),
      KEEP_PATH_FILE,
    ]);

    // Act
    const asking = roots
      .flatMap(root => sourcesUnder(join(repo, root)))
      .map(path => path.slice(repo.length + 1))
      .filter(path => !OWNERS.has(path) && ASKS.test(readFileSync(join(repo, path), 'utf8')))
      .toSorted();

    // Assert — a file that asks the rule and is not registered, or one registered that no longer asks it.
    should(asking.filter(path => !registered.has(path))).deepEqual([]);
    should([...registered].filter(path => !asking.includes(path)).toSorted()).deepEqual([]);
  });

  it('the places in other packages have a test that walks the planted value', () => {
    for (const outside of OUTSIDE) {
      should(existsSync(join(repo, outside.test))).be.true();
      should(readFileSync(join(repo, outside.test), 'utf8')).containEql('masking-walk');
    }
  });

  it('no second copy of the old rules is left in the production sources', () => {
    // Arrange
    const old = /\b(?:valueWithheld|componentSecret|listSecret)\b/u;
    const roots = ['packages/plugins/runtimes/daemon', 'packages/plugins/logins/daemon'];

    // Act
    const copies = roots
      .flatMap(root => sourcesUnder(join(repo, root)))
      .filter(path => old.test(readFileSync(path, 'utf8')));

    // Assert
    should(copies).deepEqual([]);
  });
});
