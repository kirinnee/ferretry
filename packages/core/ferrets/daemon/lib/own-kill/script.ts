/**
 * Ferretry's own `pkill` and `killall` for a ferret: two names, ONE `sh` text, that end only the processes of the
 * ferret's own systemd slice and say what they left.
 *
 * WHY. A ferret asked to "clean up" ran `pkill -f nothing` and ended other ferrets' processes. The real `pkill` judges the
 * whole machine. These judge each MATCH: they ask the real `pgrep` which processes match, look at each one's own
 * cgroup, and send the signal only to those in this ferret's slice (`<product>_fleet-<escaped id>.slice`, the step
 * Terminals makes, compared as one WHOLE path step). Who the ferret is comes from this script's OWN cgroup, never from an
 * environment variable (a ferret can change those).
 *
 * WHAT IT NEVER SENDS A SIGNAL TO, although it is the ferret's own: this script, its helpers and the shells above it
 * (not counted and not said, or every `pkill -f vite` would report the shell that typed it); the harness, found from the
 * GROUP (the harness scope's oldest process, whatever started this script: a terminal, a background job) and what the
 * harness runs for itself (every direct child of the harness that is not a shell, and all below it: MCP servers, the
 * `fy mcp serve`); every `tmux: server`; and this home's daemon (its pid and start time are written in).
 *
 * WHAT IT DOES NOT PROMISE. It stops accidents, not intent: `/usr/bin/pkill` by its path, `sudo`, `kill $(pgrep …)`,
 * `systemctl`, `tmux kill-server` and docker are untouched, and a new shell whose profile rebuilds `PATH` finds the real one.
 * See docs/ferret-limits.md ("pkill and killall").
 *
 * THE OPTIONS ARE AN EXACT ALLOW-LIST. Anything else, a shortened long option included, is refused by name and nothing is
 * sent: options that change what `pgrep` prints (`-c`, `-l`, `-a`, `-d`, `-w`), turn the choice round (`-v`, `--inverse`,
 * `--cgroup`, `--ns`) or pick "the newest of all" (`-n`, `-o`) have no honest meaning in a judge-the-matches script.
 * Pure: the text is built from its arguments; the `seams` are function arguments, never environment switches.
 */

/** Where the script looks, and the facts the daemon writes into it. Defaults are the real machine. */
export interface OwnKillSeams {
  /** The fleet slice's stem, for example `ferretry_fleet`: a ferret's step is `<stem>-<escaped id>.slice`. */
  readonly stem: string;
  /** The scope prefix Terminals gives a ferret's harness and terminals, for example `ferretry-agent`. */
  readonly scopePrefix: string;
  /** Where one process's cgroup file is: `<before><pid or self><after>`. Real: `/proc/` and `/cgroup`. */
  readonly cgroupFile?: { readonly before: string; readonly after: string };
  /** The cgroup file system's root. Real: `/sys/fs/cgroup`. */
  readonly cgroupRoot?: string;
  /** This home's daemon, as it was when the file was written; spared by number AND start time. */
  readonly daemon?: { readonly pid: number; readonly start: string };
}

const REAL_CGROUP_FILE = { before: '/proc/', after: '/cgroup' } as const;
const REAL_CGROUP_ROOT = '/sys/fs/cgroup';

