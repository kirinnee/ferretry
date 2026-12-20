import type { DeviceKey } from './device-key.ts';
import { KeyFileError, loadIdentity, WORKER_BIN, type WorkerIdentity } from './key-file.ts';
import { reachOverTransport, rotateKey, type RotationSender, submitOverTransport } from './rotate.ts';

export interface RotateCommandPorts {
  readonly directory: string;
  /** A session transport on the CURRENT key (the real one also tries a pending key once). The command closes it. */
  readonly open: (identity: WorkerIdentity) => Promise<RotationSender & { close(): void }>;
  readonly newKey: () => Promise<DeviceKey>;
}

/**
 * `fyw rotate`: replaces this machine's device key (docs/remotes.md, "Key rotation"). A worker rotates when its owner runs this (or
 * schedules it): the daemon never asks. It opens one session on the CURRENT key, sends the replacement with its proof on that
 * session, and keeps the old key until the daemon says it took the new one (`rotate.ts`). Every outcome is one sentence.
 */
export async function rotateCommand(ports: RotateCommandPorts): Promise<string> {
  const identity = loadIdentity(ports.directory);
  if (identity === undefined) {
    throw new KeyFileError(`This machine is not registered. Run \`${WORKER_BIN} register <pairing link>\` first.`);
  }
  const transport = await ports.open(identity);
  try {
    const verdict = await rotateKey({
      directory: ports.directory,
      identity,
      newKey: ports.newKey,
      submit: submitOverTransport(transport),
      reach: reachOverTransport(transport),
    });
    if (verdict === 'rotated') return 'This machine has a new key. The old one no longer opens a session.';
    if (verdict === 'refused') return 'The daemon did not take the new key; the old key is unchanged.';
    return `Nothing settled the new key yet, so it is kept beside the old one and tried when this machine next connects. Run \`${WORKER_BIN} rotate\` again to settle it.`;
  } finally {
    transport.close();
  }
}
