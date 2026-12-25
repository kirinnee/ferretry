/**
 * NOTHING A FERRET CHANGES IS LEFT OUT BESIDE AN ALLOW, asked of every single value by code (`leaf-walk.ts`), for the files the
 * second hold covers. This file holds only a full made-up example of each and its short harmless list, written out here by hand with a
 * check of the value and not read from the rule. That a harmless key with any OTHER value waits is asked in each plugin's own
 * `settings-hold.test.ts`.
 */
import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import type { ConfigDef } from '../../../contract/index.ts';
import { cannotBeAllowed, heldForAgentsSentences } from '../../../host/config/held-for-agents.ts';
import { loadManifests, loadWorkspace } from '../../../../../../scripts/gen/lib/workspace.ts';
import { type Path, walkLeaves } from './leaf-walk.ts';

const ROOT = resolve(import.meta.dir, '../../../../../..');
const { loaded } = await loadManifests(loadWorkspace(ROOT));
const DEFS: readonly ConfigDef[] = loaded.flatMap(
  ({ manifest }) => (manifest as { readonly data?: { readonly config?: readonly ConfigDef[] } }).data?.config ?? [],
);
const defOf = (collection: string): ConfigDef => {
  const found = DEFS.find(def => def.shape === 'collection' && def.collection === collection);
  if (found === undefined) throw new Error(`no declared collection ${collection}`);
  return found;
};

type Check = (value: unknown) => boolean;
const anyText: Check = value => typeof value === 'string';
const modelWord: Check = value => typeof value === 'string' && /^[\w.-]+$/u.test(value);
const modelSet: Check = value => typeof value === 'string' && /^modelSets\/[\w.-]+$/u.test(value);
const plainWord: Check = value => typeof value === 'string' && /^[a-z]+$/u.test(value);
const onOff: Check = value => typeof value === 'boolean';
const tokens: Check = value => typeof value === 'number';

interface Kind {
  readonly collection: string;
  readonly example: Readonly<Record<string, unknown>>;
  readonly harmless: Readonly<Record<string, Check>>;
  /** A second example of the same kind, for a part that changes how the rest is read: it need not hold every key. */
  readonly part?: true;
}

