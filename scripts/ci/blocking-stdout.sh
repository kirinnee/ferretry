#!/usr/bin/env bash
# Sourced by the CI scripts that dump big logs to the step's stdout.
#
# A runner step's stdout is a pipe, and one open file description is SHARED by every process that inherited it: a child
# (bun, node) that sets O_NONBLOCK on it leaves the whole step non-blocking, so a large `cat` into a slow reader fails
# with EAGAIN ("write error: Resource temporarily unavailable") and, under `set -e`, kills a step whose parts all passed
# (CORE-76a run 48666940190). Opening the pipe again through /proc gives this shell a NEW description with its own,
# blocking flags, so the dump waits for the reader instead of failing. Where /proc is not there (macOS) or stdout is not a
# pipe (a file or a terminal cannot return EAGAIN here, and reopening a file would truncate it) nothing changes.
blocking_stdout() {
  [[ -p /dev/stdout && -e /proc/self/fd/1 ]] || return 0
  # Probe in a subshell first: a failed redirect on `exec` ends the whole script.
  (: >>/proc/self/fd/1) 2>/dev/null || return 0
  exec 1>>/proc/self/fd/1
}
