/**
 * The import judges a person's rules text before it is written (`refusedTextLine`), and the write judges the file the text
 * lands in. One list of texts walks BOTH judges, so they cannot drift: a text the write refuses must be one the import leaves
 * out, and a text the import leaves out must be one the write would have refused. Fake only: every key is made up here.
 */
import { describe, expect, test } from 'bun:test';
import { refusedTextLine } from '@ferretry/std/credential-words';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { captureLog, HOME, manualClock } from './support.ts';
import { mcpDef } from './masked-support.ts';

const KEY = ['Zk3pQ9', 'vLm2Xa', '7TrB4w', 'Hn'].join('');

const TEXTS: readonly (readonly [name: string, text: string])[] = [
  ['ordinary rules', '# Rules\n\nbe kind\nuse `fy secret set NAME` and write ${secret:NAME}\n'],
  [
    'lines that look like keys and are not',
    'cache-key: node-modules-v2\nhotkey: Ctrl+Shift+K\nprimary key: customer_id_v2\ntoken: Sha256Digest\n',
  ],
  ['a key beside its word', `be kind\nOPENAI_KEY=${KEY}\nbe brief\n`],
  ['a key beside Authorization', `Authorization: Bearer ${KEY}\n`],
  ['a key given to a flag', `run srv --api-key ${KEY}\n`],
  ['the word, then the key on the next line', `password:\n  ${KEY}\n`],
  ['the header, then the scheme and key on the next line', `Authorization:\n Bearer ${KEY}\n`],
];

/** The file the text lands in: one block scalar, as a person's rules are kept. */
const fileOf = (text: string): string =>
  `command: srv\nnote: |\n${text
    .split('\n')
    .map(line => `  ${line}`)
    .join('\n')}\n`;

describe('the import and the write judge a rules text the same way', () => {
  for (const [name, text] of TEXTS) {
    test(name, async () => {
      const files = createConfigFiles({
        home: HOME,
        fs: createMemoryHostFs(),
        clock: manualClock(),
        log: captureLog(),
        binary: 'fy',
        defs: [{ plugin: 'mcp', def: mcpDef }],
      });
      await files.reload();
      const written = await files.port('mcp').write(mcpDef, 'srv', fileOf(text));
      expect(refusedTextLine(text) !== undefined).toBe(written.kind === 'refused');
    });
  }
});