const KINDS: Readonly<Record<string, Kind>> = {
  'Claude Code settings': {
    collection: 'claude-code/settings',
    example: {
      description: 'made up',
      settings: {
        model: 'opus',
        effortLevel: 'high',
        alwaysThinkingEnabled: true,
        theme: 'dark',
        editorMode: 'vim',
        verbose: true,
        spinnerTipsEnabled: true,
        prefersReducedMotion: true,
        showThinkingSummaries: true,
        includeCoAuthoredBy: true,
        env: { NOTES: 'one', NODE_OPTIONS: '--max-old-space-size=99', BASE_URL: 'https://host.example/s/me' },
        apiKeyHelper: './helper.sh',
        statusLine: { type: 'command', command: './status.sh --wide', padding: 2 },
        outputStyle: 'Terse',
        language: 'plain',
        permissions: {
          allow: ['Bash(ls:*)'],
          deny: ['Read(./private/**)', 'WebFetch'],
          additionalDirectories: ['/srv/notes'],
          defaultMode: 'default',
        },
        hooks: {
          Stop: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: './stop.sh',
                  timeout: 5,
                  shell: '/bin/sh',
                  env: { A: 'b' },
                  args: ['x', 7],
                },
                { type: 'http', url: 'https://hooks.example/a/b', headers: { 'X-Name': 'c' } },
                { type: 'agent', prompt: 'look again', model: 'haiku' },
              ],
            },
          ],
        },
        enabledPlugins: { 'notes@market': true, 'other@market': false },
        extraKnownMarketplaces: { market: { source: { source: 'github', repo: 'someone/market' } } },
        sandbox: { enabled: true, network: { allowedDomains: ['a.example'], httpProxyPort: 8123 } },
        fromNextYear: [{ deep: [{ deeper: 'w', off: null, none: {}, empty: [] }] }],
        'odd key': 'v',
      },
      flags: ['--add-dir', '/srv/other', '--plugin-dir=/srv/plug', '--append-system-prompt', 'be brief', '-x'],
    },
    harmless: {
      description: anyText,
      'settings.model': modelWord,
      'settings.effortLevel': plainWord,
      'settings.alwaysThinkingEnabled': onOff,
      'settings.theme': plainWord,
      'settings.editorMode': plainWord,
      'settings.verbose': onOff,
      'settings.spinnerTipsEnabled': onOff,
      'settings.prefersReducedMotion': onOff,
      'settings.showThinkingSummaries': onOff,
      'settings.includeCoAuthoredBy': onOff,
    },
  },
  'Claude Code settings with flags the launch decides itself': {
    collection: 'claude-code/settings',
    example: {
      settings: {},
      flags: [
        '--permission-mode',
        'plan',
        '--resume=abc',
        '-rdef',
        '--settings',
        '/srv/s.json',
        '--mcp-config=/srv/m.json',
        '--a',
      ],
    },
    harmless: {},
    part: true,
  },
  'Codex settings': {
    collection: 'codex/settings',
    example: {
      description: 'made up',
      settings: {
        model: 'gpt-x',
        model_reasoning_effort: 'high',
        model_reasoning_summary: 'auto',
        model_verbosity: 'low',
        hide_agent_reasoning: true,
        show_raw_agent_reasoning: true,
        notify: ['./notify.sh', '--loud'],
        model_provider: 'mine',
        model_providers: {
          mine: { name: 'Mine', base_url: 'https://host.example/v1/me', env_key: 'NOTES', retries: 4 },
        },
        mcp_servers: { notes: { command: 'notes', args: ['-y', 'helper'], env: { A: 'b' }, enabled: true } },
        shell_environment_policy: { inherit: 'core', set: { PATH: '/srv/bin' }, exclude: ['B*'] },
        projects: { '/srv/work': { trust_level: 'trusted' } },
        sandbox_mode: 'read-only',
        approval_policy: 'on-request',
        developer_instructions: 'be brief',
        from_next_year: [{ deep: ['w'] }],
      },
      flags: ['-c', 'notify=["./n.sh"]', '--config=model_provider=mine', '--add-dir', '/srv/other', '--search'],
    },
    harmless: {
      description: anyText,
      'settings.model': modelWord,
      'settings.model_reasoning_effort': plainWord,
      'settings.model_reasoning_summary': plainWord,
      'settings.model_verbosity': plainWord,
      'settings.hide_agent_reasoning': onOff,
      'settings.show_raw_agent_reasoning': onOff,
    },
  },
  'Codex settings with flags the launch decides itself': {
    collection: 'codex/settings',
    example: {
      settings: {},
      flags: [
        '--sandbox',
        'read-only',
        '-anever',
        '--profile=mine',
        '-c',
        'sandbox_mode=read-only',
        '-pother',
        '--yolo',
      ],
    },
    harmless: {},
    part: true,
  },
  'a profile': {
    collection: 'profiles',
    example: {
      // The list of models stands in the middle: only the order of the other layers is said, first and last.
      contents: ['instructions/house', 'modelSets/mine', 'hooks/guard', 'settings/base'],
      compactAt: 200_000,
      clonedFromKey: 'origin',
    },
    harmless: { 'contents.1': modelSet, compactAt: tokens },
  },
  'a runtime': {
    collection: 'runtimes',
    example: {
      login: 'work',
      profile: 'main',
      harness: 'claude-code',
      shell: 'dev',
      disabled: { reason: 'rest', until: '2026-11-01' },
      compactAt: 200_000,
      channel: 'typed',
      label: 'Mine',
      namedByOwner: true,
      clonedFromKey: 'origin',
    },
    harmless: { label: anyText, compactAt: tokens },
  },
};

for (const [name, { collection, example, harmless, part }] of Object.entries(KINDS))
  describe(`every value of ${name}`, () => {
    const def = defOf(collection);
    walkLeaves({
      name,
      example,
      sentences: (before, after) => heldForAgentsSentences(def, 'x.yaml', before, after),
      hidesKeyNamed: true,
      harmless: (path: Path, value) => harmless[path.join('.')]?.(value) === true,
      // A description and a label are only ever drawn as text; every other harmless key must refuse a command.
      anyText: path => harmless[path.join('.')] === anyText,
      takes: after => def.schema.safeParse(after).success,
      ...(part === true
        ? {}
        : { schemaKeys: Object.keys((def.schema as unknown as { readonly shape: object }).shape) }),
    });
    for (const [key, value] of Object.entries(example))
      if (harmless[key] === undefined)
        test(`deleted, with only ${key} in it: each value stands on the card, or it cannot be allowed`, () => {
          const out = heldForAgentsSentences(def, 'x.yaml', { [key]: value }, undefined);
          const texts = (part: unknown, path: string): readonly string[] =>
            typeof part === 'object' && part !== null
              ? Object.entries(part).flatMap(([name, inner]) => texts(inner, `${path}.${name}`))
              : harmless[path]?.(part) === true
                ? []
                : [String(part)];
          const values = texts(value, key);
          if (values.length === 0 || out.some(cannotBeAllowed)) return;
          // A text with a quote in it stands the way JSON writes it.
          const shown = (said: string) =>
            [said, JSON.stringify(said).slice(1, -1)].some(text => out.join(' ').includes(text));
          expect(values.filter(said => !shown(said))).toEqual([]);
        });
  });
