# `fyd-tmux`: the tmux Ferretry ships beside `fyd`, so every Claude Code and Codex ferret runs in ONE known tmux on every
# system instead of the 3.2 to 3.8 the system happens to bring (below 3.7 a known crash can end every session at once).
#
# It is nixpkgs' OWN tmux (the pin this repository's integration tier runs every day, nix/env.nix), built STATIC through
# `pkgsStatic`, so there is no second source to keep: whoever moves the nixpkgs pin moves this too. Three things differ:
#
#   - WITHOUT systemd support. tmux built with it (Debian's and Ubuntu's) moves every new pane into a `tmux-spawn-*.scope`
#     of its own, and about once in 100 starts that undoes the ferret's own group (no memory limit, cannot be ended). A
#     static build has no libsystemd to link, and `scripts/test/own-tmux/group-rig.sh --expect clean` proves it.
#   - TERMINAL DESCRIPTIONS COMPILED IN (ncurses `--with-fallbacks`). A static program looks for terminfo in folders that
#     differ by system; the system's folders still come first (nixpkgs' static ncurses already names the FHS ones), and the
#     entries below answer when none has the TERM a person attaches from.
#   - The program is named `fyd-tmux` and carries the three licence texts it is built from (`share/doc/fyd-tmux`).
{ pkgs }:
let
  inherit (pkgs) lib;
  static = pkgs.pkgsStatic;
  fallbacks = [
    "xterm-256color"
    "xterm"
    "tmux-256color"
    "tmux"
    "screen-256color"
    "screen"
    "ghostty"
    "xterm-ghostty"
    "xterm-kitty"
    "alacritty"
    "foot"
    "linux"
    "vt100"
  ];
  ncurses = static.ncurses.overrideAttrs (old: {
    configureFlags = old.configureFlags ++ [ "--with-fallbacks=${lib.concatStringsSep "," fallbacks}" ];
  });
  tmux = static.tmux.override {
    inherit ncurses;
    withSystemd = false;
    withUtempter = false;
  };
in
pkgs.runCommand "fyd-tmux-${tmux.version}"
  {
    # Reading the answer of the program itself is the test: the version, and that nothing is dynamic.
    meta = {
      description = "The static tmux Ferretry runs its ferrets in";
      license = lib.licenses.isc;
      mainProgram = "fyd-tmux";
      platforms = lib.platforms.linux;
    };
  }
  ''
    mkdir -p "$out/bin" "$out/share/doc/fyd-tmux/sources"
    cp ${tmux}/bin/tmux "$out/bin/fyd-tmux"
    "$out/bin/fyd-tmux" -V | grep -F "tmux ${tmux.version}"
    # tmux, libevent, ncurses and utf8proc ship their licence in the source; musl's is COPYRIGHT.
    cp ${tmux.src}/COPYING "$out/share/doc/fyd-tmux/LICENSE-tmux"
    cp ${static.utf8proc.src}/LICENSE.md "$out/share/doc/fyd-tmux/LICENSE-utf8proc"
    tar -xzf ${static.libevent.src} --wildcards '*/LICENSE' -O > "$out/share/doc/fyd-tmux/LICENSE-libevent"
    tar -xzf ${static.ncurses.src} --wildcards '*/COPYING' -O > "$out/share/doc/fyd-tmux/LICENSE-ncurses"
    tar -xzf ${static.musl.src} --wildcards '*/COPYRIGHT' -O > "$out/share/doc/fyd-tmux/LICENSE-musl"
    for f in "$out"/share/doc/fyd-tmux/LICENSE-*; do test -s "$f"; done
    rmdir "$out/share/doc/fyd-tmux/sources"
  ''
