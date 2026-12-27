/**
 * THE ONE PLACE THE NIX WE INSTALL IS NAMED: the Nix project's own one-file installer (version, address, size and sha256 per system)
 * and the nixpkgs we take programs from. A new version comes only with a Ferretry release; nothing here is read from the network.
 * The installer's sha256 is the one published beside the file (`<file>.sha256` at releases.nixos.org).
 *
 * The nixpkgs revision AND its narHash are those of this repository's `flake.lock` (one test holds them equal): the same pinned
 * packages the rest of the project builds with, and a hash in the address so a changed archive is refused.
 */

export const NIX_VERSION = '2.36.1';

export type NixSystem = 'linux-x64' | 'linux-arm64' | 'darwin-arm64';

export interface NixInstaller {
  readonly file: string;
  readonly url: string;
  /** The exact size of the file: root copies at most this many bytes. */
  readonly bytes: number;
  readonly sha256: string;
}

const RELEASE = `https://releases.nixos.org/nix/nix-${NIX_VERSION}`;
const installer = (file: string, bytes: number, sha256: string): NixInstaller => ({
  file,
  url: `${RELEASE}/${file}`,
  bytes,
  sha256,
});

/** There is no Intel Mac installer in the release. */
export const NIX_INSTALLERS: Readonly<Record<NixSystem, NixInstaller>> = {
  'linux-x64': installer(
    'nix-installer-x86_64-linux',
    38_859_823,
    '99568fe6f04a056b016c8af986cd905a81d5cb1f810bf51908abea511bd7eb81',
  ),
  'linux-arm64': installer(
    'nix-installer-aarch64-linux',
    37_741_238,
    '1f2811c62deb6ce3bb0a0e580f03618a6e8f4217081b952b65552cb44f1e2c30',
  ),
  'darwin-arm64': installer(
    'nix-installer-aarch64-darwin',
    24_366_704,
    'efc0a70dfde9dd9130b76f2ae865cb3debb93d106c727d3bec875cb9b0e28d16',
  ),
};

/** The system of this computer in the installer table, or `undefined` (an Intel Mac, another CPU, another OS). */
export function nixSystemOf(platform: string, arch: string): NixSystem | undefined {
  if (platform === 'linux') return arch === 'x64' ? 'linux-x64' : arch === 'arm64' ? 'linux-arm64' : undefined;
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  return undefined;
}

/** The nixpkgs the programs come from: this repository's flake.lock, the revision and the hash of its archive. */
export const NIXPKGS = {
  rev: '0954f7ee2f6bb3dc7d4e3d0d8bcb8fd4bde4cfc5',
  narHash: 'sha256-dN6Ou5x/+23FZLEpYP3IffO+NyJFzUlGumt1uu3MMaY=',
} as const;

/** The flake address of the pinned package list, with its hash. */
export const nixpkgsAddress = (): string =>
  `github:NixOS/nixpkgs/${NIXPKGS.rev}?narHash=${encodeURIComponent(NIXPKGS.narHash)}`;

/** The folder name of this pin under `~/.local/share/ferretry/nix/`: one folder per pin, one link `now` that says which is in use. */
export const pinFolder = (): string => NIXPKGS.rev.slice(0, 12);

/** About how much room Nix and the programs Ferretry takes through it need, in megabytes (measured: 163 MB Nix, about 400 MB with them). */
export const NIX_INSTALL_MB = 400;
