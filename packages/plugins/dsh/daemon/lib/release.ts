import { DSH_NODE_HOST, DSH_NODE_VERSION } from '../../contract/index.ts';

/**
 * The official Node release dsh runs on, pinned. Every value is nodejs.org's own: the `.tar.gz` URL, its size in bytes and its
 * SHA-256 from `https://nodejs.org/dist/v24.23.0/SHASUMS256.txt` (read 2026-12-02). An install refuses any byte stream whose
 * size or hash differs, before anything is unpacked. The pinned address answers 200 directly, so no redirect is ever followed.
 */
export interface NodeRelease {
  readonly target: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

const base = `https://${DSH_NODE_HOST}/dist/v${DSH_NODE_VERSION}`;
const archive = (target: string): string => `${base}/node-v${DSH_NODE_VERSION}-${target}.tar.gz`;

export const NODE_RELEASES: readonly NodeRelease[] = [
  {
    target: 'linux-x64',
    url: archive('linux-x64'),
    bytes: 58_497_812,
    sha256: '87245483164e626bcc267117435d5642609c53df37a26cc51d9545cc9956b49a',
  },
  {
    target: 'linux-arm64',
    url: archive('linux-arm64'),
    bytes: 58_175_392,
    sha256: 'bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd',
  },
  {
    target: 'darwin-x64',
    url: archive('darwin-x64'),
    bytes: 54_567_909,
    sha256: 'fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666',
  },
  {
    target: 'darwin-arm64',
    url: archive('darwin-arm64'),
    bytes: 53_173_205,
    sha256: 'fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6',
  },
];

/** The release for `uname -sm` output, or `undefined` for a machine this plugin has no pinned release for (musl, Windows). */
export function nodeReleaseFor(uname: string): NodeRelease | undefined {
  const [system, machine] = uname.trim().split(/\s+/u);
  const arch = machine === 'x86_64' ? 'x64' : machine === 'aarch64' || machine === 'arm64' ? 'arm64' : undefined;
  const os = system === 'Linux' ? 'linux' : system === 'Darwin' ? 'darwin' : undefined;
  return os === undefined || arch === undefined
    ? undefined
    : NODE_RELEASES.find(release => release.target === `${os}-${arch}`);
}

/**
 * What of the archive this plugin keeps, relative to its single top folder (`node-v24.23.0-<target>/`, which the unpack strips):
 * the program, and the `npm` Node ships with, which installs dsh. `bin/npm` is a link into that tree and is never used: the
 * installed Node runs `lib/node_modules/npm/bin/npm-cli.js` itself.
 */
export const nodeMembers = (release: NodeRelease): readonly string[] => {
  const top = `node-v${DSH_NODE_VERSION}-${release.target}`;
  return [`${top}/bin/node`, `${top}/lib/node_modules/npm`];
};
