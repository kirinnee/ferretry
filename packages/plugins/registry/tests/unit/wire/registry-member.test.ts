import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import * as member from '../../../contract/wire/registry-member.ts';
import {
  REGISTRY_SHARE_EXPIRIES,
  REGISTRY_SHARE_EXPIRY_SECONDS,
  REGISTRY_SHARE_HISTORY_MAX,
  REGISTRY_SHARE_USED_MAX,
  RegistryShareCodeSchema,
  RegistryShareIdentitiesRemovedSchema,
  RegistryShareMintRequestSchema,
  RegistryShareMintResponseSchema,
  RegistryShareViewSchema,
  formatShareFragment,
  MEMBER_PASSKEY_NAME_MAX_BYTES,
  MemberJoinedResponseSchema,
  MemberJoinProofSchema,
  memberPasskeyName,
  parseShareFragment,
  SHARE_FRAGMENT_PATTERN,
  SHARE_LINK_RELAYED_NOTICE,
  shareLinkNotice,
  shareLinkUrl,
} from '../../../contract/wire/registry-member.ts';

const DAEMON = `fy_daemon_${'D'.repeat(43)}`;
const REGISTRY = `cat_${'c'.repeat(22)}`;
const OTHER_REGISTRY = `cat_${'o'.repeat(22)}`;
const MEMBER = `mbr_${'m'.repeat(22)}`;
const KEY = `mk_${'k'.repeat(22)}`;
const SHARE = `shr_${'s'.repeat(22)}`;
const CODE = RegistryShareCodeSchema.parse(`fy_share_${'Q'.repeat(22)}`);
const AT = '2026-10-31T09:00:00.000Z';
const URL_ = 'https://192.168.1.20:7300';

const view = {
  shareId: SHARE,
  memberId: MEMBER,
  memberLabel: 'Alice',
  registryIds: [REGISTRY],
  createdAt: AT,
  expiresAt: AT,
  uses: { kind: 'single' },
  state: 'live',
  used: 0,
  usedBy: [],
} as const;

describe('share codes', () => {
  it('are 128 random bits behind a recognisable prefix', () => {
    expect(RegistryShareCodeSchema.safeParse(`fy_share_${'a'.repeat(22)}`).success).toBe(true);
    for (const code of [
      `fy_share_${'a'.repeat(21)}`,
      `fy_share_${'a'.repeat(23)}`,
      'a'.repeat(22),
      `fy_share_${'a'.repeat(21)}=`,
    ]) {
      expect(RegistryShareCodeSchema.safeParse(code).success).toBe(false);
    }
  });

  it('can never be read as a pairing code, nor a pairing code as a share code', () => {
    expect(RegistryShareCodeSchema.safeParse('ABCD-EFGH').success).toBe(false);
  });
});