/** One `sh` word: always single-quoted, so a path with a space or a quote stays one word. */
const shellWord = (value: string): string => `'${value.split("'").join(`'\\''`)}'`;

/** The signal names a `kill` knows are letters and digits only (a `+` for `RTMIN+1`). */
const SAFE_SEAM = /^[\x20-\x7e]*$/u;

/** The text of both files (they differ only in the name they are called by). */
export function ownKillScript(seams: OwnKillSeams): string {
  const file = seams.cgroupFile ?? REAL_CGROUP_FILE;
  const root = seams.cgroupRoot ?? REAL_CGROUP_ROOT;
  for (const value of [seams.stem, seams.scopePrefix, file.before, file.after, root])
    if (!SAFE_SEAM.test(value) || /[\n\r]/u.test(value))
      throw new Error('own-kill: a seam holds an unprintable character');
  const daemonPid = seams.daemon === undefined ? '' : String(Math.trunc(seams.daemon.pid));
  const daemonStart = seams.daemon === undefined ? '' : seams.daemon.start.replace(/[^0-9]/gu, '');
  return SCRIPT.replaceAll('@{', '${')
    .replaceAll('%STEM%', shellWord(seams.stem))
    .replaceAll('%AGENT%', shellWord(seams.scopePrefix))
    .replaceAll('%CGBEFORE%', shellWord(file.before))
    .replaceAll('%CGAFTER%', shellWord(file.after))
    .replaceAll('%CGROOT%', shellWord(root))
    .replaceAll('%DPID%', shellWord(daemonPid))
    .replaceAll('%DSTART%', shellWord(daemonStart));
}

// `@{` is `${` (so this file needs no escaping inside a template literal); a `$` followed by anything else is plain.
const SCRIPT = String.raw`#!/bin/sh
# Written by Ferretry for this ferret. pkill and killall that send a signal only to this ferret's own processes.
# Not a security boundary: it stops accidents. /usr/bin/pkill, sudo, kill, systemctl and tmux kill-server still work.
name=@{0##*/}
here=@{0%/*}
set -f
STEM=%STEM%
AGENT=%AGENT%
CGBEFORE=%CGBEFORE%
CGAFTER=%CGAFTER%
CGROOT=%CGROOT%
DPID=%DPID%
DSTART=%DSTART%

say() { printf '%s\n' "$*" >&2; }
refuse() { say "$name: $1 Nothing was sent."; exit 2; }
case $name in pkill|killall) ;; *) say "ferretry: this file is called pkill or killall, not $name."; exit 2 ;; esac

# ---- reading /proc the way the kernel writes it: read -r, printf, quoted compares ----
stat_of() { # $1 pid -> ST_STATE ST_PPID ST_START ; 1 when it is gone or unreadable
  ST_STATE=
  ST_PPID=
  ST_START=
  { IFS= read -r _l < "/proc/$1/stat"; } 2>/dev/null || return 1
  _r=@{_l##*) }
  [ "$_r" != "$_l" ] || return 1
  set -- $_r
  [ $# -ge 20 ] || return 1
  ST_STATE=$1
  ST_PPID=$2
  shift 19
  ST_START=$1
  return 0
}
comm_of() { COMM=; { IFS= read -r COMM < "/proc/$1/comm"; } 2>/dev/null || COMM=; }
is_shell() { case $COMM in sh|bash|zsh|dash|ash|ksh|mksh|fish|csh|tcsh|nu|pwsh) return 0 ;; esac; return 1; }
cg_of() { # $1 pid or self -> _cg ; 1 when unreadable
  _cg=
  _f="$CGBEFORE$1$CGAFTER"
  [ -r "$_f" ] || return 1
  { while IFS= read -r _l; do case $_l in 0::*) _cg=@{_l#0::} ;; esac; done < "$_f"; } 2>/dev/null
  [ -n "$_cg" ]
}

# ---- who this ferret is: this script's own slice step, from its own cgroup ----
nogroup() {
  say "$name: this ferret has no group of its own on this computer (limits are off, this is not Linux, or tmux moved it out; fy doctor says which), so nothing was sent. If a process really has to end, name its number to the person and ask."
  exit 1
}
cg_of self || nogroup
case $_cg in */"$STEM"-*) ;; *) nogroup ;; esac
_rest=@{_cg#*/"$STEM"-}
_step=@{_rest%%/*}
case $_step in ?*.slice) ;; *) nogroup ;; esac
case $_step in *[!A-Za-z0-9_:.\\]*) nogroup ;; esac
[ "$_step" != "browser.slice" ] || nogroup
OWN="$STEM-$_step"
SLICEPATH=@{_cg%%"/$OWN"*}/$OWN

# ---- the real pgrep: on the PATH, without this file's own folder ----
PGREP=
_old=$IFS
IFS=:
for _d in $PATH; do
  [ -n "$_d" ] || continue
  [ "$_d" != "$here" ] || continue
  if [ -f "$_d/pgrep" ] && [ -x "$_d/pgrep" ]; then PGREP=$_d/pgrep; break; fi
done
IFS=$_old
if [ -z "$PGREP" ]; then say "$name: there is no pgrep on the PATH, so nothing was sent."; exit 1; fi

# ---- arguments: an exact allow-list ----
SIG=TERM
PATTERN=
HAVEPAT=
DROP=" "
QUIET=
REGEX=
ICASE=
USERNAME=
need=
dd=
i=0
bad() {
  case $1 in
    -[uUgGPtsr]?*|--[a-z]*=*) refuse "'$1' is written as one word: write the option and its value as two words (for example -u root, --signal KILL)." ;;
  esac
  refuse "the option $1 is not offered here (it would change what is chosen, or what pgrep prints)."
}
signal_token() { # $1 = text after the dash -> sets SIG, returns 0 when it is a signal
  case $1 in
    ''|*[!0-9]*) ;;
    *) SIG=$1; return 0 ;;
  esac
  case $1 in
    [A-Z][A-Z0-9+]*) case $1 in ?) return 1 ;; esac; SIG=$1; return 0 ;;
  esac
  return 1
}
if [ "$name" = pkill ]; then
  for a in "$@"; do
    i=$((i+1))
    if [ -n "$need" ]; then
      [ "$need" = sig ] && { SIG=$a; DROP="$DROP$i "; }
      need=
      continue
    fi
    if [ -n "$dd" ]; then
      [ -z "$HAVEPAT" ] || refuse "only one pattern is accepted."
      PATTERN=$a; HAVEPAT=1; DROP="$DROP$i "
      continue
    fi
    case $a in
      --) dd=1; DROP="$DROP$i " ;;
      -f|-x|-i|--full|--exact|--ignore-case) ;;
      -u|-U|-g|-G|-P|-t|-s|-r|--euid|--uid|--pgroup|--group|--parent|--session|--terminal|--runstates) need=keep ;;
      --signal) need=sig; DROP="$DROP$i " ;;
      -[fxi][fxi]|-[fxi][fxi][fxi]) ;;
      -[0-9]*|-[A-Z]?*) signal_token @{a#-} || bad "$a"; DROP="$DROP$i " ;;
      -*) bad "$a" ;;
      *) [ -z "$HAVEPAT" ] || refuse "only one pattern is accepted."; PATTERN=$a; HAVEPAT=1; DROP="$DROP$i " ;;
    esac
  done
  [ -z "$need" ] || refuse "an option is missing its value."
  [ -n "$HAVEPAT" ] || [ $# -gt 0 ] || refuse "a pattern is needed."
  n=$#; i=0
  while [ $i -lt $n ]; do
    i=$((i+1)); a=$1; shift
    case "$DROP" in *" $i "*) ;; *) set -- "$@" "$a" ;; esac
  done
else
  NAMEIDX=" "
  for a in "$@"; do
    i=$((i+1))
    if [ -n "$need" ]; then
      case $need in sig) SIG=$a ;; user) USERNAME=$a ;; esac
      need=
      continue
    fi
    if [ -n "$dd" ]; then NAMEIDX="$NAMEIDX$i "; continue; fi
    case $a in
      --) dd=1 ;;
      -q|--quiet) QUIET=1 ;;
      -r|--regexp) REGEX=1 ;;
      -e|--exact) ;;
      -I|--ignore-case) ICASE=1 ;;
      -u|--user) need=user ;;
      -s|--signal) need=sig ;;
      -[0-9]*|-[A-Z]?*) signal_token @{a#-} || bad "$a" ;;
      -*) bad "$a" ;;
      *) NAMEIDX="$NAMEIDX$i " ;;
    esac
  done
  [ -z "$need" ] || refuse "an option is missing its value."
  [ "$NAMEIDX" != " " ] || refuse "a name is needed."
  n=$#; i=0
  while [ $i -lt $n ]; do
    i=$((i+1)); a=$1; shift
    case "$NAMEIDX" in *" $i "*) set -- "$@" "$a" ;; esac
  done
fi
SIG=@{SIG#SIG}
# A fixed list, checked before the first signal: dash's kill knows no SIGTERM and may not know RTMIN+1.
case $SIG in
  HUP|INT|QUIT|ABRT|KILL|USR1|USR2|PIPE|ALRM|TERM|CONT|STOP|TSTP|WINCH) ;;
  [0-9]|[0-9][0-9]) ;;
  [UGP][0-9]*) refuse "'-$SIG' is written as one word: write the option and its value as two words (for example -P 123)." ;;
  *) refuse "'$SIG' is not a signal name or number this tool sends." ;;
esac
case $USERNAME in *[!A-Za-z0-9_.-]*) refuse "that user name is not a plain name." ;; esac

# ---- who must never get a signal (not counted, not said): this script, its helpers, the shells above it ----
ANC=" "
_x=$$
_n=0
while [ -n "$_x" ] && [ "$_x" != 0 ] && [ "$_x" != 1 ] && [ $_n -lt 64 ]; do
  ANC="$ANC$_x "
  stat_of "$_x" || break
  _x=$ST_PPID
  _n=$((_n+1))
done
below_me() { # $1 pid: this script or something it started (neither counted nor said)
  _y=$1
  _m=0
  while [ -n "$_y" ] && [ "$_y" != 0 ] && [ "$_y" != 1 ] && [ $_m -lt 64 ]; do
    [ "$_y" != "$$" ] || return 0
    stat_of "$_y" || return 1
    _y=$ST_PPID
    _m=$((_m+1))
  done
  return 1
}

# ---- the harness, from the GROUP: the oldest process of EACH harness scope of this ferret's own slice ----
# A launch makes a scope named <prefix>-<id>-<8 hex>.scope (its nonce is 8 hex digits); a terminal's is <prefix>-<id>-t<8 hex>.scope.
# Only the 8-hex tail is looked at, so an id that begins with t, or one with dashes, hides nothing. After a Restart CLI an old
# scope may still hold a leftover, so every scope is a root. Entries that are 0 are processes outside our own pid namespace
# (Codex's sandbox): not visible, so not roots, and they cannot be hit either.
ROOTS=" "
_found=
_zero=
_visible=
set +f
for _d in "$CGROOT$SLICEPATH"/"$AGENT"-*.scope; do
  [ -f "$_d/cgroup.procs" ] || continue
  case @{_d##*/} in *-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f].scope) ;; *) continue ;; esac
  _found=1
  _best=
  _root=
  { while IFS= read -r _p; do
      case $_p in 0) _zero=1; continue ;; ''|*[!0-9]*) continue ;; esac
      stat_of "$_p" || continue
      _visible=1
      if [ -z "$_best" ] || [ "$ST_START" -lt "$_best" ]; then _best=$ST_START; _root=$_p; fi
    done < "$_d/cgroup.procs"; } 2>/dev/null
  # a leftover handed to systemd after a restart is no harness: the pane's process is started by tmux
  if [ -n "$_root" ] && stat_of "$_root"; then
    comm_of "$ST_PPID"
    [ "$COMM" != "tmux: server" ] || ROOTS="$ROOTS$_root "
  fi
