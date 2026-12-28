/** Local task look: input stays in pipes and shell variables; only an event word goes to Ferretry. */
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
const DECODE = String.raw`s/^"//
s/"$//
s/\\\\/` + '\x01' + String.raw`/g
s/\\"/"/g
s/\\\//\//g
s/\\n/\
/g
s/\\[trbf]/ /g
s/` + '\x01' + String.raw`/\\/g`;

/** Shell text is tokenised, never evaluated. Quoted words become opaque; here-document bodies are skipped below. */
const SHELL_QUOTES = String.raw`:all
$!{N;b all;}
s/\\\n//g
s/(<<-?[[:blank:]]*)'([A-Za-z_][A-Za-z_0-9]*)'/\1\2/g
s/(<<-?[[:blank:]]*)"([A-Za-z_][A-Za-z_0-9]*)"/\1\2/g
s/('[^']*'|"[^"\\]*(\\.[^"\\]*)*"|\\.)/Q/g`;
const SHELL_TOKENS = String.raw`h
s/^/L/
p
g
s/([^[:space:];&|(){}<>]+|<<-?|[;&|(){}<>])/\
W\1\
/g
s/^[[:blank:]]*//
s/[[:blank:]]*$//
p
a\
N`;

const LOOK = String.raw`
state=start; candidate=; found=; skip=; docs=; body=; comment=
finish() { [ -z "$candidate" ] || found=1; candidate=; state=start; skip=; }
while IFS= read -r row; do
  case $row in
    L*)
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
    *) continue ;;
  esac
  [ -z "$body$comment" ] || continue
  word=\${row#W}
  if [ "$skip" = heredoc ]; then
    docs="$docs\${docs:+'
'}$word"; skip=; continue
  fi
  case $word in
    '<<'|'<<-') skip=heredoc; continue ;;
    ';'|'&'|'|'|'('|')'|'{'|'}') finish; continue ;;
    \#*) comment=1; continue ;;
  esac
  if [ -n "$skip" ]; then skip=; continue; fi
  case $state in
    start)
      case $word in *=*) continue ;; then|do|else|if|while|until|'!') continue ;; esac
      case \${word##*/} in
        git) state=git ;;
        gh) state=gh ;;
        command|time|nohup|env) state=runner ;;
        nice) state=nice ;;
        timeout) state=timeout ;;
        direnv) state=direnv ;;
        nix) state=nix ;;
        *) state=args ;;
      esac ;;
    runner)
      case $word in -u|--unset|-C|--chdir) skip=1 ;; -*|*=*) ;; *) state=start; case \${word##*/} in git) state=git ;; gh) state=gh ;; timeout) state=timeout ;; nice) state=nice ;; direnv) state=direnv ;; nix) state=nix ;; *) state=args ;; esac ;; esac ;;
    nice) case $word in -n|--adjustment) skip=1; state=start ;; -*) ;; *) state=start; case \${word##*/} in git) state=git ;; gh) state=gh ;; *) state=args ;; esac ;; esac ;;
    timeout) case $word in -k|-s|--kill-after|--signal) skip=1 ;; -*) ;; *) state=start ;; esac ;;
    direnv) [ "$word" = exec ] && { state=start; skip=1; } || state=args ;;
    nix) case $word in -c|--command) state=start ;; esac ;;
    git)
      case $word in
        -C|-c|--git-dir|--work-tree|--namespace|--config-env) skip=1 ;;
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
[ -z "$found" ] || printf 'yes\n'`.replaceAll('\\${', '${');

const INSPECT = [
  `LC_ALL=C sed -E ${quote(JSON_TOKENS)} | { ${SELECT_COMMAND}\n} | {`,
  'IFS= read -r shape',
  'if [ "$shape" = A ]; then',
  // Legacy shell argv is either a direct program or [shell, -c/-lc, text]. Keep other argv words opaque.
  '  IFS= read -r first; IFS= read -r second',
  '  case $first:$second in',
  `    '\"sh\":\"-c\"'|'\"bash\":\"-lc\"'|'\"bash\":\"-c\"'|'\"/bin/bash\":\"-lc\"'|'\"/bin/sh\":\"-c\"'|'\"zsh\":\"-c\"'|'\"/bin/zsh\":\"-lc\"') cat | LC_ALL=C sed ${quote(DECODE)} | LC_ALL=C sed -E ${quote(SHELL_QUOTES)} | LC_ALL=C sed -nE ${quote(SHELL_TOKENS)} ;;`,
  `    *) { printf '%s\\n%s\\n' "$first" "$second"; cat; } | LC_ALL=C sed ${quote(DECODE + '\ns/^/W/')} ;;`,
  '  esac',
  'else',
  `  LC_ALL=C sed ${quote(DECODE)} | LC_ALL=C sed -E ${quote(SHELL_QUOTES)} | LC_ALL=C sed -nE ${quote(SHELL_TOKENS)}`,
  'fi',
  `} | { ${LOOK}\n}`,
].join('\n');

const AWAY = '{"systemMessage":"Ferretry did not answer, so this went through without a look at its task."}';

/** Best-effort two-second ask. A prompt is drained in a separate job, including all early exits. */
export const taskAskCommand = (event: 'prompt' | 'hand-over', systemPath?: string): string => [
  'set +x',
  ...(systemPath === undefined ? [] : [`PATH=${quote(systemPath)}`]),
  'exec 2>/dev/null',
  ...(event === 'prompt'
    ? ['( : <&0 ) && [ ! -t 0 ] && { exec 3<&0; cat <&3 3<&- >/dev/null & }']
    : [`look=$(${INSPECT})`, '[ "$look" = yes ] || exit 0']),
  '[ -z "${CLAUDE_JOB_DIR:-}" ] || exit 0',
  'token="${FY_SESSION_TOKEN:-}"; home="${FY_HOME:-}"',
  `away() { ${event === 'prompt' ? ':' : `printf '%s\\n' ${quote(AWAY)}`}; exit 0; }`,
  '[ -n "$token" ] && [ -n "$home" ] && command -v curl >/dev/null 2>&1 || away',
  'case "$token" in *[!A-Za-z0-9_-]*) away ;; esac',
  `answer=$({ printf 'header = "Authorization: Bearer %s"\\n' "$token" | curl --disable --config - --unix-socket "$home/run/fyd.sock" --url http://localhost/v1/ferrets/hook-ask --request POST --header 'Content-Type: application/json' --data '{"event":"${event}"}' --connect-timeout 1 --max-time 2 --silent --write-out '\\n%{http_code}'; }) || away`,
  'case $answer in *\'
200\') answer=${answer%\'
200\'} ;; *) away ;; esac',
  'printf \'%s\\n\' "$answer"',
  'exit 0',
].join('\n');
