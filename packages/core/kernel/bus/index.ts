/**
 * `@ferretry/kernel/bus` — the Process bus ENGINE (CORE-30, FT-2): the library and the three transports. The contract it
 * implements is `@ferretry/kernel/contract/bus`; the guide is `docs/process-bus.md`. Nothing here is wired into boot:
 * hosted processes (FT-3) and the host link (FT-4) are what launch and connect it.
 */
export { messagePortLink, type MessagePortLike } from './adapters/message-port.ts';
export { socketLink, type SocketLike, type SocketLink } from './adapters/socket.ts';
export { stdioLink, type ReadableLike, type WritableLike } from './adapters/stdio.ts';
export { AnswerMemory, fail, fingerprint } from './lib/answers.ts';
export { BeatWatch, CrashBudget, parkedPeer, startBeating } from './lib/beats.ts';
export { Caps, Lanes } from './lib/caps.ts';
export { decodeFrame, encodeFrame } from './lib/codec.ts';
export { StreamFollower, StreamServer, type StreamItem, type StreamSource, type StreamStart } from './lib/credit.ts';
export {
  ADMIT_HELD_BYTES,
  ADMIT_HELD_FRAMES,
  BusEngine,
  type Admission,
  type EngineMethod,
  type EngineOptions,
  type RawHandler,
  type SizedTransport,
} from './lib/engine.ts';
export { FramedTransport, type ByteLink } from './lib/framed.ts';
export { parseHostFrame, parseProcessFrame } from './lib/parse.ts';