done
set -f
# Fail closed: processes are visible in the harness scopes but none of them is a harness we can name (a tmux of another name, a stat
# that failed just then): nothing is sent, because the harness itself would be "the ferret's own" and get the signal. A scope that
# lists only 0 (Codex's own pid namespace) shows no process to name and is left alone.
if [ -z "$_found" ] || { [ "$ROOTS" = " " ] && [ -z "$_zero" ] && [ -n "$_visible" ]; }; then
  say "$name: this ferret's own harness could not be found, so nothing was sent. If a process really has to end, name its number to the person and ask."
  exit 1
fi

spared() { # $1 pid: the harness and what it runs for itself (0 = spare it)
  comm_of "$1"
  [ "$COMM" != "tmux: server" ] || return 0
  if [ -n "$DPID" ]; then
    cg_of "$1" && _mine=$_cg || _mine=
    _x=$1
    _k=0
    while [ -n "$_x" ] && [ "$_x" != 0 ] && [ "$_x" != 1 ] && [ $_k -lt 64 ]; do
      if [ "$_x" = "$DPID" ] && stat_of "$_x" && [ "$ST_START" = "$DSTART" ]; then
        # the daemon itself, or a child of it that stands in the daemon's own cgroup (a ferret's own program the chain passes
        # by way of another scope stays endable)
        [ "$_x" = "$1" ] && return 0
        cg_of "$_x" && [ "$_cg" = "$_mine" ] && return 0
        break
      fi
      stat_of "$_x" || break
      _x=$ST_PPID
      _k=$((_k+1))
    done
  fi
  # the chain from a root down to this pid, top-down in CH; a pid that is below no root is not the harness's
  CH=
  _x=$1
  _k=0
  while :; do
    CH=" $_x$CH"
    case "$ROOTS" in *" $_x "*) break ;; esac
    stat_of "$_x" || return 1
    _x=$ST_PPID
    case $_x in ''|0|1) return 1 ;; esac
    _k=$((_k+1))
    [ $_k -lt 64 ] || return 1
  done
  # H = the first process of the chain that is not a shell (a wrapper script is a shell, and may not exec). Only the shell
  # directly below H is a tool command; a program directly below H (an MCP server, the app-server) is spared with all below it.
  # npm's launcher (@openai/codex bin/codex.js, 0.170.0) turns node itself into the native binary where Node can
  # it (22.15 and later: measured on Node 24, the harness is then plain codex under the tmux server), and otherwise SPAWNS the
  # binary and stays as its parent: node -> codex (a claude launcher alike). In that second shape, when H is node or bun and the
  # next one is called codex or claude, THAT one is H, so a dev server below it can still be ended.
  _h=
  _next=
  _wrap=
  for _n in $CH; do
    if [ -n "$_h" ]; then
      if [ -n "$_wrap" ]; then
        _wrap=
        comm_of "$_n"
        case $COMM in codex*|claude*) _h=$_n; continue ;; esac
      fi
      _next=$_n
      break
    fi
    comm_of "$_n"
    if ! is_shell; then
      _h=$_n
      case $COMM in node|nodejs|bun|MainThread) _wrap=1 ;; esac
    fi
  done
  [ -n "$_h" ] || return 0
  [ -n "$_next" ] || return 0
  comm_of "$_next"
  if is_shell; then return 1; fi
  return 0
}

