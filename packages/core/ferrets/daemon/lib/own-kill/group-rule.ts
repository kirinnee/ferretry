/**
 * THE GROUP RULE, as `sh` text: the one place that says whose process a number is. Ferretry's own `pkill`/`killall` (script.ts) and the
 * look a ferret's plain `kill` asks (look.ts) both carry THIS text, so what "another ferret's group" means is written once.
 *
 * It needs these shell variables set by the program that carries it: `STEM` (the fleet slice's stem), `CGBEFORE` and `CGAFTER` (where one
 * process's cgroup file is) and `DPID`/`DSTART` (this home's daemon, by number AND start time; empty when unknown). `@{` is `${` (the
 * convention of script.ts, so no escaping is needed inside a template literal). Pure text; it reads `/proc` only when it runs.
 *
 * - `stat_of <pid>` sets ST_STATE, ST_PPID, ST_PGRP, ST_START; 1 when the process is gone or its line cannot be read.
 * - `comm_of <pid>` sets COMM (empty when unreadable).
 * - `cg_of <pid|self>` sets `_cg` to the process's cgroup path; 1 when unreadable.
 * - `own_slice` reads THIS program's own cgroup: sets OWN (`<stem>-<step>`), OWNSTEP (the escaped id, no `.slice`) and SLICEPATH;
 *   1 when this program has no slice of its own (limits off, not Linux, the browser's or the voice's slice): then there is no "own" and
 *   no "other".
 * - `who_is <pid>` sets WHO to own | other | nonf | gone, and OTHERSTEP (the other ferret's escaped id) for `other`.
 * - `daemon_family <pid>`: 0 when it is this home's daemon, or a child of it that stands in the voice slice (the voice host) or in the
 *   daemon's own cgroup (the voice host where there are no limits).
 */
export const GROUP_RULE = String.raw`# ---- reading /proc the way the kernel writes it: read -r, printf, quoted compares ----
stat_of() { # $1 pid -> ST_STATE ST_PPID ST_PGRP ST_START ; 1 when it is gone or unreadable
  ST_STATE=
  ST_PPID=
  ST_PGRP=
  ST_START=
  { IFS= read -r _l < "/proc/$1/stat"; } 2>/dev/null || return 1
  _r=@{_l##*) }
  [ "$_r" != "$_l" ] || return 1
  set -- $_r
  [ $# -ge 20 ] || return 1
  ST_STATE=$1
  ST_PPID=$2
  ST_PGRP=$3
  shift 19
  ST_START=$1
  return 0
}
comm_of() { COMM=; { IFS= read -r COMM < "/proc/$1/comm"; } 2>/dev/null || COMM=; }
cg_of() { # $1 pid or self -> _cg ; 1 when unreadable
  _cg=
  _f="$CGBEFORE$1$CGAFTER"
  [ -r "$_f" ] || return 1
  { while IFS= read -r _l; do case $_l in 0::*) _cg=@{_l#0::} ;; esac; done < "$_f"; } 2>/dev/null
  [ -n "$_cg" ]
}

# ---- who this program is: its own slice step, from its own cgroup (never from an environment variable) ----
own_slice() {
  OWN=
  OWNSTEP=
  SLICEPATH=
  cg_of self || return 1
  case $_cg in */"$STEM"-*) ;; *) return 1 ;; esac
  _rest=@{_cg#*/"$STEM"-}
  _step=@{_rest%%/*}
  case $_step in ?*.slice) ;; *) return 1 ;; esac
  case $_step in *[!A-Za-z0-9_:.\\]*) return 1 ;; esac
  case $_step in browser.slice|voice.slice) return 1 ;; esac
  OWN="$STEM-$_step"
  OWNSTEP=@{_step%.slice}
  SLICEPATH=@{_cg%%"/$OWN"*}/$OWN
  return 0
}

who_is() { # $1 pid -> WHO = own | other | nonf | gone ; OTHERSTEP for other
  WHO=gone
  OTHERSTEP=
  cg_of "$1" || return 0
  case "/$_cg/" in *"/$OWN/"*) [ -z "$OWN" ] || { WHO=own; return 0; } ;; esac
  case $_cg in
    */"$STEM"-*)
      _t=@{_cg#*/"$STEM"-}
      _t=@{_t%%/*}
      case $_t in
        browser.slice|voice.slice) WHO=nonf ;;
        ?*.slice) WHO=other; OTHERSTEP=@{_t%.slice} ;;
        *) WHO=nonf ;;
      esac ;;
    *) WHO=nonf ;;
  esac
}

daemon_family() { # $1 pid: 0 when it is this home's daemon, or a child of it in the voice slice or in the daemon's own cgroup
  [ -n "$DPID" ] || return 1
  cg_of "$1" && _mine=$_cg || _mine=
  _x=$1
  _k=0
  while [ -n "$_x" ] && [ "$_x" != 0 ] && [ "$_x" != 1 ] && [ $_k -lt 64 ]; do
    if [ "$_x" = "$DPID" ] && stat_of "$_x" && [ "$ST_START" = "$DSTART" ]; then
      # the daemon itself, or a child of it that stands in the voice slice or in the daemon's own cgroup (a ferret's own program
      # the chain passes by way of another scope stays endable)
      [ "$_x" = "$1" ] && return 0
      case $_mine in */"$STEM"-voice.slice/*) return 0 ;; esac
      cg_of "$_x" && [ "$_cg" = "$_mine" ] && return 0
      return 1
    fi
    stat_of "$_x" || return 1
    _x=$ST_PPID
    _k=$((_k+1))
  done
  return 1
}
`;

