/**
 * A PROJECT'S OWN TOOLS IN CLAUDE'S SHELL (docs/project-tools.md): a folder whose `.envrc` the PERSON has allowed in direnv brings
 * its tools to a ferret's commands, in the folder a command starts in and after a `cd` inside the command. Only in a launch where
 * nothing asks (`skip`): there a command runs without a question anyway. Every other launch gets no line of this.
 *
 * TWO HOOKS. {@link claudeToolsModeCommand} (`PreToolUse` on Bash) writes the mode of THIS call and the time into the ferret's own
 * session folder, by rename. {@link claudeProjectToolsCommand} (`SessionStart`) puts the shell functions below into the environment
 * file Claude names (`CLAUDE_ENV_FILE`; always one copy, `start-file.ts`), after Ferretry's own `pkill` part, so its folder stays first on `PATH`.
 *
 * WHAT A COMMAND DOES. No `.envrc` upwards: nothing starts, nothing is said. Else one `bash` program ({@link PROGRAM}) asks
 * `direnv status` for the yes (allowed AND the file of that yes exists: a list of trusted folders alone is no yes), lets direnv
 * load the folder WITHOUT the ferret's own access and at most {@link LOAD_SECONDS} seconds, and prints what may be taken. A name
 * that is already set is never changed; the held names are never taken and are named (never a value) in the one visible line.
 *
 * WHAT IS KEPT. What a folder gave may hold the project's secrets, so it is kept only in the runtime folder of the login
 * (`XDG_RUNTIME_DIR`, memory, `0700`, files `0600`), never in the session folder; without one the folder is loaded at each command.
 * It is asked for again at every command, goes when the yes or the mode goes, and at every new start of the ferret.
 */
import { KEPT_TOOLS_PREFIX } from '@ferretry/core-ferrets/contract';
import { ownPartScript } from './start-file.ts';

/** The longest a folder may take to load inside a command. */
const LOAD_SECONDS = 5;
/** A mode word older than this is "unknown": a hook that did not run can leave no yes behind. */
export const MODE_SECONDS = 60;
/** The one mode in which a folder is loaded, in Claude's own word. */
const NOTHING_ASKS = 'bypassPermissions';
/** How much of the hook's input is read: the mode stands among its first keys, a command can be long. */
const INPUT_WINDOW_BYTES = 4096;

/** Sets `h` (the ferret's own place for the mode word and the marks, no value ever) and `r` (what is kept, in memory), or leaves them empty. */
const PLACES = [
  'h=; case "${FY_MEDIA_DIR:-}" in /*/*) h=${FY_MEDIA_DIR%/*}/project-tools ;; esac',
  'case $h in *[![:print:]]*) h= ;; esac',
  'r=${XDG_RUNTIME_DIR:-}; [ -n "$r" ] || r=/run/user/$(id -u)',
  'case ${FY_SESSION_ID:-} in ""|*[!A-Za-z0-9_-]*) r= ;; esac',
  'case $r in /*) ;; *) r= ;; esac; case $r in *[![:print:]]*) r= ;; esac',
  `[ -n "$r" ] && [ -d "$r" ] && [ -O "$r" ] && r=$r/${KEPT_TOOLS_PREFIX}$FY_SESSION_ID || r=`,
];

/**
 * The `PreToolUse` hook: the mode Claude names for this call, and when. Only the first real `permission_mode` key is read (text of a
 * command has its quotes escaped, so it cannot look like one). Anything else is "unknown". Prints nothing, always ends well, and
 * reads its input to the end in the background so a long command never meets a closed pipe.
 */
export const claudeToolsModeCommand = (): string =>
  [
    'exec 2>/dev/null',
    '( : <&0 ) && [ ! -t 0 ] || exit 0',
    'exec 3<&0',
    `m=$(dd bs=${INPUT_WINDOW_BYTES} count=1 <&3 | LC_ALL=C sed 's/"permission_mode":"/\\\n&/' | LC_ALL=C sed -n '/^"permission_mode":"/{s/^"permission_mode":"\\([A-Za-z]*\\)".*$/\\1/p;q;}')`,
    'cat <&3 >/dev/null &',
    'umask 077',
    ...PLACES,
    '[ -n "$h" ] || exit 0',
    'mkdir -p "$h" && printf "%s %s\\n" "${m:-unknown}" "$(date +%s)" > "$h/mode.$$" && mv -f "$h/mode.$$" "$h/mode"',
    `[ "$m" = ${NOTHING_ASKS} ] || [ -z "$r" ] || rm -f "\${r:?}"/*.kept*`,
    'exit 0',
  ].join('\n');