describe('minting a share', () => {
  const request = {
    registryIds: [REGISTRY],
    member: { kind: 'new', label: 'Alice' },
    expiresIn: '1h',
    uses: { kind: 'single' },
  } as const;

  it('takes the seven expiries the owner chose, and nothing else', () => {
    expect([...REGISTRY_SHARE_EXPIRIES]).toEqual(['15m', '1h', '3h', '8h', '1d', '7d', '30d']);
    expect(REGISTRY_SHARE_EXPIRY_SECONDS['1d']).toBe(86_400);
    expect(REGISTRY_SHARE_EXPIRY_SECONDS['7d']).toBe(7 * 86_400);
    expect(REGISTRY_SHARE_EXPIRY_SECONDS['30d']).toBe(30 * 86_400);
    for (const expiresIn of REGISTRY_SHARE_EXPIRIES) {
      expect(RegistryShareMintRequestSchema.safeParse({ ...request, expiresIn }).success).toBe(true);
    }
    for (const expiresIn of ['2d', '30m', '1w', '60d', '']) {
      expect(RegistryShareMintRequestSchema.safeParse({ ...request, expiresIn }).success).toBe(false);
    }
  });

  it('needs a time limit, a number of exchanges, or both, and takes either alone', () => {
    const { expiresIn: _expiry, ...noExpiry } = request;
    const sharing = { ...noExpiry, uses: { kind: 'multi' } };
    expect(RegistryShareMintRequestSchema.safeParse({ ...sharing, expiresIn: '7d' }).success).toBe(true);
    expect(RegistryShareMintRequestSchema.safeParse({ ...sharing, uses: { kind: 'multi', cap: 30 } }).success).toBe(
      true,
    );
    expect(
      RegistryShareMintRequestSchema.safeParse({ ...sharing, expiresIn: '30d', uses: { kind: 'multi', cap: 30 } })
        .success,
    ).toBe(true);
    // Neither: it would live for ever and take anybody.
    expect(RegistryShareMintRequestSchema.safeParse(sharing).success).toBe(false);
    // A single-use code with no time limit is a forever invite for a named person: the app never makes one, so the API refuses it.
    expect(RegistryShareMintRequestSchema.safeParse(noExpiry).success).toBe(false);
    expect(RegistryShareMintRequestSchema.safeParse(request).success).toBe(true);
  });

  it('makes a sharing code name the CODE, never a member who is already here', () => {
    const multi = { ...request, uses: { kind: 'multi', cap: 50 } };
    expect(RegistryShareMintRequestSchema.safeParse(multi).success).toBe(true);
    expect(RegistryShareMintRequestSchema.safeParse({ ...multi, member: { name: 'Alice' } }).success).toBe(true);
    expect(
      RegistryShareMintRequestSchema.safeParse({ ...multi, member: { kind: 'existing', memberId: MEMBER } }).success,
    ).toBe(false);
    expect(
      RegistryShareMintRequestSchema.safeParse({ ...request, member: { kind: 'existing', memberId: MEMBER } }).success,
    ).toBe(true);
  });

  it('names a person by their user ID alone, and still takes the two older arms', () => {
    for (const who of [{ name: 'Alice' }, { kind: 'new', label: 'Alice' }, { kind: 'existing', memberId: MEMBER }]) {
      expect(RegistryShareMintRequestSchema.safeParse({ ...request, member: who }).success).toBe(true);
    }
    for (const who of [
      { name: '' },
      { name: ' Alice' },
      { name: 'Al\u200Bice' },
      { name: 'Alice', memberId: MEMBER },
    ]) {
      expect(RegistryShareMintRequestSchema.safeParse({ ...request, member: who }).success).toBe(false);
    }
  });

  it('bounds the cap, and names each registry once', () => {
    for (const cap of [1, 501, 2.5]) {
      expect(RegistryShareMintRequestSchema.safeParse({ ...request, uses: { kind: 'multi', cap } }).success).toBe(
        false,
      );
    }
    expect(RegistryShareMintRequestSchema.safeParse({ ...request, registryIds: [REGISTRY, REGISTRY] }).success).toBe(
      false,
    );
    expect(RegistryShareMintRequestSchema.safeParse({ ...request, registryIds: [] }).success).toBe(false);
    expect(
      RegistryShareMintRequestSchema.safeParse({ ...request, registryIds: [REGISTRY, OTHER_REGISTRY] }).success,
    ).toBe(true);
  });

  it('answers the code once, beside a share view that has no field for it', () => {
    const link = shareLinkUrl('https://ferretry.pages.dev', { daemonUrl: URL_, daemonId: DAEMON, code: CODE });
    expect(RegistryShareMintResponseSchema.safeParse({ share: view, code: CODE, link }).success).toBe(true);
    expect(RegistryShareViewSchema.safeParse({ ...view, code: CODE }).success).toBe(false);
    expect(
      RegistryShareMintResponseSchema.safeParse({ share: view, code: CODE, link: 'javascript:alert(1)' }).success,
    ).toBe(false);
  });
});

