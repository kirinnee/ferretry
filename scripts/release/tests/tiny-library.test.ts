import { describe, expect, test } from 'bun:test';
import { TINY_TARGETS } from '../../../packages/plugins/voice/daemon/lib/tiny/catalog.ts';
import { tinyLibraryFor, tinyLibraryModule } from '../tiny-library.ts';

/** Every target a release compiles (`compile.sh`) embeds its OWN build of TinyASR's library, and a wrong one stops the build. */
describe('the TinyASR library a compiled daemon carries', () => {
  test.each([
    ['bun-linux-x64-baseline', 'linux-x64/libtinyasr.so'],
    ['bun-linux-x64-modern', 'linux-x64/libtinyasr.so'],
    ['bun-linux-arm64', 'linux-arm64/libtinyasr.so'],
    ['bun-darwin-arm64', 'darwin-arm64/libtinyasr.dylib'],
  ])('%s gets %s, its bytes checked', (target, file) => {
    expect(tinyLibraryFor(target, 'bun-linux-x64')).toEndWith(`/native/tinyasr/${file}`);
  });

  test('a build with no target takes the machine it runs on', () => {
    expect(tinyLibraryFor(undefined, 'bun-darwin-arm64')).toEndWith('/darwin-arm64/libtinyasr.dylib');
  });

  test('a target with no library, or a file that is not its pin, fails the build', () => {
    expect(() => tinyLibraryFor('bun-windows-x64', 'bun-linux-x64')).toThrow('no TinyASR library is built');
    const size = TINY_TARGETS[0]?.bytes ?? 0;
    for (const bytes of [new Uint8Array(3), new Uint8Array(size)])
      expect(() => tinyLibraryFor('bun-linux-x64', 'bun-linux-x64', () => bytes)).toThrow('is not the TinyASR library');
  });

  test('the module imports the file, so that the compiler embeds it', () => {
    expect(tinyLibraryModule('/a "b"/lib.so')).toBe(
      'import library from "/a \\"b\\"/lib.so" with { type: \'file\' };\nexport const TINY_LIBRARY_PATH = library;\n',
    );
  });
});
