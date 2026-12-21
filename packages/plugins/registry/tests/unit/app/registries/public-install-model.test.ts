import { expect, test } from 'bun:test';
import {
  publicAddress,
  reviewLocator,
  storedMcpHref,
} from '../../../../app/features/registries/public-install-model.ts';
import type { RegistryPublicOpened } from '../../../../contract/wire/index.ts';
const sha = 'a'.repeat(40);
test.each(['main', 'v1.2.3'])('a pasted GitHub name %s is resolved by the daemon', ref => {
  expect(publicAddress(`https://github.com/owner/repo/tree/${ref}/skills/example`)).toEqual({
    ok: true,
    locator: { type: 'github', owner: 'owner', repo: 'repo', ref, path: 'skills/example' },
    queryOmitted: false,
  });
});
test.each(['', '/issues/12', '/pull/12'])('a GitHub page needs the skill-folder address: %s', suffix => {
  expect(publicAddress(`https://github.com/owner/repo${suffix}`)).toEqual({
    ok: false,
    sentence: "Open the skill's folder on GitHub, then paste that address.",
  });
});
test.each([
  `https://github.com/owner/repo/tree/${sha}/skills/example`,
  `https://github.com/owner/repo/blob/${sha}/skills/example/SKILL.md`,
  `https://raw.githubusercontent.com/owner/repo/${sha}/skills/example/SKILL.md`,
])('pinned GitHub addresses review the whole folder: %s', address => {
  expect(publicAddress(address)).toEqual({
    ok: true,
    locator: { type: 'github', owner: 'owner', repo: 'repo', ref: sha, path: 'skills/example' },
    queryOmitted: false,
  });
});
test.each([
  'http://example.org/SKILL.md',
  'https://user:pass@example.org/SKILL.md',
  'https://example.org:444/SKILL.md',
  'https://example.org/SKILL.md#part',
  'broken',
  `https://github.com/owner/repo/blob/${sha}/readme.md`,
  `https://raw.githubusercontent.com/owner/repo/${sha}/readme.md`,
])('unsupported addresses refuse without echoing the input: %s', address => {
  const result = publicAddress(address);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.sentence).not.toContain(address);
});
test('a download query remains private for the next fetch while the opened metadata stays clean', () => {
  const original = { type: 'https' as const, url: 'https://example.org/export.json?download=private-marker' };
  const opened: RegistryPublicOpened = {
    locator: { ...original, url: 'https://example.org/export.json' },
    source: 'registry',
    fetchedFrom: 'https://example.org/export.json',
    queryOmitted: true,
    items: [{ itemId: `itm_${'i'.repeat(22)}`, kind: 'skill', name: 'example', summary: 'Example' }],
  };
  expect(publicAddress(original.url)).toEqual({ ok: true, locator: original, queryOmitted: false });
  expect(reviewLocator(original, opened, 0)).toEqual({ ...original, itemId: opened.items[0]?.itemId });
  expect(JSON.stringify(opened)).not.toContain('private-marker');
});
test('GitHub review keeps the resolved full pin and an omitted query is explained', () => {
  const locator = { type: 'github' as const, owner: 'owner', repo: 'repo', ref: 'main', path: 'example' };
  const opened: RegistryPublicOpened = {
    locator: { ...locator, ref: sha },
    source: 'public',
    fetchedFrom: `https://github.com/owner/repo/tree/${sha}/example`,
    items: [{ kind: 'skill', name: 'example', summary: 'Example' }],
  };
  expect(reviewLocator(locator, opened, 0)).toEqual(opened.locator);
  expect(publicAddress(`${opened.fetchedFrom}?plain=1`)).toMatchObject({ ok: true, queryOmitted: true });
  expect(storedMcpHref('alpha', 'example/name')).toContain('/settings/mcp?stored=example%2Fname');
});
