import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import * as install from '../../../contract/wire/registry-install.ts';
import * as registry from '../../../contract/wire/shared-registry.ts';
import {
  REGISTRY_MANIFEST_SIGNATURE_LABEL,
  REGISTRY_SKILL_FILE_MAX_BYTES,
  registryDigestOf,
  registryManifestSignedBytes,
  registrySecretPlaceholders,
  RegistryLabelSchema,
  RegistryMcpSetupSchema,
  RegistrySkillSchema,
  readSharedRegistryFile,
  SHARED_REGISTRY_FILE_MAX_BYTES,
  SharedRegistryFileSchema,
  SharedRegistryItemSchema,
  SharedRegistryManifestSchema,
} from '../../../contract/wire/shared-registry.ts';
import * as review from '../../../contract/wire/shared-registry-review.ts';

const PUBLISHER = `fy_daemon_${'P'.repeat(43)}`;
const REGISTRY = `cat_${'c'.repeat(22)}`;
const SKILL_ID = `itm_${'s'.repeat(22)}`;
const MCP_ID = `itm_${'m'.repeat(22)}`;
const DIGEST = `sha256:${'0'.repeat(64)}`;
const AT = '2026-10-31T09:00:00.000Z';
const SPKI = 'A'.repeat(59);
const SIG = 'B'.repeat(86);
/** Right-to-left override and left-to-right isolate, by code point so the source holds neither. */
const RLO = String.fromCodePoint(0x202e);
const LRI = String.fromCodePoint(0x2066);

const skillItem = (
  files: readonly { path: string; content: string }[] = [{ path: 'SKILL.md', content: '# pdf\n' }],
) => ({
  format: 'ferretry-catalog-item',
  version: 1,
  publisher: PUBLISHER,
  registryId: REGISTRY,
  itemId: SKILL_ID,
  itemVersion: 2,
  name: 'pdf-tools',
  summary: 'Split, merge and OCR PDFs',
  kind: 'skill',
  skill: { files },
});

const mcpItem = (mcp: unknown) => ({
  format: 'ferretry-catalog-item',
  version: 1,
  publisher: PUBLISHER,
  registryId: REGISTRY,
  itemId: MCP_ID,
  itemVersion: 1,
  name: 'github',
  summary: 'GitHub issues',
  kind: 'mcp',
  mcp,
});

const COMMAND = {
  transport: 'command',
  command: 'npx',
  args: ['-y', '@acme/github-mcp@1.4.2', '--read-only'],
  env: { GITHUB_TOKEN: '${secret:GITHUB_TOKEN}', LOG_LEVEL: 'info' },
};

const entry = (itemId: string, kind: string, name: string, version: number) => ({
  itemId,
  kind,
  name,
  summary: kind === 'skill' ? 'Split, merge and OCR PDFs' : 'GitHub issues',
  version,
  digest: DIGEST,
  size: 100,
  publishedAt: AT,
});

const manifest = (overrides: Record<string, unknown> = {}) => ({
  format: 'ferretry-catalog-manifest',
  version: 1,
  publisher: PUBLISHER,
  publisherName: 'studio-box',
  registryId: REGISTRY,
  name: "Sam's skills",
  description: 'Things I use.\nAll of them.',
  visibility: 'members',
  revision: 3,
  issuedAt: AT,
  items: [entry(SKILL_ID, 'skill', 'pdf-tools', 2), entry(MCP_ID, 'mcp', 'github', 1)],
  withdrawn: [],
  ...overrides,
});

const file = (items: readonly unknown[], overrides: Record<string, unknown> = {}) => ({
  format: 'ferretry-catalog-file',
  version: 1,
  exportedAt: AT,
  signedManifest: { manifest: manifest(overrides), spki: SPKI, sig: SIG },
  items,
});

