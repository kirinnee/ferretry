import { endpoint, endpoints, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { BrowserActionResultSchema, BrowserActionSchema, BrowserStatusSchema } from './wire/browser.ts';
import { BrowserIdentitiesViewSchema, BrowserIdentityRowSchema } from './wire/identities.ts';
import { SurfaceControlViewSchema } from './wire/control.ts';
import { BrowserToolCallSchema } from './wire/tool-call.ts';
import {
  BrowserLoginActionSchema,
  BrowserLoginStatusSchema,
  BrowserProxyTestRequestSchema,
  BrowserProxyTestResultSchema,
  BrowserStateViewSchema,
  OpenUrlRequestSchema,
  OpenUrlViewSchema,
  SurfaceControlRequestSchema,
} from './wire.ts';

/** What a browser tool answers: the sentence (already masked), whether it failed, and what it read or listed. */
export const BrowserToolAnswerSchema = z.looseObject({
  text: z.string(),
  isError: z.boolean().optional(),
  data: z.unknown().optional(),
});

/** No browser route takes an upload, so every JSON body is bounded as a text body is. */
const body = <Request extends z.ZodType>(request: Request) => ({ request, maxBytes: MAX_TEXT_BODY_BYTES });

/** Every Browsers JSON route, once: the daemon half serves these rows, and the app and `fy` call them. */
export const BrowsersEndpoints = endpoints({
  /** The human sign-in window of one identity (`?identity=`, the built-in one when absent). */
  loginStatus: endpoint('GET /v1/browser/login', { response: BrowserLoginStatusSchema }),
  /** One explicit human intent on the window: `start`, `stop` or `confirm`. The daemon never infers a sign-in. */
  login: endpoint('POST /v1/browser/login', { ...body(BrowserLoginActionSchema), response: BrowserLoginStatusSchema }),
  /** Tries the saved proxy, or one not yet saved. Owner-only: it signs in with the secrets the setting names. */
  proxyTest: endpoint('POST /v1/browser/proxy/test', {
    ...body(BrowserProxyTestRequestSchema),
    response: BrowserProxyTestResultSchema,
  }),
  /** Whether the machine's shared browser runs, and which proxy it started with. */
  state: endpoint('GET /v1/browser/state', { response: BrowserStateViewSchema }),
  identities: endpoint('GET /v1/browser/identities', { response: BrowserIdentitiesViewSchema }),
  /** Closes ONE identity's Chrome and pages; its profile folder, and every sign-in on it, stays. */
  stopIdentity: endpoint('POST /v1/browser/identities/:identity/stop', { response: BrowserIdentityRowSchema }),
  /** A ferret's browser: its status, every page's address and title masked. */
  status: endpoint('GET /v1/ferrets/:ferretId/browser', { response: BrowserStatusSchema }),
  /** One action on a ferret's page, through the act runner. */
  act: endpoint('POST /v1/ferrets/:ferretId/browser', {
    ...body(BrowserActionSchema),
    response: BrowserActionResultSchema,
  }),
  /** Who drives which of a ferret's pages, and what a person holds. */
  controlView: endpoint('GET /v1/ferrets/:ferretId/surfaces/browser/control', { response: SurfaceControlViewSchema }),
  /** A person takes the whole browser over, hands it back, or hands a page over. */
  control: endpoint('POST /v1/ferrets/:ferretId/surfaces/browser/control', {
    ...body(SurfaceControlRequestSchema),
    response: SurfaceControlViewSchema,
  }),
  /** A person calls one of the ferret's browser tools. */
  tools: endpoint('POST /v1/ferrets/:ferretId/surfaces/browser/tools', {
    ...body(BrowserToolCallSchema),
    response: BrowserToolAnswerSchema,
  }),
  /** Hands one web address to this computer's own browser; the answer names the host and nothing else. */
  openUrl: endpoint('POST /v1/system/open-url', { ...body(OpenUrlRequestSchema), response: OpenUrlViewSchema }),
});