describe('a join proof and the owner’s new-passkey mark', () => {
  const request = {
    registryIds: [REGISTRY],
    member: { kind: 'existing', memberId: MEMBER },
    expiresIn: '1h',
    uses: { kind: 'single' },
  } as const;
  const assertion = {
    credentialId: 'Y3JlZA',
    clientDataJSON: 'Y2xpZW50',
    authenticatorData: 'YXV0aA',
    signature: 'c2ln',
  };

  it('takes the mark as an optional boolean on a mint request and a share view', () => {
    expect(RegistryShareMintRequestSchema.safeParse(request).success).toBe(true);
    expect(RegistryShareMintRequestSchema.safeParse({ ...request, newPasskey: true }).success).toBe(true);
    expect(RegistryShareMintRequestSchema.safeParse({ ...request, newPasskey: 'yes' }).success).toBe(false);
    expect(RegistryShareViewSchema.safeParse(view).success).toBe(true);
    expect(RegistryShareViewSchema.safeParse({ ...view, newPasskey: true }).success).toBe(true);
    expect(RegistryShareViewSchema.safeParse({ ...view, newPasskey: 1 }).success).toBe(false);
  });

  it('says on the mint answer only that nobody has a passkey left, as an optional flag', () => {
    const link = shareLinkUrl('https://ferretry.pages.dev', { daemonUrl: URL_, daemonId: DAEMON, code: CODE });
    const answer = { share: view, code: CODE, link };
    expect(RegistryShareMintResponseSchema.safeParse(answer).success).toBe(true);
    expect(RegistryShareMintResponseSchema.safeParse({ ...answer, noPasskeyLeft: true }).success).toBe(true);
    expect(RegistryShareMintResponseSchema.safeParse({ ...answer, noPasskeyLeft: 'yes' }).success).toBe(false);
  });

  it('is a step-up assertion with no rotation, and refuses anything extra', () => {
    expect(MemberJoinProofSchema.safeParse(assertion).success).toBe(true);
    expect(MemberJoinProofSchema.safeParse({ ...assertion, rotation: { deviceKey: 'a', proof: 'b' } }).success).toBe(
      false,
    );
    expect(MemberJoinProofSchema.safeParse({ ...assertion, extra: 1 }).success).toBe(false);
    expect(MemberJoinProofSchema.safeParse({ credentialId: assertion.credentialId }).success).toBe(false);
  });
});

describe('the share link', () => {
  const seed = { daemonUrl: URL_, daemonId: DAEMON, code: CODE } as const;

  it('round-trips through the fragment, on the /join page', () => {
    const link = shareLinkUrl('https://ferretry.pages.dev', seed);
    expect(link.startsWith('https://ferretry.pages.dev/join#v1;')).toBe(true);
    const fragment = new URL(link).hash;
    expect(SHARE_FRAGMENT_PATTERN.test(fragment)).toBe(true);
    expect(parseShareFragment(fragment)).toEqual(seed);
    expect(parseShareFragment(formatShareFragment(seed))).toEqual(seed);
  });

  it('keeps the code out of the path and the query', () => {
    const url = new URL(shareLinkUrl('https://ferretry.pages.dev', seed));
    expect(url.pathname + url.search).not.toContain(CODE);
    expect(url.hash).toContain(CODE);
  });

  it('ignores a field it does not know, and refuses a repeated one', () => {
    expect(parseShareFragment(`${formatShareFragment(seed)};relay=wss%3A%2F%2Fevil.example`)).toEqual(seed);
    expect(() => parseShareFragment(`${formatShareFragment(seed)};fp=${DAEMON}`)).toThrow('repeats fp');
  });

  it('says why a fragment is not a share link', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['v2;url=x', 'version'],
      ['v1;url', 'name=value'],
      [`v1;url=${encodeURIComponent(URL_)};fp=${DAEMON}`, 'must include'],
      [`v1;url=not-a-url;fp=${DAEMON};share=${CODE}`, 'not an http or https URL'],
      [`v1;url=${encodeURIComponent(URL_)};fp=fy_daemon_short;share=${CODE}`, 'fingerprint'],
      [`v1;url=${encodeURIComponent(URL_)};fp=${DAEMON};share=ABCD-EFGH`, 'invalid code'],
      [`v1;url=%E0%A4%A;fp=${DAEMON};share=${CODE}`, 'not decodable'],
    ];
    for (const [fragment, reason] of cases) expect(() => parseShareFragment(fragment)).toThrow(reason);
  });

  it('refuses a pairing link', () => {
    const pairing = `v1;url=${encodeURIComponent(URL_)};code=ABCD-EFGH;fp=${DAEMON}`;
    expect(() => parseShareFragment(pairing)).toThrow('this is a pairing link');
  });

  it('refuses a link that carries both a pairing code and a share code', () => {
    const both = `${formatShareFragment(seed)};code=ABCD-EFGH`;
    expect(() => parseShareFragment(both)).toThrow('this is a pairing link');
  });

  it('dials only an http or https publisher address', () => {
    for (const address of ['javascript:alert(1)', 'file:///etc/passwd', 'wss://relay.example']) {
      const fragment = `v1;url=${encodeURIComponent(address)};fp=${DAEMON};share=${CODE}`;
      expect(() => parseShareFragment(fragment)).toThrow('not an http or https URL');
    }
  });

  it('gates on a share field, so a surface routes by path first', () => {
    expect(SHARE_FRAGMENT_PATTERN.test(`#${formatShareFragment(seed)}`)).toBe(true);
    expect(SHARE_FRAGMENT_PATTERN.test(`#v1;url=x;code=ABCD-EFGH;fp=${DAEMON}`)).toBe(false);
    expect(SHARE_FRAGMENT_PATTERN.test('#v2;share=x')).toBe(false);
  });
});

