#!/usr/bin/env bun
/**
 * Bumps the pinned Antigravity CLI (`agy`) release (`bun scripts/local/pin-agy.ts [exact x.y.z version]`).
 *
 * Google publishes one manifest per platform (`{version, url, sha512}`), UNSIGNED and served from a Cloud Run address, and the
 * tarball from a storage bucket. This script is the only place the numbers in the plugin's `daemon/lib/release.ts` are
 * produced: for every target it reads the vendor manifest, downloads the tarball from the vendor bucket, and REFUSES unless
 * (a) every manifest names the same version (and the one asked for), (b) the URL is https on the bucket host under the bucket
 * path the plugin declares, (c) the tarball's SHA-512 equals the manifest's, and (d) the tarball holds the one program member.
 * Only then does it write the exact version, URL, byte size and our OWN SHA-256, which is the trust anchor from then on: a
 * vendor-side swap after pinning is refused by the daemon. Nothing is installed or executed; the vendor's install script is
 * never fetched. A bump is a reviewed PR: nothing updates by itself.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ANTIGRAVITY_RELEASE_BUCKET,
  ANTIGRAVITY_RELEASE_HOST,
} from '../../packages/plugins/antigravity/contract/index.ts';

const MANIFESTS = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';
/** Where the unpacked tarball puts the program. */
const MEMBER = 'antigravity';

/** Our target (`<linux|darwin>-<x64|arm64>`) to the vendor's manifest name. */
const TARGETS: Readonly<Record<string, string>> = {
  'linux-x64': 'linux_amd64',
  'linux-arm64': 'linux_arm64',
  'darwin-x64': 'darwin_amd64',
  'darwin-arm64': 'darwin_arm64',
};

interface Row {
  readonly target: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

async function pin(target: string, vendor: string, wanted: string | undefined): Promise<Row & { version: string }> {
  const response = await fetch(`${MANIFESTS}/${vendor}.json`, { redirect: 'error' });
  if (!response.ok) throw new Error(`${vendor}: the manifest answered ${response.status}`);
  const manifest = (await response.json()) as { version?: unknown; url?: unknown; sha512?: unknown };
  const { version, url, sha512 } = manifest;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version))
    throw new Error(`${vendor}: the manifest gave no exact x.y.z version`);
  if (wanted !== undefined && version !== wanted)
    throw new Error(`${vendor}: the vendor's current version is ${version}, not ${wanted}`);
  if (typeof url !== 'string' || !url.startsWith(`https://${ANTIGRAVITY_RELEASE_HOST}/${ANTIGRAVITY_RELEASE_BUCKET}/`))
    throw new Error(`${vendor}: unexpected tarball address ${String(url)}`);
  if (!url.includes(`/${version}-`))
    throw new Error(`${vendor}: the tarball address does not carry version ${version}`);
  if (typeof sha512 !== 'string' || !/^[0-9a-f]{128}$/u.test(sha512))
    throw new Error(`${vendor}: the manifest gave no SHA-512`);
  const tarball = await fetch(url, { redirect: 'error' });
  if (!tarball.ok) throw new Error(`${vendor}: download answered ${tarball.status}`);
  const bytes = new Uint8Array(await tarball.arrayBuffer());
  if (createHash('sha512').update(bytes).digest('hex') !== sha512)
    throw new Error(`${vendor}: SHA-512 does not match the vendor manifest`);
  const listing = spawnSync('tar', ['-tzf', '-'], { input: bytes, encoding: 'utf8', maxBuffer: 1 << 20 });
  const members = listing.stdout.split('\n').filter(line => line !== '');
  if (listing.status !== 0 || members.length !== 1 || members[0]?.replace(/^\.\//u, '') !== MEMBER)
    throw new Error(`${vendor}: the tarball does not hold exactly one member named ${MEMBER}`);
  return { target, version, url, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function render(version: string, rows: readonly Row[]): string {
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
  return `// Written by scripts/local/pin-agy.ts — run it to bump; never edit by hand.
import type { PinnedProgram } from '@ferretry/core-ferrets/contract';

/**
 * The exact Antigravity CLI release this plugin installs. Every tarball below was downloaded from the vendor's storage bucket
 * and its SHA-512 matched the vendor manifest before the size and our own SHA-256 here were taken (the manifest is unsigned, so
 * this SHA-256 is the trust anchor). The daemon checks size and SHA-256 before \`tar\` starts; the vendor's install script
 * never runs, and \`agy install\` is never called.
 */
export const ANTIGRAVITY_VERSION = '${version}';

/** Where the unpacked tarball puts the program. */
export const ANTIGRAVITY_MEMBER = '${MEMBER}';

export const ANTIGRAVITY_PROGRAM: PinnedProgram = {
  key: 'agy',
  label: 'Antigravity',
  version: ANTIGRAVITY_VERSION,
  member: ANTIGRAVITY_MEMBER,
  releases: [
${entries}
  ],
};
`;
}

const [wanted] = process.argv.slice(2);
if (wanted !== undefined && !/^\d+\.\d+\.\d+$/u.test(wanted)) {
  console.error('usage: bun scripts/local/pin-agy.ts [exact x.y.z version]');
  process.exit(2);
}
const rows: (Row & { version: string })[] = [];
for (const [target, vendor] of Object.entries(TARGETS)) {
  console.error(`pinning ${vendor} ...`);
  rows.push(await pin(target, vendor, wanted));
}
const version = rows[0]?.version;
if (version === undefined || rows.some(row => row.version !== version))
  throw new Error('the vendor manifests name different versions; try again later');
const out = join(import.meta.dir, '..', '..', 'packages', 'plugins', 'antigravity', 'daemon', 'lib', 'release.ts');
writeFileSync(out, render(version, rows));
console.error(`wrote ${out}`);