/** What the folder may never bring, in `case` patterns read in any case: `docs/project-tools.md` says why each family is here. */
const HELD = [
  // The harness, its logins and Ferretry itself.
  'FY_*|_FY_*|FERRETRY_*|CLAUDE*|ANTHROPIC*|CODEX*|OPENAI*|GH_*|GITHUB_*|GIT_*|SSH_*',
  // Where a program sends its key: base addresses, proxies, sockets.
  'BASE_URL|*_BASE_URL|*API_BASE|*PROXY|*_UNIX_SOCKET|*_CUSTOM_HEADERS',
  // Settings that load code or another setup into every program.
  'NODE_*|BUN_*|OPENSSL_*|SSL_CERT_*|SSLKEYLOGFILE|LD_*|DYLD_*|XDG_*|*_RESOURCE|*_CONFIG|*_CONFIG_DIR|*_CONFIG_FILE',
  'PYTHONSTARTUP|PYTHONPATH|PYTHONHOME|PERL5OPT|PERL5LIB|RUBYOPT|JAVA_TOOL_OPTIONS|GOOGLE_APPLICATION_CREDENTIALS|AWS_PROFILE|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE',
  // The shell's own names, in bash and in zsh (zsh ties the small ones to the great ones; some cannot be set at all).
  'HOME|SHELL|ENV|ZDOTDIR|BASH*|SHELLOPTS|PROMPT*|RPROMPT|RPS1|PS[0-4]|IFS|UID|EUID|GID|EGID|PPID|USERNAME|TERM|TMOUT|FUNCNEST|FIGNORE|OPTIND|OPTARG|RANDOM|SECONDS|LINENO|HISTFILE|STATUS|PIPESTATUS|FPATH|CDPATH|MAILPATH|MANPATH|MODULE_PATH|PSVAR|WATCH|ARGV|OPTIONS|COMMANDS|FUNCTIONS|ALIASES|PARAMETERS|SIGNALS|CHPWD_FUNCTIONS|PRECMD_FUNCTIONS|PREEXEC_FUNCTIONS|POSIXLY_CORRECT|NULLCMD|READNULLCMD',
].join('|');

/**
 * The program that looks at ONE folder and prints the shell text a command reads (or nothing). `bash` (3.2 and later), called with the
 * folder, the marks' folder and the kept results' folder. After the folder's own values are read only builtins run, in a subshell:
 * a `LD_PRELOAD` or a `PATH` of the folder reaches no program of ours. Its only word to a person or ferret is one line on stderr, a fixed
 * sentence with the folder's name when that is a plain name, never a word of the file or of direnv.
 */