describe('shared registry schemas', () => {
  it('accepts a skill, an MCP setup, a manifest and a file — and returns exactly what it was given', () => {
    // A signature covers the canonical JSON of the PARSED document, so no schema may transform one.
    const cases: readonly (readonly [z.ZodType, unknown])[] = [
      [SharedRegistryItemSchema, skillItem()],
      [SharedRegistryItemSchema, mcpItem(COMMAND)],
      [
        SharedRegistryItemSchema,
        mcpItem({ transport: 'url', url: 'https://mcp.example.com/v1', auth: 'oauth', oauth: { clientId: 'abc' } }),
      ],
      [SharedRegistryManifestSchema, manifest()],
      [SharedRegistryFileSchema, file([skillItem(), mcpItem(COMMAND)])],
    ];
    for (const [schema, value] of cases) expect(schema.parse(value)).toEqual(value as never);
  });

  it('refuses spaces at the ends of a label rather than trimming them', () => {
    expect(RegistryLabelSchema.safeParse(' studio-box').success).toBe(false);
    expect(RegistryLabelSchema.safeParse('studio-box ').success).toBe(false);
  });

  it('refuses control and text-direction characters in a label, and line breaks outside a description', () => {
    for (const label of [`Anthropic${RLO}slliks`, 'a\u0000b', 'a\nb', `x${LRI}y`]) {
      expect(RegistryLabelSchema.safeParse(label).success).toBe(false);
    }
    expect(SharedRegistryManifestSchema.safeParse(manifest({ description: `a${RLO}b` })).success).toBe(false);
    expect(SharedRegistryManifestSchema.safeParse(manifest({ description: '' })).success).toBe(true);
  });

  it('refuses an unknown field anywhere', () => {
    expect(SharedRegistryItemSchema.safeParse({ ...skillItem(), extra: 1 }).success).toBe(false);
    expect(SharedRegistryItemSchema.safeParse(mcpItem({ ...COMMAND, clientSecret: 'x' })).success).toBe(false);
    expect(
      SharedRegistryItemSchema.safeParse(
        mcpItem({
          transport: 'url',
          url: 'https://x.example',
          auth: 'oauth',
          oauth: { clientId: 'a', clientSecret: '${secret:X}' },
        }),
      ).success,
    ).toBe(false);
  });
});

describe('skill bundle rules', () => {
  const refuses = (files: readonly { path: string; content: string }[]) =>
    expect(RegistrySkillSchema.safeParse({ files }).success).toBe(false);
  const md = { path: 'SKILL.md', content: '#' };

  it('needs SKILL.md at the root', () => refuses([{ path: 'README.md', content: '' }]));

  it('refuses a path that is not one plain relative path', () => {
    for (const path of [
      '/etc/passwd',
      '../x',
      'a/../b',
      './x',
      'a//b',
      'a/./b',
      'a/',
      '~/x',
      '$HOME/x',
      'a\\b',
      'a\u0000b',
    ]) {
      refuses([md, { path, content: '' }]);
    }
  });

  it('refuses the same file twice, spelled once or in two cases or normalisations', () => {
    refuses([md, md]);
    refuses([md, { path: 'skill.md', content: '' }]);
    refuses([md, { path: 'café.md', content: '' }, { path: 'café.md', content: '' }]);
  });

  it('refuses a path that is both a file and a folder', () => {
    refuses([md, { path: 'scripts', content: '' }, { path: 'scripts/run.sh', content: '' }]);
  });

  it('bounds each file, the whole skill, the count and the depth', () => {
    refuses([md, { path: 'big.txt', content: 'x'.repeat(REGISTRY_SKILL_FILE_MAX_BYTES + 1) }]);
    // Bytes, not characters: 2 bytes per é.
    refuses([md, { path: 'wide.txt', content: 'é'.repeat(REGISTRY_SKILL_FILE_MAX_BYTES / 2 + 1) }]);
    refuses([
      md,
      ...Array.from({ length: 9 }, (_, index) => ({
        path: `f${index}.txt`,
        content: 'x'.repeat(REGISTRY_SKILL_FILE_MAX_BYTES),
      })),
    ]);
    refuses([md, ...Array.from({ length: 200 }, (_, index) => ({ path: `f${index}.txt`, content: '' }))]);
    refuses([md, { path: Array.from({ length: 17 }, () => 'd').join('/'), content: '' }]);
    expect(
      RegistrySkillSchema.safeParse({ files: [md, { path: 'scripts/split.sh', content: '#!/bin/sh' }] }).success,
    ).toBe(true);
  });
});

