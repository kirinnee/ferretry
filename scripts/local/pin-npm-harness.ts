#!/usr/bin/env bun
/**
 * Bumps the pinned release of an npm-distributed harness (`bun scripts/local/pin-npm-harness.ts <harness> <version>`).
 *
 * Each harness ships its program as one self-contained native binary inside a per-platform npm package. The daemon downloads
 * that package's tarball straight from the registry and checks its size and SHA-256 before `tar` runs; npm and Node never
 * run. This script is the only place those numbers are produced: for every platform package it reads the registry's version
 * document, downloads the tarball, REFUSES it unless its SHA-512 equals the registry's `dist.integrity`, then rewrites the
 * plugin's `daemon/lib/release.ts` with the exact version, URL, byte size and SHA-256. Nothing is installed or executed.
 * A bump is a reviewed PR: nothing updates by itself.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REGISTRY = 'https://registry.npmjs.org';

export interface Harness {
  /** The plugin folder under `packages/plugins`. */
  readonly plugin: string;
  /** The constant prefix in that plugin's `release.ts` (`COPILOT` gives `COPILOT_VERSION`). */
  readonly prefix: string;
  readonly label: string;
  /** The one program inside every platform tarball. */
  readonly member: string;
  /** Target (`<linux|darwin>-<x64|arm64>`) to the platform package that carries it. */
  readonly packages: Readonly<Record<string, string>>;
}

export const HARNESSES: Readonly<Record<string, Harness>> = {
  claude: {
    plugin: 'claude-code',
    prefix: 'CLAUDE',
    label: 'Claude Code',
    member: 'package/claude',
    // The glibc builds; a musl host is refused by the plugin's exact-version check after the download, like OpenCode's.
    packages: {
      'linux-x64': '@anthropic-ai/claude-code-linux-x64',
      'linux-arm64': '@anthropic-ai/claude-code-linux-arm64',
      'darwin-x64': '@anthropic-ai/claude-code-darwin-x64',
      'darwin-arm64': '@anthropic-ai/claude-code-darwin-arm64',
    },
  },
  copilot: {
    plugin: 'copilot',
    prefix: 'COPILOT',
    label: 'GitHub Copilot CLI',
    member: 'package/copilot',
    packages: {
      'linux-x64': '@github/copilot-linux-x64',
      'linux-arm64': '@github/copilot-linux-arm64',
      'darwin-x64': '@github/copilot-darwin-x64',
      'darwin-arm64': '@github/copilot-darwin-arm64',
    },
  },
  opencode: {
    plugin: 'opencode',
    prefix: 'OPENCODE',
    label: 'OpenCode',
    member: 'package/bin/opencode',
    // x64 pins the `-baseline` build: it runs on every x64 CPU, so no AVX2 detection is needed.
    packages: {
      'linux-x64': '@opencode/cli-linux-x64-baseline',
      'linux-arm64': '@opencode/cli-linux-arm64',
      'darwin-x64': '@opencode/cli-darwin-x64-baseline',
      'darwin-arm64': '@opencode/cli-darwin-arm64',
    },
  },
};

