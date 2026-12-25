/**
 * THE LOOK a ferret's plain `kill` asks before it sends anything (docs/ferret-limits.md, "kill"): one small `sh` program that is told
 * the NUMBERS of a `kill` line and says which of them carry the system. It only READS and PRINTS; it sends no signal and writes no file.
 *
 * WHY A PROGRAM AND NOT THE SHELL. A plain `kill` is a builtin of the ferret's own shell: it takes job words (`%1`) and lives in that
 * shell. The function the SessionStart hook writes therefore stays in the shell and asks this program only about the numbers, then
 * runs the real `builtin kill` for the rest, its words and their order unchanged.
 *
 * WHAT IT PROTECTS (and only these): systemd (user and system, found by what the process IS, never by the number 1); every
 * `tmux: server`; this home's daemon (number AND start time) with what it started in its own cgroup (the voice host); every
 * process in ANOTHER ferret's group (its shells, servers, tests, harness and Codex: the one group rule, shared with `pkill`, in
 * group-rule.ts); and the operand `-1`, which means everything. A process GROUP number is refused when it holds any of those.
 * What it never protects: this ferret's own group and its jobs, a person's own shell, a process in no ferret's group.
 *
 * WHEN THE GROUP CANNOT BE READ. A process whose cgroup file cannot be read is refused only if its environment names another
 * ferret's `FY_SESSION_ID`: that one value is compared with this ferret's own id and never printed or kept.
 *
 * ANSWER. Exit 0 and, per refused operand, a line `R <the word as it was written>`, then one line `M <the sentence>`. Nothing
 * refused prints nothing. Any other exit is "could not look": the caller runs the real kill and says so.
 * Pure: the text is built from its arguments; the `seams` are function arguments, never environment switches.
 */
import { applyGroupSeams, checkSeamValues, GROUP_RULE, type GroupSeams, REAL_CGROUP_FILE } from './group-rule.ts';

export type KillLookSeams = GroupSeams;

/** The most refused words the sentence names; the rest are counted ("and 90 more"). */
const KILL_LOOK_NAMED = 10;

export function killLookScript(seams: KillLookSeams): string {
  const file = seams.cgroupFile ?? REAL_CGROUP_FILE;
  checkSeamValues('kill-look', [seams.stem, file.before, file.after]);
  return applyGroupSeams(SCRIPT, seams).replaceAll('%NAMED%', String(KILL_LOOK_NAMED));
}