const PROGRAM = String.raw`_d=$1; _h=$2; _r=$3
umask 077
case $_d in *[[:cntrl:]]*) exit 0 ;; esac
cd "$_d" 2>/dev/null || exit 0
_plain() { case $1 in ''|*[!A-Za-z0-9._/-]*) return 1 ;; esac; [ @{#1} -le 60 ]; }
_n=@{_d##*/}; _plain "$_n" || _n='this folder'
_e=@{_d//%/%25}; _e=@{_e//\//%2F}; [ @{#_e} -le 120 ] || _e=@{_e:@{#_e}-120}; _e=$_e.@{#_d}
[ -d "$_h" ] || mkdir -p "$_h" 2>/dev/null; _k=$_h/$_e; _j=
if [ -n "$_r" ] && { [ -d "$_r" ] || mkdir -p "$_r" 2>/dev/null; } && [ -O "$_r" ] && [ ! -L "$_r" ]; then _j=$_r/$_e.kept; fi
# _say <key> <text>: one line, once for each key of this folder
_say() {
  local _was=
  { IFS= read -r _was < "$_k.said"; } 2>/dev/null
  [ "$_was" != "$1" ] || return 0
  printf '%s\n' "$1" > "$_k.said" 2>/dev/null
  printf 'ferretry: %s\n' "$2" >&2
}
# An emptied file counts as nothing kept.
_forget() { [ -z "$_j" ] || [ ! -f "$_j" ] || : > "$_j"; }
_broken() {
  printf '%s\n' "$_way" > "$_k.not" 2>/dev/null
  _say "bad $_way" "tools of $_n not loaded: its .envrc ended with an error. The person sees why with \"direnv exec . true\" there."
}
# the names of the launch, and their values before the folder is read
IFS=$'\n'; set -f
_launch=" "; _path=$PATH
for _x in $(compgen -e); do
  case $_x in *[!A-Za-z0-9_]*) continue ;; esac
  _launch="$_launch$_x "; printf -v "_v_$_x" %s "@{!_x}"
done
# direnv never sees the ferret's own access
for _x in $(compgen -e); do
  case $_x in FY_*|_FY_*|FERRETRY_*|CLAUDE*|ANTHROPIC*|CODEX*|OPENAI*|GH_*|GITHUB_*|GIT_*|SSH_*|DIRENV_*|BASH_ENV|ENV|*_API_KEY|*_ACCESS_KEY|*_PRIVATE_KEY|*_TOKEN|*_SECRET|*_PASSWORD) unset "$_x" ;; esac
done
# 1. the person's yes, asked anew at every command
_allowed() { # sets _way, the file of the yes to the text the .envrc has now
  local _yes= _rc= _l=
  _way=
  while IFS= read -r _l; do
    case $_l in
      'Found RC path '*) _rc=@{_l#Found RC path } ;;
      'Found RC allowed 0'|'Found RC allowed true') _yes=1 ;;
      'Found RC allowPath '*) _way=@{_l#Found RC allowPath } ;;
    esac
  done <<< "$(direnv status 2>/dev/null </dev/null)"
  [ -n "$_yes" ] && [ -n "$_way" ] && [ -f "$_way" ] && [ "$_rc" = "$_d/.envrc" ]
}
_refused() {
  _forget
  if [ -f "$_d/.git" ]; then
    _say "no $_way" "tools of $_n not loaded: its .envrc is not allowed yet. This is a worktree: \"direnv allow\" passes there when the file is the one the person allowed in the main checkout. When it is refused, ask them."
  else
    _say "no $_way" "tools of $_n not loaded: the person has not allowed its .envrc as it is now. Ask them to run \"direnv allow\" there; do not run it yourself."
  fi
  exit 0
}
_allowed || _refused
# 2. it failed or was too slow: not again until the file, the yes or what direnv has built there changes
_was=
{ IFS= read -r _was < "$_k.not"; } 2>/dev/null
if [ "$_was" = "$_way" ] && ! [ "$_d/.direnv" -nt "$_k.not" ]; then exit 0; fi
# 3. what is kept from the last command: direnv is asked with the names of that load and says nothing when no file changed
_old=; _t=
if [ -n "$_j" ] && [ -s "$_j" ]; then
  { IFS= read -r _a; IFS= read -r _b; IFS= read -r _dir; IFS= read -r _file; IFS= read -r _watches; IFS= read -r _diff; IFS= read -r _x; IFS= read -r -d '' _t; } < "$_j" 2>/dev/null
  case $_t in *': _fy_end'*) ;; *) _a= ;; esac
  if [ "$_a" = "$_way" ] && [ "$_b" = "$_path" ]; then
    _old=1
    export DIRENV_DIR=$_dir DIRENV_FILE=$_file DIRENV_WATCHES=$_watches DIRENV_DIFF=$_diff
  else _forget; fi
fi
# 4. ask, with an end, and into a file: a program the folder leaves running must not hold this command. The file loses its NAME before
# direnv writes, so nothing is left of the folder's values whatever ends this command
_limit() {
  if command -v timeout >/dev/null 2>&1; then timeout -k 1 %SECONDS% "$@"; return $?; fi
  local _p _q _s
  set -m
  "$@" & _p=$!
  ( sleep %SECONDS%; kill -TERM -- "-$_p"; sleep 1; kill -KILL -- "-$_p" ) >/dev/null 2>&1 & _q=$!
  wait "$_p" 2>/dev/null; _s=$?
  kill -TERM -- "-$_q" 2>/dev/null; wait "$_q" 2>/dev/null
  set +m
  return $_s
}
_place=@{TMPDIR:-/tmp}; [ -z "$_j" ] || _place=$_r
_fresh=$(mktemp "$_place/ferretry-load.XXXXXX" 2>/dev/null) || exit 0
exec 7>"$_fresh" 8<"$_fresh" || exit 0
rm -f "$_fresh"
_limit direnv export bash 2>/dev/null </dev/null >&7 7>&- 8<&-
_s=$?
exec 7>&-
_o=$(cat <&8); exec 8<&-
if [ -n "$_old" ] && [ "$_s" -eq 0 ] && [ -z "$_o" ]; then printf '%s' "$_t"; exit 0; fi
# the yes is for ONE text of the file: one that changed between the look and the load brings nothing
_first=$_way
_allowed && [ "$_way" = "$_first" ] || _refused
_changed=
if [ -n "$_old" ]; then
  # a file the .envrc loads is another one now: direnv loads it with no new yes, so the line says it
  while IFS= read -r _x; do
    case $_x in ''|"$_d/.envrc"|*/direnv/allow/*|*/direnv/deny/*) continue ;; esac
    if [ "$_x" -nt "$_j" ]; then
      _changed=@{_x#"$_d"/}
      if _plain "$_changed"; then _changed="; it reads a file that changed: $_changed"; else _changed='; a file it reads changed'; fi
      break
    fi
  done <<< "$(direnv watch-print 2>/dev/null </dev/null)"
  _forget
fi
case $_s in
  0) ;;
  124|137|143)
    printf '%s\n' "$_way" > "$_k.not" 2>/dev/null
    _say "slow $_way" "tools of $_n not loaded: they take longer than %SECONDS% seconds. Run \"direnv exec . true\" there once; after that they load by themselves."
    exit 0 ;;
  *) _broken; exit 0 ;;
esac
[ -n "$_o" ] || { _broken; exit 0; }
_held() {
  local _s=1
  shopt -s nocasematch
  case $1 in
    NODE_ENV|LD_LIBRARY_PATH) ;;
    %HELD%) _s=0 ;;
  esac
  shopt -u nocasematch
  return $_s
}
_quoted() { # sets _q: one word in single quotes, the same in bash and zsh
  local _w=$1
  _q=
  while :; do case $_w in *\'*) _q="$_q@{_w%%\'*}'\\''"; _w=@{_w#*\'} ;; *) break ;; esac; done
  _q="'$_q$_w'"
}
# from here on the folder's values stand in this subshell: only builtins, so a LD_PRELOAD or PATH of the folder reaches nothing of ours
_t=$(
  eval "$_o" 2>/dev/null
  unset POSIXLY_CORRECT; IFS=$'\n'; set -f
  _not=; _out=
  for _x in $(compgen -e); do
    case $_x in [!A-Za-z_]*|*[!A-Za-z0-9_]*|DIRENV_*|PATH|PWD|OLDPWD|SHLVL|_) continue ;; esac
    case $_launch in
      *" $_x "*) _y=_v_$_x; [ "@{!_x}" = "@{!_y}" ] || _not="$_not $_x"; continue ;;
    esac
    if _held "$_x"; then _not="$_not $_x"; continue; fi
    _quoted "@{!_x}"; _out="@{_out}_fy_own_tools_set $_x $_q"$'\n'
  done
  _add=; IFS=:
  for _x in $PATH; do
    case $_x in /*) ;; *) continue ;; esac
    case ":$_path:$_add:" in *":$_x:"*) ;; *) _add="$_add@{_add:+:}$_x" ;; esac
  done
  if [ -n "$_add" ]; then _quoted "$_add"; _out="@{_out}_fy_own_tools_path $_q"$'\n'; fi
  printf '%s\n%s\n%s\n%s\n%s\n%s: _fy_end\n' "$DIRENV_DIR" "$DIRENV_FILE" "$DIRENV_WATCHES" "$DIRENV_DIFF" "$_not" "$_out"
)
case $_t in *': _fy_end') ;; *) _broken; exit 0 ;; esac
if [ -n "$_j" ]; then { printf '%s\n%s\n%s\n' "$_way" "$_path" "$_t" > "$_j.$$" && mv -f "$_j.$$" "$_j"; } 2>/dev/null; fi
{ IFS= read -r _a; IFS= read -r _a; IFS= read -r _a; IFS= read -r _a; IFS= read -r _not; IFS= read -r -d '' _t; } <<< "$_t"
_line=; _c=0; IFS=' '
for _x in $_not; do _c=$((_c+1)); [ $_c -gt 8 ] || _line="$_line@{_line:+, }$_x"; done
[ $_c -le 8 ] || _line="$_line and $((_c-8)) more"
_say "yes $_way@{_changed:+ $$}" "tools of $_n loaded@{_line:+ (not taken from it: $_line)}$_changed"
printf '%s' "$_t"
`
  .replaceAll('@{', '${')
  .replaceAll('%SECONDS%', String(LOAD_SECONDS))
  .replaceAll('%HELD%', HELD);