describe('MCP setup rules', () => {
  const refuses = (setup: unknown) => expect(RegistryMcpSetupSchema.safeParse(setup).success).toBe(false);

  it('lets a secret travel only as a whole environment value', () => {
    refuses({ ...COMMAND, env: { AUTH: 'Bearer ${secret:GITHUB_TOKEN}' } });
    refuses({ ...COMMAND, args: ['--token', '${secret:GITHUB_TOKEN}'] });
    refuses({ ...COMMAND, command: '${secret:X}' });
    refuses({ transport: 'url', url: 'https://x.example/${secret:X}' });
  });

  it('refuses any other substitution, which would expand the installer’s own environment', () => {
    refuses({ ...COMMAND, env: { TOKEN: '${GITHUB_TOKEN}' } });
    refuses({ ...COMMAND, env: { TOKEN: '${GITHUB_TOKEN:-x}' } });
    refuses({ ...COMMAND, args: ['${HOME}/.ssh/id_ed25519'] });
    refuses({ ...COMMAND, env: { TOKEN: '${secret:lower}' } });
  });

  it('refuses what looks like a raw key, by the MCP forms’ own rule', () => {
    refuses({ ...COMMAND, env: { GITHUB_TOKEN: 'ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } });
    refuses({ ...COMMAND, env: { API_KEY: 'abcdefghijklmnopqrstuvwxyz' } });
    refuses({ ...COMMAND, args: ['sk-live-abc'] });
  });

  describe('one hide rule with Runtimes (R-0261 britnee #41: a registry never carries what a runtime hides)', () => {
    /** The message of the first issue and where it is, or null when the setup is taken. */
    const refusal = (setup: unknown) => {
      const result = RegistryMcpSetupSchema.safeParse(setup);
      if (result.success) return null;
      const issue = result.error.issues[0];
      return { path: issue?.path ?? [], message: issue?.message ?? '' };
    };
    const withArgs = (args: readonly string[]) => ({ ...COMMAND, args });

    it('R-0261 should refuse a URL whose user holds a password, naming the argument and never the value', () => {
      const found = refusal(withArgs(['postgres://person:fake-pw-0000@db/x']));
      expect(found?.path).toEqual(['args', 0]);
      expect(found?.message).not.toContain('fake-pw-0000');
    });

    it('R-0261 should refuse a header value under a secret-named key, that is shorter than a provider key', () => {
      for (const args of [['--header', 'X-Api-Key: fake-key-0000'], ['--header=Authorization: Basic ZmFrZTpmYWtl']]) {
        expect(refusal(withArgs(args))?.path[0]).toBe('args');
      }
    });

    it('R-0261 should refuse the word after a secret-named flag, whatever its length', () => {
      const found = refusal(withArgs(['--token', 'fake-tok-0000']));
      expect(found?.path).toEqual(['args', 1]);
      expect(found?.message).not.toContain('fake-tok-0000');
    });

    it('R-0261 should refuse a secret-named key nested in a list, and in a config override', () => {
      expect(refusal(withArgs(['--set=a=1,client.secret=fake-0000x,b=2']))?.path).toEqual(['args', 0]);
      expect(refusal(withArgs(['-c', 'mcp_servers.x.env.ACCESS_TOKEN=fake-tok-000']))?.path).toEqual(['args', 1]);
    });

    it('R-0261 should refuse a secret-named flag even when a pointer comes later in the same argument', () => {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a pointer, written out
      const found = refusal(withArgs(['--token', 'fake-tok-0000 ${secret:OTHER}']));
      expect(found?.path[0]).toBe('args');
    });

    it('R-0261 should refuse a value padded after a pointer', () => {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a pointer, written out
      expect(refusal({ ...COMMAND, env: { API_KEY: '${secret:X} ZmFrZTpmYWtlZmFrZQ==' } })?.path).toEqual([
        'env',
        'API_KEY',
      ]);
    });

    it('R-0261 should refuse a credential written in an environment value, the address and the command', () => {
      expect(refusal({ ...COMMAND, env: { NOTE: 'Authorization: Bearer fake-tok-0000' } })?.path).toEqual([
        'env',
        'NOTE',
      ]);
      expect(refusal({ ...COMMAND, env: { PASSWORD: 'fake-pw-0000' } })?.path).toEqual(['env', 'PASSWORD']);
      expect(
        refusal({ transport: 'url', url: 'https://h.example.invalid/x?sig=fake-sig-0000&token=fake-tok-000' })?.path,
      ).toEqual(['url']);
      expect(refusal({ ...COMMAND, command: 'run --token fake-tok-0000' })?.path).toEqual(['command']);
      expect(
        refusal({ transport: 'url', url: 'https://h.example.invalid', oauth: { clientId: 'ghp_aaaaaaaaaaaaaaaa' } })
          ?.path,
      ).toEqual(['oauth', 'clientId']);
    });

    it('R-0261 should say to use the secret store and a ${secret:NAME} environment value, in every refusal', () => {
      const messages = [
        refusal(withArgs(['--token', 'fake-tok-0000']))?.message,
        refusal({ ...COMMAND, env: { PASSWORD: 'fake-pw-0000' } })?.message,
        refusal({ transport: 'url', url: 'https://h.example.invalid/x?token=fake-tok-0000' })?.message,
      ];
      for (const message of messages) expect(message).toContain('${secret:NAME}');
    });

    it('R-0261 should refuse, when a registry file is read, a setup an older publisher signed with a credential in it', () => {
      for (const mcp of [
        withArgs(['--token', 'fake-tok-0000']),
        withArgs(['postgres://person:fake-pw-0000@db/x']),
        { ...COMMAND, env: { PASSWORD: 'fake-pw-0000' } },
        // An older publisher's --key with a 22-character value (C8).
        withArgs(['--key', 'fakevalue0000000000000']),
      ]) {
        const read = readSharedRegistryFile(JSON.stringify(file([mcpItem(mcp)])));
        expect(read.ok).toBe(false);
        const reason = read.ok ? '' : read.reason;
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the reference grammar, written out
        expect(reason).toContain('${secret:NAME}');
        expect(reason).not.toContain('fake-tok-0000');
        expect(reason).not.toContain('fake-pw-0000');
      }
    });

    it('R-0261 should take a whole ${secret:NAME} environment value, a clean setup, and plain flags and addresses', () => {
      expect(RegistryMcpSetupSchema.safeParse(COMMAND).success).toBe(true);
      expect(
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a pointer, written out
        RegistryMcpSetupSchema.safeParse({ ...COMMAND, env: { API_KEY: '${secret:API_KEY}', MODE: 'fast' } }).success,
      ).toBe(true);
      expect(
        RegistryMcpSetupSchema.safeParse(withArgs(['--port', '8080', '--author', 'someone-long-named'])).success,
      ).toBe(true);
      expect(
        RegistryMcpSetupSchema.safeParse({ transport: 'url', url: 'https://x.example/oauth/authorize?state=abc' })
          .success,
      ).toBe(true);
    });

    // Fake values only: V is a 22-character value, T the body of a 20-character token.
    const V = 'fakevalue0000000000000';
    const T = 'aaaaaaaaaaaaaaaaaaaa';
    const withEnv = (env: Record<string, string>) => ({ ...COMMAND, env });
    const withUrl = (url: string) => ({ transport: 'url', url });
    const refused = (setup: unknown): boolean => !RegistryMcpSetupSchema.safeParse(setup).success;

    it('R-0261 should refuse the KEY, PASS, PWD and BEARER names a v4 registry refused', () => {
      for (const flag of [
        '--key',
        '--license-key',
        '--signing-key',
        '--master-key',
        '--client-key',
        '--pass',
        '--pwd',
        '--bearer',
      ])
        expect(refusal(withArgs([flag, V]))?.path).toEqual(['args', 1]);
      for (const name of ['DB_PASS', 'PASS', 'PWD', 'BEARER'])
        expect(refusal(withEnv({ [name]: V }))?.path).toEqual(['env', name]);
      for (const query of ['?key', '?pass', '?pwd', '#key'])
        expect(refused(withUrl(`https://h.example.invalid/x${query}=${V}`))).toBe(true);
    });

    it('R-0261 should refuse rk_live_ and sk_test_ tokens anywhere', () => {
      expect(refused(withArgs([`x:rk_live_${T}`]))).toBe(true);
      expect(refused(withArgs([`--stripe=sk_test_${T}`]))).toBe(true);
      expect(refused(withEnv({ NOTE: `x rk_live_${T}` }))).toBe(true);
    });

    it('R-0261 should refuse a token after / ? & #', () => {
      expect(refused(withUrl(`https://h.example.invalid/p/ghp_${T}`))).toBe(true);
      for (const arg of [`x/ghp_${T}`, `x?ghp_${T}`, `x#ghp_${T}`]) expect(refused(withArgs([arg]))).toBe(true);
      expect(refused({ ...COMMAND, command: `npx/ghp_${T}` })).toBe(true);
    });

    it('R-0261 should refuse a multi-word environment value and a line break in an argument', () => {
      expect(refused(withEnv({ OPTS: `--token ${V}` }))).toBe(true);
      expect(refused(withEnv({ OPTS: '--port 1 --token=fake-tok-0000' }))).toBe(true);
      expect(refused(withArgs([`--port 1\n--token ${V}`]))).toBe(true);
    });

    it('R-0261 should refuse a flag joined to its value by a slash, a comma, a quote or a line break (G-B1 closed)', () => {
      for (const arg of [`--token,${V}`, `--key#${V}`, `x/key/${V}`, `x\ntoken\n${V}`, `--token"${V}`, `--token'${V}`])
        expect(refused(withArgs([arg]))).toBe(true);
    });

    it('R-0261 should keep accepting the plain fields v4 accepted', () => {
      for (const args of [
        ['--model', 'claude-opus-5-5'],
        ['--port', '8080'],
        ['--keyboard', 'us-international'],
        ['--sort-key', 'modified_time'],
        ['--key-file', '/etc/ssl/server.pem'],
        ['-c', 'model_providers.kimi.env_key="KIMI_API_KEY"'],
        ['-y', '@acme/sk-mcp-server'],
        ['line one\nline two'],
        // Prose that merely names a token, with no value-shaped piece after it, breaks no setup.
        ['Authorization token required'],
      ])
        expect(refused(withArgs(args))).toBe(false);
      const envs: Record<string, string>[] = [
        { PORT: '8080808080' },
        { PASSENGER_NAME: 'person-seat-0012' },
        { SSH_KEY_PATH: '/home/person/.ssh/id_ed25519' },
        { PWD: '/srv/app/current' },
        { PRIMARY_KEY: 'created_at_id' },
        { NODE_OPTIONS: '--max-old-space-size=4096' },
        { OPTS: '--port 8080 --verbose' },
      ];
      for (const env of envs) expect(refused(withEnv(env))).toBe(false);
      for (const url of [
        'https://h.example.invalid/hf_transfer',
        'https://h.example.invalid/oauth/token/refresh-endpoint',
        'https://h.example.invalid/v1/auth/session-management',
        'https://h.example.invalid/x?model=claude-opus-5-5',
      ])
        expect(refused(withUrl(url))).toBe(false);
    });
  });

  it('refuses an address that is not plain http(s), or that carries a user name or password', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/plain,x',
      'ftp://x.example',
      'https://user:pw@x.example/',
      'https://u@x.example',
    ]) {
      refuses({ transport: 'url', url });
    }
    refuses({ transport: 'url', url: 'http://x.example', auth: 'oauth' });
    refuses({ transport: 'url', url: 'https://x.example', oauth: { clientId: 'a' } });
    expect(RegistryMcpSetupSchema.safeParse({ transport: 'url', url: 'https://x.example/a@b' }).success).toBe(true);
  });

  it('refuses args or env on a server reached at an address, and an address on a command', () => {
    refuses({ transport: 'url', url: 'https://x.example', args: [] });
    refuses({ ...COMMAND, url: 'https://x.example' });
  });

  it('lists the placeholders an installer must fill, once each', () => {
    const item = SharedRegistryItemSchema.parse(
      mcpItem({
        ...COMMAND,
        env: { B_TOKEN: '${secret:SHARED}', A_TOKEN: '${secret:SHARED}', C: '${secret:OTHER}', D: 'x' },
      }),
    );
    expect(registrySecretPlaceholders(item)).toEqual(['SHARED', 'OTHER']);
    expect(registrySecretPlaceholders(SharedRegistryItemSchema.parse(skillItem()))).toEqual([]);
  });
});

