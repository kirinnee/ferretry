import { device, testHost } from '@ferretry/kernel/testing';
import { type ByteLink, LaneMux, REMOTES_PROTOCOL } from '@ferretry/plugin-remotes/contract';
import remotes from '@ferretry/plugin-remotes/daemon';
import { phoneLane } from '@ferretry/plugin-remotes/phones-worker';
import devices from '../../daemon/index.ts';

export const WORKER = `fy_device_id_${'w'.repeat(22)}`;

/** The gate is faked (its admission is the test host's own); what the plugin hands it to record is dropped. */
const gate = { audit: async () => undefined, policy: () => undefined };

/**
 * A REAL DAEMON SIDE AND A REAL WORKER PHONES LANE ON ONE LINK: the Remotes and Devices plugins in a test host, and the worker's
 * own end of the link's `phones` lane (the same lane mux the daemon runs, over the test host's link socket) running `phoneLane`, the
 * composition `fyw run` uses, with `environment` saying where `adb` is. Nothing of the worker is faked here, except the clock it
 * times a finger with when a test hands one in (`now`).
 */
export async function workerOnRealLink(
  environment: Readonly<Record<string, string | undefined>>,
  now: () => number = Date.now,
) {
  const host = await testHost({ plugins: [remotes, devices], fakes: { gate } });
  const link = await host.socket('/v1/remotes/link', { as: device(WORKER) });
  link.handler?.fromClient(
    JSON.stringify({ t: 'hello', protocol: REMOTES_PROTOCOL, name: 'android vm', capabilities: ['android'] }),
  );
  const incoming = new Set<(chunk: Uint8Array) => void>();
  const closed = new Set<() => void>();
  let read = 0;
  const poll = setInterval(() => {
    for (; read < link.frames.length; read += 1) {
      const frame = link.frames[read];
      if (frame === undefined || typeof frame === 'string') continue;
      for (const listener of [...incoming]) listener(frame);
    }
  }, 2);
  const raw: ByteLink = {
    write: bytes => {
      link.handler?.fromClient(bytes.slice());
      return bytes.length;
    },
    onData: listener => {
      incoming.add(listener);
      return () => incoming.delete(listener);
    },
    onWritable: () => () => undefined,
    onClose: listener => {
      closed.add(listener);
      return () => closed.delete(listener);
    },
    close: () => undefined,
  };
  const lane = new LaneMux(raw, sentence => {
    throw new Error(sentence);
  }).lane('phones');
  const said: string[] = [];
  const stopLane = phoneLane({
    environment,
    timer: (delayMs, run) => {
      const handle = setTimeout(run, delayMs);
      return () => clearTimeout(handle);
    },
    now,
    say: line => void said.push(line),
  })(lane, ['android']);
  return {
    host,
    link,
    said,
    closed,
    /** The link ends as the worker would hear it: the daemon's side goes, then the worker's lane mux is told. */
    dropLink: () => {
      link.handler?.close();
      for (const listener of [...closed]) listener();
    },
    stop: () => {
      stopLane();
      clearInterval(poll);
    },
  };
}
