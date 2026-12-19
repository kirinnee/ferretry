import { ISSUER } from '../../contract/index.ts';
import { base64Url } from '../../daemon/lib/pkce.ts';
import { ChatgptSignIn, type ServiceDeps } from '../../daemon/lib/service.ts';
import type {
  AccessSecrets,
  AccountStore,
  AuditSink,
  Clock,
  Crypto,
  Http,
  HttpRequest,
  HttpResponse,
  SealedTokens,
} from '../../daemon/lib/ports.ts';
import { Unreachable } from '../../daemon/lib/ports.ts';
import { type AccountsFile, EMPTY_ACCOUNTS } from '../../contract/index.ts';

/** Canary values: tests grep every captured output for these. */
export const CANARY = {
  access: 'canary-access-token-9f3a1c',
  refresh: 'canary-refresh-token-77be02',
  refresh2: 'canary-refresh-token-rotated-41d9',
  access2: 'canary-access-token-rotated-6a8e',
  id: 'canary-id-token',
} as const;

export const CLIENT = 'oaiapp_testclient';

const enc = new TextEncoder();

export interface Keys {
  readonly jwk: JsonWebKey & { kid: string };
  sign(claims: Record<string, unknown>, header?: Record<string, unknown>): Promise<string>;
}

export async function makeKeys(kid = 'k1'): Promise<Keys> {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = {
    ...(await crypto.subtle.exportKey('jwk', pair.publicKey)),
    kid,
    use: 'sig',
    alg: 'RS256',
  } as JsonWebKey & { kid: string };
  return {
    jwk,
    sign: async (claims, header = {}) => {
      const head = base64Url(enc.encode(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT', ...header })));
      const body = base64Url(enc.encode(JSON.stringify(claims)));
      const sig = new Uint8Array(
        await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, enc.encode(`${head}.${body}`)),
      );
      return `${head}.${body}.${base64Url(sig)}`;
    },
  };
}

export class FakeClock implements Clock {
  constructor(public ms = Date.parse('2026-12-08T20:00:00Z')) {}
  nowMs(): number {
    return this.ms;
  }
}

export const fakeCrypto = (): Crypto => {
  let counter = 0;
  return {
    randomBytes: length => Uint8Array.from({ length }, (_, index) => (index * 7 + ++counter) % 256),
    sha256: async text => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text))),
    uuid: () => '11111111-2222-4333-8444-555555555555',
  };
};

export class MemoryAccounts implements AccountStore {
  file: AccountsFile = EMPTY_ACCOUNTS;
  async read(): Promise<AccountsFile> {
    return this.file;
  }
  async update(fn: (current: AccountsFile) => AccountsFile): Promise<AccountsFile> {
    this.file = fn(this.file);
    return this.file;
  }
}

export class MemorySealed implements SealedTokens {
  readonly values = new Map<string, string>();
  failNextPut = 0;
  async put(name: string, value: string): Promise<void> {
    if (this.failNextPut > 0) {
      this.failNextPut -= 1;
      throw new Error('disk full');
    }
    this.values.set(name, value);
  }
  async get(name: string): Promise<string | undefined> {
    return this.values.get(name);
  }
  async remove(name: string): Promise<boolean> {
    return this.values.delete(name);
  }
}

export class MemoryVault implements AccessSecrets {
  readonly values = new Map<string, string>();
  async put(name: string, value: string): Promise<void> {
    this.values.set(name, value);
  }
  async remove(name: string): Promise<boolean> {
    return this.values.delete(name);
  }
  async read(name: string): Promise<string | undefined> {
    return this.values.get(name);
  }
}

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly form: Readonly<Record<string, string>>;
}

