/**
 * The command words through the one masking rule: a header name the net must not hide before the header rule has read it,
 * plain kebab flags that stay readable, and the long words an MCP server really names (a package, a store path, an id).
 * Fake values only. The walk over every place is `masking-walk.test.ts`.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { resolveProfile } from '../../../daemon/lib/account/layering.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { type CatalogFacts, componentCatalog, runtimeCatalog } from '../../../daemon/lib/service/catalog.ts';
import { resolvedEntries } from '../../../daemon/lib/service/resolved-view.ts';
import { REAL_KITS } from '../../support/real-kits.ts';

const FACTS: CatalogFacts = {
  format: 'present',
  machineName: 'studio',
  tools: { claude: '/usr/bin/claude', codex: undefined },
  runningSessions: 0,
  userHome: '/home/person',
  acceptsAutoPermissionMode: true,
  kits: REAL_KITS,
};
const VALUE = 'made-up-value-1';
const LONG_HEADER = 'X-Company-Internal-Gateway-Access-Token';
const BYPASS = '--dangerously-bypass-approvals-and-sandbox';
const SKIP = '--allow-dangerously-skip-permissions';

const model = (components: Record<string, unknown>, layers: string[]) =>
  parseAccountModel({ version: 1, components, profiles: { p: { layers } } });

const detailOf = (components: Record<string, unknown>, reference: string, layers: string[] = [reference]) =>
  componentCatalog(model(components, layers), FACTS)
    .kinds.flatMap(group => group.components)
    .find(component => component.reference === reference)?.detail;

const resolvedOf = (components: Record<string, unknown>, layers: string[]): string => {
  const result = resolveProfile({
    model: model(components, layers),
    profile: 'p',
    harness: 'claude',
    settingsBodies: {},
  });
  if (!result.ok) throw new Error('expected a resolution');
  return JSON.stringify(resolvedEntries(result.resolved));
};

describe('the net does not hide a header name before the header rule has read it', () => {
  const lists: readonly (readonly string[])[] = [
    ['-H', `${LONG_HEADER}:`, VALUE],
    ['-H', LONG_HEADER, ':', VALUE],
    ['-H', `${LONG_HEADER}:`, 'Bearer', VALUE],
    ['-H', 'X-Gateway-Token:', VALUE],
  ];
  for (const args of lists) {
    it(`withholds the arguments ${JSON.stringify(args).slice(0, 48)} and shows no value`, () => {
      // Act
      const detail = detailOf({ mcp: { srv: { command: 'srv', args: [...args] } } }, 'mcp/srv');
      const resolved = resolvedOf({ mcp: { srv: { command: 'srv', args: [...args] } } }, ['mcp/srv']);

      // Assert
      should(detail?.kind === 'mcp' ? detail.argsWithheld : undefined).be.true();
      should(JSON.stringify(detail)).not.containEql(VALUE);
      should(resolved).not.containEql(VALUE);
    });

    it(`withholds the flags ${JSON.stringify(args).slice(0, 48)} and shows no value`, () => {
      // Act
      const components = { settings: { base: { harness: 'claude', file: 'base.json', flags: [...args] } } };
      const detail = detailOf(components, 'settings/base');
      const resolved = resolvedOf(components, ['settings/base']);

      // Assert
      should(detail?.kind === 'settings' ? detail.flagsWithheld : undefined).be.true();
      should(JSON.stringify(detail)).not.containEql(VALUE);
      should(resolved).not.containEql(VALUE);
    });
  }
});

describe('a plain kebab flag stays readable', () => {
  for (const flag of [BYPASS, SKIP]) {
    it(`${flag} is shown in the detail, the Resolved view and the overridden row`, () => {
      // Arrange
      const components = { settings: { base: { harness: 'claude', file: 'base.json', flags: [flag] } } };
      const credentialed = parseAccountModel({
        version: 1,
        credentials: { 'claude-a': { harness: 'claude', store: 'ferretry' } },
        components: { settings: { s: { harness: 'claude', file: 'components/settings/s.json' } } },
        profiles: { tuned: { layers: ['settings/s'] } },
        runtimes: { 'claude-default': { credential: 'claude-a', profile: 'tuned' } },
      });

      // Act
      const detail = detailOf(components, 'settings/base');
      const resolved = resolvedOf(components, ['settings/base']);
      const row =
        runtimeCatalog(credentialed, {
          ...FACTS,
          settingsBodies: { s: { permissions: { defaultMode: flag } } },
        }).runtimes.find(runtime => runtime.name === 'claude-default')?.fixedLayer?.overridden ?? [];

      // Assert
      should(detail?.kind === 'settings' ? detail.flags : undefined).eql([flag]);
      should(resolved).containEql(flag);
      should(row.some(entry => entry.value === flag)).be.true();
    });
  }
});

describe('what an MCP server really names stays readable in its arguments, command and url', () => {
  const HASH = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';
  const UUID = '3f2b8c1e-9a47-4d65-b0e1-7c2a5d9e4f10';
  const PACKAGE = '@scope/server-sequential-thinking-extended-edition';
  const STORE = '/nix/store/0123456789abcdfghijklmnpqrsvwxyz-nodejs-22/bin/node';
  const words = [HASH, UUID, PACKAGE, STORE];
  it('shows each word in the arguments, in the command and in a url, with no retype asked', () => {
    for (const word of words) {
      // Act
      const args = detailOf({ mcp: { srv: { command: 'npx', args: ['-y', word] } } }, 'mcp/srv');
      const command = detailOf({ mcp: { srv: { command: `npx -y ${word}` } } }, 'mcp/srv');
      const url = detailOf({ mcp: { srv: { url: `https://example.com/${word.replace(/^\//u, '')}` } } }, 'mcp/srv');
      const line = resolvedOf({ mcp: { srv: { command: 'npx', args: ['-y', word] } } }, ['mcp/srv']);

      // Assert
      should(args?.kind === 'mcp' ? args.args : undefined).eql(['-y', word]);
      should(command?.kind === 'mcp' ? command.commandWithheld : undefined).be.undefined();
      should(url?.kind === 'mcp' ? url.urlWithheld : undefined).be.undefined();
      should(line).containEql(word);
    }
  });
});
