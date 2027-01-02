/** Local task look: input stays in pipes and shell variables; only an event word goes to Ferretry. */
import { FERRET_SESSIONS_FOLDER } from './sessions-root.ts';

const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** JSON strings and structural tokens, separated without interpreting anything in a string as syntax. */
const JSON_TOKENS = String.raw`s/("[^"\\]*(\\.[^"\\]*)*"|[][{}:,])/\
\1\
/g
s/^[[:space:]]*//
s/[[:space:]]*$//
/^$/d`;

// Read only tool_input.command, at its own depth. A description or an embedded JSON string cannot supply it.
const SELECT_COMMAND = String.raw`
depth=0; input=0; key=; want=; array=0
while IFS= read -r item; do
  case $item in
    ''|[[:space:]]*) continue ;;
    '{'|'[')
      depth=$((depth+1))
      if [ "$want" = input ] && [ "$item" = '{' ]; then input=$depth; want=; fi
      if [ "$want" = command ] && [ "$item" = '[' ]; then array=$depth; printf 'A\n'; want=; fi
      ;;
    '}'|']')
      [ "$depth" != "$input" ] || input=0
      [ "$depth" != "$array" ] || array=0
      depth=$((depth-1)); key=; want= ;;
    ':') want=$key; key= ;;
    ',') key=; want= ;;
    *)
      if [ "$want" = command ] && [ "$depth" = "$input" ]; then
        case $item in '"'*) printf 'S\n%s\n' "$item" ;; esac
        want=
      elif [ "$array" -gt 0 ] && [ "$depth" = "$array" ]; then
        case $item in '"'*) printf '%s\n' "$item" ;; esac
      elif [ "$depth" = 1 ] && [ "$item" = '"tool_input"' ]; then key=input
      elif [ "$input" -gt 0 ] && [ "$depth" = "$input" ] && [ "$item" = '"command"' ]; then key=command
      else key=; want=
      fi ;;
  esac
done`;

// Decode JSON escapes simultaneously: the placeholder is a literal control byte that cannot occur in JSON strings.
const DECODE =
  String.raw`s/^"//
s/"$//
s/\\\\/` +
  '\x01' +
  String.raw`/g
s/\\"/"/g
s/\\\//\//g
s/\\n/\
/g
s/\\[trbf]/ /g
s/` +
  '\x01' +
  String.raw`/\\/g`;

/** Shell text is tokenised, never evaluated. Quoted words become opaque; here-document bodies are skipped below. */
const SHELL_QUOTES = String.raw`:all
$!{
N
b all
}
s/\\\n//g
s/(<<-?[[:blank:]]*)'([A-Za-z_][A-Za-z_0-9]*)'/\1\2/g
s/(<<-?[[:blank:]]*)"([A-Za-z_][A-Za-z_0-9]*)"/\1\2/g
s/('[^']*'|"[^"\\]*(\\.[^"\\]*)*"|\\.)/Q/g`;
// The closing N comes by a replacement: a Mac's sed ends the text of its `a` command without a new line. It is made of the kept line, and nothing is
// trimmed: asked for `^` or `$` of a text that holds new lines, a Mac's sed lost all after the first one, every word with it. The look skips a blank row.
const SHELL_TOKENS = String.raw`h
s/^/L/
p
g
s/([^[:space:];&|(){}<>]+|<<-?|[;&|(){}<>])/\
W\1\
/g
p
x
s/.*/N/
p`;

