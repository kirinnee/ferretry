/** The plugin client over a REAL daemon: each route key's params are filled in and handed to the daemon's own routes, and its refusal is thrown as its sentence. */
import type { TestHost } from '@ferretry/kernel/testing';

export const clientOver = (h: TestHost) => ({
  call: async (route: string, init?: { params?: Record<string, string>; body?: unknown }) => {
    const [method = 'GET', template = ''] = route.split(' ');
    const path = template.replace(/:([A-Za-z]+)/gu, (_, name: string) =>
      encodeURIComponent(init?.params?.[name] ?? ''),
    );
    const answer = await h.request(method as 'GET', path, init?.body === undefined ? {} : { body: init.body });
    if (answer.status >= 400) throw new Error(answer.json<{ error: string }>().error);
    return answer.json();
  },
});