/** The facts the group rule reads, as the programs that carry it are given them. Defaults are the real machine. */
export interface GroupSeams {
  /** The fleet slice's stem, for example `ferretry_fleet`: a ferret's step is `<stem>-<escaped id>.slice`. */
  readonly stem: string;
  /** Where one process's cgroup file is: `<before><pid or self><after>`. Real: `/proc/` and `/cgroup`. */
  readonly cgroupFile?: { readonly before: string; readonly after: string };
  /** This home's daemon, as it was when the file was written; spared by number AND start time. */
  readonly daemon?: { readonly pid: number; readonly start: string };
}

export const REAL_CGROUP_FILE = { before: '/proc/', after: '/cgroup' } as const;

/** One `sh` word: always single-quoted, so a path with a space or a quote stays one word. */
export const shellWord = (value: string): string => `'${value.split("'").join(`'\\''`)}'`;

/** Printable ASCII only: a seam is text that goes into a program, never a control character. */
const SAFE_SEAM = /^[\x20-\x7e]*$/u;

/** Refuses a seam that holds anything unprintable (one fact, one check, for every program that carries the group rule). */
export function checkSeamValues(program: string, values: readonly string[]): void {
  for (const value of values)
    if (!SAFE_SEAM.test(value) || /[\n\r]/u.test(value))
      throw new Error(`${program}: a seam holds an unprintable character`);
}

/** The `%NAME%` words of the group rule, replaced by quoted values; `@{` becomes `${`. */
export function applyGroupSeams(text: string, seams: GroupSeams): string {
  const file = seams.cgroupFile ?? REAL_CGROUP_FILE;
  const daemonPid = seams.daemon === undefined ? '' : String(Math.trunc(seams.daemon.pid));
  const daemonStart = seams.daemon === undefined ? '' : seams.daemon.start.replace(/[^0-9]/gu, '');
  return text
    .replaceAll('@{', '${')
    .replaceAll('%STEM%', shellWord(seams.stem))
    .replaceAll('%CGBEFORE%', shellWord(file.before))
    .replaceAll('%CGAFTER%', shellWord(file.after))
    .replaceAll('%DPID%', shellWord(daemonPid))
    .replaceAll('%DSTART%', shellWord(daemonStart));
}