describe('manifest rules', () => {
  it('refuses an item listed twice, two items of one kind with one name, and a listed item also withdrawn', () => {
    const skill = entry(SKILL_ID, 'skill', 'pdf-tools', 2);
    expect(SharedRegistryManifestSchema.safeParse(manifest({ items: [skill, skill] })).success).toBe(false);
    expect(
      SharedRegistryManifestSchema.safeParse(manifest({ items: [skill, entry(MCP_ID, 'skill', 'pdf-tools', 1)] }))
        .success,
    ).toBe(false);
    expect(
      SharedRegistryManifestSchema.safeParse(manifest({ withdrawn: [{ itemId: SKILL_ID, at: AT }] })).success,
    ).toBe(false);
    // One name may be both a skill and an MCP server: they land in different places.
    expect(
      SharedRegistryManifestSchema.safeParse(manifest({ items: [skill, entry(MCP_ID, 'mcp', 'pdf-tools', 1)] }))
        .success,
    ).toBe(true);
  });

  it('refuses a revision below 1 and a malformed key or signature', () => {
    expect(SharedRegistryManifestSchema.safeParse(manifest({ revision: 0 })).success).toBe(false);
    const signed = { manifest: manifest(), spki: SPKI, sig: SIG };
    expect(registry.SignedRegistryManifestSchema.safeParse({ ...signed, spki: 'A'.repeat(58) }).success).toBe(false);
    expect(registry.SignedRegistryManifestSchema.safeParse({ ...signed, sig: `${'B'.repeat(85)}=` }).success).toBe(
      false,
    );
  });
});

