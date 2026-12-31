{
  gitHooks,
  packages,
  formatter,
  pkgs,
  pre-commit-lib,
}:
let
  # Deliberate simplification vs meadow: hooks call the workspace's own node_modules tooling
  # (installed by `task setup`) instead of a nix-built fixed-output tooling derivation. This
  # keeps the flake hash-free; the trade-off is that `nix flake check` cannot run these hooks
  # hermetically — run `pre-commit run --all-files` inside the devshell instead.
  validator-runtime = pkgs.buildEnv {
    name = "workspace-validator-runtime";
    paths = [
      packages.bash
      # The reachability gate walks the real module graph, so its validator shells out to bun.
      packages.bun
      packages.git
      packages.jq
      packages.ripgrep
      packages.yq-go
      pkgs.coreutils
      pkgs.findutils
      pkgs.gnugrep
      pkgs.gnused
      pkgs.gawk
    ];
  };
  validator =
    command:
    ''${packages.bash}/bin/bash -c 'export PATH=${validator-runtime}/bin; exec ${packages.bash}/bin/bash ${command} "$@"' --'';
  # The one gate that proves the devshell's own hook installation rather than a repository fact, so
  # it lives beside the installer under `nix/` instead of in `scripts/validate/`. It brings its own
  # PATH for the same reason the validator wrapper does, plus `cmp`, which compares an installed
  # launcher with the generated one.
  hook-proof =
    arguments:
    "${packages.bash}/bin/bash -c 'export PATH=${gitHooks.runtime}/bin:$PATH; exec ${packages.bash}/bin/bash nix/git-hooks/worktree-proof.sh ${arguments}' --";
  bun-tool = name: "${packages.bash}/bin/bash -c 'exec ./node_modules/.bin/${name} \"$@\"' --";
  # Like bun-tool, a repo script that drives a node_modules binary keeps the ambient
  # devshell PATH: the validator runtime deliberately has no node for tsc's shebang.
  bun-script = script: "${packages.bash}/bin/bash -c 'exec ${script} \"$@\"' --";
