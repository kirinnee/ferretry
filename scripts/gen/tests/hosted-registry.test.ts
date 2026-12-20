/**
 * A package's `tail/hosted.ts` (a hosted program) and `tail/index.ts` (a plugin's tail half) are listed into the kernel's
 * `src/generated/hosted.ts`, so the kernel imports no package by hand. These tests pin the rule: only those two files are listed,
 * in start order, and a workspace with neither lists nothing.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { type Fixture, fixture, skeletonHalf } from './fixture.ts';
import { buildModel, GENERATED } from '../registries.ts';
import { hostedRegistry } from '../lib/hosted-registry.ts';

const made: Fixture[] = [];
afterAll(() => {
  for (const f of made) f.dispose();
});

const ws = (alpha: Record<string, string>, beta: Record<string, string> = {}): Fixture => {
  const f = fixture(
    [
      { id: 'alpha', daemon: skeletonHalf('Daemon'), app: skeletonHalf('App'), cli: skeletonHalf('Cli'), files: alpha },
      { id: 'beta', daemon: skeletonHalf('Daemon'), app: skeletonHalf('App'), cli: skeletonHalf('Cli'), files: beta },
    ],
    {},
  );
  made.push(f);
  return f;
};
const program = 'export default { word: "tails", build: async () => ({ refused: "x" }) };\n';
const half = 'export const x = { half: "tail", plugin: "alpha", translator: {} };\n';

describe('hosted registry', () => {
  test('two packages that name one program word are refused, naming both', async () => {
    const f = ws({ 'tail/hosted.ts': program }, { 'tail/hosted.ts': program });
    const model = await buildModel(f.root, false);
    expect(() => render(model)).toThrow(/"tails".*alpha.*beta|"tails".*beta.*alpha/su);
  });

  test('different words are each listed', async () => {
    const f = ws({ 'tail/hosted.ts': program }, { 'tail/hosted.ts': program.replace('tails', 'work') });
    const text = render(await buildModel(f.root, false));
    expect(text.match(/hosted\.ts'/g)).toHaveLength(2);
  });

  test('lists a hosted program and a tail half by the file that holds them, and nothing else in the folder', async () => {
    const f = ws({ 'tail/hosted.ts': program, 'tail/index.ts': half, 'tail/lib/other.ts': 'export {};\n' }, {});
    const text = render(await buildModel(f.root, false));
    const imports = [...text.matchAll(/^import (?:\* as )?(\w+) from '([^']+)'/gm)].map(match => [match[1], match[2]]);
    expect(imports.map(([, from]) => from?.replace(/^(\.\.\/)+/, ''))).toEqual([
      'plugins/alpha/tail/hosted.ts',
      'plugins/alpha/tail/index.ts',
    ]);
    expect(text).toContain('export const hostedPrograms');
    expect(text).toContain('export const tailHalves');
  });

  test('lists a relay directory reader by the file that holds it', async () => {
    const reader = 'export const linkRelayDirectory = () => async () => ({ kind: "none", sentence: "x" });\n';
    const text = render(await buildModel(ws({ 'tail/link-relay.ts': reader }, {}).root, false));
    expect(text).toMatch(
      /^import \{ linkRelayDirectory as linkRelay_alpha \} from '.*plugins\/alpha\/tail\/link-relay\.ts';$/mu,
    );
    expect(text).toMatch(
      /linkRelayDirectories: readonly LinkRelayDirectoryFactory\[\] = \[\s+linkRelay_alpha,?\s*\];/u,
    );
  });

  test('lists what runs ferrets on a linked machine by the files that hold it', async () => {
    const launch = 'export const linkedLaunch = { harness: "x", build: async () => ({ failed: "no" }) };\n';
    const panes = 'export const linkedPanes = () => ({});\n';
    const text = render(await buildModel(ws({ 'tail/launch.ts': launch, 'tail/runner.ts': panes }, {}).root, false));
    expect(text).toMatch(
      /^import \{ linkedLaunch as linkedLaunch_alpha \} from '.*plugins\/alpha\/tail\/launch\.ts';$/mu,
    );
    expect(text).toMatch(
      /^import \{ linkedPanes as linkedPanes_alpha \} from '.*plugins\/alpha\/tail\/runner\.ts';$/mu,
    );
    expect(text).toMatch(/linkedLaunches: readonly LinkedLaunchHalf\[\] = \[\s+linkedLaunch_alpha,?\s*\];/u);
    expect(text).toMatch(/linkedPanes: readonly LinkedPanesFactory\[\] = \[\s+linkedPanes_alpha,?\s*\];/u);
  });

  test('a workspace with no tail folder lists nothing but still says so', async () => {
    const f = ws({}, {});
    const text = render(await buildModel(f.root, false));
    expect(text).not.toMatch(/^import (?:\* as )?\w+ from/m);
    expect(text).toContain('hostedPrograms');
  });

  test('a package that owns only a program, and another with only a half, are each listed once', async () => {
    const f = ws({ 'tail/hosted.ts': program }, { 'tail/index.ts': half });
    const text = render(await buildModel(f.root, false));
    expect(text.match(/hosted\.ts'/g)).toHaveLength(1);
    expect(text.match(/index\.ts'/g)).toHaveLength(1);
  });
});

describe('a plugin that joins a hosted word', () => {
  const joiner = (manifest: string, own: Record<string, string> = {}): Fixture => {
    const f = fixture(
      [
        {
          id: 'alpha',
          daemon: skeletonHalf('Daemon'),
          app: skeletonHalf('App'),
          cli: skeletonHalf('Cli'),
          files: { 'tail/hosted.ts': program },
        },
        {
          id: 'beta',
          daemon: skeletonHalf('Daemon'),
          app: skeletonHalf('App'),
          cli: skeletonHalf('Cli'),
          manifest,
          files: own,
        },
      ],
      {},
    );
    made.push(f);
    return f;
  };

  test('joining a word another package declares generates', async () => {
    const f = joiner("tail: { entry: 'tail/index.ts', joins: 'tails' },", { 'tail/index.ts': half });
    const model = await buildModel(f.root, false);
    expect(() => render(model)).not.toThrow();
  });

  test('a word nobody declares fails the generation and names the words that exist', async () => {
    const f = joiner("tail: { entry: 'tail/index.ts', joins: 'tials' },", { 'tail/index.ts': half });
    const model = await buildModel(f.root, false);
    expect(() => render(model)).toThrow(/beta joins the hosted word "tials".*tails/su);
  });

  test('a word the package owns itself is refused', async () => {
    const f = joiner("tail: { entry: 'tail/hosted.ts', joins: 'work' },", {
      'tail/hosted.ts': program.replace('tails', 'work'),
    });
    const model = await buildModel(f.root, false);
    expect(() => render(model)).toThrow(/beta joins the hosted word "work" but owns it/su);
  });
});

function render(model: Awaited<ReturnType<typeof buildModel>>): string {
  return hostedRegistry(
    model.ws,
    model.graph.order ?? model.graph.ids,
    join(model.ws.root, GENERATED.hosted),
    '// h\n',
  );
}
