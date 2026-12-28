{
  pkgs,
  lib,
  # nix/bun.nix: the same pinned Bun the dev shells run, never `pkgs.bun`.
  bun,
  src,
}:
let
  # VERSION already stamps both shipped manifests and is pinned by cli-contracts' released-version
  # check, so derivation metadata can follow the same release source instead of going stale silently.
  releaseVersion = lib.removeSuffix "\n" (builtins.readFile "${src}/VERSION");

  # The workspace package directories, from the root manifest's own `workspaces` globs (`packages/*`,
  # `packages/core/*`, `packages/plugins/*`), so a new package is in the install the moment it is a workspace.
  workspaceGlobs = (lib.importJSON "${src}/package.json").workspaces;
  globDirs =
    glob:
    let
      parent = lib.removeSuffix "/*" glob;
    in
    if lib.hasSuffix "/*" glob then
      map (name: "${parent}/${name}") (
        builtins.attrNames (
          lib.filterAttrs (
            name: type: type == "directory" && builtins.pathExists "${src}/${parent}/${name}/package.json"
          ) (builtins.readDir "${src}/${parent}")
        )
      )
    else
      [ glob ];
  workspaceDirs = lib.concatMap globDirs workspaceGlobs;
  # Every directory on the way to a workspace package, which the filter below must keep to reach it.
  ancestorsOf =
    dir:
    let
      parts = lib.splitString "/" dir;
    in
    map (n: lib.concatStringsSep "/" (lib.take n parts)) (lib.range 1 (builtins.length parts));
  # Every directory a `file:` entry of the root manifest's `overrides` names (the vendored `sharp` and
  # `onnxruntime-node` stand-ins): `bun install` links those packages from the source tree, so they are
  # install inputs too, derived from the manifest rather than listed by hand.
  overrideDirs = map (lib.removePrefix "file:./") (
    lib.filter (lib.hasPrefix "file:./") (
      lib.attrValues ((lib.importJSON "${src}/package.json").overrides or { })
    )
  );
  # Every file under those directories, as a source-relative path (a store path would move the digest
  # with the commit), for the digest below.
  overrideFiles = lib.concatMap (
    dir:
    map (file: lib.removePrefix "${toString src}/" (toString file)) (
      lib.filesystem.listFilesRecursive (src + "/${dir}")
    )
  ) overrideDirs;
  installDirs = lib.unique (lib.concatMap ancestorsOf (workspaceDirs ++ overrideDirs));
  isUnderOverride =
    relative: lib.any (dir: relative == dir || lib.hasPrefix "${dir}/" relative) overrideDirs;

  # The only files `bun install` reads: the lockfile, the workspace manifests and the packages the
  # root `overrides` vendor by `file:` path. The dependency derivation is built from exactly these, so
  # nothing outside them can move its output unseen.
  isInstallInput =
    path: type:
    let
      relative = lib.removePrefix "${toString src}/" (toString path);
    in
    builtins.elem relative [
      "bun.lock"
      "package.json"
    ]
    || (type == "directory" && builtins.elem relative installDirs)
    || builtins.elem relative (map (dir: "${dir}/package.json") workspaceDirs)
    || isUnderOverride relative;
  installInputs = builtins.path {
    name = "ferretry-bun-install-inputs";
    path = src;
    filter = isInstallInput;
  };

  # Every workspace package is installed (`--filter='*'`, production dependencies only): the registry generator loads each
  # package's manifest at build time, and a manifest resolves `@ferretry/kernel` through its own package-scoped links.
  bunInstall = "bun install --frozen-lockfile --production --ignore-scripts --os=linux --os=darwin --cpu=x64 --cpu=arm64 --filter='*'";

  # A fixed-output derivation's store path is its name and its outputHash, nothing else, so a store
  # that already holds that path never re-runs `bun install` — not when the lockfile moves, not when
  # Bun does. A stale outputHash then passed on every warm Namespace cache volume and failed only on a
  # cold one (#1244 added a dependency and kept the old hash). The name therefore carries a digest of
  # every install input: change one and no store can hold the new path, so the very next build re-runs
  # the install and a stale hash fails on that PR, every time. `version` is dropped from each manifest
  # first, because the release commit restamps it and it never reaches node_modules.
  installDigest = builtins.hashString "sha256" (
    builtins.toJSON {
      bun = bun.version;
      command = bunInstall;
      lockfile = builtins.readFile "${src}/bun.lock";
      manifests = map (manifest: removeAttrs (lib.importJSON "${src}/${manifest}") [ "version" ]) (
        [ "package.json" ] ++ map (dir: "${dir}/package.json") workspaceDirs
      );
      # The vendored packages' bytes are install inputs, so editing one is a cache miss like any other.
      vendored = map (file: {
        inherit file;
        content = builtins.readFile "${src}/${file}";
      }) overrideFiles;
    }
  );

  # The one owner of the dependency hash: nix/bun-deps.hashes.d/, ONE FILE PER LOCKFILE STATE. The file is
  # named by the digest of the install inputs and holds just the SRI hash, so two lockfile PRs add different
  # paths and GitHub never sees a conflict (a shared file would, merge driver or not: GitHub ignores
  # .gitattributes). Only the file for the digest of the inputs as they are NOW is read; any other file is
  # never looked at, so stale and merged-in ones are harmless. A file that is not exactly an SRI hash reads
  # as "no entry", never as a wrong hash.
  recordedHashFile = "${src}/nix/bun-deps.hashes.d/${installDigest}";
  recordedFields =
    if builtins.pathExists recordedHashFile then
      builtins.match "(sha256-[A-Za-z0-9+/]{43}=)[[:space:]]*" (builtins.readFile recordedHashFile)
    else
      null;
  recordedHash = if recordedFields == null then null else builtins.elemAt recordedFields 0;

  bunDeps = pkgs.stdenvNoCC.mkDerivation {
    pname = "ferretry-bun-deps";
    # Part of the store path, so it is what makes a changed input a cache miss (see installDigest).
    version = builtins.substring 0 16 installDigest;
    src = installInputs;

    nativeBuildInputs = [ bun ];
    outputHashMode = "recursive";
    outputHashAlgo = "sha256";
    # No entry for this digest means the build fails with a mismatch whose `got:` hash is the entry to
    # record (`scripts/validate/bun-deps-hash.sh --refresh` does that). It is the same on every builder,
    # so a mismatch is never fixed by rerunning.
    outputHash = if recordedHash == null then lib.fakeHash else recordedHash;
    dontFixup = true;

    # Read by scripts/validate/bun-deps-hash.sh, which fails a change to the install inputs that recorded no
    # hash in seconds instead of inside this build. Neither moves the store path.
    passthru = {
      inherit installDigest recordedHash;
    };

    buildPhase = ''
      export HOME="$TMPDIR/home"
      mkdir -p "$HOME"
      # Every shipped platform's optional prebuilds, not only this builder's: the daemon's WebRTC engine is a
      # native addon per platform, and installing only the host's would make this output differ between a
      # Linux and a macOS builder — a fixed-output derivation with one hash cannot. Those prebuilds arrive as
      # optional packages, so no lifecycle script is needed, and the shipped binaries need no devDependency.
      ${bunInstall}
    '';
    installPhase = ''
      mkdir -p "$out"
      cp -R node_modules "$out/node_modules"
      rm -rf "$out/node_modules/@ferretry"

      # Bun records the filtered workspace graph under each package. Preserve those relative links
      # alongside its content-addressed store; mkBinary relocates them back into the source tree.
      foundWorkspaceModules=
      for packageModules in ${lib.concatMapStringsSep " " (dir: "${dir}/node_modules") workspaceDirs}; do
        [ -d "$packageModules" ] || continue
        packageDir="$(dirname "$packageModules")"
        mkdir -p "$out/$packageDir"
        cp -R "$packageModules" "$out/$packageDir/node_modules"
        foundWorkspaceModules=1
      done
      [ -n "$foundWorkspaceModules" ] || {
        echo "filtered Bun install produced no package-scoped node_modules trees" >&2
        exit 1
      }
    '';
  };

  # WHICH hosted app a build links to is scripts/ci/hosted-app-origin.sh's decision, for every build: it prints the
  # origin and the release key (always, the default app too) from the committed source, so nothing here spells an
  # origin or reads a workflow. The only difference between this flake's two kinds of build is the test switch.

  # What a build is called: nothing for the real build, `-preview` for the TEST build.
  buildSuffix = { testInstance }: if testInstance then "-preview" else "";

  # One derivation per shipped package, compiling EVERY executable it ships into the same bin/: a helper
  # a package runs from beside its own resolved path would be invisible to it in a different store path. Every executable goes through the release compile script so
  # the flake and the archives apply the same build-time fixes.
  #
  # Every build asks scripts/ci/hosted-app-origin.sh --defines for the app's origin and release key and passes each
  # line as a --define, the way scripts/release/compile.sh does.
  #
  # `testInstance` is the ONE switch between the two builds of the same app address: true is the `-preview` TEST build
  # (the test switch: no passkey, two-hour codes), false is the real build (passkey on, ordinary pairing codes, no
  # `FY_PREVIEW_INSTANCE`). Only `tryInstanceStep` below acts on it.
  mkBinary =
    {
      pname,
      executables,
      postInstall ? "",
      extraCompileFlags ? "",
      testInstance ? false,
    }:
    let
      # The test switch is the only part that differs between the `-preview` and the real builds, so it is a block of its own
      # and nothing else in this file may name it: the block is empty in every derivation but `-preview`.
      # scripts/validate/try-instance.sh reads from the line that opens it to its closing `'';`.
      tryInstanceStep = lib.optionalString testInstance ''
        # The preview is a TEST build (no passkey, two-hour codes): the script honours the switch only for a test origin,
        # and this block exists only in the `-preview` derivations. scripts/validate/try-instance.sh holds both facts.
        export FY_TRY_INSTANCE=1
        hosted_app_flags=(--preview-test-build)
      '';
      # Captured as an assignment, never through a process substitution: a failure inside `< <(...)` is
      # ignored even under `set -e`, and the daemon would compile for the wrong app, silently. Both the
      # origin and the release key must come out, or the build stops.
      definesStep = ''
        hosted_app_flags=()
        ${tryInstanceStep}hosted_app_defines=()
        hosted_app_output="$(bash ./scripts/ci/hosted-app-origin.sh --defines "''${hosted_app_flags[@]}")"
        while IFS= read -r define; do
          [ -z "$define" ] && continue
          hosted_app_defines+=(--define "$define")
        done <<<"$hosted_app_output"
        for required in __FY_HOSTED_APP_ORIGIN__= __FY_HOSTED_APP_RELEASE_KEY__=; do
          case "$hosted_app_output" in
            *"$required"*) ;;
            *) echo "hosted-app-origin.sh --defines gave no $required define" >&2; exit 1 ;;
          esac
        done
      '';
      # The app's defines come last: scripts/validate/hosted-app-origin.sh reads them at the end of every compile line.
      compileFlags = extraCompileFlags + " \"\${hosted_app_defines[@]}\"";
    in
    pkgs.stdenvNoCC.mkDerivation {
      inherit src postInstall;
      pname = pname + buildSuffix { inherit testInstance; };
      version = releaseVersion;
      nativeBuildInputs = [
        bun
        pkgs.makeWrapper
      ];

      buildPhase = ''
        # Restore Bun's own filtered install tree instead of flattening package dependencies into a
        # hand-maintained root list. Its relative workspace links preserve declared boundaries and
        # already include transitive edges such as fy -> kernel -> std.
        cp -R ${bunDeps}/node_modules node_modules
        foundWorkspaceModules=
        for packageDir in ${lib.concatStringsSep " " workspaceDirs}; do
          [ -d "${bunDeps}/$packageDir/node_modules" ] || continue
          cp -R "${bunDeps}/$packageDir/node_modules" "$packageDir/node_modules"
          foundWorkspaceModules=1
        done
        [ -n "$foundWorkspaceModules" ] || {
          echo "cached Bun dependencies contain no package-scoped node_modules trees" >&2
          exit 1
        }
        # The hosts import the git-ignored generated registries; the source tree has none, so generate them
        # (scripts/local/gen.sh).
        bash scripts/local/gen.sh
        # The sandbox has no .git: the flake input's own commit time is the stamp (scripts/ci/build-time.sh).
        export FY_BUILD_TIME=${toString src.lastModified}
        ${definesStep}${
          lib.concatMapStringsSep "\n" (
            executable:
            "bun scripts/release/compile-executable.ts --entry ${executable.entry} --outfile ${executable.name}${compileFlags}"
          ) executables
        }
      '';
      # A custom installPhase runs no hooks of its own, so `postInstall` (fyd's cloudflared wrapper) is
      # run here explicitly.
      installPhase = ''
        runHook preInstall
        ${lib.concatMapStringsSep "\n" (
          executable: "install -Dm755 ${executable.name} \"$out/bin/${executable.name}\""
        ) executables}
        runHook postInstall
      '';
    };

  # The shipped binaries: the real build, or the test build (`testInstance`); see mkBinary.
  binariesFor =
    testInstance:
    let
      fy = mkBinary {
        inherit testInstance;
        pname = "fy";
        executables = [
          {
            name = "fy";
            entry = "packages/cli/${(lib.importJSON "${src}/packages/cli/package.json").bin.fy}";
          }
        ];
      };
      fyd = mkBinary {
        inherit testInstance;
        pname = "fyd";
        # The voice engines' downloaded library links libstdc++ by name, and a Nix-built program finds no system copy: without
        # this every engine falls to the slow WebAssembly one. The path of the store's own copy is compiled in and opened by the
        # voice worker alone (packages/plugins/voice/daemon/worker/native-addon.ts), never through LD_LIBRARY_PATH, which every
        # program the daemon starts would inherit. macOS has the library in the system.
        extraCompileFlags = lib.optionalString pkgs.stdenv.hostPlatform.isLinux " --define '__FY_CXX_RUNTIME__=\"${pkgs.stdenv.cc.cc.lib}/lib/libstdc++.so.6\"'";
        # The hosted tunnel carrier runs `cloudflared` (docs/relay-protocol.md §15). Here it is a
        # DEPENDENCY: this package names the store's own binary through FY_CLOUDFLARED, which the daemon
        # reads first, so nothing is ever loaded by a press. `--set-default` keeps an operator's own FY_CLOUDFLARED
        # winning, and naming the binary rather than prefixing PATH keeps it off every agent's PATH.
        postInstall = ''
          wrapProgram "$out/bin/fyd" --set-default FY_CLOUDFLARED ${lib.getExe pkgs.cloudflared}
        '';
        # The daemon host is the kernel package's (docs/rebuild/spine.md D1): its first `bin` entry. Every
        # `bin` entry of the Browsers package ships beside it: the browser worker the daemon runs from its
        # own directory (the kernel never points into a plugin, so the worker's bin is the plugin's).
        executables = [
          {
            name = "fyd";
            entry = "packages/core/kernel/${(lib.importJSON "${src}/packages/core/kernel/package.json").bin.fyd}";
          }
        ]
        ++ lib.mapAttrsToList (name: entry: {
          inherit name;
          entry = "packages/plugins/browsers/${entry}";
        }) (lib.importJSON "${src}/packages/plugins/browsers/package.json").bin
        # The worker program (`fyw`) is the Remotes package's bin: it runs on another machine that dials a daemon, and ships beside it.
        ++ lib.mapAttrsToList (name: entry: {
          inherit name;
          entry = "packages/plugins/remotes/${entry}";
        }) (lib.importJSON "${src}/packages/plugins/remotes/package.json").bin;
      };
    in
    {
      inherit fy fyd;
      bundle = pkgs.symlinkJoin {
        name = "ferretry" + buildSuffix { inherit testInstance; };
        paths = [
          fy
          fyd
        ];
      };
    };
  real = binariesFor false;
  preview = binariesFor true;
in
{
  inherit (real) fy fyd;
  # The dependency derivation, exposed so scripts/validate/bun-deps-hash.sh can read its installDigest.
  inherit bunDeps;
  # The real build: Ferretry 5's one hosted app, passkeys on. `v5` is the same thing under the name a machine that
  # installed `#v5` already holds, so it keeps updating to main's default.
  default = real.bundle;
  fy-v5 = real.fy;
  fyd-v5 = real.fyd;
  v5 = real.bundle;
  # The TEST build (nix profile install <flake>#preview): the same app address with the test switch on (no passkey,
  # two-hour codes). A separate output, never a switch on `default`. Its daemon boots only with
  # FY_PREVIEW_INSTANCE=1; without that systemd drop-in it refuses to boot (exit 78) and says why. For real use, install the default.
  fy-preview = preview.fy;
  fyd-preview = preview.fyd;
  preview = preview.bundle;
}
