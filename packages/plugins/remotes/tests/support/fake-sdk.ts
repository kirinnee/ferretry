import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A FAKE ANDROID SDK OF PROGRAMS: `platform-tools/adb` is a small shell script that records its argv (tab-joined, one call a line) and
 * answers from files in a state directory the test writes (`FAKE_PHONE_STATE`). It is a program on disk that `fyw` runs as it runs the
 * real one, so the worker's own code, argv arrays and timeouts are all real.
 */
const ADB = `#!/bin/sh
S="$FAKE_PHONE_STATE"
T=$(printf '\\t')
line=""
for a in "$@"; do line="$line\${line:+$T}$a"; done
printf '%s\\n' "$line" >> "$S/adb.log"
case "$*" in
  *"shell wm size") cat "$S/wm-size.txt" ;;
  *"exec-out screencap -p") cat "$S/screen.png" ;;
  *"uiautomator dump"*) cat "$S/tree.xml" ;;
  "devices -l") cat "$S/devices.txt" ;;
esac
exit 0
`;

export function fakeSdk(files: {
  readonly devices: string;
  readonly size: string;
  readonly screen: Uint8Array;
  readonly tree: string;
}) {
  const state = mkdtempSync(join(tmpdir(), 'fyw-sdk-'));
  mkdirSync(join(state, 'sdk', 'platform-tools'), { recursive: true });
  writeFileSync(join(state, 'sdk', 'platform-tools', 'adb'), ADB);
  chmodSync(join(state, 'sdk', 'platform-tools', 'adb'), 0o755);
  writeFileSync(join(state, 'devices.txt'), files.devices);
  writeFileSync(join(state, 'wm-size.txt'), files.size);
  writeFileSync(join(state, 'screen.png'), files.screen);
  writeFileSync(join(state, 'tree.xml'), files.tree);
  writeFileSync(join(state, 'adb.log'), '');
  const calls = (): string[] =>
    readFileSync(join(state, 'adb.log'), 'utf8')
      .split('\n')
      .filter(line => line !== '')
      .map(line => line.split('\t').join(' '));
  return {
    state,
    sdk: join(state, 'sdk'),
    calls,
    setScreen: (png: Uint8Array) => writeFileSync(join(state, 'screen.png'), png),
    /** What was asked of one phone besides listing and pictures. */
    acts: (serial: string) =>
      calls()
        .filter(line => line.startsWith(`-s ${serial} `))
        .map(line => line.slice(`-s ${serial} `.length))
        .filter(line => line.startsWith('shell input') || line.startsWith('exec-out uiautomator')),
    shots: (serial: string) => calls().filter(line => line === `-s ${serial} exec-out screencap -p`).length,
    remove: () => rmSync(state, { recursive: true, force: true }),
  };
}
