import { afterAll, expect, test } from 'bun:test';
import { contextFor } from '../lib/check.ts';
import { check } from '../../validate/context-imports.ts';
import { fixture } from './fixture.ts';

// The shell EXPORTS every one of these files here, so a refusal below is the check's own and not a path that does not resolve.
const ENTRIES = ['ui/image-viewer', 'ui/button', 'ui/image-viewer-parts', 'ui/image-viewer/zoom', 'image-viewer'];
const importing = (entry: string) => `import '@ferretry/app/${entry}';\n`;
const f = fixture([
  {
    id: 'alpha',
    files: {
      'app/viewer.ts': importing('ui/image-viewer'),
      'app/viewer-later.ts': "export const load = () => import('@ferretry/app/ui/image-viewer');\n",
      'app/button.ts': importing('ui/button'),
      'app/button-later.ts': "export const load = () => import('@ferretry/app/ui/button');\n",
      'app/parts.ts': importing('ui/image-viewer-parts'),
      'app/zoom.ts': importing('ui/image-viewer/zoom'),
      'app/root-viewer.ts': importing('image-viewer'),
      'daemon/viewer.ts': importing('ui/image-viewer'),
      'tests/unit/viewer.test.ts': importing('ui/image-viewer'),
    },
  },
]);
f.write(
  'packages/app/package.json',
  JSON.stringify({
    name: '@ferretry/app',
    exports: { '.': './src/index.ts', ...Object.fromEntries(ENTRIES.map(e => [`./${e}`, `./src/${e}.ts`])) },
  }),
);
for (const file of ['index', ...ENTRIES]) f.write(`packages/app/src/${file}.ts`, 'export {};\n');
afterAll(() => f.dispose());

test("the picture viewer is the one file of the shell's ui with an entry of its own, and only for an app half", async () => {
  const findings = await check.run(contextFor(f.root, { base: 'file:/nonexistent/ports-pending.json' }));
  const found = findings.map(finding => `${finding.where}: ${finding.message}`).join('\n');
  for (const allowed of ['app/viewer.ts', 'app/viewer-later.ts']) expect(found).not.toContain(`alpha/${allowed}:`);
  for (const refused of [
    'app/button.ts',
    'app/button-later.ts',
    'app/parts.ts',
    'app/zoom.ts',
    'app/root-viewer.ts',
    'daemon/viewer.ts',
    'tests/unit/viewer.test.ts',
  ])
    expect(found).toContain(`alpha/${refused}:`);
  expect(findings).toHaveLength(7);
});
