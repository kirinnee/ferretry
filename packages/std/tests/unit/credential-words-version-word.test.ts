/**
 * A 40- or 64-character hex word is a VERSION, not a key, in exactly four places: `github:owner/repo/<40 hex>` (also
 * `gitlab:`, `sourcehut:`), `owner/repo@<40 hex>`, `rev=` / `ref=<40 hex>` in a git address, and `sha256:<64 hex>`. Anywhere
 * else it stays hidden, and so does the value after a credential word.
 *
 * Fake only: the hex is assembled here from pieces and names no real revision.
 */
import { describe, expect, test } from 'bun:test';
import {
  fileSecretRanges,
  hiddenValue,
  unnamedRanges,
  unnamedSecretRanges,
  versionWordRanges,
} from '../../src/credential-words/index.ts';

const HEX40 = ['a94f3c0e', '7d2b8156', '9cf04e3a', '7d1b52c8', 'e6f9034a'].join('');
const HEX64 = ['3b7e91c4', 'd05a2f68', '1e4c9b73', 'a8f60d25', 'c71b3e94', '5d2a08f7', 'e63c1b49', '0a97d5f2'].join('');

/** Whether anything in `text` would be hidden as an unnamed key: the run rule, the surface rule and the file body rule. */
const hides = (text: string): boolean =>
  unnamedSecretRanges(text).length > 0 ||
  unnamedRanges(text, 'hide').length > 0 ||
  hiddenValue('', text, 'words') ||
  fileSecretRanges(text).length > 0;

describe('a version word stays readable in its four places', () => {
  const READABLE: readonly (readonly [label: string, text: string])[] = [
    ['a flake on github', `nix run github:NixOS/nixpkgs/${HEX40}#hello`],
    ['a flake on gitlab', `nix build gitlab:acme/tool/${HEX40}`],
    ['a flake on sourcehut', `nix run sourcehut:~acme/tool/${HEX40}#bin`],
    ['a flake with a directory', `nix run 'github:acme/tool/${HEX40}?dir=sub#name'`],
    ['an action pinned to a commit', `uses: actions/checkout@${HEX40}`],
    ['rev= in a git+https address', `git+https://git.example.test/acme/tool.git?rev=${HEX40}`],
    ['ref= in a git+https address', `git+https://git.example.test/acme/tool?ref=${HEX40}`],
    ['rev= in an address that ends .git', `https://git.example.test/acme/tool.git?rev=${HEX40}`],
    ['rev= in a git:// address', `git://git.example.test/acme/tool?rev=${HEX40}`],
    ['a content digest', `sha256:${HEX64}`],
    ['an image digest', `docker pull registry.example.test/acme/tool@sha256:${HEX64}`],
  ];
  for (const [label, text] of READABLE) {
    test(label, () => {
      expect(versionWordRanges(text).length).toBe(1);
      expect(hides(text)).toBe(false);
    });
  }
});

describe('anywhere else it stays hidden', () => {
  const HIDDEN: readonly (readonly [label: string, text: string])[] = [
    ['in the path of an address', `https://hooks.example.test/${HEX40}`],
    ['in a webhook with a name', `https://hooks.example.test/acme/${HEX40}/notify`],
    ['rev= in an address that is no git address', `https://example.test/files?rev=${HEX40}`],
    ['after a credential word', `API_TOKEN=${HEX40}`],
    ['after a credential word in a place', `TOKEN=sha256:${HEX64}`],
    ['after a credential word, before a flake', `TOKEN=github:acme/tool/${HEX40}`],
    ['after Bearer', `Authorization: Bearer ${HEX40}`],
    ['a flake with more path behind the hex', `github:acme/tool/${HEX40}/extra`],
    ['one more hex character', `github:acme/tool/${HEX40}a`],
    ['a 39-character word in a flake', `github:acme/tool/${HEX40.slice(1)}`],
    ['an upper-case word in a flake', `github:acme/tool/${HEX40.toUpperCase()}`],
    ['a bare 64-character word', HEX64],
    ['a bare 40-character word', HEX40],
    ['sha256 with a 40-character word', `sha256:${HEX40}`],
  ];
  for (const [label, text] of HIDDEN) {
    test(label, () => {
      expect(hides(text)).toBe(true);
    });
  }
});

describe('a place is found in linear time and in the right order', () => {
  test('the ranges are in order, without overlap, and name the hex only', () => {
    const text = `a github:acme/tool/${HEX40} b sha256:${HEX64} c`;
    const found = versionWordRanges(text);
    expect(found.map(word => text.slice(word.start, word.end))).toEqual([HEX40, HEX64]);
    expect(found[0]?.placeStart).toBe(text.indexOf('github:'));
  });
});