describe('what the owner is told beside a share link', () => {
  const APP = 'https://ferretry.pages.dev';

  it('discloses the relay beside a link whose address is this computer itself', () => {
    for (const daemonUrl of ['http://127.0.0.1:7077', 'http://localhost:7077', 'http://[::1]:7077']) {
      expect(shareLinkNotice(shareLinkUrl(APP, { daemonUrl, daemonId: DAEMON, code: CODE }))).toBe(
        SHARE_LINK_RELAYED_NOTICE,
      );
    }
    expect(SHARE_LINK_RELAYED_NOTICE).toContain('never the code');
  });

  it('says nothing beside a direct link, or beside anything that is not a share link', () => {
    expect(shareLinkNotice(shareLinkUrl(APP, { daemonUrl: URL_, daemonId: DAEMON, code: CODE }))).toBeUndefined();
    expect(shareLinkNotice('not a link')).toBeUndefined();
    expect(shareLinkNotice(`${APP}/join#v2;share=x`)).toBeUndefined();
  });
});

describe('the member passkey name', () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;

  it('names the member, the registry and the publisher', () => {
    expect(memberPasskeyName('Alice', ["Sam's skills"], 'studio-box')).toBe("Alice · Sam's skills · studio-box");
    expect(memberPasskeyName('Alice', ['a', 'b', 'c'], 'studio-box')).toBe('Alice · 3 registries · studio-box');
  });

  it('fits 64 BYTES, cutting at a character and keeping the publisher longest', () => {
    const ascii = memberPasskeyName('A'.repeat(40), ['B'.repeat(40)], 'C'.repeat(40));
    expect(bytes(ascii)).toBeLessThanOrEqual(MEMBER_PASSKEY_NAME_MAX_BYTES);
    expect(ascii).toBe(`${'A'.repeat(11)}… · ${'B'.repeat(15)}… · ${'C'.repeat(21)}…`);
    // Three bytes a character: still within 64 bytes, and never half a character.
    const wide = memberPasskeyName('€'.repeat(30), ['€'.repeat(30)], '€'.repeat(30));
    expect(bytes(wide)).toBeLessThanOrEqual(MEMBER_PASSKEY_NAME_MAX_BYTES);
    expect(wide.split(' · ').every(part => part.endsWith('…'))).toBe(true);
    // A short member name leaves its room to the publisher.
    const short = memberPasskeyName('Al', ['x'.repeat(40)], 'p'.repeat(60));
    expect(bytes(short)).toBeLessThanOrEqual(MEMBER_PASSKEY_NAME_MAX_BYTES);
    expect(short.split(' · ')[2]?.length).toBeGreaterThan(21);
  });
});

describe('the joined response', () => {
  it('carries no key, proof or fingerprint, and defaults the carriers for an older publisher', () => {
    const response = MemberJoinedResponseSchema.parse({
      memberId: MEMBER,
      keyId: KEY,
      label: 'Alice',
      daemonId: DAEMON,
      daemonName: 'studio-box',
      registryCount: 1,
      passkeyWindowEndsAt: AT,
      memberUnlockDays: 30,
    });
    expect(response.carriers).toEqual([]);
    expect(MemberJoinedResponseSchema.safeParse({ ...response, memberUnlockDays: 91 }).success).toBe(false);
    expect(MemberJoinedResponseSchema.safeParse({ ...response, memberKey: 'x' }).success).toBe(false);
  });
});