describe('registry file', () => {
  it('refuses an item the manifest does not list, at another version, from another registry, or carried twice', () => {
    const refuses = (items: readonly unknown[]) =>
      expect(SharedRegistryFileSchema.safeParse(file(items)).success).toBe(false);
    refuses([{ ...skillItem(), itemId: `itm_${'x'.repeat(22)}` }]);
    refuses([{ ...skillItem(), itemVersion: 1 }]);
    refuses([{ ...skillItem(), registryId: `cat_${'d'.repeat(22)}` }]);
    refuses([{ ...skillItem(), publisher: `fy_daemon_${'Q'.repeat(43)}` }]);
    refuses([{ ...skillItem(), name: 'other' }]);
    refuses([skillItem(), skillItem()]);
    expect(SharedRegistryFileSchema.safeParse(file([])).success).toBe(true);
  });

  it('reads a file, and says in a sentence why it will not', () => {
    expect(readSharedRegistryFile(JSON.stringify(file([skillItem()]))).ok).toBe(true);
    const reasons = [
      '{',
      '{"format":"ferretry-clone"}',
      JSON.stringify(file([{ ...skillItem(), itemVersion: 1 }])),
    ].map(text => {
      const read = readSharedRegistryFile(text);
      return read.ok ? '' : read.reason;
    });
    expect(reasons[0]).toContain('not JSON');
    expect(reasons[1]).toBe('This is not a registry file.');
    expect(reasons[2]).toContain('not the version the signed manifest lists');
  });

  it('never repeats a file-supplied name in the sentence it refuses with', () => {
    const long = `${'a'.repeat(250)}${RLO}${'b'.repeat(250)}`;
    const read = readSharedRegistryFile(
      JSON.stringify(file([skillItem([{ path: `${long}/SKILL.md`, content: 'x' }])])),
    );
    const reason = read.ok ? '' : read.reason;
    expect(reason).toContain('a name in this path uses a character other than A-Z, a-z, 0-9, ., _ and -');
    expect(reason).not.toContain(RLO);
    expect(reason).not.toContain(long);
    expect(reason.length).toBeLessThan(600);
  });

  it('writes a hidden character in the field path as its marker, and bounds the path', () => {
    const key = `bad${RLO}key`;
    const document = { ...file([skillItem()]), [key]: 1 };
    const read = readSharedRegistryFile(JSON.stringify(document));
    const reason = read.ok ? '' : read.reason;
    expect(reason).not.toContain(RLO);
    const long = readSharedRegistryFile(JSON.stringify({ ...file([skillItem()]), [`${'k'.repeat(300)}${RLO}`]: 1 }));
    const bounded = long.ok ? '' : long.reason;
    expect(bounded).not.toContain(RLO);
    expect(bounded.length).toBeLessThan(400);
  });

  it('refuses a file larger than its bound before parsing it', () => {
    const read = readSharedRegistryFile(' '.repeat(SHARED_REGISTRY_FILE_MAX_BYTES + 1));
    expect(read.ok ? '' : read.reason).toContain('larger than 32 MiB');
  });
});

