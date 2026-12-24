import {
  CREDIT_WINDOW_FRAMES,
  completeClientHandshake,
  decodeCreditPayload,
  decodeDaemonHello,
  decodeFrame,
  deviceAuthMessage,
  encodeCreditPayload,
  encodeFrame,
  encodeHandshakeMessage,
  FRAME_KINDS,
  fromBase64Url,
  MAX_PLAINTEXT_BYTES,
  openChannel,
  partitionTunnelBody,
  openRecord,
  sealRecord,
  SESSION_PROTOCOL_ID,
  startClientHandshake,
  toBase64Url,
  utf8Bytes,
  WebCryptoSessionCrypto,
  type SessionFrame,
} from '@ferretry/kernel/session';

/** A real paired device over the production direct carrier and sealed-session codec. No admission stand-in. */
export async function deviceClient(url: string, daemon: string, device: string, key: CryptoKey) {
  const codec = new WebCryptoSessionCrypto();
  const socket = new WebSocket(`${url.replace(/^http/u, 'ws')}/v1/rendezvous/${daemon}/client`);
  socket.binaryType = 'arraybuffer';
  const inbox: SessionFrame[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  // Flow control, as the app's own session client keeps it: a sender may have at most one window of frames outstanding, and a
  // receiver hands credit back once it owes half a window. A chunk of a move is far more than one window of frames.
  let allowance = CREDIT_WINDOW_FRAMES as number;
  let consumed = 0;
  let credited = 0;
  socket.onmessage = event => {
    if (typeof event.data === 'string') return;
    const decoded = decodeFrame(new Uint8Array(event.data as ArrayBuffer));
    if (!decoded.ok) return;
    if (decoded.frame.kind === FRAME_KINDS.credit) {
      const granted = decodeCreditPayload(decoded.frame.payload) ?? 0;
      allowance = Math.min(CREDIT_WINDOW_FRAMES, allowance + granted);
    } else inbox.push(decoded.frame);
    wake?.();
  };
  socket.onclose = () => {
    ended = true;
    wake?.();
  };
  const next = async (): Promise<SessionFrame> => {
    while (inbox.length === 0) {
      if (ended) throw new Error('the synthetic device session closed');
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          wake = undefined;
          reject(new Error('device response timed out'));
        }, 5000);
        wake = () => {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        };
      });
    }
    const frame = inbox.shift();
    if (frame === undefined) throw new Error('missing frame');
    consumed += 1;
    if (consumed - credited >= CREDIT_WINDOW_FRAMES / 2) {
      socket.send(
        new Uint8Array(
          encodeFrame({
            kind: FRAME_KINDS.credit,
            sessionId: frame.sessionId,
            sequence: 0,
            payload: encodeCreditPayload(consumed - credited),
          }),
        ),
      );
      credited = consumed;
    }
    return frame;
  };
  const credit = async (): Promise<void> => {
    while (allowance <= 0) {
      if (ended) throw new Error('the synthetic device session closed');
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          wake = undefined;
          reject(new Error('device credit timed out'));
        }, 5000);
        wake = () => {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        };
      });
    }
    allowance -= 1;
  };
  try {
    const ready = await next();
    const pending = await startClientHandshake(codec, ready.sessionId, daemon);
    socket.send(
      new Uint8Array(
        encodeFrame({
          kind: FRAME_KINDS.handshake,
          sessionId: ready.sessionId,
          sequence: 0,
          payload: encodeHandshakeMessage(pending.hello),
        }),
      ),
    );
    let hello = await next();
    while (hello.kind === FRAME_KINDS.credit) hello = await next();
    const decoded = decodeDaemonHello(hello.payload);
    if (decoded === null) throw new Error('missing daemon hello');
    const complete = await completeClientHandshake(codec, pending, decoded);
    if (!complete.ok) throw new Error(complete.reason);
    let channel = openChannel(ready.sessionId, complete.keys, 'client');
    const send = async (record: unknown) => {
      await credit();
      const sealed = await sealRecord(codec, channel, utf8Bytes(JSON.stringify(record)));
      if (!sealed.ok) throw new Error(sealed.reason);
      channel = sealed.state;
      socket.send(new Uint8Array(encodeFrame(sealed.frame)));
    };
    const receive = async () => {
      let frame = await next();
      while (frame.kind === FRAME_KINDS.credit) frame = await next();
      const opened = await openRecord(codec, channel, frame);
      if (!opened.ok) throw new Error(opened.reason);
      channel = opened.state;
      return JSON.parse(new TextDecoder().decode(opened.plaintext)) as {
        t: string;
        status?: number;
        body?: string;
        headers?: Record<string, string>;
        more?: boolean;
      };
    };
    const appSession = toBase64Url(codec.randomBytes(16));
    const proof = await codec.signEd25519(
      codec.deviceKeyHandle(key),
      deviceAuthMessage(complete.keys.transcriptHash, 'auth', device, appSession),
    );
    await send({ t: 'auth', protocol: SESSION_PROTOCOL_ID, deviceId: device, appSession, proof: toBase64Url(proof) });
    if ((await receive()).t !== 'authenticated') throw new Error('device authentication refused');
    let sequence = 0;
    return {
      close: () => socket.close(),
      request: async (method: string, path: string, body?: unknown, headers?: Record<string, string>) => {
        // A body bigger than one record travels as ordered parts, cut by the protocol's own rule.
        const id = ++sequence;
        const head = { t: 'req', id, method, path, ...(headers === undefined ? {} : { headers }) };
        const text = body === undefined ? undefined : JSON.stringify(body);
        const parts =
          text === undefined
            ? []
            : partitionTunnelBody(
                text,
                MAX_PLAINTEXT_BYTES - utf8Bytes(JSON.stringify({ ...head, body: '', more: true })).byteLength - 64,
              );
        if (parts.length <= 1) await send({ ...head, ...(text === undefined ? {} : { body: text }) });
        else
          for (const [index, part] of parts.entries()) {
            const more = index < parts.length - 1 ? { more: true } : {};
            await send(index === 0 ? { ...head, body: part, ...more } : { t: 'req-more', id, body: part, ...more });
          }
        const response = await receive();
        if (response.t !== 'res') throw new Error('missing request response');
        let receivedBody = response.body ?? '';
        let more = response.more;
        while (more) {
          const part = await receive();
          if (part.t !== 'res-more') throw new Error('missing response continuation');
          receivedBody += part.body ?? '';
          more = part.more;
        }
        const encoding = response.headers?.['content-transfer-encoding'];
        const bytes = encoding === 'base64url' ? (fromBase64Url(receivedBody) ?? undefined) : undefined;
        return { ...response, body: receivedBody, ...(bytes === undefined ? {} : { bytes }) };
      },
    };
  } catch (error) {
    socket.close();
    throw error;
  }
}
