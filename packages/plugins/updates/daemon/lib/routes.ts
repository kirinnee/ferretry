/** Updates' route handlers: parse, ask the service, answer. Refusals are final sentences with a code. */
import {
  ApiError,
  arrivedOnHost,
  type CallContext,
  errorResponse,
  jsonResponse,
  type PlainApiResponse,
  type UpdateHostPort,
  parseBody,
} from '@ferretry/kernel/contract';
import { claimOwnerOnly, isFerretCall, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import {
  DaemonUpdateSettingsPatchSchema,
  DaemonUpdateStartRequestSchema,
  DeleteUpdateCopiesRequestSchema,
  type DaemonUpdateView,
  UPDATE_HOST_CODES,
  UPDATES_CONFIG,
} from '../../contract/index.ts';
import type { ConfigDoor } from './config-door.ts';
import type { PreviewUpdates } from './preview.ts';
import { DaemonUpdateRefusal, type DaemonUpdateSubsystem } from './service.ts';
import type { UpdateLaunchOutcome } from './ports.ts';

/** Restarting the daemon: the client's own `daemon restart`, started detached (the kernel's update host). */
export interface DaemonRestarter {
  /** The client's name, for the sentence that tells a person how to restart by hand. */
  readonly clientName: string;
  launch(): Promise<UpdateLaunchOutcome>;
}

/**
 * The largest body these routes have a use for. Read through the kernel's `parseBody` (today's `api/body.ts`), so the
 * refusals are today's: `413 body_too_large`, `400 invalid_json`, `400 invalid_request`.
 */
const BODY_LIMIT = { maxBytes: 4 * 1024 } as const;

/** Restates a domain refusal as a 409 carrying its code, so the app can say the right sentence. */
function refuse(error: unknown): PlainApiResponse {
  if (!(error instanceof DaemonUpdateRefusal)) throw error;
  return errorResponse(409, error.message, error.code);
}

const hostUnavailable = (): PlainApiResponse =>
  errorResponse(
    503,
    'this daemon cannot read its own build yet, so it cannot tell whether it is behind',
    UPDATE_HOST_CODES.hostUnavailable,
  );

/**
 * `GET`, `POST` and `PATCH /v1/daemon/update[/settings]` (docs/updating.md). Gate demands `fleet.configure` of a person
 * before these run; the handler adds today's `ownerOnly` gate (`runtime/mounts/daemon-update.ts`) through Gate's
 * {@link claimOwnerOnly}: an agent cannot update the machine (the owner does), and a governed device confirms with a
 * FRESH passkey that is CLAIMED before the act, so one proof admits one act and a failed act has used it up. Turning
 * automatic install OFF never needs one — the safe direction is never gated — but a ferret still may not change how
 * the machine updates.
 */
export function updateRoutes(
  subsystem: DaemonUpdateSubsystem,
  door: ConfigDoor | undefined,
  hostReady: () => Promise<boolean> = async () => true,
  restarter?: DaemonRestarter,
) {
  return {
    'GET /v1/daemon/update': async () =>
      !(await hostReady()) ? hostUnavailable() : jsonResponse(await subsystem.view()),

    'POST /v1/daemon/update': async (call: CallContext) => {
      const request = await parseBody(call.request, DaemonUpdateStartRequestSchema, BODY_LIMIT);
      const refused = claimOwnerOnly(call, 'update this machine');
      if (refused !== undefined) return refused;
      if (!(await hostReady())) return hostUnavailable();
      let view: DaemonUpdateView;
      try {
        view = await subsystem.start(request);
      } catch (error) {
        return refuse(error);
      }
      return jsonResponse(view, 202);
    },

    /**
     * Restarts the daemon (Settings › Plugins "Restart now"; docs/design/plugin-system.md). Admitted as an update is: an
     * agent cannot, a governed device confirms with a fresh passkey claimed before the act. It restarts ONLY when the
     * client's own restart can be started, because that is what hands the daemon back to whatever supervises it (or starts
     * it again): when it cannot, the daemon is left running and the sentence says how to restart by hand.
     */
    'POST /v1/daemon/restart': async (call: CallContext) => {
      const refused = claimOwnerOnly(call, 'restart this machine');
      if (refused !== undefined) return refused;
      const client = restarter?.clientName ?? 'fy';
      const launched = restarter === undefined ? undefined : await restarter.launch();
      if (launched?.kind !== 'started')
        return errorResponse(
          409,
          `This daemon could not start its own restart (${launched?.reason ?? 'it was not given the means'}), and nothing else would bring it back, so it was left running. Restart it by hand with \`${client} daemon restart\`.`,
          UPDATE_HOST_CODES.restartUnavailable,
        );
      return jsonResponse({ restarting: true }, 202);
    },

    'PATCH /v1/daemon/update/settings': async (call: CallContext) => {
      const patch = await parseBody(call.request, DaemonUpdateSettingsPatchSchema, BODY_LIMIT);
      if (patch.autoInstall) {
        const refused = claimOwnerOnly(call, 'turn on automatic updates');
        if (refused !== undefined) return refused;
      } else if (isFerretCall(call)) {
        throw new ApiError(403, 'a ferret cannot change how this machine updates; the owner does', 'forbidden');
      }
      if (!(await hostReady())) return hostUnavailable();
      if (door === undefined)
        return errorResponse(503, 'this daemon cannot change its settings yet', UPDATE_HOST_CODES.configUnavailable);
      const written = await door.write(UPDATES_CONFIG, undefined, { patch });
      if (written.kind === 'refused')
        return errorResponse(422, `the setting was refused: ${written.reason}`, UPDATE_HOST_CODES.settingRefused, {
          issues: written.issues,
        });
      const view = await subsystem.view();
      return written.kind === 'held' ? jsonResponse({ held: written.sentences, view }, 202) : jsonResponse(view);
    },
  };
}

/** The largest list a computer could show: a thousand dates. */
const COPIES_LIMIT = { maxBytes: 32 * 1024 } as const;

/**
 * The copies the updates left (docs/updating.md, "The copies stay"). A press deletes exactly the ones the person was shown, as the owner's
 * own act; it waits for an update that runs, because that one is making a copy.
 */
export function copiesRoutes(
  host: Pick<UpdateHostPort, 'homeCopies' | 'deleteOlderCopies' | 'previewRun'>,
  hostReady: () => Promise<boolean>,
) {
  return {
    'GET /v1/daemon/update/copies': async () =>
      !(await hostReady()) ? hostUnavailable() : jsonResponse(await host.homeCopies()),

    'POST /v1/daemon/update/copies/delete': async (call: CallContext) => {
      const { stamps } = await parseBody(call.request, DeleteUpdateCopiesRequestSchema, COPIES_LIMIT);
      const refused = claimOwnerOnly(call, 'delete the older copies of your data', STEP_UP_ACTS.deleteOlderCopies);
      if (refused !== undefined) return refused;
      if (!(await hostReady())) return hostUnavailable();
      if ((await host.previewRun())?.alive === true)
        return errorResponse(409, 'an update runs now. Try again when it is done', UPDATE_HOST_CODES.copiesBusy);
      const { kind } = await host.deleteOlderCopies(stamps);
      if (kind === 'busy')
        return errorResponse(409, 'the older copies are being deleted already', UPDATE_HOST_CODES.copiesBusy);
      if (kind === 'changed')
        return errorResponse(
          409,
          'the copies have changed since this page showed them. Nothing was deleted: look again',
          UPDATE_HOST_CODES.copiesChanged,
        );
      return jsonResponse(await host.homeCopies(), 202);
    },
  };
}

/** The rolling preview's two routes (docs/updating.md). */
/** Who may press, said from the credential: the Gate hands a `grantOnly` door no grants to read (`update-now-locked.test.tsx`, over a real daemon). */
const mayPress = ({ credential, request }: CallContext): boolean =>
  credential?.kind === 'authenticated' &&
  (credential.tokenClass === 'device' || arrivedOnHost(request, credential.tokenClass === 'admin'));

export function previewRoutes(preview: Pick<PreviewUpdates, 'door' | 'start'>, hostReady: () => Promise<boolean>) {
  return {
    /**
     * THE ONE DOOR AN APP OF ANOTHER BUILD MAY USE (`UpdateDoor`, its form frozen): a computer that is behind in a core piece
     * answers the app nothing else. Read while locked too, so it holds no path and no text of the computer.
     */
    'GET /v1/update-door': async () => (!(await hostReady()) ? hostUnavailable() : jsonResponse(await preview.door())),

    /**
     * "Update now", without a passkey and also from a locked device (the owner, 2026-12-26): the right is the grant alone
     * (`PRESS_UPDATE`), and a ferret is refused here as everywhere. That grant alone would also let in a connector and an admin token
     * from outside, which no passkey ever could: only a paired device or the computer itself presses. Nothing is read from the body, so a press can say nothing: not
     * which build, not from where. A press never unlocks the device it came from.
     */
    'POST /v1/update-door': async (call: CallContext) => {
      if (isFerretCall(call))
        throw new ApiError(403, 'a ferret cannot update this machine; the owner does', 'forbidden');
      if (!mayPress(call))
        throw new ApiError(403, 'only a paired device or the computer itself can press this', 'forbidden');
      if (!(await hostReady())) return hostUnavailable();
      try {
        return jsonResponse(await preview.start(), 202);
      } catch (error) {
        return refuse(error);
      }
    },
  };
}