in
pre-commit-lib.run {
  src = ./..;
  # `run` otherwise defaults to pre-commit-hooks.nix's own nixpkgs package.
  # Keep its upstream suite intact except for the runner-dependent isatty test
  # disabled on packages.pre-commit in flake.nix.
  package = packages.pre-commit;

  hooks = {
    treefmt = {
      enable = true;
      package = formatter;
      excludes = [
        "^Changelog\\.md$"
        "^Changelog\\.old\\.md$"
      ];
    };

    a-action-pins-non-trusted = {
      enable = true;
      name = "Non-trusted action SHA pins";
      entry = validator "scripts/validate/action-pins.sh non-trusted";
      files = "^(\\.github/(workflows|actions)/.*\\.ya?ml|config/action-trust\\.json)$";
      pass_filenames = false;
      language = "system";
    };

    a-action-pins-trusted = {
      enable = true;
      name = "Trusted action major pins";
      entry = validator "scripts/validate/action-pins.sh trusted";
      files = "^(\\.github/(workflows|actions)/.*\\.ya?ml|config/action-trust\\.json)$";
      pass_filenames = false;
      language = "system";
    };

    a-cli-contracts = {
      enable = true;
      name = "Workspace and CLI release contracts";
      entry = validator "scripts/validate/cli-contracts.sh all";
      files = "^(\\.goreleaser\\.yaml|\\.releaserc\\.yaml|Casks/.*|INSTALLATION\\.md|Taskfile\\.yaml|flake\\.nix|go\\.mod|nix/ferretry\\.nix|package\\.json|packages/.*|scripts/release/.*|scripts/validate/cli-contracts\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    # The all-loop, contract tables, hook inventory and hook/CI wiring are independently edited
    # registries. Compare them before another contract runs but disappears from its documentation.
    a-contract-registry = {
      enable = true;
      name = "Contract registry agreement";
      entry = validator "scripts/validate/contract-registry.sh";
      files = "^(docs/standards/(contracts/README|linting/index)\\.md|nix/pre-commit\\.nix|scripts/ci/test\\.sh|scripts/validate/.*\\.(sh|ts))$";
      pass_filenames = false;
      language = "system";
    };

    # The macOS runner policy: the darwin smoke is advisory on a pull request, required and retried on
    # main and a release tag, and only the free standard macos-15 runner is ever asked for.
    a-macos-policy = {
      enable = true;
      name = "macOS runner policy";
      entry = validator "scripts/validate/macos-policy.sh";
      files = "^(scripts/(ci/(macos-smoke-verdict|macos-smoke-skipped)|validate/macos-policy)\\.sh|\\.github/(workflows/.*\\.ya?ml|actions/smoke-darwin/.*))$";
      pass_filenames = false;
      language = "system";
    };

    # A test's tier is where it lives, and the blocking tiers' promise is a deterministic outcome: an
    # integration test that asserts a wall-clock or memory bound belongs in the realworld tier, which
    # files an issue instead of failing a merge. This also holds config/test-groups.json to the files
    # that exist and counts the unit tier's real-clock escapes.
    # Every workflow job states `timeout-minutes`, so a wedged job is a red job in minutes instead of a
    # runner held for GitHub's six-hour default (docs/standards/ci-cd, "Job ceilings").
    a-job-ceilings = {
      enable = true;
      name = "Workflow job ceilings";
      entry = validator "scripts/validate/job-ceilings.sh";
      files = "^(\\.github/workflows/.*\\.ya?ml|scripts/validate/job-ceilings\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    # No speed or size budget in the unit tier (owner, 2026-11-16): a budget is the perf tier's, run alone; the unit
    # tier proves behaviour (docs/standards/testing, "Performance Tests"). config/perf-pending.txt only shrinks.
    a-unit-budgets = {
      enable = true;
      name = "Unit tier holds no speed or size budget";
      entry = validator "scripts/validate/unit-budgets.sh";
      files = "^(packages/(.*/)?tests/.*\\.tsx?|config/perf-pending\\.txt|scripts/validate/unit-budgets\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    a-test-tiers = {
      enable = true;
      name = "Test tiers";
      entry = validator "scripts/validate/test-tiers.sh";
      files = "^(packages/(.*/)?tests/.*\\.(test\\.)?tsx?|config/test-groups\\.json|bunfig\\.[a-z]+\\.toml|nix/fmt\\.nix|scripts/(validate/test-tiers\\.sh|test/(ci-sets|proof-reuse|int-after-reuse)\\.ts|ci/((quick|quick-part|parallel|integration|full-status|proof-reuse|int-after-reuse|e2e-summary|pre-commit|gate-hook|full-gates)\\.sh|(unit-timings|gate-hooks)\\.ts))|\\.github/workflows/(ci|realworld)\\.yaml)$";
      pass_filenames = false;
      language = "system";
    };

    # The app build and the Pages deployment publish the same directory. Cheap and whole-repo, so it
    # runs on any change to the files it reads; `Pre-Commit (gates)` runs it on every CI run.
    a-pages-config = {
      enable = true;
      name = "Cloudflare Pages configuration";
      entry = validator "scripts/validate/pages-config.sh";
      files = "^(wrangler\\.jsonc|packages/app/(vite\\.config\\.ts|package\\.json|public/_(headers|redirects))|scripts/(ci/build-pwa|validate/pages-config)\\.sh|\\.github/workflows/pwa-pages(-v5)?\\.yaml)$";
      pass_filenames = false;
      language = "system";
    };

    # The hosted app's origin has one owner (the kernel's hosted-app module) and every build route asks one script for
    # it; a second literal would pair phones to one app and read the catalog from another. It evaluates the nix
    # build scripts (nix/ferretry.nix), so it needs `nix` from the devshell PATH: a bun-script entry keeps it.
    a-hosted-app-origin = {
      enable = true;
      name = "Hosted app origin";
      entry = bun-script "scripts/validate/hosted-app-origin.sh";
      files = "^(packages/.*|scripts/(ci/(hosted-app-origin|sign-pwa-release|verify-pwa-release|check-pwa-release)|release/compile|validate/hosted-app-origin)\\.sh|nix/ferretry\\.nix|\\.github/workflows/.*\\.ya?ml)$";
      pass_filenames = false;
      language = "system";
    };

    # The try-build switch (one-hour pairing codes, a red banner) is set by the try build and by nothing
    # else: no release, preview, nix or CI route may be able to set it.
    a-try-instance = {
      enable = true;
      name = "Try-build switch";
      entry = validator "scripts/validate/try-instance.sh";
      files = "^(packages/.*|scripts/(ci/.*|release/.*|validate/try-instance)\\.(sh|ts)|nix/.*|\\.releaserc\\.ya?ml|\\.github/workflows/.*\\.ya?ml)$";
      pass_filenames = false;
      language = "system";
    };

    # Only main can tag, publish a release, touch Casks/ or run semantic-release; the 5.0 preview deploys from
    # rebuild/preview alone. A tag is not a branch, so every link of the release chain is held to the ref.
    a-release-guards = {
      enable = true;
      name = "Release guards";
      entry = validator "scripts/validate/release-guards.sh";
      files = "^(\\.releaserc\\.yaml|\\.github/workflows/.*\\.ya?ml|scripts/validate/release-guards\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    # A change to what `bun install` reads, committed without a recorded dependency hash, otherwise fails
    # only ten minutes into Quick Checks' Nix build. This asks Nix for nix/ferretry.nix's own
    # `installDigest` and looks it up in nix/bun-deps.hashes.d/. It needs `nix` and `jq` from
    # the devshell PATH (the same Nix that runs the build), which a bun-script entry keeps, and it runs
    # in seconds. The files regex is only a trigger, so it is deliberately broad: any manifest, the
    # lockfile, anything vendored, all of nix/.
    a-bun-deps-hash = {
      enable = true;
      name = "Bun install digest pin";
      entry = bun-script "scripts/validate/bun-deps-hash.sh";
      files = "^(bun\\.lock|flake\\.(nix|lock)|nix/.*|scripts/validate/bun-deps-hash\\.sh|(.*/)?package\\.json|(.*/)?vendor/.*)$";
      pass_filenames = false;
      language = "system";
    };

    # The devshell is built from a small folder of the files it depends on (scripts/local/devshell-source.sh, the
    # list's one owner), so a new worktree does not copy the whole repository into /nix/store. This evaluates the
    # shell from that folder and from the repository and fails when they differ: a nix file that starts reading
    # anything outside the list is red here, never a silently stale shell. Needs `nix` (bun-script keeps the PATH).
    a-devshell-inputs = {
      enable = true;
      name = "Devshell input list";
      entry = bun-script "scripts/validate/devshell-inputs.sh";
      files = "^(flake\\.(nix|lock)|nix/.*|\\.envrc|scripts/local/devshell-source\\.sh|scripts/validate/devshell-inputs\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    # The hosted relay is the one subsystem whose configuration meets its code only in production:
    # no test reads a wrangler config or a workflow's shell. Includes the adapter sources because
    # the gate cross-checks the routes and Durable Object classes they declare against the two.
    a-relay-config = {
      enable = true;
      name = "Hosted relay configuration";
      entry = validator "scripts/validate/relay-config.sh";
      # Both ends import the same source default, and the release compiler is deliberately included
      # so a per-build define cannot return while Nix remains direct-only.
      files = "^(packages/plugins/(connections|catalogs)/worker/.*|scripts/(ci/(relay-directory-origin|relay-bundle-fingerprint|build-checks|quick|quick-part|setup)|local/setup|release/compile|validate/relay-config)\\.sh|\\.github/workflows/(ci|relay-hosted|link-store-hosted|cd|pwa-pages)\\.yaml)$";
      pass_filenames = false;
      language = "system";
    };

    # An unbound `fetch` stored on an object throws "Illegal invocation" the first time it is
    # invoked as a member, and no suite that injects a fetcher can see it — an injected plain
    # function does not care what its receiver is. It has shipped twice, both times as every paired
    # daemon reading unreachable at once, so the shape is refused at the point it is written rather
    # than defended against at each call site.
    a-fetch-binding = {
      enable = true;
      name = "App fetch binding";
      entry = validator "scripts/validate/fetch-binding.sh";
      files = "^(packages/(app/src|core/[^/]+/app|plugins/[^/]+/app)/.*\\.tsx?|scripts/validate/fetch-binding\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    # The 5.0 checks (redesign §7.9) through their one entry, scripts/gen/check.ts: the import, graph,
    # manifest, guarantee, host-file and no-compat rules over the whole workspace. Whole-tree, so it runs on
    # any source, manifest or generator change. See scripts/validate/rebuild-checks.sh.
    a-rebuild-checks = {
      enable = true;
      name = "Ferretry 5.0 checks";
      entry = bun-script "scripts/validate/rebuild-checks.sh";
      files = "^(packages/.*|scripts/(gen|validate)/.*|(.*/)?ports-pending/.*|config/store-schemas\\.tsv|release\\.json|docs/rebuild/guarantees\\.tsv|docs/rebuild/after-merge\\.json|package\\.json)$";
      pass_filenames = false;
      language = "system";
    };

    a-no-legacy-state = {
      enable = true;
      name = "No legacy package state";
      entry = validator "scripts/validate/no-legacy-state.sh";
      files = "^(packages/.*|scripts/validate/no-legacy-state\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    # Runs on EVERY file rather than a subset, and scans the whole tree rather than the staged paths:
    # a marker reaches `main` through the file somebody was not looking at. `docs/grants.md` shipped
    # with three of them behind eleven green checks, one of which treefmt had rewritten into valid
    # Markdown. Teaching documents that must quote a shape declare an exact path and reason in the
    # gate's allowlist; everything else is damage — see the script for both populations.
    a-conflict-markers = {
      enable = true;
      name = "No conflict markers";
      entry = validator "scripts/validate/conflict-markers.sh";
      files = ".*";
      pass_filenames = false;
      language = "system";
    };

    # An `fy-render` block renders an illustration in ONE surface — an assistant's own transcript
    # message — and is inert everywhere else in the app by a defaulted-off prop. In a durable file it
    # is not inert, it is wrong: a diagram in a document is an ordinary fenced block in that
    # document's own format. Runs on EVERY file and scans the whole tree, for the same reason the
    # conflict-markers gate does — the opener reaches `main` through the file nobody was looking at.
    # The three files that must SHOW the syntax to teach it are exempt by exact path; see
    # scripts/validate/no-fy-render-in-docs.sh and docs/fy-render.md.
    # Test code never kills by pattern. Suites run from inside live agents' panes, and `pkill -f`
    # matches a regular expression against every command line on the machine — the live tmux server's
    # included. Teardowns kill by pid or by an exact `-S <own temp socket>` argv; see
    # scripts/validate/no-pattern-kill.sh.
    a-no-pattern-kill = {
      enable = true;
      name = "No pattern kills in test code";
      entry = validator "scripts/validate/no-pattern-kill.sh";
      files = "(^|/)(tests|scripts/test)/";
      pass_filenames = false;
      language = "system";
    };

    # A test file that runs cases concurrently never hands a pending promise to `.rejects` / `.resolves`: Bun 1.4.4 spins the
    # event loop inside those matchers and loses a child's pipe close. `settled()` waits first. See
    # scripts/validate/settle-before-match.ts; goes with the Bun 1.5.0 bump.
    a-settle-before-match = {
      enable = true;
      name = "Settle before match in concurrent tests";
      entry = validator "scripts/validate/settle-before-match.sh";
      files = "(\\.test\\.tsx?$|^scripts/validate/settle-before-match[^/]*$|^packages/core/kernel/testing/settled\\.ts$)";
      pass_filenames = false;
      language = "system";
    };

    # Integration and SIT tests never name a fixed port: five parallel streams per CI job collided on 7489, and a literal
    # 7431/7457/7458/7461/7616/7617 can name a real daemon on a dev box. They serve on port 0 and read the port back; see
    # scripts/validate/integration-fixed-ports.sh and its allow list.
    a-integration-fixed-ports = {
      enable = true;
      name = "No fixed ports in integration and SIT tests";
      entry = validator "scripts/validate/integration-fixed-ports.sh";
      files = "(^|/)tests/(integration|sit)/|^scripts/validate/integration-fixed-ports\\.(sh|allow)$";
      pass_filenames = false;
      language = "system";
    };

    # The browser's own `<select>` stays out of the app: every list choice is a SelectBox (drawn by the app, searchable, a
    # centred dialog on a phone). Reports while the r11 S3a-S3f adoption PRs land, then fails; see
    # scripts/validate/no-native-select.sh.
    a-no-native-select = {
      enable = true;
      name = "No native select in product code";
      entry = validator "scripts/validate/no-native-select.sh";
      files = "^(packages/(app/src|core/[^/]+/app|plugins/[^/]+/app)/.*\\.tsx|scripts/validate/no-native-select\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    # A keyboard focus ring is drawn inside its control, never outside it (an outward outline-offset is cut by any overflow
    # ancestor). Reports until r11-3's gate flips it; see scripts/validate/no-outset-focus.sh.
    a-no-outset-focus = {
      enable = true;
      name = "No outward focus ring offset in CSS";
      entry = validator "scripts/validate/no-outset-focus.sh";
      files = "^(packages/.*\\.css|scripts/validate/no-outset-focus\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    # A selected or current item never carries an accent bar down its side, which looks like machine-made ornament; it reads by
    # fill and weight. Scans every stylesheet; the ledger lists the style files whose bar an open r11 unit still owns. See
    # scripts/validate/no-accent-side-bar.sh.
    a-no-accent-side-bar = {
      enable = true;
      name = "No accent side bar on a selected item";
      entry = validator "scripts/validate/no-accent-side-bar.sh";
      files = "(\\.css|scripts/validate/no-accent-side-bar[^/]*)$";
      pass_filenames = false;
      language = "system";
    };

    # A third harness must never quietly get Claude's paths, flags or parser: outside the two harness plugins no code names the
    # shipped harnesses as a closed set (a union, an array, `KnownHarnessKey`, a harness-named `=== 'codex'`). A ledger holds what
    # the runtimes plan U4b has not swept yet and only shrinks. See scripts/validate/no-closed-harness.sh.
    a-no-closed-harness = {
      enable = true;
      name = "No closed harness set outside the harness plugins";
      entry = validator "scripts/validate/no-closed-harness.sh";
      files = "^(packages/.*\\.tsx?|scripts/validate/no-closed-harness[^/]*)$";
      pass_filenames = false;
      language = "system";
    };

    # What a harness does inside Runtimes is its plugin's kit, never a 'claude' or 'codex' string in Runtimes' daemon (E-276). A named,
    # shrinking list holds what is not moved yet. See scripts/validate/no-harness-literal.sh.
    a-no-harness-literal = {
      enable = true;
      name = "No harness literal in the Runtimes daemon";
      entry = validator "scripts/validate/no-harness-literal.sh";
      files = "^(packages/plugins/runtimes/daemon/.*\\.tsx?|scripts/validate/no-harness-literal[^/]*)$";
      pass_filenames = false;
      language = "system";
    };

    # A busy mark is the shared `Spinner`: themed per style and, for a wait, held back by the one 300 ms loader threshold.
    # A lucide icon with `animate-spin` is neither. See scripts/validate/no-stray-spinner.sh.
    a-no-stray-spinner = {
      enable = true;
      name = "No stray spinner";
      entry = validator "scripts/validate/no-stray-spinner.sh";
      files = "^(packages/(app/src|core/[^/]+/app|plugins/[^/]+/app)/.*\\.(tsx?|jsx?)|scripts/validate/no-stray-spinner\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    # Daemon code holds exactly the synchronous file calls its ledger declares. The daemon's main thread
    # answers every client, and on 2026-11-05 it stalled up to 61.9 s while swap saturated the disk; a sync
    # call holds every client for as long as the disk takes. See scripts/validate/no-sync-io.sh and
    # scripts/validate/sync-io-allowlist.txt.
    a-no-sync-io = {
      enable = true;
      name = "Daemon code declares every synchronous IO call";
      entry = validator "scripts/validate/no-sync-io.sh";
      files = "^(packages/(core/kernel/host|core/[^/]+/daemon|plugins/[^/]+/daemon)/.*\\.ts|scripts/validate/(no-sync-io\\.(sh|ts)|sync-io-allowlist\\.txt))$";
      pass_filenames = false;
      language = "system";
    };

    # Daemon code holds exactly the reads that grow with history its ledger declares: a whole-store walk, a whole-file read,
    # a json document with no `maxBytes` and a sqlite query with no LIMIT cost more every day, free on a test home and an
    # outage at 10k ferrets / 8,400 tasks / 66k transcripts. See scripts/validate/no-unbounded.sh and
    # each package's `unbounded-ledger.txt`; scripts/test/scale-home builds the home the scale acceptances run on.
    a-no-unbounded = {
      enable = true;
      name = "Daemon code declares every unbounded read";
      entry = validator "scripts/validate/no-unbounded.sh";
      files = "^(packages/.*(\\.ts|/unbounded-ledger\\.txt)|scripts/validate/no-unbounded\\.(sh|ts))$";
      pass_filenames = false;
      language = "system";
    };

    # No product code parses YAML with a reader of its own unless the ledger says why it is safe. One long
    # string aliased many times made `Bun.YAML.parse` of a 256 KiB gate.yaml cost 2.3 s and 5.4 GB at every
    # boot; the shared bounded reader (@ferretry/std/yaml) refuses it in one pass. See scripts/validate/no-raw-yaml.sh and
    # scripts/validate/raw-yaml-allowlist.txt.
    a-no-raw-yaml = {
      enable = true;
      name = "Product code reads YAML only through the bounded reader";
      entry = validator "scripts/validate/no-raw-yaml.sh";
      files = "^(packages/.*\\.([cm]?[jt]s|[jt]sx)|scripts/validate/(no-raw-yaml\\.(sh|ts)|raw-yaml-allowlist\\.txt))$";
      pass_filenames = false;
      language = "system";
    };

    # A dead-code keep marker (`@pending`, `@public`, a knip `ignore`, any other knip setting that keeps code
    # alive) must name an open gap of a pending port, a kept guarantee row, a declared surface or an
    # ALLOWED_KNIP reason, so the knip gates cannot be quieted by a tag. A package.json change can make a
    # package a subsystem, so it runs here too.
    # See scripts/validate/pending-tags.sh.
    a-pending-tags = {
      enable = true;
      name = "Dead-code keep markers name an open fact";
      entry = validator "scripts/validate/pending-tags.sh";
      files = "^((.*/)?package\\.json|packages/.*\\.(ts|tsx|mts)|(.*/)?knip(\\.production)?\\.(json|ts)|(.*/)?ports-pending/.*|docs/rebuild/guarantees\\.tsv|scripts/validate/(pending-tags(\\.test)?\\.(sh|ts)|ports-pending\\.ts|guarantees\\.ts)|scripts/gen/lib/(workspace|imports|pending-files|knip-config)\\.ts)$";
      pass_filenames = false;
      language = "system";
    };

    # A comment, a doc paragraph or a test title gives the reason, not who said it and when. Runs on EVERY file and
    # reads the whole tree; the files still to rewrite are named in scripts/validate/no-owner-dates-allowlist.txt, a list
    # that only shrinks. See scripts/validate/no-owner-dates.sh.
    a-no-owner-dates = {
      enable = true;
      name = "Comments give the reason, not who said it and when";
      entry = validator "scripts/validate/no-owner-dates.sh";
      files = ".*";
      pass_filenames = false;
      language = "system";
    };

    a-no-fy-render-in-docs = {
      enable = true;
      name = "No fy-render fences in durable files";
      entry = validator "scripts/validate/no-fy-render-in-docs.sh";
      files = ".*";
      pass_filenames = false;
      language = "system";
    };

    # `docs/fy-render.md` and `docs/reference-standard.md` say where the code is; a path that was moved or deleted
    # turns such a sentence into a trap. Every path they name must be a tracked path. Runs on EVERY file and reads the
    # whole tree, because the file whose move breaks a document is never the document. See scripts/validate/doc-paths.sh.
    a-doc-paths = {
      enable = true;
      name = "Contract documents name tracked paths";
      entry = validator "scripts/validate/doc-paths.sh";
      files = ".*";
      pass_filenames = false;
      language = "system";
    };

    # Every app half's `app/lazy.ts` is one helper copied byte for byte: a half cannot import another
    # package's app files, and a drifted copy can bring back the thrown-promise suspension that hung
    # `act` on a cold machine. See scripts/validate/lazy-component-copies.sh.
    a-lazy-component-copies = {
      enable = true;
      name = "app/lazy.ts copies are identical";
      entry = validator "scripts/validate/lazy-component-copies.sh";
      files = "^(packages/[^/]+/[^/]+/app/lazy\\.ts|scripts/validate/lazy-component-copies\\.sh)$";
      pass_filenames = false;
      language = "system";
    };

    a-enforce-exec = {
      enable = true;
      name = "Executable shell scripts";
      entry = validator "scripts/validate/executable-shells.sh";
      files = "(.*\\.sh|^scripts/host/ferretry-loopback-firewall)$";
      pass_filenames = false;
      language = "system";
    };

    a-commit-msg = {
      enable = true;
      name = "Conventional commit";
      entry = validator "scripts/validate/commit-msg.sh";
      stages = [ "commit-msg" ];
      pass_filenames = true;
      language = "system";
    };

    # A pushed branch must contain its base's tip (owner, 2026-11-16: agents always rebase before pushing).
    # See scripts/validate/pre-push-fresh.sh; FY_ALLOW_BEHIND_PUSH=1 pushes anyway.
    a-pre-push-fresh = {
      enable = true;
      name = "Pushed branch contains its base";
      entry = validator "scripts/validate/pre-push-fresh.sh";
      stages = [ "pre-push" ];
      always_run = true;
      pass_filenames = false;
      language = "system";
    };

    # The repo is public, so nothing of a person's own files may reach it: an ADDED line that equals a line of their agent
    # instructions, settings, hooks or shell start files is refused. Two hooks, one script: the staged change at commit time, and
    # every commit about to leave at push time (a commit made by plumbing or with hooks off is caught there). No-op on a computer
    # without those files (CI, a server). See scripts/validate/no-home-content.sh; FY_HOME_CONTENT_OK=<path>:<line> lets one line pass.
    a-no-home-content = {
      enable = true;
      name = "No line of a person's own files in the repo";
      entry = validator "scripts/validate/no-home-content.sh --staged";
      verbose = true; # a warning (a login or runtime name) is shown even when the hook passes
      always_run = true;
      pass_filenames = false;
      language = "system";
    };

    # The message of a commit is public too: its lines must not equal a line of a person's own files either (commit-msg stage).
    a-no-home-content-msg = {
      enable = true;
      name = "No line of a person's own files in a commit message";
      entry = validator "scripts/validate/no-home-content.sh --message-file";
      verbose = true;
      stages = [ "commit-msg" ];
      pass_filenames = true;
      language = "system";
    };

    a-no-home-content-push = {
      enable = true;
      name = "No line of a person's own files in a pushed commit";
      entry = validator "scripts/validate/no-home-content.sh --pre-push-env";
      verbose = true;
      stages = [ "pre-push" ];
      always_run = true;
      pass_filenames = false;
      language = "system";
    };

    a-git-hooks-worktree = {
      enable = true;
      name = "Worktree commit linting";
      entry = hook-proof "${gitHooks.launchers} ${packages.pre-commit}";
      files = "^(flake\\.nix|nix/git-hooks\\.nix|nix/git-hooks/.*)$";
      pass_filenames = false;
      language = "system";
    };

    a-shellcheck = {
      enable = true;
      name = "Shellcheck";
      # `-x -P .`: follow a `# shellcheck source=<repo path>` directive from the repository root. Without it a sourced file is
      # only found when it lands in the SAME batch of files pre-commit hands shellcheck, so adding or removing any .sh file moved
      # the batch boundary and turned scripts/validate/typecheck.sh red (SC1091) with no change to it.
      entry = "${packages.shellcheck}/bin/shellcheck -x -P .";
      files = "(.*\\.sh|^scripts/host/ferretry-loopback-firewall)$";
      pass_filenames = true;
      language = "system";
    };

    a-biome = {
      enable = true;
      name = "Biome lint";
      entry = bun-tool "biome lint --no-errors-on-unmatched";
      files = "(^biome\\.json$|\\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$)";
      pass_filenames = true;
      language = "system";
    };

    a-deadcode = {
      enable = true;
      name = "Knip repository dead code";
      entry = bun-tool "knip --config knip.ts";
      files = "((^|/)package\\.json$|(^|/)tsconfig\\.json$|(^|/)knip\\.json$|^knip\\.ts$|^scripts/gen/lib/knip-config\\.ts$|\\.(ts|tsx)$)";
      pass_filenames = false;
      language = "system";
    };

    a-deadcode-production = {
      enable = true;
      name = "Knip production dead code";
      entry = bun-tool "knip --config knip.production.ts";
      files = "((^|/)package\\.json$|(^|/)tsconfig\\.json$|(^|/)knip\\.production\\.json$|^knip\\.production\\.ts$|^scripts/gen/lib/knip-config\\.ts$|\\.(ts|tsx)$)";
      pass_filenames = false;
      language = "system";
    };

    typecheck = {
      enable = true;
      name = "TypeScript typecheck";
      entry = bun-script "scripts/validate/typecheck.sh";
      files = "((^|/)package\\.json$|(^|/)tsconfig\\.json$|\\.(ts|tsx|mts|cts)$)";
      pass_filenames = false;
      language = "system";
    };

  };
}