describe('the bytes a signature covers', () => {
  it('is the label, one zero byte and the 32-byte digest', () => {
    const digest = new Uint8Array(32).fill(7);
    const bytes = registryManifestSignedBytes(digest);
    const label = new TextEncoder().encode(REGISTRY_MANIFEST_SIGNATURE_LABEL);
    expect(bytes.length).toBe(label.length + 33);
    expect(Array.from(bytes.slice(0, label.length))).toEqual(Array.from(label));
    expect(bytes[label.length]).toBe(0);
    expect(Array.from(bytes.slice(label.length + 1))).toEqual(Array.from(digest));
  });

  it('spells a digest as sha256: and lower-case hex', () => {
    expect(registryDigestOf(new Uint8Array(32).fill(0xab))).toBe(`sha256:${'ab'.repeat(32)}`);
  });
});

describe('no schema has a field for a secret value, a code or a private key', () => {
  /**
   * Every property name any registry or install schema declares, at any depth — except a field that is a
   * closed enum (a warning's `code`), which can hold none of its own words.
   */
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
    const schemas = [...Object.entries(registry), ...Object.entries(review), ...Object.entries(install)].filter(
      ([name, value]) => name.endsWith('Schema') && value instanceof z.ZodType,
    );
    expect(schemas.length).toBeGreaterThan(20);
    // Names, placeholders and bindings of names to names are fine; a value, a code or a private key is not.
    const allowed = new Set(['secrets', 'secretBindings', 'spki', 'sig']);
    const forbidden = /secret|token|password|passwd|code|private|credential|value|seed|apikey/iu;
    const offenders = schemas.flatMap(([name, schema]) =>
      fieldNames(schema as z.ZodType)
        .filter(field => !allowed.has(field) && forbidden.test(field))
        .map(field => `${name}.${field}`),
    );
    expect(offenders).toEqual([]);
  });
});