class ScriptedHttp implements Http {
  readonly seen: Seen[] = [];
  /** Replies by `METHOD url`; a function sees the request. */
  readonly routes = new Map<string, (request: Seen) => HttpResponse | Promise<HttpResponse> | 'unreachable'>();
  async request(request: HttpRequest): Promise<HttpResponse> {
    const seen: Seen = {
      method: request.method,
      url: request.url,
      form: request.body === undefined ? {} : Object.fromEntries(new URLSearchParams(request.body)),
    };
    this.seen.push(seen);
    const route = this.routes.get(`${request.method} ${request.url}`);
    if (route === undefined) return { status: 404, text: '{}' };
    const reply = await route(seen);
    if (reply === 'unreachable') throw new Unreachable('ECONNREFUSED');
    return reply;
  }
}

export class Recorder implements AuditSink {
  readonly entries: unknown[] = [];
  readonly lines: string[] = [];
  async record(entry: Parameters<AuditSink['record']>[0]): Promise<void> {
    this.entries.push(entry);
  }
}

export interface World {
  readonly service: ChatgptSignIn;
  readonly http: ScriptedHttp;
  readonly clock: FakeClock;
  readonly accounts: MemoryAccounts;
  readonly sealed: MemorySealed;
  readonly vault: MemoryVault;
  readonly audit: Recorder;
  readonly keys: Keys;
  /** Everything the service said through `say`, and the audit entries, as text: grep it for canaries. */
  readonly output: () => string;
}

export const jsonReply = (status: number, body: unknown): HttpResponse => ({ status, text: JSON.stringify(body) });

export async function makeWorld(extra: Partial<ServiceDeps> = {}): Promise<World> {
  const http = new ScriptedHttp();
  const clock = new FakeClock();
  const accounts = new MemoryAccounts();
  const sealed = new MemorySealed();
  const vault = new MemoryVault();
  const audit = new Recorder();
  const said: string[] = [];
  const keys = await makeKeys();
  http.routes.set(`GET ${ISSUER}/.well-known/jwks.json`, () => jsonReply(200, { keys: [keys.jwk] }));
  http.routes.set(`GET ${ISSUER}/.well-known/openid-configuration`, () =>
    jsonReply(200, { revocation_endpoint: `${ISSUER}/api/accounts/oauth/revoke` }),
  );
  const service = new ChatgptSignIn({
    http,
    crypto: fakeCrypto(),
    clock,
    accounts,
    sealed,
    access: vault,
    audit,
    say: {
      info: (message, fields) => said.push(`${message} ${JSON.stringify(fields ?? {})}`),
      warn: (message, fields) => said.push(`${message} ${JSON.stringify(fields ?? {})}`),
    },
    sleep: async () => undefined,
    ...extra,
  });
  return {
    service,
    http,
    clock,
    accounts,
    sealed,
    vault,
    audit,
    keys,
    output: () => `${said.join('\n')}\n${JSON.stringify(audit.entries)}`,
  };
}

/** The pasted address a browser would show after approval, for the flow's own state and redirect. */
export function callbackAddress(url: string, fields: Readonly<Record<string, string>>): string {
  const query = new URL(url).searchParams;
  const redirect = query.get('redirect_uri') as string;
  const params = new URLSearchParams({ state: query.get('state') as string, ...fields });
  return `${redirect}?${params.toString()}`;
}

/** The token endpoint's success body, with an ID token for `nonce`. */
export async function tokenBody(
  keys: Keys,
  nowMs: number,
  options: {
    readonly nonce: string;
    readonly sub?: string;
    readonly access?: string;
    readonly refresh?: string;
    readonly scope?: string;
    readonly clientId?: string;
    readonly email?: string;
  },
): Promise<unknown> {
  const idToken = await keys.sign({
    iss: ISSUER,
    aud: options.clientId ?? CLIENT,
    exp: Math.floor(nowMs / 1000) + 3600,
    nonce: options.nonce,
    sub: options.sub ?? 'user-1',
    email: options.email ?? 'person@example.com',
  });
  return {
    access_token: options.access ?? CANARY.access,
    refresh_token: options.refresh ?? CANARY.refresh,
    id_token: idToken,
    token_type: 'Bearer',
    expires_in: 3600,
    scope: options.scope ?? 'chatgpt.tokens.use.direct email offline_access openid profile resource.invoke',
  };
}
