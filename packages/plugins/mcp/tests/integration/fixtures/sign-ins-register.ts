/**
 * Registers the MCP plugin's fake answers on the Settings shell scene, so Settings › Sign-ins is drawn by the REAL mcp app half in
 * the real App, its real nav and its real panel width. Every answer is fixed FAKE data: invented servers, repos and times, never a
 * real login, token or address.
 *
 *   /d/ws/settings/mcp/sign-ins?theme=<style>-<mode>&state=<default|long|empty>
 */
/** The two corners of the scene's transport this file touches (a plugin reaches the app only through its public API). */
interface SceneRequest {
  readonly path: string;
}
interface SceneAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

const minutes = (count: number): string => new Date(Date.now() + count * 60_000).toISOString();
const json = (body: unknown, status = 200): SceneAnswer => ({ status, headers: {}, body });

const connection = (overrides: Record<string, unknown>) => ({
  component: 'linear',
  state: 'signed-in',
  issuer: 'auth.example.test',
  signedInAt: minutes(-600),
  expiresAt: minutes(41),
  renewable: true,
  origin: { kind: 'global' },
  secrets: ['MCP_FAKE_ACCESS'],
  ...overrides,
});

const state =
  new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search).get('state') ?? 'default';

const connections =
  state === 'empty'
    ? []
    : state === 'long'
      ? [
          connection({
            component: 'a-server-whose-name-somebody-typed-far-too-long-to-fit-on-one-line-of-a-phone',
            origin: { kind: 'repo', name: 'a-repository-with-an-exaggeratedly-long-name-for-the-check' },
            lastRenewError: 'provider error',
          }),
        ]
      : [
          connection({
            component: 'grafana..a1b2c3d4e5f6',
            state: 'needs-sign-in',
            renewable: false,
            signedInAt: undefined,
            expiresAt: undefined,
            origin: { kind: 'repo', name: 'infra' },
            secrets: [],
          }),
          connection({ component: 'github', lastRenewError: 'refused', renewable: false, state: 'needs-sign-in' }),
          connection({ component: 'linear' }),
          connection({ component: 'notion', renewable: false, expiresAt: minutes(130) }),
          connection({ component: 'sentry', state: 'expired', expiresAt: minutes(-5) }),
          connection({ component: 'mobbin', origin: { kind: 'personal' }, expiresAt: undefined }),
        ];

const answer = (request: SceneRequest): SceneAnswer | undefined => {
  const path = request.path.split('?')[0];
  if (path === '/v1/grants')
    return json({ capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] });
  if (path === '/v1/mcp/auth') return json({ connections });
  return undefined;
};

export const registerSignIns = (): void => {
  (globalThis as { __FY_SCENE__?: unknown }).__FY_SCENE__ = { real: ['mcp'], answer };
};