/**
 * The functions of a command's own shell, zsh or bash. `_fy_own_tools_in` looks for the nearest `.envrc` and reads what the program
 * prints; `_fy_own_tools_out` takes exactly that away again. Under zsh they stand first and last in `chpwd_functions`, round
 * Ferretry's `PATH` pair and the person's own helpers; under bash `cd`, `pushd` and `popd` are wrapped, and a `cd` of the person's own is
 * called, never replaced. A folder a person's own direnv hook has already loaded (`DIRENV_DIR`) is left alone. The mode is read
 * once, when the command starts, so a `cd` after a long step of the same command still counts as that command. Their names begin with
 * `_fy_own_` so the `PATH` pair does not take them for a helper of the person's (`_fy_own_inner`).
 */
const FUNCTIONS = String.raw`if command -v _fy_own_tools_out >/dev/null 2>&1; then _fy_own_tools_out; fi
_fy_own_tools_names=; _fy_own_tools_add=; _fy_own_tools_was=; _fy_own_tools_now=; _fy_own_tools_mode=unknown
: "@{_fy_own_tools_at=}" "@{_fy_own_tools_text=}"
_fy_own_tools_set() {
  eval "[ -n \"\@{$1+x}\" ]" && return 0
  export "$1=$2"
  _fy_own_tools_names="$_fy_own_tools_names$1 "
}
_fy_own_tools_path() {
  local _fy_a= _fy_b= _fy_e= _fy_r="$PATH:"
  _fy_own_tools_was=$PATH
  while [ -n "$_fy_r" ]; do
    _fy_e=@{_fy_r%%:*}; _fy_r=@{_fy_r#*:}
    case $_fy_e in "@{FY_HOME:-/nowhere}"/*|"@{_fy_own_dir:-/nowhere}") _fy_a="$_fy_a$_fy_e:" ;; *) _fy_b="$_fy_b$_fy_e:" ;; esac
  done
  _fy_own_tools_add=$1
  PATH=$_fy_a$1:@{_fy_b%:}
  export PATH
  _fy_own_tools_now=$PATH
}
_fy_own_tools_out() {
  local _fy_l="$_fy_own_tools_names" _fy_n= _fy_p=
  if command -v _fy_own_inner >/dev/null 2>&1 && _fy_own_inner; then return 0; fi
  while [ -n "$_fy_l" ]; do _fy_n=@{_fy_l%% *}; _fy_l=@{_fy_l#* }; unset "$_fy_n"; done
  _fy_own_tools_names=
  if [ -n "$_fy_own_tools_add" ]; then
    if [ "$PATH" = "$_fy_own_tools_now" ]; then PATH=$_fy_own_tools_was
    else
      _fy_p=":$PATH:"; _fy_p=@{_fy_p/":$_fy_own_tools_add:"/:}; _fy_p=@{_fy_p#:}; PATH=@{_fy_p%:}
    fi
    export PATH
    _fy_own_tools_add=
  fi
  return 0
}
_fy_own_tools_look() {
  local _fy_d="$PWD"
  if command -v _fy_own_inner >/dev/null 2>&1 && _fy_own_inner; then return 0; fi
  case $_fy_d in /*) ;; *) return 0 ;; esac
  while [ -n "$_fy_d" ] && [ ! -f "$_fy_d/.envrc" ]; do _fy_d=@{_fy_d%/*}; done
  [ -n "$_fy_d" ] || return 0
  [ "@{DIRENV_DIR-}" != "-$_fy_d" ] || return 0
  command -v direnv >/dev/null 2>&1 || return 0
  if [ "$_fy_own_tools_mode" != ok ]; then
    [ -d "$_fy_own_tools_home" ] && [ ! -f "$_fy_own_tools_home/$_fy_own_tools_mode.said" ] || return 0
    : > "$_fy_own_tools_home/$_fy_own_tools_mode.said"
    if [ "$_fy_own_tools_mode" = unknown ]; then printf 'ferretry: tools of this folder not loaded: Ferretry could not tell whether this ferret runs without asking.\n' >&2
    else printf 'ferretry: tools of this folder not loaded: this ferret asks before it runs a command now.\n' >&2; fi
    return 0
  fi
  if [ "$_fy_d" != "$_fy_own_tools_at" ]; then
    _fy_own_tools_text=$(BASH_ENV= bash -c "$_fy_own_tools_program" ferretry "$_fy_d" "$_fy_own_tools_home" "$_fy_own_tools_kept") || _fy_own_tools_text=
    _fy_own_tools_at=$_fy_d
  fi
  [ -z "$_fy_own_tools_text" ] || eval "$_fy_own_tools_text"
  return 0
}
_fy_own_tools_in() { _fy_own_tools_look || :; }
_fy_own_tools_start() {
  local _fy_m= _fy_t= _fy_n=
  { read -r _fy_m _fy_t < "$_fy_own_tools_home/mode"; } 2>/dev/null || :
  [ -n "$_fy_m" ] || return 0
  if [ -n "@{ZSH_VERSION-}" ]; then zmodload zsh/datetime 2>/dev/null || :; fi
  _fy_n=@{EPOCHSECONDS-}; [ -n "$_fy_n" ] || _fy_n=$(date +%s)
  case $_fy_t in ''|*[!0-9]*) return 0 ;; esac
  if [ $((_fy_n - _fy_t)) -gt %MODE_SECONDS% ] || [ $((_fy_t - _fy_n)) -gt %MODE_SECONDS% ]; then return 0; fi
  case $_fy_m in %NOTHING_ASKS%) _fy_own_tools_mode=ok ;; unknown) ;; *) _fy_own_tools_mode=asks ;; esac
}
if [ -n "@{ZSH_VERSION-}" ]; then
  eval 'typeset -ga chpwd_functions; if (( @{+chpwd_functions} )); then chpwd_functions=(_fy_own_tools_out "@{(@)@{(@)chpwd_functions[@]:#_fy_own_tools_out}:#_fy_own_tools_in}" _fy_own_tools_in); else chpwd_functions=(_fy_own_tools_out _fy_own_tools_in); fi'
elif ! command -v _fy_own_tools_cd >/dev/null 2>&1; then
  for _fy_own_tools_w in cd pushd popd; do
    if declare -F "$_fy_own_tools_w" >/dev/null; then eval "_fy_own_tools_$(declare -f "$_fy_own_tools_w")"
    else eval "function _fy_own_tools_$_fy_own_tools_w { builtin $_fy_own_tools_w \"\$@\"; }"; fi
    eval "function $_fy_own_tools_w { local _fy_s=0; _fy_own_tools_out; _fy_own_tools_$_fy_own_tools_w \"\$@\" || _fy_s=\$?; _fy_own_tools_in; return \$_fy_s; }"
  done
  unset _fy_own_tools_w
fi
_fy_own_tools_start || :
_fy_own_tools_in`
  .replaceAll('@{', '${')
  .replaceAll('%MODE_SECONDS%', String(MODE_SECONDS))
  .replaceAll('%NOTHING_ASKS%', NOTHING_ASKS);

