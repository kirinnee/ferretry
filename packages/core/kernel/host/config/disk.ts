import type { ConfigIssue } from './check.ts';
import type { HostFs } from '../state/host-fs.ts';
import type { DiskState } from './evaluate.ts';
import { CONFIG_FILE_MAX_BYTES, configTextTooLarge } from '@ferretry/std/yaml';

const isUtf8 = (bytes: Uint8Array): boolean => {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
};

/**
 * One configuration file as the kernel reads it, at boot, on every reload and under `fyd --check`: a link, a
 * non-regular file or one past the 256 KiB cap is `unreadable` (its last good version stays), never read whole.
 */
export async function readConfigDisk(fs: HostFs, absolute: string): Promise<DiskState> {
  let info: Awaited<ReturnType<HostFs['info']>>;
  try {
    info = await fs.info(absolute);
  } catch {
    return { kind: 'unreadable' };
  }
  if (info === undefined) return { kind: 'absent' };
  if (!info.regularFile || info.size > CONFIG_FILE_MAX_BYTES) return { kind: 'unreadable' };
  try {
    // Read with a hard bound, at most one byte past the cap: the size above was read before the bytes, and a file
    // that grew in between is never read whole — only far enough to see it is over the cap.
    const read = await fs.readTail(absolute, CONFIG_FILE_MAX_BYTES + 1);
    if (read === undefined) return { kind: 'absent' };
    if (read.from > 0 || read.bytes.byteLength > CONFIG_FILE_MAX_BYTES) return { kind: 'unreadable' };
    const text = new TextDecoder().decode(read.bytes);
    if (configTextTooLarge(text)) return { kind: 'unreadable' };
    // The text above is what every read uses (invalid bytes are U+FFFD), so a non-UTF-8 file still reads and its etag is
    // unchanged; it is only marked, so a WRITE can refuse to replace bytes it did not edit.
    return isUtf8(read.bytes) ? { kind: 'text', text } : { kind: 'text', text, lossy: true };
  } catch {
    return { kind: 'unreadable' };
  }
}

/** v4's own document in the config folder. 5.0 reads nothing from it, so a setting left in it does nothing. */
export const V4_DAEMON_DOCUMENT = 'daemon.json';

/**
 * A warning when the leftover `config/daemon.json` still holds a `relay` setting, which 5.0 ignores (the switch is
 * `config/connections.yaml`). The value is NEVER read into the sentence: a relay address can be private. A file that is
 * missing, unreadable, not JSON or not a mapping, and a key set to nothing (`null`), say nothing.
 */
export async function leftoverRelayIssues(fs: HostFs, root: string): Promise<readonly ConfigIssue[]> {
  const disk = await readConfigDisk(fs, `${root}/${V4_DAEMON_DOCUMENT}`);
  if (disk.kind !== 'text') return [];
  try {
    const document: unknown = JSON.parse(disk.text);
    if (typeof document !== 'object' || document === null || Array.isArray(document)) return [];
    if ((document as Record<string, unknown>).relay == null) return [];
  } catch {
    return [];
  }
  return [
    {
      path: V4_DAEMON_DOCUMENT,
      severity: 'warning',
      message: 'holds a relay setting 5.0 ignores; the switch is config/connections.yaml',
      fix: 'set the relay in config/connections.yaml (fy config guide), then remove the "relay" entry from config/daemon.json',
    },
  ];
}
