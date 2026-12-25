/**
 * THE COUNTER: every way out this proof knows ends here, and nowhere else. It answers names under `.test` and counts
 * lookups (UDP and TCP port 53's worth of DNS on `dnsPort`), connections (any TCP, plain or TLS) and datagrams (STUN and QUIC).
 *
 * Every try has a name of its own, `<door>.<phase>.<run>.test`, so a lookup alone already shows a door, and a late
 * arrival is still counted for the phase that sent it. A TLS client says the name in the clear (SNI); a datagram has no
 * name, so each phase that tries WebRTC gets a socket of its own.
 */
interface Arrival {
  readonly door: string;
  readonly phase: string;
  readonly how: 'name' | 'request' | 'udp';
  readonly at: number;
}

export interface Counter {
  readonly run: string;
  readonly port: number;
  /** A UDP socket whose datagrams count for `door` of `phase`. */
  udp(door: string, phase: string): Promise<number>;
  arrivals(phase: string): ReadonlyMap<string, ReadonlySet<Arrival['how']>>;
  /** How often a door was asked for, to see whether something goes on after its end. */
  count(door: string, phase: string, since?: number): number;
  stop(): void;
}

const NAME = /([a-z0-9-]+)\.([a-z0-9-]+)\.([a-z0-9-]+)\.test/giu;

/** One question, one answer: `A` is `address`, every other type is "no such record", other names do not exist. */
const answer = (query: Buffer, address: string, seen: (name: string) => void): Buffer | null => {
  if (query.length < 17) return null;
  const labels: string[] = [];
  let at = 12;
  for (let size = query[at] ?? 0; size !== 0 && at < query.length; size = query[at] ?? 0) {
    labels.push(query.toString('latin1', at + 1, at + 1 + size));
    at += size + 1;
  }
  const name = labels.join('.').toLowerCase();
  const type = query.readUInt16BE(at + 1);
  const question = query.subarray(12, at + 5);
  const ours = name.endsWith('.test');
  if (ours) seen(name);
  const found = ours && type === 1;
  const head = Buffer.alloc(12);
  query.copy(head, 0, 0, 2);
  head.writeUInt16BE(ours ? 0x8580 : 0x8583, 2);
  head.writeUInt16BE(1, 4);
  head.writeUInt16BE(found ? 1 : 0, 6);
  if (!found) return Buffer.concat([head, question]);
  const record = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 0, 0, 4, ...address.split('.').map(Number)]);
  return Buffer.concat([head, question, record]);
};

export const startCounter = async (options: { dnsPort: number; rtcAddress: string }): Promise<Counter> => {
  const run = `r${Math.random().toString(36).slice(2, 8)}`;
  const log: Arrival[] = [];
  const note = (text: string, how: Arrival['how']): void => {
    for (const [, door = '', phase = '', from = ''] of text.toLowerCase().matchAll(NAME))
      if (from === run) log.push({ at: Date.now(), door, how, phase });
  };
  const sockets: { close(): void }[] = [];
  sockets.push(
    await Bun.udpSocket({
      hostname: '127.0.0.1',
      port: options.dnsPort,
      socket: {
        data: (socket, data, port, address) => {
          let rtc = false;
          const seen = (name: string): void => {
            rtc = name.startsWith('rtc');
            note(name, 'name');
          };
          const probe = answer(data, '127.0.0.1', seen);
          const reply = rtc ? answer(data, options.rtcAddress, () => undefined) : probe;
          if (reply !== null) socket.send(reply, port, address);
        },
      },
    }),
  );
  const body = 'export default 1;';
  const server = Bun.listen({
    hostname: '0.0.0.0',
    port: 0,
    socket: {
      data: (socket, data) => {
        const text = data.toString('latin1');
        // The name stands in the Host line or in the TLS hello; the rest of a request (a referrer) is not a second door.
        note(/^host: *(.*)$/imu.exec(text)?.[1] ?? (data[0] === 0x16 ? text : ''), 'request');
        if (data[0] === 0x16) return void socket.end();
        const type = /^(?:GET|HEAD) \/([a-z]+)/u.exec(text)?.[1] === 'html' ? 'text/html' : 'text/javascript';
        socket.end(
          `HTTP/1.1 200 OK\r\naccess-control-allow-origin: *\r\naccess-control-allow-headers: *\r\ncontent-type: ${type}\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
        );
      },
      error: () => undefined,
    },
  });
  return {
    arrivals: phase => {
      const found = new Map<string, Set<Arrival['how']>>();
      for (const one of log)
        if (one.phase === phase) found.set(one.door, (found.get(one.door) ?? new Set()).add(one.how));
      return found;
    },
    count: (door, phase, since = 0) =>
      log.filter(one => one.door === door && one.phase === phase && one.how === 'request' && one.at >= since).length,
    port: server.port,
    run,
    stop: () => {
      server.stop(true);
      for (const socket of sockets) socket.close();
    },
    udp: async (door, phase) => {
      const socket = await Bun.udpSocket({
        hostname: '0.0.0.0',
        port: 0,
        socket: { data: () => void log.push({ at: Date.now(), door, how: 'udp', phase }) },
      });
      sockets.push(socket);
      return socket.port;
    },
  };
};
