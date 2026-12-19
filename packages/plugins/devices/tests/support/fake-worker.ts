import { type TestHost, device } from '@ferretry/kernel/testing';
import { must } from './must.ts';
import {
  ChannelReader,
  type DaemonMessage,
  DaemonMessageSchema,
  type Phone,
  REMOTES_PROTOCOL,
  type RemoteCapability,
  type WorkerMessage,
  encodeMessage,
  encodePicture,
} from '@ferretry/plugin-remotes/contract';

export const WORKER = `fy_device_id_${'w'.repeat(22)}`;
export const PIXEL: Phone = { id: 'emulator-5554', kind: 'android', name: 'Pixel 8', width: 1080, height: 2400 };
export const IPHONE: Phone = { id: 'SIM-1', kind: 'ios', name: 'iPhone 16', width: 1179, height: 2556 };

const jpeg = (mark: number, size = 120_000): Uint8Array => {
  const bytes = new Uint8Array(size);
  bytes.set([0xff, 0xd8, 0xff, mark]);
  return bytes;
};

/**
 * A FAKE WORKER over the REAL link: the Remotes plugin's own socket in a real test host, a hello, and then the capability
 * channel's frames both ways. `heard()` reads what the daemon sent it since the last call.
 */
export async function linkWorker(host: TestHost, offers: readonly RemoteCapability[] = ['android'], id = WORKER) {
  const link = await host.socket('/v1/remotes/link', { as: device(id) });
  link.handler?.fromClient(
    JSON.stringify({ t: 'hello', protocol: REMOTES_PROTOCOL, name: 'android vm', capabilities: offers }),
  );
  const reader = new ChannelReader<DaemonMessage>(DaemonMessageSchema);
  let read = 0;
  const worker = {
    link,
    send: (message: WorkerMessage) => link.handler?.fromClient(must(encodeMessage(message))),
    picture: (phone: string, serial: number, mark: number) =>
      link.handler?.fromClient(must(encodePicture({ phone, serial, width: 1080, height: 2400, jpeg: jpeg(mark) }))),
    /** Everything the daemon wrote since last time, as messages. */
    heard(): DaemonMessage[] {
      const out: DaemonMessage[] = [];
      for (; read < link.frames.length; read += 1) {
        const frame = link.frames[read];
        if (frame === undefined || typeof frame === 'string') continue;
        const step = reader.feed(frame);
        if (step.ok) for (const f of step.frames) if (f.kind === 'message') out.push(f.message);
      }
      return out;
    },
    /** Waits (real turns) until the daemon has said something, then answers it with `answer`. */
    async answer(answer: (message: DaemonMessage) => WorkerMessage | undefined): Promise<DaemonMessage> {
      for (let turn = 0; turn < 200; turn += 1) {
        const [message] = worker.heard();
        if (message !== undefined) {
          const reply = answer(message);
          if (reply !== undefined) worker.send(reply);
          return message;
        }
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      throw new Error('the daemon said nothing to the worker');
    },
  };
  return worker;
}