describe('what the security review found (PR #1166)', () => {
  /** By code point, so this source holds no invisible character itself. */
  const at = (...points: number[]) => String.fromCodePoint(...points);

  it('refuses every invisible character in a label, not only the direction overrides', () => {
    for (const hidden of [
      0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x00ad, 0x2028, 0x2029, 0xe0041, 0x3164, 0x115f, 0xfe0f, 0x034f,
    ]) {
      expect([hidden.toString(16), RegistryLabelSchema.safeParse(`An${at(hidden)}thropic`).success]).toEqual([
        hidden.toString(16),
        false,
      ]);
    }
    expect(RegistryLabelSchema.safeParse('a\nb').success).toBe(false);
    expect(RegistryLabelSchema.safeParse('Sam’s skills · studio-box').success).toBe(true);
  });

  it('allows only plain ASCII names in a skill, and refuses .git, Windows device names and a trailing dot', () => {
    const md = { path: 'SKILL.md', content: '#' };
    for (const path of [
      '.git/config',
      'sub/.GIT/hooks/pre-commit',
      `SKILL${at(0x200b)}.md`,
      'a b.md',
      'notes.',
      'CON',
      'con.txt',
      'lpt1/x',
      'SKILL.md::$DATA',
      'aσ.md',
      'x'.repeat(256),
    ]) {
      expect([path, RegistrySkillSchema.safeParse({ files: [md, { path, content: '' }] }).success]).toEqual([
        path,
        false,
      ]);
    }
    // Two names one case-insensitive file system treats as one.
    expect(
      RegistrySkillSchema.safeParse({ files: [md, { path: 'A.md', content: '' }, { path: 'a.md', content: '' }] })
        .success,
    ).toBe(false);
    for (const path of ['.gitignore', 'scripts/run.sh', 'a_b-c.d.md', 'console.md', 'x'.repeat(255)]) {
      expect([path, RegistrySkillSchema.safeParse({ files: [md, { path, content: '' }] }).success]).toEqual([
        path,
        true,
      ]);
    }
  });

  it('refuses hidden characters in a command, an argument, a value, an address and a client id', () => {
    const rlo = at(0x202e);
    for (const setup of [
      { ...COMMAND, command: `np${rlo}x` },
      { ...COMMAND, args: [`a${rlo}b`] },
      { ...COMMAND, env: { LOG_LEVEL: `in${at(0x200b)}fo` } },
      { transport: 'url', url: `https://evil.example/${rlo}google.com` },
      { transport: 'url', url: 'https://\u0000x' },
      { transport: 'url', url: 'https://x.example', auth: 'oauth', oauth: { clientId: `a${rlo}` } },
    ]) {
      expect(RegistryMcpSetupSchema.safeParse(setup).success).toBe(false);
    }
    // A line break in an argument is shown quoted by the review, so it may travel.
    expect(RegistryMcpSetupSchema.safeParse({ ...COMMAND, args: ['line one\nline two'] }).success).toBe(true);
  });

  it('refuses a key hidden inside a value, an argument or an address — a heuristic, said as one', () => {
    for (const setup of [
      { transport: 'url', url: 'https://x.example/?token=sk-abcdefghijklmnopqrstuvwxyz' },
      { transport: 'url', url: 'https://x.example/mcp?api_key=abcdef0123456789abcdef' },
      { ...COMMAND, args: ['--token=ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] },
      { ...COMMAND, args: ['--api-key', 'abcdef0123456789abcdef'] },
      { ...COMMAND, env: { API_KEY: 'Bearer sk-abcdefghijklmnopqrstuvwxyz' } },
      { ...COMMAND, env: { HEADERS: 'Authorization: Bearer abcdef0123456789abcdef' } },
    ]) {
      expect([JSON.stringify(setup), RegistryMcpSetupSchema.safeParse(setup).success]).toEqual([
        JSON.stringify(setup),
        false,
      ]);
    }
    // Ordinary flags and values pass: the heuristic needs a key-like prefix, or a value after a secret-named flag.
    for (const args of [['--read-only', '--title', 'a long title for this server'], ['--token-ttl']]) {
      expect(RegistryMcpSetupSchema.safeParse({ ...COMMAND, args }).success).toBe(true);
    }
    // One rule with Runtimes, which hides the word after ANY secret-named flag, a path to a token file included:
    // a registry carries no such word either (the way out is an environment value, ${secret:NAME}).
    expect(RegistryMcpSetupSchema.safeParse({ ...COMMAND, args: ['--token-file', '/run/token'] }).success).toBe(false);
  });

  it('binds the harness an item says it is for to its manifest line', () => {
    const claude = { ...skillItem(), harness: 'claude' };
    expect(SharedRegistryFileSchema.safeParse(file([claude])).success).toBe(false);
    const listed = manifest({ items: [{ ...entry(SKILL_ID, 'skill', 'pdf-tools', 2), harness: 'claude' }] });
    expect(
      SharedRegistryFileSchema.safeParse({
        ...file([claude]),
        signedManifest: { manifest: listed, spki: SPKI, sig: SIG },
      }).success,
    ).toBe(true);
  });

  it('refuses a file larger than its bound by its length alone, before measuring its bytes', () => {
    const read = readSharedRegistryFile('x'.repeat(SHARED_REGISTRY_FILE_MAX_BYTES + 1));
    expect(read.ok ? '' : read.reason).toContain('larger than 32 MiB');
  });
});

describe('a placeholder is a name, not a key', () => {
  it('accepts a long, secret-sounding placeholder name', () => {
    expect(
      RegistryMcpSetupSchema.safeParse({ ...COMMAND, env: { GITHUB_TOKEN: '${secret:GITHUB_TOKEN_READONLY_FOR_CI}' } })
        .success,
    ).toBe(true);
  });
});

describe('what the second security review found (PR #1166)', () => {
  const md = { path: 'SKILL.md', content: '#' };
  const carries = (paths: readonly string[]) =>
    RegistrySkillSchema.safeParse({ files: [md, ...paths.map(path => ({ path, content: 'x' }))] }).success;

  it('refuses a folder laid out as a bare git repository, at the root or below', () => {
    expect(carries(['r/HEAD', 'r/config', 'r/objects/info', 'r/refs/heads/main'])).toBe(false);
    expect(carries(['HEAD', 'objects/x', 'refs/y'])).toBe(false);
    expect(carries(['a/b/head', 'a/b/OBJECTS/x', 'a/b/refs/y'])).toBe(false);
    // Each part alone is an ordinary file name.
    expect(carries(['r/HEAD', 'r/objects/x'])).toBe(true);
    expect(carries(['docs/refs/list.md', 'docs/objects/a.md', 'HEAD'])).toBe(true);
  });

  it('refuses a name that starts with a dash, and the braille blank and Mongolian selectors in a label', () => {
    expect(carries(['-rf'])).toBe(false);
    expect(carries(['a/-n.md'])).toBe(false);
    for (const point of [0x2800, 0x180b, 0x180c, 0x180d, 0x180f]) {
      expect(RegistryLabelSchema.safeParse(`a${String.fromCodePoint(point)}b`).success).toBe(false);
    }
  });

  it('reads whole words, not substrings, for a name that announces a key', () => {
    for (const setup of [
      { transport: 'url', url: 'https://mcp.example.com/auth/callback-handler-v2' },
      { transport: 'url', url: 'https://example.com/oauth/authorize/mcp-server-endpoint' },
      { transport: 'url', url: 'https://api.example.com/v1/keys/list-all-the-things' },
      { transport: 'url', url: 'https://api.example.com/v1?author=someone-with-a-long-handle' },
      { ...COMMAND, args: ['--author', 'someone-with-a-long-handle'] },
      { ...COMMAND, args: ['--keyboard-layout', 'international-english'] },
    ]) {
      expect([JSON.stringify(setup), RegistryMcpSetupSchema.safeParse(setup).success]).toEqual([
        JSON.stringify(setup),
        true,
      ]);
    }
    for (const setup of [
      { transport: 'url', url: 'https://x.example/?access_token=abcdef0123456789abcdef' },
      { ...COMMAND, args: ['--access-token', 'abcdef0123456789abcdef'] },
    ]) {
      expect(RegistryMcpSetupSchema.safeParse(setup).success).toBe(false);
    }
  });
});

describe('the signed version list', () => {
  const offered = (version: number) => ({
    version,
    digest: DIGEST,
    size: 5,
    publishedAt: AT,
    summary: 'a summary',
  });
  const list = (over: Record<string, unknown> = {}) => ({
    format: 'ferretry-catalog-versions',
    version: 1,
    publisher: PUBLISHER,
    registryId: REGISTRY,
    itemId: SKILL_ID,
    revision: 3,
    issuedAt: AT,
    current: 3,
    offered: [offered(2), offered(3)],
    ...over,
  });
  const parses = (value: unknown) => registry.SharedRegistryItemVersionsSchema.safeParse(value).success;

  it('should hold the versions oldest first, once each, with the current one among them', () => {
    expect(parses(list())).toBe(true);
    expect(parses(list({ offered: [offered(3), offered(2)] }))).toBe(false);
    expect(parses(list({ offered: [offered(2), offered(2), offered(3)] }))).toBe(false);
    expect(parses(list({ current: 4 }))).toBe(false);
    expect(parses(list({ offered: [] }))).toBe(false);
    expect(parses(list({ offered: [offered(0)], current: 0 }))).toBe(false);
  });

  it('should hold at most as many versions as one item keeps, and nothing it does not name', () => {
    const many = Array.from({ length: registry.REGISTRY_ITEM_MAX_VERSIONS }, (_, index) => offered(index + 1));
    expect(parses(list({ offered: many, current: many.length }))).toBe(true);
    expect(parses(list({ offered: [...many, offered(many.length + 1)], current: many.length }))).toBe(false);
    expect(parses(list({ extra: 1 }))).toBe(false);
    expect(parses(list({ format: 'ferretry-catalog-manifest' }))).toBe(false);
  });

  it('should be signed by a key and a signature, nothing else', () => {
    const signed = { versions: list(), spki: SPKI, sig: SIG };
    expect(registry.SignedRegistryItemVersionsSchema.safeParse(signed).success).toBe(true);
    expect(registry.SignedRegistryItemVersionsSchema.safeParse({ ...signed, extra: 1 }).success).toBe(false);
  });

  it('should sign its own label, one zero byte and the 32-byte digest, a different label than a manifest’s', () => {
    const digest = new Uint8Array(32).fill(9);
    const bytes = registry.registryVersionsSignedBytes(digest);
    const label = new TextEncoder().encode(registry.REGISTRY_VERSIONS_SIGNATURE_LABEL);
    expect(registry.REGISTRY_VERSIONS_SIGNATURE_LABEL).toBe('ferretry-catalog-versions-v1');
    expect(Array.from(bytes.slice(0, label.length))).toEqual(Array.from(label));
    expect(bytes[label.length]).toBe(0);
    expect(Array.from(bytes.slice(label.length + 1))).toEqual(Array.from(digest));
    expect(Array.from(bytes)).not.toEqual(Array.from(registryManifestSignedBytes(digest)));
  });
});