// `@{` is `${` (so this file needs no escaping inside a template literal); a `$` followed by anything else is plain.
const SCRIPT = String.raw`#!/bin/sh
# Written by Ferretry for this ferret. Looks and prints; it sends no signal and writes no file.
# Which of the numbers it is given does a plain kill have to leave alone? Not a security boundary: it stops accidents.
set -f
STEM=%STEM%
CGBEFORE=%CGBEFORE%
CGAFTER=%CGAFTER%
DPID=%DPID%
DSTART=%DSTART%
NL='
'
TAB=$(printf '\t')
CR=$(printf '\r')
VT=$(printf '\v')
FF=$(printf '\f')

${GROUP_RULE}
# systemd writes a dash in a unit name as \x2d
unesc() { # $1 an escaped id -> UNESC
  UNESC=
  _s=$1
  while :; do
    case $_s in
      *'\x2d'*) UNESC=$UNESC@{_s%%'\x2d'*}-; _s=@{_s#*'\x2d'} ;;
      *) UNESC=$UNESC$_s; break ;;
    esac
  done
}
strip0() { # $1 digits -> N without leading zeros (01181 is 1181 for bash)
  N=$1
  while :; do
    case $N in 0?*) N=@{N#0} ;; *) break ;; esac
  done
}
fy_id() { # $1 pid: prints the FY_SESSION_ID of its environment; the environment is never kept, shown or logged
  { tr '\0' '\n' < "/proc/$1/environ" | while IFS= read -r _e; do case $_e in FY_SESSION_ID=*) printf '%s' "@{_e#FY_SESSION_ID=}"; break ;; esac; done; } 2>/dev/null
}

own_slice || OWN=
unesc "$OWNSTEP"
OWNID=$UNESC
# A ferret with no group of its own (the Warden, which the limits do not cover; one a terminal multiplexer took out of its group) still
# has an id: its shell's environment names it, and that one value is compared, never printed.
[ -n "$OWNID" ] || OWNID=@{FY_SESSION_ID-}

# $1 pid -> WHATKIND and WHAT (what it is, for the sentence); 1 when nothing protects it
protected() {
  WHAT=
  stat_of "$1" || return 1
  [ "$ST_STATE" != Z ] || return 1
  comm_of "$1"
  case $COMM in
    systemd) WHAT=systemd; return 0 ;;
    "tmux: server") WHAT="a tmux server"; return 0 ;;
  esac
  if daemon_family "$1"; then WHAT="this computer's Ferretry daemon"; return 0; fi
  who_is "$1"
  case $WHO in
    other)
      unesc "$OTHERSTEP"
      [ "$UNESC" != "$OWNID" ] || return 1
      WHAT="ferret $UNESC"; return 0 ;;
    gone)
      _id=$(fy_id "$1")
      if [ -n "$_id" ] && [ "$_id" != "$OWNID" ]; then WHAT="ferret $_id"; return 0; fi ;;
  esac
  return 1
}

NREF=0
ITEMS=
ROWS=
refused() { # $1 the PLACE of the word in the line (1 = the first word given), $2 the number as it reads, $3 what it is
  NREF=$((NREF+1))
  ROWS="$ROWS"R" $1$NL"
  if [ $NREF -le %NAMED% ]; then ITEMS="@{ITEMS:+$ITEMS, }$2 ($3)"; fi
}

GRP=" "
GRPW=
IDX=0
for a in "$@"; do
  IDX=$((IDX+1))
  # bash's kill takes a number with blanks round it or a plus in front ("   1181" from $(ps -o ppid= ...)): read it as bash does,
  # and answer with the word as it was written
  t=$a
  while :; do
    case $t in ' '*|"$TAB"*|"$NL"*|"$CR"*|"$VT"*|"$FF"*|+*) t=@{t#?} ;; *) break ;; esac
  done
  while :; do
    case $t in *' '|*"$TAB"|*"$NL"|*"$CR"|*"$VT"|*"$FF") t=@{t%?} ;; *) break ;; esac
  done
  case $t in -*) neg=1; d=@{t#-} ;; *) neg=; d=$t ;; esac
  # zsh reads "1181-1190" as 1181: the digits at the front are the number (bash refuses such a word: asking is the safe side)
  d=@{d%%[!0-9]*}
  case $d in '') continue ;; esac
  strip0 "$d"
  n=$N
  [ "$n" != 0 ] || continue
  if [ -n "$neg" ]; then
    if [ "$n" = 1 ]; then refused "$IDX" "$t" "every process"; continue; fi
    case "$GRP" in *" $n "*) ;; *) GRP="$GRP$n " ;; esac
    GRPW="$GRPW$n $IDX $t$NL"
  elif protected "$n"; then
    refused "$IDX" "$t" "$WHAT"
  fi
done

# A process GROUP is refused when it holds anything protected: one pass over the processes for every group of the line.
if [ "$GRP" != " " ]; then
  HITS=
  # the real pgrep reads the members of one group at once (a pass over every process in sh took 460 ms at load 150): ask it for each
  # group; an answer of 0 or 1 counts, anything else (no pgrep, or one that does not know -g) sends that group to the pass over /proc
  SLOW=
  if command -v pgrep >/dev/null 2>&1; then
    for _g in $GRP; do
      _m=$(pgrep -g "$_g" 2>/dev/null)
      _c=$?
      if [ $_c -ge 2 ]; then SLOW="$SLOW$_g "; continue; fi
      for _q in $_m; do
        protected "$_q" || continue
        HITS="$HITS$NL$_g:$WHAT"
        break
      done
    done
  else
    SLOW=$GRP
  fi
  if [ -n "$SLOW" ]; then
    SLOW=" $SLOW"
    set +f
    for _d in /proc/[0-9]*; do
      _q=@{_d#/proc/}
      stat_of "$_q" || continue
      case "$SLOW" in *" $ST_PGRP "*) ;; *) continue ;; esac
      case "$HITS" in *"$NL$ST_PGRP:"*) continue ;; esac
      _g=$ST_PGRP
      protected "$_q" || continue
      HITS="$HITS$NL$_g:$WHAT"
    done
    set -f
  fi
  while IFS= read -r _w; do
    [ -n "$_w" ] || continue
    _n=@{_w%% *}
    _r=@{_w#* }
    _i=@{_r%% *}
    _a=@{_r#* }
    case "$HITS" in
      *"$NL$_n:"*) _h=@{HITS#*"$NL$_n:"}; _h=@{_h%%"$NL"*}; refused "$_i" "$_a" "its group holds $_h" ;;
    esac
  done <<EOF
$GRPW
EOF
fi

[ $NREF -gt 0 ] || exit 0
printf '%s' "$ROWS"
_m="kill: left $NREF alone: $ITEMS"
[ $NREF -le %NAMED% ] || _m="$_m and $((NREF-%NAMED%)) more"
printf 'M %s. A ferret that is your own child: fy stop <its id>; any other: ask your lead or the agenda.\n' "$_m"
exit 0
`;
