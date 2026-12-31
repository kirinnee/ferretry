import { type AuditActor, type AuditDraft, ferretOf } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  type Redaction,
  type SocketAccept,
  decodeParameter,
  jsonResponse,
  parseBody,
} from '@ferretry/kernel/contract';
import {
  ControlBodySchema,
  PHONE_AUDIT,
  PhoneRefused,
  PhonesAnswerSchema,
  TreeAnswerSchema,
} from '../../contract/index.ts';
import type { PhoneService } from './phones.ts';
import { PhoneViewer } from './viewer.ts';

/** The phone a path names: both parts are the worker's own handles, so anything with a slash or a control character is refused. */
function target(call: CallContext): { worker: string; phone: string } {
  const worker = decodeParameter(call.params.get('worker') ?? '');
  const phone = decodeParameter(call.params.get('phone') ?? '');
  if (worker === undefined || phone === undefined || !/^[\w.:-]{1,64}$/u.test(phone) || !/^[\w-]{1,64}$/u.test(worker))
    throw new ApiError(404, 'That is not a phone this machine knows.', 'no_phone');
  return { worker, phone };
}

/** Who did it, as admission proved it: never read from a header, a query or a body. */
export function actorOf(call: CallContext): AuditActor {
  const credential = (call as { credential?: { tokenClass: string; principal?: { holder: string } } }).credential;
  if (credential?.tokenClass === 'device' && credential.principal !== undefined)
    return { kind: 'device', deviceId: credential.principal.holder };
  return credential === undefined ? { kind: 'anonymous' } : { kind: 'host' };
}

/** Which screen is acting: a device is its own id, the host and a call with no credential are one viewer each. */
export function viewerOf(call: CallContext): string {
  const ferret = ferretOf(call);
  if (ferret !== undefined) return `ferret:${ferret}`;
  const actor = actorOf(call);
  return actor.kind === 'device' ? `device:${actor.deviceId}` : actor.kind;
}

/** A refused act is one fixed sentence (and the worker's own one-line reason, already bounded), as an error response. */
async function refusing<T>(act: () => Promise<T> | T): Promise<T> {
  try {
    return await act();
  } catch (error) {
    if (error instanceof PhoneRefused) throw new ApiError(error.refusal.status, error.message, error.refusal.code);
    throw error;
  }
}

export function deviceRoutes(service: PhoneService, redaction: Redaction, audit: (draft: AuditDraft) => Promise<void>) {
  const record = async (
    call: CallContext,
    event: AuditDraft['event'],
    subject: string,
    detail?: AuditDraft['detail'],
  ) => {
    const ferret = ferretOf(call);
    const said = { ...detail, ...(ferret === undefined ? {} : { by: 'agent', ferret }) };
    await audit({
      event,
      actor: actorOf(call),
      subject,
      outcome: 'succeeded',
      ...(Object.keys(said).length === 0 ? {} : { detail: said }),
    });
  };
  return {
    'GET /v1/devices': async (call: CallContext) =>
      jsonResponse(PhonesAnswerSchema.parse({ phones: service.list(viewerOf(call)) })),
    'POST /v1/devices/:worker/:phone/open': async (call: CallContext) => {
      const { worker, phone } = target(call);
      const view = await refusing(() => service.open(worker, phone, viewerOf(call)));
      await record(call, PHONE_AUDIT.opened, `${worker}/${phone}`, { kind: view.kind });
      return jsonResponse(view);
    },
    'POST /v1/devices/:worker/:phone/close': async (call: CallContext) => {
      const { worker, phone } = target(call);
      await refusing(() => service.close(worker, phone));
      await record(call, PHONE_AUDIT.closed, `${worker}/${phone}`);
      return jsonResponse({ closed: true });
    },
    'POST /v1/devices/:worker/:phone/control': async (call: CallContext) => {
      const { worker, phone } = target(call);
      const { act } = await parseBody(call.request, ControlBodySchema, { maxBytes: 256 });
      const holder = await refusing(() => service.control(worker, phone, act, viewerOf(call)));
      await record(call, PHONE_AUDIT.control, `${worker}/${phone}`, { act });
      return jsonResponse({ holder });
    },
    // The phone's own words (labels) are read inside one redaction scope: a vault value on the screen is masked in the text.
    'GET /v1/devices/:worker/:phone/tree': async (call: CallContext) => {
      const { worker, phone } = target(call);
      const nodes = await refusing(() => service.tree(worker, phone, 'person'));
      const masked = await redaction.read(scope => nodes.map(node => ({ ...node, label: scope.text(node.label) })));
      return jsonResponse(TreeAnswerSchema.parse({ nodes: masked }));
    },
  };
}

/** The stream's accept: the checks run BEFORE the socket opens, so a refusal is a status and a sentence, not a close. */
export function viewerSocket(service: PhoneService): SocketAccept {
  return async call => {
    const { worker, phone } = target(call);
    // Same sentences the service would give: an unknown or closed phone is refused here, with its status.
    const view = service.list().find(candidate => candidate.worker === worker && candidate.id === phone);
    if (view === undefined) throw new ApiError(404, 'That worker does not list that phone.', 'no_phone');
    if (!view.open) throw new ApiError(409, 'Open the phone first.', 'not_open');
    const viewer = viewerOf(call);
    return async downstream => new PhoneViewer(service, worker, phone, downstream, viewer);
  };
}