const LOOK = String.raw`
seen=; text=; words=; state=start; candidate=; found=; skip=; docs=; body=; comment=; git_folder=; uncertain=
new_commit() (
  [ -z "$uncertain" ] || exit 1
  [ -z "$git_folder" ] || cd "$git_folder" || exit 1
  directory=$(git rev-parse --absolute-git-dir) || exit 1
  for marker in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do
    [ ! -f "$directory/$marker" ] && [ ! -d "$directory/$marker" ] || exit 1
  done
)
finish() {
  case $candidate in
    commit) new_commit && found=1 ;;
    push|pr) found=1 ;;
  esac
  candidate=; state=start; skip=; git_folder=
}
begin() {
  case $word in *=*|then|do|else|if|while|until|'!') state=start; return ;; esac
  case \${word##*/} in
    git) state=git ;; gh) state=gh ;;
    cd) state=cd ;;
    command) state=command ;; time|nohup|env) state=runner ;;
    nice) state=nice ;; timeout) state=timeout ;;
    direnv) state=direnv ;; nix) state=nix ;;
    *) state=args ;;
  esac
}
while IFS= read -r row; do
  literal=
  case $row in
    L*)
      seen=1; case $row in L*[![:space:]]*) text=1 ;; esac
      body=
      if [ -n "$docs" ]; then
        body=1; line=\${row#L}; delimiter=\${docs%%'
'*}
        # <<- accepts leading tabs. Removing them for both forms can only let a command through.
        while :; do case $line in ' '*) break ;; '	'*) line=\${line#?} ;; *) break ;; esac; done
        if [ "$line" = "$delimiter" ]; then
          case $docs in *'
'*) docs=\${docs#*'
'} ;; *) docs= ;; esac
        fi
      fi
      continue ;;
    N) comment=; [ -n "$body" ] || finish; continue ;;
    W*) ;;
    V*) literal=1 ;;
    *) continue ;;
  esac
  words=1
  [ -z "$body$comment" ] || continue
  word=\${row#?}
  if [ "$skip" = heredoc ]; then
    docs="$docs\${docs:+'
'}$word"; skip=; continue
  fi
  if [ -z "$literal" ]; then case $word in
    '<<'|'<<-') skip=heredoc; continue ;;
    ';'|'&'|'|'|'('|')'|'{'|'}') finish; continue ;;
    \#*) comment=1; continue ;;
  esac; fi
  if [ "$skip" = git_folder ]; then
    case $word in *Q*) uncertain=1 ;; /*) git_folder=$word ;; *) git_folder="\${git_folder:+$git_folder/}$word" ;; esac
    skip=; continue
  fi
  if [ -n "$skip" ]; then skip=; continue; fi
  case $state in
    start) begin ;;
    cd) case $word in *Q*|-*) uncertain=1 ;; *) cd "$word" || uncertain=1 ;; esac; state=args ;;
    command) case $word in -v|-V) state=args ;; -*) ;; *) begin ;; esac ;;
    runner)
      case $word in -u|--unset|-C|--chdir) skip=1 ;; -*|*=*) ;; *) begin ;; esac ;;
    nice) case $word in -n|--adjustment) skip=1; state=start ;; -*) ;; *) begin ;; esac ;;
    timeout) case $word in -k|-s|--kill-after|--signal) skip=1 ;; -*) ;; *) state=start ;; esac ;;
    direnv) [ "$word" = exec ] && { state=start; skip=1; } || state=args ;;
    nix) case $word in -c|--command) state=start ;; esac ;;
    git)
      case $word in
        -C) skip=git_folder ;;
        --git-dir|--work-tree) uncertain=1; skip=1 ;;
        -c|--namespace|--config-env) skip=1 ;;
        -*) ;;
        commit|push) candidate=$word; state=options ;;
        *) state=args ;;
      esac ;;
    gh) [ "$word" = pr ] && state=ghpr || state=args ;;
    ghpr) [ "$word" != create ] || candidate=pr; state=args ;;
    options)
      case $candidate:$word in
        commit:--amend|commit:--dry-run|push:--tags|push:--delete|push:--dry-run|push:-d|push:-n) candidate= ;;
      esac ;;
  esac
done
finish
# A text with no word in it was not read: a tool of this computer answered otherwise than the look expects, and that is said, never taken for "nothing here".
if [ -n "$found" ]; then printf 'yes\n'
elif [ -z "$words" ] && { [ -n "$text" ] || [ -z "$seen" ]; }; then printf 'unread\n'
fi`.replaceAll('\\${', '${');