describe('no member schema has a field for a code, a key or a proof — except the one mint answer', () => {
  /** Every property name a schema declares, at any depth (a closed enum holds no words of its own). */
  const fieldNames = (schema: z.ZodType): readonly string[] => {
    const names: string[] = [];
    const closed = (property: unknown): boolean =>
      typeof property === 'object' && property !== null && ('enum' in property || 'const' in property);
    const stack: unknown[] = [z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' })];
    while (stack.length > 0) {
      const node = stack.pop();
      if (typeof node !== 'object' || node === null) continue;
      const record = node as Record<string, unknown>;
      if (typeof record.properties === 'object' && record.properties !== null)
        names.push(
          ...Object.entries(record.properties as Record<string, unknown>)
            .filter(([, property]) => !closed(property))
            .map(([key]) => key),
        );
      stack.push(...Object.values(record));
    }
    return names;
  };

  it('holds for every exported schema', () => {
    const schemas = Object.entries(member).filter(
      ([name, value]) => name.endsWith('Schema') && value instanceof z.ZodType,
    );
    expect(schemas.length).toBeGreaterThan(15);
    // The mint answer hands the code to its owner once; a redeem spends one. Nothing else may hold one.
    // A join proof names the credential that signed it: an assertion over a fresh challenge, not a secret.
    const allowed = new Set([
      'RegistryShareMintResponseSchema.code',
      'SharedRedeemRequestSchema.code',
      'MemberJoinProofSchema.credentialId',
    ]);
    const forbidden = /code|secret|token|password|private|proof|spki|memberkey|boxkey|digest|hash|credential/iu;
    const offenders = schemas.flatMap(([name, schema]) =>
      fieldNames(schema as z.ZodType)
        .filter(field => forbidden.test(field))
        .map(field => `${name}.${field}`)
        .filter(field => !allowed.has(field)),
    );
    expect(offenders).toEqual([]);
  });
});

describe('the owner’s member management answers', () => {
  it('takes a rename of a one-line label, and nothing else', () => {
    const { RegistryMemberRenameRequestSchema } = member;
    expect(RegistryMemberRenameRequestSchema.safeParse({ label: 'Samuel' }).success).toBe(true);
    expect(RegistryMemberRenameRequestSchema.safeParse({ label: 'x'.repeat(80) }).success).toBe(true);
    for (const bad of [
      {},
      { label: '' },
      { label: ' Samuel' },
      { label: 'Samuel ' },
      { label: 'x'.repeat(81) },
      { label: 'two\nlines' },
      { label: 7 },
      { label: 'Samuel', memberId: MEMBER },
    ]) {
      expect(RegistryMemberRenameRequestSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('says what a revoke removed, within the bounds the store holds', () => {
    const { RegistryMemberRevokedSchema, REGISTRY_MAX_KEYS_PER_MEMBER, REGISTRY_SHARES_LISTED_MAX } = member;
    const revoked = { memberId: MEMBER, keysRemoved: 2, sharesEnded: 1 };
    expect(RegistryMemberRevokedSchema.parse(revoked)).toEqual(revoked);
    expect(RegistryMemberRevokedSchema.safeParse({ ...revoked, keysRemoved: 0, sharesEnded: 0 }).success).toBe(true);
    expect(
      RegistryMemberRevokedSchema.safeParse({
        ...revoked,
        keysRemoved: REGISTRY_MAX_KEYS_PER_MEMBER,
        sharesEnded: REGISTRY_SHARES_LISTED_MAX,
      }).success,
    ).toBe(true);
    for (const bad of [
      { ...revoked, keysRemoved: -1 },
      { ...revoked, keysRemoved: REGISTRY_MAX_KEYS_PER_MEMBER + 1 },
      { ...revoked, sharesEnded: -1 },
      { ...revoked, sharesEnded: REGISTRY_SHARES_LISTED_MAX + 1 },
      { ...revoked, keysRemoved: 1.5 },
      { ...revoked, memberId: KEY },
      { memberId: MEMBER, keysRemoved: 1 },
      { ...revoked, label: 'Sam' },
    ]) {
      expect(RegistryMemberRevokedSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('names the one browser a remove took away', () => {
    const { RegistryMemberKeyRemovedSchema } = member;
    const removed = { memberId: MEMBER, keyId: KEY };
    expect(RegistryMemberKeyRemovedSchema.parse(removed)).toEqual(removed);
    for (const bad of [
      {},
      { memberId: MEMBER },
      { keyId: KEY },
      { memberId: KEY, keyId: KEY },
      { memberId: MEMBER, keyId: MEMBER },
      { memberId: MEMBER, keyId: `mk_${'k'.repeat(21)}` },
      { ...removed, remaining: 0 },
    ]) {
      expect(RegistryMemberKeyRemovedSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('names the one registry a remove took away', () => {
    const { RegistryMemberRegistryRemovedSchema } = member;
    const removed = { memberId: MEMBER, registryId: REGISTRY };
    expect(RegistryMemberRegistryRemovedSchema.parse(removed)).toEqual(removed);
    for (const bad of [
      {},
      { memberId: MEMBER },
      { registryId: REGISTRY },
      { memberId: REGISTRY, registryId: REGISTRY },
      { memberId: MEMBER, registryId: MEMBER },
      { memberId: MEMBER, registryId: `cat_${'c'.repeat(21)}` },
      { ...removed, name: 'Team tools' },
    ]) {
      expect(RegistryMemberRegistryRemovedSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('a person’s user ID', () => {
  const {
    memberNameKey,
    RegistryMemberLabelSchema,
    RegistryMemberNameSchema,
    RegistryMemberListSchema,
    MEMBER_NAME_HIDDEN_MESSAGE,
    MEMBER_NAME_MIXED_SCRIPT_MESSAGE,
    MEMBER_NAME_UNDRAWABLE_MESSAGE,
  } = member;

  it('is the same ID however it is cased, spaced or composed', () => {
    const key = memberNameKey('Alice Smith');
    for (const same of [
      'alice smith',
      'ALICE SMITH',
      '  Alice   Smith ',
      'Alice\tSmith',
      'Alice Smith',
      'ＡＬＩＣＥ Ｓｍｉｔｈ',
    ]) {
      expect(memberNameKey(same)).toBe(key);
    }
    expect(memberNameKey('Alicia Smith')).not.toBe(key);
    expect(memberNameKey('Zoë')).toBe(memberNameKey('Zoë'));
    expect(memberNameKey('Straße')).toBe(memberNameKey('STRASSE'));
  });

  it('refuses hidden characters in the words a person reads', () => {
    for (const hidden of ['Al​ice', 'Al‮ice', 'Al\u0000ice']) {
      const parsed = RegistryMemberNameSchema.safeParse(hidden);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map(issue => issue.message)).toContain(MEMBER_NAME_HIDDEN_MESSAGE);
    }
    expect(MEMBER_NAME_HIDDEN_MESSAGE).toBe("A user ID can't contain hidden or invisible characters. Type it again.");
    expect(RegistryMemberNameSchema.safeParse('Alice (2)').success).toBe(true);
  });

  it('refuses private-use and unassigned code points', () => {
    for (const bad of [
      String.fromCodePoint(0xe000),
      String.fromCodePoint(0x378),
      `Al${String.fromCodePoint(0xf0000)}`,
    ]) {
      const parsed = RegistryMemberNameSchema.safeParse(bad);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map(issue => issue.message)).toContain(MEMBER_NAME_UNDRAWABLE_MESSAGE);
    }
  });

  it('refuses a name that mixes look-alike scripts, however it is spelled', () => {
    const cyrillicA = String.fromCodePoint(0x410);
    const greekOmicron = String.fromCodePoint(0x3bf);
    for (const mixed of [
      `${cyrillicA}lice`,
      `b${greekOmicron}b`,
      `Alice ${cyrillicA}lice`,
      '\u0410\u03bf',
      'Алиса Smith',
      'αβγ abc',
      'Alice שלום',
    ]) {
      const parsed = RegistryMemberNameSchema.safeParse(mixed);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map(issue => issue.message)).toContain(MEMBER_NAME_MIXED_SCRIPT_MESSAGE);
    }
  });

  it('allows one script alone, and the three East Asian sets with Latin', () => {
    for (const fine of [
      'Alice',
      'Алиса',
      'Αλέξανδρος',
      'שלום',
      'علي',
      '李雷',
      'ひらがな',
      'カタカナ',
      '한국어',
      // Japanese: Latin + Han + Hiragana + Katakana
      'Tanaka 田中 たなか タナカ',
      // Chinese: Latin + Han + Bopomofo
      'Li 李雷 ㄌㄧˇ',
      // Korean: Latin + Han + Hangul
      'Kim 金 김',
      // Digits, spaces, punctuation and combining marks are never a second script
      'Алиса 2 (бета)',
      'Zoe\u0308 – 7',
      '李雷 2.0',
    ]) {
      expect(RegistryMemberNameSchema.safeParse(fine).success).toBe(true);
    }
  });

  it('refuses every mix outside those sets, including Cyrillic with Greek and Korean with Japanese', () => {
    for (const mixed of [
      'Алиса αβγ', // Cyrillic + Greek
      '한국어 ひらがな', // Hangul + Hiragana
      'ㄌㄧˇ ひらがな', // Bopomofo + Hiragana
      '한국어 ㄌㄧˇ', // Hangul + Bopomofo
      'Alice 한국어 ひらがな', // Latin + Hangul + Hiragana
      'Алиса 李雷', // Cyrillic + Han
    ]) {
      expect(RegistryMemberNameSchema.safeParse(mixed).success).toBe(false);
    }
  });

  it('reads a letter the way it is compared, so a math or full-width look-alike cannot slip a second script in', () => {
    const mathA = String.fromCodePoint(0x1d5a0); // MATHEMATICAL SANS-SERIF CAPITAL A, plain Latin once NFKC'd
    for (const mixed of [`${mathA}лісе`, 'Ａлісе', `${mathA}lice Алиса`]) {
      const parsed = RegistryMemberNameSchema.safeParse(mixed);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map(issue => issue.message)).toContain(MEMBER_NAME_MIXED_SCRIPT_MESSAGE);
    }
    expect(RegistryMemberNameSchema.safeParse(`${mathA}lice`).success).toBe(true);
  });

  it('holds only a chosen name to those rules: a stored or shown name keeps the older ones', () => {
    for (const old of ['Team Москва', 'Ana (Анна)', 'Σigma team', `Old${String.fromCodePoint(0xe000)}name`]) {
      expect(RegistryMemberLabelSchema.safeParse(old).success).toBe(true);
      expect(RegistryMemberNameSchema.safeParse(old).success).toBe(false);
    }
    for (const hidden of ['Al\u200Bice', 'Al\u0000ice', ' Alice', 'x'.repeat(81)]) {
      expect(RegistryMemberLabelSchema.safeParse(hidden).success).toBe(false);
    }
  });

  it('counts a letter of a script newer than the table as a script of its own', () => {
    const vithkuqi = String.fromCodePoint(0x10570);
    expect(RegistryMemberNameSchema.safeParse(`Alice${vithkuqi}`).success).toBe(false);
    expect(RegistryMemberNameSchema.safeParse(vithkuqi).success).toBe(true);
  });

  it('can be looked up, and the list answers who holds it by ID alone', () => {
    expect(RegistryMemberListSchema.parse({ members: [] })).toEqual({ members: [] });
    expect(RegistryMemberListSchema.parse({ members: [], match: MEMBER })).toEqual({ members: [], match: MEMBER });
    expect(RegistryMemberListSchema.safeParse({ members: [], match: 'Alice' }).success).toBe(false);
  });

  it('names the refusal for a taken ID', () => {
    expect(member.REGISTRY_SHARE_REFUSALS).toContain('member_exists');
  });
});

describe('a busy sharing code, as the owner’s list shows it', () => {
  const entry = (n: number) => ({ clientName: 'Chrome', keyId: `mk_${String(n).padStart(22, 'A')}`, at: AT });

  it('counts exchanges up to the number the share file holds, and lists only the latest few', () => {
    expect(RegistryShareViewSchema.safeParse({ ...view, used: REGISTRY_SHARE_USED_MAX }).success).toBe(true);
    expect(RegistryShareViewSchema.safeParse({ ...view, used: REGISTRY_SHARE_USED_MAX + 1 }).success).toBe(false);
    const latest = Array.from({ length: REGISTRY_SHARE_HISTORY_MAX }, (_, n) => entry(n));
    expect(RegistryShareViewSchema.safeParse({ ...view, used: 900, usedBy: latest }).success).toBe(true);
    expect(RegistryShareViewSchema.safeParse({ ...view, used: 900, usedBy: [...latest, entry(99)] }).success).toBe(
      false,
    );
  });

  it('answers “remove all of a code” with how many went and who could not', () => {
    const failed = { memberId: MEMBER, message: 'The machine could not save that removal. Try again.' };
    expect(RegistryShareIdentitiesRemovedSchema.safeParse({ shareId: SHARE, removed: 3, failed: [] }).success).toBe(
      true,
    );
    expect(
      RegistryShareIdentitiesRemovedSchema.safeParse({ shareId: SHARE, removed: 0, failed: [failed] }).success,
    ).toBe(true);
    expect(RegistryShareIdentitiesRemovedSchema.safeParse({ shareId: SHARE, removed: 129, failed: [] }).success).toBe(
      false,
    );
    expect(
      RegistryShareIdentitiesRemovedSchema.safeParse({
        shareId: SHARE,
        removed: 1,
        failed: [{ ...failed, message: '' }],
      }).success,
    ).toBe(false);
  });
});
