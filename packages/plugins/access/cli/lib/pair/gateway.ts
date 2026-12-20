import { CarriersViewSchema } from '@ferretry/plugin-connections/contract';
import {
  type DeviceForm,
  type PairingCodeMintResponse,
  PairingCodeMintResponseSchema,
  type PairingCodeStatusResponse,
  PairingCodeStatusResponseSchema,
  type PairingGrantSet,
  type PairingKind,
  type PairingId,
  PairingRedirectResponseSchema,
} from '../../../contract/index.ts';
import { callDaemon } from '../../shell.ts';
import type { IPairGateway, PairingApiClient } from './ports.ts';

/**
 * Where codes are minted.
 *
 * Redemption is not a route at all: a DEVICE redeems a code inside a sealed session whose daemon it has
 * already proved against the QR fingerprint. The two are different privileges — minting belongs to
 * whoever is already on the host, redeeming to anybody holding a live code — and the daemon enforces that
 * difference. Minting is governed by the `pairing` capability rather than by the
 * `host` scope, which is what lets a browser on the machine add a device too: loopback is ungoverned,
 * and off the host the operator's grant decides. This command always runs on the host, so nothing here
 * ever meets that refusal.
 */
export const PAIRING_CODE_PATH = '/v1/pair/code';

/**
 * One minted code's fate, addressed by pairing id.
 *
 * The id and not the code, and that is why a mint answers with both: this path is a URL, and a URL
 * reaches the daemon's access log. A code in a log is a code that outlives its two minutes.
 */
export function pairingCodePath(pairingId: PairingId): string {
  return `${PAIRING_CODE_PATH}/${encodeURIComponent(pairingId)}`;
}

/** The route keys this gateway calls, exactly as `manifest.ts` declares them. */
export const PAIRING_ROUTES = {
  mint: 'POST /v1/pair/code',
  status: 'GET /v1/pair/code/:pairingId',
  redirect: 'POST /v1/pair/redirect',
} as const;

/** Connections' published carriers: read for one thing, a relay of the owner's own to name in a host's command. */
export const CARRIERS_ROUTE = 'GET /v1/carriers';

/**
 * Speaks the pairing routes through the plugin client.
 *
 * Both responses are parsed against a contract schema before anything reads them, which is what makes a
 * daemon answering with an error envelope fail here — with a stated reason — rather than inside a
 * renderer building a QR out of `undefined`. The mint schema also re-checks that `pairUrl` carries the
 * daemon, code and fingerprint it was minted with, so the CLI never draws a link the daemon assembled
 * from mismatched parts.
 */
export class ProtocolPairingGateway implements IPairGateway {
  constructor(private readonly client: PairingApiClient) {}

  /**
   * The body names only what the device will hold and what it is, and only when the host said so (the daemon's default is
   * a laptop, unlock on).
   *
   * The device names ITSELF when it redeems, so there is nothing else for the host to send — and the
   * request schema is strict, so inventing a field here would be refused rather than ignored. The
   * default sends `{}`.
   */
  async mint(
    grants: PairingGrantSet,
    form?: DeviceForm,
    kind: PairingKind = 'device',
  ): Promise<PairingCodeMintResponse> {
    // A worker names no set (the request refuses one): the daemon decides, and from a host it refuses with the sentence.
    // A form beside a worker is sent too, so the daemon refuses the contradiction instead of the CLI dropping a word.
    const body = {
      ...(kind === 'worker' ? { kind } : grants === 'full' ? {} : { grants }),
      ...(form === undefined ? {} : { form }),
    };
    return PairingCodeMintResponseSchema.parse(await callDaemon(this.client, PAIRING_ROUTES.mint, { body }));
  }

  /**
   * Has the DAEMON make the `--open` redirect page, so it is pinned by identity before it exists for anyone else: a
   * file this process's own state port made would be pinned only at the fence index's next look. Answers the
   * directory it made, below Access's `pairing-redirects`.
   */
  async redirect(page: string): Promise<string> {
    return PairingRedirectResponseSchema.parse(
      await callDaemon(this.client, PAIRING_ROUTES.redirect, { body: { page } }),
    ).directory;
  }

  /** A read that fails is "there is none to name": the screen then says another machine cannot be given a command. */
  async ownRelay(): Promise<string | undefined> {
    try {
      const view = CarriersViewSchema.parse(await callDaemon(this.client, CARRIERS_ROUTE));
      return view.carriers.flatMap(carrier =>
        carrier.kind === 'relay' && carrier.source === 'configured' ? [carrier.url] : [],
      )[0];
    } catch {
      return undefined;
    }
  }

  /** The pairing id travels as a path parameter (`pairingCodePath`'s shape); the code never does. */
  async status(pairingId: PairingId): Promise<PairingCodeStatusResponse> {
    return PairingCodeStatusResponseSchema.parse(
      await callDaemon(this.client, PAIRING_ROUTES.status, { params: { pairingId } }),
    );
  }
}