who_is() { # $1 pid -> WHO = own | other | nonf | gone
  WHO=gone
  cg_of "$1" || return 0
  case "/$_cg/" in *"/$OWN/"*) WHO=own; return 0 ;; esac
  case $_cg in
    */"$STEM"-*)
      _t=@{_cg#*/"$STEM"-}
      _t=@{_t%%/*}
      case $_t in
        ?*.slice) if [ "$_t" = "browser.slice" ]; then WHO=nonf; else WHO=other; fi ;;
        *) WHO=nonf ;;
      esac ;;
    *) WHO=nonf ;;
  esac
}

KEPT=0; KEPTA=0; OTHER=0; NONF=0; SENT=0; FAILED=0; MISSING=0
CAND=
judge() { # $1 = pids, one per word
  for _p in $1; do
    [ "$_p" != "$$" ] || continue
    if below_me "$_p"; then continue; fi
    stat_of "$_p" || continue
    [ "$ST_STATE" != Z ] || continue
    _st=$ST_START
    _above=
    case "$ANC" in *" $_p "*) _above=1 ;; esac
    if [ -n "$_above" ]; then
      comm_of "$_p"
      if is_shell; then continue; fi
    fi
    who_is "$_p"
    case $WHO in
      gone) ;;
      own)
        if spared "$_p"; then
          if [ -n "$_above" ]; then KEPTA=$((KEPTA+1)); else KEPT=$((KEPT+1)); fi
        elif [ -z "$_above" ]; then
          CAND="$CAND $_p:$_st"
        fi ;;
      other) OTHER=$((OTHER+1)) ;;
      *) NONF=$((NONF+1)) ;;
    esac
  done
}
matches() { # runs pgrep with the arguments given; MATCHED = the pids, or refuses everything
  _out=$(LC_ALL=C "$PGREP" "$@" 2>/dev/null); _rc=$?
  MATCHED=
  case $_rc in
    0) ;;
    1)
      # nothing matched: pgrep may say why (a name over 15 letters can never match without -f)
      _why=$(LC_ALL=C "$PGREP" "$@" 2>&1 >/dev/null)
      [ -z "$_why" ] || say "$name: $_why"
      return 0 ;;
    *) say "$name: pgrep failed, so nothing was sent."; exit 1 ;;
  esac
  for _w in $_out; do
    case $_w in ''|*[!0-9]*) say "$name: pgrep printed something unexpected, so nothing was sent."; exit 1 ;; esac
    MATCHED="$MATCHED $_w"
  done
}

kill_name() { # $1 = one name, kept whole
  _nm=$1
  set --
  [ -z "$ICASE" ] || set -- "$@" -i
  [ -z "$USERNAME" ] || set -- "$@" -u "$USERNAME"
  if [ -n "$REGEX" ]; then
    matches "$@" -- "$_nm"
  else
    case $_nm in ''|*[!A-Za-z0-9_.+@:\ -]*|-*) refuse "'$_nm' is not a plain name (use -r for a pattern)." ;; esac
    _pat=$_nm
    [ @{#_nm} -le 15 ] || _pat=@{_nm%"@{_nm#???????????????}"}
    _e=
    _s=$_pat
    while [ -n "$_s" ]; do
      _t=@{_s#?}
      _c=@{_s%"$_t"}
      _s=$_t
      case $_c in .|+) _e="$_e\\$_c" ;; *) _e="$_e$_c" ;; esac
    done
    matches "$@" -x -- "$_e"
    if [ @{#_nm} -gt 15 ]; then
      _keep=
      for _w in $MATCHED; do
        _exe=$(readlink "/proc/$_w/exe" 2>/dev/null)
        _exe=@{_exe% (deleted)}
        [ "@{_exe##*/}" = "$_nm" ] && _keep="$_keep $_w"
      done
      MATCHED=$_keep
    fi
  fi
  if [ -z "$MATCHED" ]; then
    MISSING=$((MISSING+1))
    [ -n "$QUIET" ] || say "$_nm: no process found"
    return 0
  fi
  judge "$MATCHED"
}

