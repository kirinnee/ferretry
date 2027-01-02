{ pkgs }:
{
  inherit (pkgs)
    actionlint
    bash
    git
    go
    go-task
    goreleaser
    jq
    nodejs_24
    pre-commit
    ripgrep
    shellcheck
    tmux
    treefmt
    wrangler
    yq-go
    ;
  # Not `pkgs.bun`: the Bun version is pinned ahead of nixpkgs, and nix/bun.nix says why.
  bun = import ./bun.nix { inherit pkgs; };
  # tmux 3.8, the release Homebrew ships, for the realworld workflow's 3.8 leg only (nix/env.nix says
  # why CI pins nixpkgs' 3.7b). nixpkgs has no 3.8 yet, so this is its own derivation at the 3.8 tag —
  # built from source, which is why no blocking job uses it.
  tmux_3_8 = pkgs.tmux.overrideAttrs (_: {
    version = "3.8";
    src = pkgs.fetchFromGitHub {
      owner = "tmux";
      repo = "tmux";
      rev = "3.8";
      hash = "sha256-pv2wlr3coo+E0pfpb58giJJQn9PGgMFqtVA6nk+9JdE=";
    };
  });
  # SQLite 3.43.2, about as old as the one macOS brings, for the tests alone: each statement a test sends is prepared on it too
  # (packages/core/kernel/tests/support/older-sqlite-guard.ts). It is SQLite's own WebAssembly build, a download that runs under the pinned bun on every
  # system, so nothing is compiled and no nixpkgs package changes. Its number moves only with OLDER_SQLITE in that file.
  sqlite_older =
    let
      src = pkgs.fetchurl {
        url = "https://registry.npmjs.org/@sqlite.org/sqlite-wasm/-/sqlite-wasm-3.43.2-build1.tgz";
        hash = "sha512-f0qln3z0RFWV5WTwsidFRJ0e8dCeilGB4kKVUTA0IHVPIIAW75AWZKfPcI5kHiC+VIYhlT8lM3k+9MNeAcv9uA==";
      };
    in
    pkgs.runCommandLocal "sqlite-older-3.43.2" { } ''
      mkdir $out
      tar xzf ${src} -C $out --strip-components=3 package/sqlite-wasm/jswasm
    '';
  # Node 24.23.0 for dsh (DeepSeek's harness) ONLY: the official nodejs.org build, unpacked as shipped. dsh's native
  # addon finds Node's private internals by symbol and the nixpkgs Node does not expose them (every dsh profile crashes at
  # boot on nixos Node 24.21), so dsh gets this one. It is NOT in the dev shell or any env group: the repo stays on
  # nixpkgs' nodejs_24, and only the dsh realworld leg runs this one (FY_DSH_NODE). The release and its SHA-256 are
  # nodejs.org's own SHASUMS256.txt for v24.23.0 (the .tar.xz entries); the plugin's pinned download uses the .tar.gz ones.
  nodejs_dsh =
    let
      version = "24.23.0";
      archives = {
        x86_64-linux = {
          name = "linux-x64";
          hash = "sha256-L8Ihh/8PhBQgYRErs0+o4fUWEXLwc1uKqYukWRf6I2k=";
        };
        aarch64-linux = {
          name = "linux-arm64";
          hash = "sha256-KIenh+YAWIwLrGl0j4VEtWJ6/x5pV2NCJeb1mUApfXs=";
        };
        x86_64-darwin = {
          name = "darwin-x64";
          hash = "sha256-gBOnxyNwg49yXBvTjKaSm4DFX+7FegUDsOrg7ZeVWLA=";
        };
        aarch64-darwin = {
          name = "darwin-arm64";
          hash = "sha256-SCa4FVQ4nlBbOTKCclVEoNvzYEcB1qHzcBgQYyIAwBc=";
        };
      };
      system = pkgs.stdenvNoCC.hostPlatform.system;
      archive = archives.${system} or (throw "nix/packages.nix pins no dsh Node archive for ${system}");
    in
    pkgs.stdenvNoCC.mkDerivation {
      pname = "nodejs-dsh";
      inherit version;
      src = pkgs.fetchurl {
        url = "https://nodejs.org/dist/v${version}/node-v${version}-${archive.name}.tar.xz";
        inherit (archive) hash;
      };
      # A prebuilt ELF on Linux needs its interpreter and libstdc++ found in the store; the macOS build runs as is.
      nativeBuildInputs = pkgs.lib.optionals pkgs.stdenvNoCC.hostPlatform.isLinux [
        pkgs.autoPatchelfHook
      ];
      buildInputs = pkgs.lib.optionals pkgs.stdenvNoCC.hostPlatform.isLinux [ pkgs.stdenv.cc.cc.lib ];
      installPhase = ''
        runHook preInstall
        mkdir -p $out
        cp -r bin include lib share $out/
        runHook postInstall
      '';
      # Stripping would remove the symbols dsh's addon looks Node's internals up by.
      dontStrip = true;
      meta.mainProgram = "node";
    };
}
