/**
 * The shell Claude Code 2.1.353 runs a command in, as it stood in `/proc` (folders and the hook's lines made up): `zsh`, or `bash` where that
 * is the person's shell. Between the snapshot and the command stand the lines of the person's own hooks and programs of Claude's.
 */
const HOOK_LINES = `FROM_A_HOOK='1'\n. '/home/user/hooks/env.sh'\n:`;
const CLAUDES_OWN = ` && \\builtin setopt NO_EXTENDED_GLOB NO_BARE_GLOB_QUAL NO_BRACE_CCL NO_MAGIC_EQUAL_SUBST NO_RC_QUOTES NO_EQUALS 2>/dev/null || true && { \\builtin unalias -- 'which'; \\builtin unset -f -- 'which'; } >/dev/null 2>&1 || true && { \\builtin unalias -- 'unsetenv'; \\builtin unset -f -- 'unsetenv'; } >/dev/null 2>&1 || true && { 'eval' 'case ":\${LD_LIBRARY_PATH:-/}:" in *[:\\;[:cntrl:]][!/]*) __cc_lib_rest="\${LD_LIBRARY_PATH}:"; __cc_lib_kept=; __cc_lib_drop=; while :; do case "$__cc_lib_rest" in '"'"''"'"') break;; esac; __cc_lib_size=\${#__cc_lib_rest}; __cc_lib_entry="\${__cc_lib_rest%%[:;[:cntrl:]]*}"; __cc_lib_rest="\${__cc_lib_rest#"$__cc_lib_entry"?}"; case $((\${#__cc_lib_rest} < __cc_lib_size)) in 0*) __cc_lib_drop=1; break;; esac; case "$__cc_lib_entry" in /*|'"'"'$ORIGIN'"'"'|'"'"'$ORIGIN/'"'"'*|'"'"'\${ORIGIN}'"'"'|'"'"'\${ORIGIN}/'"'"'*) __cc_lib_kept="\${__cc_lib_kept:+\${__cc_lib_kept}:}$__cc_lib_entry";; *) __cc_lib_drop=1;; esac; done; case "$__cc_lib_drop" in '"'"''"'"') ;; *) ( LD_LIBRARY_PATH= ) 2>/dev/null && LD_LIBRARY_PATH="\${__cc_lib_kept:-/dev/null/none}";; esac; unset -v __cc_lib_rest __cc_lib_kept __cc_lib_entry __cc_lib_size __cc_lib_drop;; esac' 2>/dev/null || :; } && { { \\builtin test -x /home/user/.claude/rm-guard/ab12cd/rm && PATH="/bin:\${PATH-}" /home/user/.claude/rm-guard/ab12cd/rm -f >/dev/null && \\builtin test -x /bin/sh && \\builtin export PATH=/home/user/.claude/rm-guard/ab12cd"\${PATH:+:$PATH}" && \\builtin shopt -s checkhash; } 2>/dev/null || :; }`;

export const claudeShell = (
  command: string,
  shell: 'zsh' | 'bash' = 'zsh',
  between = ` && ${HOOK_LINES}${CLAUDES_OWN}`,
): string =>
  `/usr/bin/${shell} -c source /home/user/.claude/shell-snapshots/snapshot-${shell}-ab12cd.sh 2>/dev/null || true${between} && eval '${command.replaceAll("'", `'"'"'`)}' < /dev/null && pwd -P >| /tmp/claude-5a4d-cwd`;