interface Row {
  readonly target: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** The one way this script reads the network, so a test can answer it. */
export type HttpRequest = (url: string, init: { readonly redirect: 'error' }) => Promise<Response>;

export async function pin(
  name: string,
  version: string,
  request: HttpRequest = fetch,
  /** Looks at the tarball's bytes AFTER the registry's SHA-512 matched; throws to refuse it. */
  inspect?: (bytes: Uint8Array) => void,
): Promise<{ readonly url: string; readonly bytes: number; readonly sha256: string }> {
  const metaResponse = await request(`${REGISTRY}/${name.replace('/', '%2f')}/${version}`, { redirect: 'error' });
  if (!metaResponse.ok) throw new Error(`${name}@${version}: the registry answered ${metaResponse.status}`);
  const meta = (await metaResponse.json()) as {
    readonly version?: string;
    readonly dist?: { readonly tarball?: string; readonly integrity?: string };
  };
  const url = meta.dist?.tarball;
  const integrity = meta.dist?.integrity;
  if (meta.version !== version || url === undefined || integrity?.startsWith('sha512-') !== true)
    throw new Error(`${name}@${version}: the registry gave no exact version with a sha512 integrity`);
  const expected = `${REGISTRY}/${name}/-/${name.split('/')[1]}-${version}.tgz`;
  if (url !== expected) throw new Error(`${name}@${version}: unexpected tarball address ${url}`);
  const response = await request(url, { redirect: 'error' });
  if (!response.ok) throw new Error(`${name}@${version}: download answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sha512 = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  if (sha512 !== integrity) throw new Error(`${name}@${version}: SHA-512 does not match the registry's dist.integrity`);
  inspect?.(bytes);
  return { url, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export function render(harness: Harness, version: string, rows: readonly Row[]): string {
  const { prefix } = harness;
  const entries = rows
    .map(
      row => `    {
      target: '${row.target}',
      url: '${row.url}',
      bytes: ${String(row.bytes).replace(/\B(?=(\d{3})+$)/gu, '_')},
      sha256: '${row.sha256}',
    },`,
    )
    .join('\n');
  return `// Written by scripts/local/pin-npm-harness.ts — run it to bump; never edit by hand.
import type { PinnedProgram } from '@ferretry/core-ferrets/contract';

/**
 * The exact ${harness.label} release this plugin installs. Every platform tarball below was downloaded from the npm registry
 * and its SHA-512 matched the registry's own \`dist.integrity\` before the size and SHA-256 here were taken. The daemon checks
 * both before \`tar\` starts; npm and Node never run.
 */
export const ${prefix}_VERSION = '${version}';

/** Where the unpacked tarball puts the program. */
export const ${prefix}_MEMBER = '${harness.member}';

export const ${prefix}_PROGRAM: PinnedProgram = {
  key: '${harness.plugin}',
  label: '${harness.label}',
  version: ${prefix}_VERSION,
  member: ${prefix}_MEMBER,
  releases: [
${entries}
  ],
};
`;
}

// ---- Codex: its platform packages are TREES (bin/codex, codex-code-mode-host, codex-path/rg, ...), not one program ----------
// They are versions of the one `@openai/codex` package (`<x.y.z>-<target>`), and the tree's folder names the Rust triple.

const CODEX_PACKAGE = '@openai/codex';
const CODEX_TRIPLES: Readonly<Record<string, string>> = {
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
};

/** Refuses a tarball whose tree is not the layout the plugin unpacks: every entry a plain file under the triple, with `bin/codex` and `codex-path/rg` in it. */
function inspectCodexTree(target: string, version: string): (bytes: Uint8Array) => void {
  const triple = CODEX_TRIPLES[target] as string;
  return bytes => {
    const run = (flags: string) => Bun.spawnSync(['tar', flags, '-'], { stdin: bytes, stdout: 'pipe', stderr: 'pipe' });
    const [names, details] = [run('-tzf'), run('-tvzf')];
    if (names.exitCode !== 0 || details.exitCode !== 0)
      throw new Error(`${CODEX_PACKAGE}@${version}: the tarball could not be listed`);
    const entries = names.stdout.toString().split('\n').filter(Boolean);
    const kinds = details.stdout
      .toString()
      .split('\n')
      .filter(Boolean)
      .map(line => line.slice(0, 1));
    if (kinds.some(kind => kind !== '-' && kind !== 'd'))
      throw new Error(`${CODEX_PACKAGE}@${version}: the tarball holds a link or a special file`);
    for (const wanted of [`package/vendor/${triple}/bin/codex`, `package/vendor/${triple}/codex-path/rg`])
      if (!entries.includes(wanted)) throw new Error(`${CODEX_PACKAGE}@${version}: the tarball has no ${wanted}`);
  };
}

function renderCodex(version: string, rows: readonly Row[]): string {
  const entries = rows
    .map(
      row => `  {
    target: '${row.target}',
    url: '${row.url}',
    bytes: ${String(row.bytes).replace(/\B(?=(\d{3})+$)/gu, '_')},
    sha256: '${row.sha256}',
  },`,
    )
    .join('\n');
  const triples = Object.entries(CODEX_TRIPLES)
    .map(([target, triple]) => `  '${target}': '${triple}',`)
    .join('\n');
  return `// Written by scripts/local/pin-npm-harness.ts — run it to bump; never edit by hand.
import type { PinnedRelease } from '@ferretry/core-ferrets/contract';

/**
 * The exact Codex release this plugin installs. Every platform tarball below was downloaded from the npm registry
 * and its SHA-512 matched the registry's own \`dist.integrity\` before the size and SHA-256 here were taken; its tree was listed
 * and holds only plain files, with \`bin/codex\` and \`codex-path/rg\` in it. The daemon checks the size and SHA-256 before
 * \`tar\` starts; npm and Node never run.
 */
export const CODEX_VERSION = '${version}';

/** The Rust target triple each machine kind's tree is named for (\`vendor/<triple>/\`). */
export const CODEX_TRIPLES: Readonly<Record<string, string>> = {
${triples}
};

export const CODEX_RELEASES: readonly PinnedRelease[] = [
${entries}
];
`;
}

async function pinCodex(version: string): Promise<void> {
  const rows: Row[] = [];
  for (const target of Object.keys(CODEX_TRIPLES)) {
    console.error(`pinning ${CODEX_PACKAGE}@${version}-${target} ...`);
    rows.push({
      target,
      ...(await pin(CODEX_PACKAGE, `${version}-${target}`, fetch, inspectCodexTree(target, `${version}-${target}`))),
    });
  }
  const out = join(import.meta.dir, '..', '..', 'packages', 'plugins', 'codex', 'daemon', 'lib', 'release.ts');
  writeFileSync(out, renderCodex(version, rows));
  console.error(`wrote ${out}`);
  console.error(
    'the Codex wire types follow this pin: run `bun scripts/local/codex-wire.ts generate` and commit the result',
  );
}

async function main(): Promise<void> {
  const [key, version] = process.argv.slice(2);
  if (key === 'codex' && version !== undefined && /^\d+\.\d+\.\d+$/u.test(version)) {
    await pinCodex(version);
    return;
  }
  const harness = key === undefined ? undefined : HARNESSES[key];
  if (harness === undefined || version === undefined || !/^\d+\.\d+\.\d+$/u.test(version)) {
    console.error(
      `usage: bun scripts/local/pin-npm-harness.ts <${[...Object.keys(HARNESSES), 'codex'].join('|')}> <exact x.y.z version>`,
    );
    process.exit(2);
  }
  const rows: Row[] = [];
  for (const [target, name] of Object.entries(harness.packages)) {
    console.error(`pinning ${name}@${version} ...`);
    rows.push({ target, ...(await pin(name, version)) });
  }
  const out = join(import.meta.dir, '..', '..', 'packages', 'plugins', harness.plugin, 'daemon', 'lib', 'release.ts');
  writeFileSync(out, render(harness, version, rows));
  console.error(`wrote ${out}`);
}

if (import.meta.main) await main();