const INSPECT = [
  `LC_ALL=C sed -E ${quote(JSON_TOKENS)} | { ${SELECT_COMMAND}\n} | {`,
  'IFS= read -r shape',
  'if [ "$shape" = A ]; then',
  // Legacy shell argv is either a direct program or [shell, -c/-lc, text]. Keep other argv words opaque.
  '  IFS= read -r first; IFS= read -r second',
  '  case $first:$second in',
  `    '"sh":"-c"'|'"bash":"-lc"'|'"bash":"-c"'|'"/bin/bash":"-lc"'|'"/bin/sh":"-c"'|'"zsh":"-c"'|'"/bin/zsh":"-lc"') IFS= read -r script; cat >/dev/null; printf '%s\\n' "$script" | LC_ALL=C sed ${quote(DECODE)} | LC_ALL=C sed -E ${quote(SHELL_QUOTES)} | LC_ALL=C sed -nE ${quote(SHELL_TOKENS)} ;;`,
  `    *) { printf '%s\\n%s\\n' "$first" "$second"; cat; } | LC_ALL=C sed ${quote(DECODE + '\ns/^/V/')} ;;`,
  '  esac',
  'else',
  `  LC_ALL=C sed ${quote(DECODE)} | LC_ALL=C sed -E ${quote(SHELL_QUOTES)} | LC_ALL=C sed -nE ${quote(SHELL_TOKENS)}`,
  'fi',
  `} | { ${LOOK}\n}`,
].join('\n');

const AWAY = '{"systemMessage":"Ferretry did not answer, so this went through without a look at its task."}';
const UNREAD =
  '{"systemMessage":"Ferretry could not read this command, so it went through without a look at its task."}';

/**
 * Only the daemon's written no stops a command. A harness reads exit 2 as "blocked", and 2 is also what a shell ends with when it cannot
 * read its text: so the ask runs inside, and whatever becomes of it (no sed, no curl, a shell that reads it otherwise) the hook ends with 0.
 */
export const taskAskCommand = (event: 'prompt' | 'hand-over', systemPath?: string): string =>
  ['set +x', 'exec 2>/dev/null', `( eval ${quote(askText(event, systemPath))} )`, 'exit 0'].join('\n');

/** Best-effort two-second ask. A prompt is drained in a separate job, including all early exits. */
const askText = (event: 'prompt' | 'hand-over', systemPath?: string): string =>
  [
    ...(systemPath === undefined ? [] : [`PATH=${quote(systemPath)}`]),
    ...(event === 'prompt'
      ? [
          '( : <&0 ) && [ ! -t 0 ] && { exec 3<&0; { if command -v cat >/dev/null 2>&1; then cat; else while IFS= read -r line || [ -n "$line" ]; do :; done; fi; } <&3 3<&- >/dev/null & }',
        ]
      : [
          'input=; while IFS= read -r line || [ -n "$line" ]; do input="$input$line\n"; done',
          '[ -z "${CLAUDE_JOB_DIR:-}" ] || exit 0',
          'case $input in *commit*|*push*|*create*) ;; *) exit 0 ;; esac',
        ]),
    '[ -z "${CLAUDE_JOB_DIR:-}" ] || exit 0',
    'token="${FY_SESSION_TOKEN:-}"; home="${FY_HOME:-}"',
    `said=${quote(AWAY)}`,
    `away() { ${
      event === 'prompt'
        ? ':'
        : [
            'session="${FY_SESSION_ID:-}"',
            'case $session in',
            "  ''|*[!A-Za-z0-9_-]*) ;;",
            `  *) (set -C; : > "$home/${FERRET_SESSIONS_FOLDER}/$session/task-hook-away") || exit 0 ;;`,
            'esac',
            'printf \'%s\\n\' "$said"',
          ].join('\n')
    }; exit 0; }`,
    '[ -n "$token" ] && [ -n "$home" ] || exit 0',
    ...(event === 'prompt'
      ? []
      : [
          // A function, not text inside $( ): bash 3.2, a Mac's sh, ends a $( ) at the first bracket of a `case`.
          `inspect() {\n${INSPECT}\n}`,
          `look=$(printf '%s\\n' "$input" | inspect)`,
          `case $look in yes) ;; unread) said=${quote(UNREAD)}; away ;; *) exit 0 ;; esac`,
        ]),
    'command -v curl >/dev/null 2>&1 || away',
    'case "$token" in *[!A-Za-z0-9_-]*) away ;; esac',
    `answer=$({ printf 'header = "Authorization: Bearer %s"\\n' "$token" | curl --disable --config - --unix-socket "$home/run/fyd.sock" --url http://localhost/v1/ferrets/hook-ask --request POST --header 'Content-Type: application/json' --data '{"event":"${event}"}' --connect-timeout 1 --max-time 2 --silent --write-out '\\n%{http_code}'; }) || away`,
    "case $answer in *'\n200') answer=${answer%'\n200'} ;; *) away ;; esac",
    'printf \'%s\\n\' "$answer"',
    'exit 0',
  ].join('\n');