/** The end word of the heredoc that carries the functions, and of the one that carries the program. */
const TEXT_END = 'FY_OWN_TOOLS_END';

/** A text as ONE single-quoted shell word. */
const word = (text: string): string => `'${text.replaceAll("'", String.raw`'\''`)}'`;

/**
 * The `SessionStart` hook: puts the program and the functions into the environment file, and throws away what an earlier life of this
 * ferret kept. Prints nothing, never fails a start, and does nothing without `CLAUDE_ENV_FILE` or the ferret's own folder.
 */
export const claudeProjectToolsCommand = (): string =>
  [
    '( exec 2>/dev/null; [ -n "${CLAUDE_ENV_FILE:-}" ] || exit 0',
    'umask 077',
    ...PLACES,
    '[ -n "$h" ] || exit 0',
    // A new start, a resume or a compaction: what was kept goes, and every folder's line is said again.
    '[ -z "$r" ] || rm -f "${r:?}"/*.kept*; rm -f "${h:?}"/*.said "${h:?}"/*.not',
    `q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\\\\\''/g")"; }`,
    ...ownPartScript(
      'project-tools',
      [
        'printf "_fy_own_tools_home="; q "$h"; printf "\\n_fy_own_tools_kept="; q "$r"; printf "\\n"',
        `cat <<'${TEXT_END}'`,
        `_fy_own_tools_program=${word(PROGRAM)}`,
        FUNCTIONS,
        TEXT_END,
      ],
      // What this hook wrote before its part had a first and a last line of ours: known by its own two.
      '/^_fy_own_tools_home=/,/^_fy_own_tools_in$/d',
    ),
    '); exit 0',
  ].join('\n');

/** The hook groups a launch in which nothing asks gets beside the others, by Claude event. */
export const CLAUDE_PROJECT_TOOLS_HOOKS = {
  SessionStart: [{ hooks: [{ type: 'command', command: claudeProjectToolsCommand() }] }],
  PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: claudeToolsModeCommand() }] }],
} as const;