if [ "$name" = pkill ]; then
  if [ -n "$HAVEPAT" ]; then matches "$@" -- "$PATTERN"; else matches "$@"; fi
  judge "$MATCHED"
else
  for _arg in "$@"; do kill_name "$_arg"; done
fi

# ---- send: number and start time read first, again right before each signal ----
for _c in $CAND; do
  _p=@{_c%%:*}; _st=@{_c#*:}
  stat_of "$_p" && [ "$ST_START" = "$_st" ] || continue
  who_is "$_p"
  [ "$WHO" = own ] || continue
  if kill "-$SIG" "$_p" 2>/dev/null; then SENT=$((SENT+1)); else FAILED=$((FAILED+1)); fi
done

# ---- words ----
plural() { if [ "$1" = 1 ]; then printf '%s' "$2"; else printf '%s' "$3"; fi; }
if [ "$SENT" -gt 0 ] && [ "$FAILED" -eq 0 ] && [ "$KEPT" -eq 0 ] && [ "$OTHER" -eq 0 ] && [ "$NONF" -eq 0 ] && [ "$MISSING" -eq 0 ]; then exit 0; fi
LEFT=$((OTHER+NONF))
# the harness above this script is not said when a signal went out (every pkill -f of a common word would report it)
if [ "$SENT" -eq 0 ]; then KEPT=$((KEPT+KEPTA)); fi
if [ "$SENT" -gt 0 ] || [ "$LEFT" -gt 0 ] || [ "$KEPT" -gt 0 ] || [ "$FAILED" -gt 0 ]; then
  case $SIG in *[!0-9]*) _what=$SIG ;; *) _what="signal $SIG" ;; esac
  if [ "$SENT" -gt 0 ]; then _line="Sent $_what to $SENT of yours."; else _line="Sent $_what to none of yours."; fi
  if [ "$KEPT" -gt 0 ]; then _line="$_line Left $KEPT that $(plural "$KEPT" keeps keep) this ferret running."; fi
  if [ "$FAILED" -gt 0 ]; then _line="$_line $FAILED of yours could not be signalled."; fi
  if [ "$LEFT" -gt 0 ]; then
    _parts=
    [ "$OTHER" -eq 0 ] || _parts="$OTHER $(plural "$OTHER" "belongs to another ferret" "belong to other ferrets")"
    if [ "$NONF" -gt 0 ]; then
      [ -z "$_parts" ] || _parts="$_parts, "
      _parts="$_parts$NONF $(plural "$NONF" "is" "are") not a ferret's"
    fi
    _line="$_line Left $LEFT that $(plural "$LEFT" "is" "are") not yours: $_parts."
    _line="$_line If $(plural "$LEFT" "it" "one of them") really has to end, name its number to the person and ask."
  fi
  say "$_line"
fi
exit 1
`;
