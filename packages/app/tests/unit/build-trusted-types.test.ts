/**
 * The Trusted Types fix the bundle carries for the texts it draws: the Markdown entity decoder's browser build. The plugin lives in
 * `scripts/trusted-types-plugins.ts` and is registered in `vite.config.ts`.
 */

import { describe, expect, it } from 'bun:test';
import { dirname, join } from 'node:path';
import {
  ENTITY_DECODER,
  entityDecoderTrustedTypes,
  entityDecoderWithoutDom,
} from '../../scripts/trusted-types-plugins.ts';
import { loadViteConfig } from '../support/vite-config.ts';

// The build config, loaded with the two stamp scripts it runs answered by the test (tests/support/vite-config.ts): a unit
// test starts no process. What the cases below read is the plugin list, which is the same whatever the stamps say.
const viteConfig = await loadViteConfig();

/**
 * Every markdown body decodes `&amp;`-style references through `decode-named-character-reference`, whose
 * BROWSER build writes the reference into an element's `innerHTML` — a thrown TypeError under
 * `require-trusted-types-for 'script'`, which took a chat holding `&F142;` down to "reload to recover" on
 * every open (2026-10-30). The plugin hands the bundle the package's table-based build instead; these cases
 * pin that it does, that the build it picks writes no markup, and that a reshaped package stops the build.
 */
describe('the markdown entity decoder', () => {
  // A transitive dependency: reached the way the bundle reaches it, through micromark.
  const micromark = Bun.resolveSync('micromark', Bun.resolveSync('react-markdown', import.meta.dir));
  const decoder = Bun.resolveSync(ENTITY_DECODER, micromark);
  const directory = dirname(decoder);
  const SINKS = /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.|new Function\(|\beval\(/u;

  it('is in the plugins the bundle is built with', () => {
    expect(viteConfig.plugins).toContain(entityDecoderTrustedTypes);
  });

  it('sends the browser build to the table-based one, query string kept', () => {
    expect(entityDecoderWithoutDom(join(directory, 'index.dom.js'))).toBe(join(directory, 'index.js'));
    expect(entityDecoderWithoutDom(join(directory, 'index.js'))).toBe(join(directory, 'index.js'));
    expect(entityDecoderWithoutDom('/x/decode-named-character-reference/index.dom.js?v=1')).toBe(
      '/x/decode-named-character-reference/index.js?v=1',
    );
  });

  it('refuses to build when the package resolves to a file it has not audited', () => {
    expect(() => entityDecoderWithoutDom('/x/decode-named-character-reference/lib/decode.js')).toThrow(/re-audit/u);
  });

  it('redirects through the real resolver, and leaves every other specifier alone', async () => {
    const asked: string[] = [];
    const context = {
      resolve: async (source: string) => {
        asked.push(source);
        return { id: join(directory, 'index.dom.js'), external: false };
      },
    };
    expect(await entityDecoderTrustedTypes.resolveId.call(context, ENTITY_DECODER, micromark)).toEqual({
      id: join(directory, 'index.js'),
      external: false,
    });
    expect(await entityDecoderTrustedTypes.resolveId.call(context, 'micromark', undefined)).toBeNull();
    expect(asked).toEqual([ENTITY_DECODER]);
  });

  it('picks a file that writes no markup and still decodes, where the browser build writes innerHTML', async () => {
    // Why the plugin exists: if the browser build ever stops writing markup, this is the line that says so.
    expect(SINKS.exec(await Bun.file(join(directory, 'index.dom.js')).text())?.[0]).toBe('document.');
    const table = join(directory, 'index.js');
    expect({ table, sink: SINKS.exec(await Bun.file(table).text())?.[0] ?? null }).toEqual({ table, sink: null });
    const { decodeNamedCharacterReference } = (await import(table)) as {
      readonly decodeNamedCharacterReference: (value: string) => string | false;
    };
    expect(decodeNamedCharacterReference('amp')).toBe('&');
    expect(decodeNamedCharacterReference('F142')).toBe(false);
  });
});
