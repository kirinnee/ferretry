import { z } from 'zod';

/** The secret names a proxy may use: every one starts with this (the manifest's `permissions.secretPrefixes`). */
export const PROXY_SECRET_PREFIX = 'PROXY_';
/** What the owner may name a pool entry: short, lower-case, a valid YAML key and a safe word in a sentence. */
export const PROXY_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/u;
export const PROXY_SCHEMES = ['http', 'socks5'] as const;
export const MAX_POOL = 64;
/** Where the machine switch can route. v1 accepts only what ferrets start; "daemon traffic too" is one more word here. */
export const MACHINE_SCOPES = ['ferrets'] as const;

/** The reason an address is no proxy address; `undefined` when it is one. Never echoes the address. */
export function proxyUrlProblem(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'a proxy address looks like http://host:8080 or socks5://host:1080';
  }
  if (!(PROXY_SCHEMES as readonly string[]).includes(url.protocol.slice(0, -1)))
    return 'a proxy address starts with http:// or socks5://';
  if (url.hostname === '') return 'a proxy address needs a host';
  if (url.username !== '' || url.password !== '')
    return 'a proxy address never carries a user name or password: set username and password to ${secret:PROXY_…} references instead';
  if ((url.pathname !== '' && url.pathname !== '/') || url.search !== '' || url.hash !== '')
    return 'a proxy address is only a scheme, a host and a port';
  return undefined;
}

const CredentialSchema = z
  .string()
  .regex(
    new RegExp(`^\\$\\{secret:${PROXY_SECRET_PREFIX}[A-Z0-9_]{1,58}\\}$`, 'u'),
    'proxy credentials are written as one ${secret:PROXY_…} reference to the secret store, never as the value',
  );

/** One pool entry (its name is the key in `pool:`). Credentials come as a pair or not at all. */
export const PoolEntrySchema = z
  .strictObject({
    url: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .superRefine((value, context) => {
        const problem = proxyUrlProblem(value);
        if (problem !== undefined) context.addIssue({ code: 'custom', message: problem });
      }),
    username: CredentialSchema.optional(),
    password: CredentialSchema.optional(),
  })
  .superRefine((value, context) => {
    if ((value.username === undefined) !== (value.password === undefined))
      context.addIssue({
        code: 'custom',
        message: 'a proxy with credentials needs both username and password',
        path: [value.username === undefined ? 'username' : 'password'],
      });
  });
export type PoolEntry = z.infer<typeof PoolEntrySchema>;
export const ApprovedWorkerIdSchema = z.string().regex(/^fy_device_id_[A-Za-z0-9_-]{22}$/u);
/** Consent names a device AND the exact pool sign-in; these are secret references, never their values. */
export const WorkerApprovalSchema = z.strictObject({
  worker: ApprovedWorkerIdSchema,
  /** Display only. Kept in agreement with the worker hello by the contract parity test. */
  workerName: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u),
  proxy: z.string().regex(PROXY_NAME),
  signIn: PoolEntrySchema,
});
export type WorkerApproval = z.infer<typeof WorkerApprovalSchema>;

export const workerApprovalMatches = (
  approval: WorkerApproval,
  worker: string,
  proxy: string,
  signIn: PoolEntry | undefined,
): boolean =>
  signIn !== undefined &&
  approval.worker === worker &&
  approval.proxy === proxy &&
  approval.signIn.url === signIn.url &&
  approval.signIn.username === signIn.username &&
  approval.signIn.password === signIn.password;

/** The machine switch. `via` is `off` or a pool name; `onDown` is what happens to traffic when that proxy is down. */
export const MachineSwitchSchema = z.strictObject({
  via: z.string().default('off'),
  onDown: z.enum(['stop', 'direct']).default('stop'),
  scope: z.array(z.enum(MACHINE_SCOPES)).min(1).max(MACHINE_SCOPES.length).default(['ferrets']),
  /** The earlier device-only shape was never released and is deliberately not accepted. */
  workerApprovals: z.array(WorkerApprovalSchema).max(256).optional(),
});
export type MachineSwitch = z.infer<typeof MachineSwitchSchema>;

/** `proxies.yaml`. `via` must name an entry of the pool, so a typo is refused instead of silently meaning "off". */
export const ProxiesFileSchema = z
  .strictObject({
    pool: z
      .record(z.string().regex(PROXY_NAME, 'a proxy name is 1 to 32 lower-case letters, digits or - '), PoolEntrySchema)
      .default({}),
    machine: MachineSwitchSchema.default({ via: 'off', onDown: 'stop', scope: ['ferrets'] }),
  })
  .superRefine((value, context) => {
    if (Object.keys(value.pool).length > MAX_POOL)
      context.addIssue({ code: 'custom', message: `a pool holds at most ${MAX_POOL} proxies`, path: ['pool'] });
    const { via } = value.machine;
    if (via !== 'off' && value.pool[via] === undefined)
      context.addIssue({
        code: 'custom',
        message: `the machine goes via "${via}", which is not in the pool: name a proxy of the pool, or off`,
        path: ['machine', 'via'],
      });
  });
export type ProxiesFile = z.infer<typeof ProxiesFileSchema>;

/** What `GET /v1/proxies` and `fy proxies` say: addresses, names and whether a proxy can sign in. Never a value. */
export const ProxiesStatusSchema = z.strictObject({
  machine: MachineSwitchSchema,
  workers: z.array(z.strictObject({ id: z.string().min(1), name: z.string().min(1) })).optional(),
  pool: z.array(
    z.strictObject({
      name: z.string(),
      url: z.string(),
      scheme: z.enum(PROXY_SCHEMES),
      signsIn: z.boolean(),
      /** False when a credential cannot be resolved; `problem` then names the secret and why, never a value. */
      usable: z.boolean(),
      problem: z.string().optional(),
    }),
  ),
});
export type ProxiesStatus = z.infer<typeof ProxiesStatusSchema>;
