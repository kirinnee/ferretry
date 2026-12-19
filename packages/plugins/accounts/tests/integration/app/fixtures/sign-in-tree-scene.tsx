/**
 * The browser entry for THE SIGN-IN TREE (W1-7): Accounts' real `IdentityAccounts` panel, as Settings › Browser › Identities
 * places it under each profile, over a scripted answer of `GET /v1/accounts/sign-in-trees`. Synthetic ids, names and hosts.
 *
 *   ?theme=<palette>-<mode>
 *   work  Google (signed in) → GitHub (expired) → Vercel (needs sign-in, held in `home`); Figma and a long-named site under Google
 *   deep  a nine-link chain with long hosts, the deepest the daemon draws
 */
import { createRoot } from 'react-dom/client';
import { IdentityAccounts } from '../../../../app/features/accounts/identity-accounts.tsx';
import { SignInTreesViewSchema } from '../../../../contract/routes/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const SEEN = new Date(Date.now() - 2 * 3_600_000).toISOString();
const node = (n: number, label: string, host: string, rest: object = {}) => ({
  signIn: SI(n),
  account: { id: label.replaceAll(/\W/gu, '').toUpperCase(), label },
  place: { kind: 'site', domains: [host], match: [] },
  signedIn: false,
  ...rest,
});

const LONG = 'enterprise-authentication-internal-access-service.example.test';
const answer = SignInTreesViewSchema.parse({
  v: 1,
  trees: [
    {
      profile: 'work',
      nodes: [
        node(1, 'Google alice', 'accounts.google.com', { signedIn: true, seenAt: SEEN }),
        node(2, 'GitHub', 'github.com', { parent: SI(1), seenAt: SEEN }),
        node(3, 'Vercel', 'vercel.com', { parent: SI(2), elsewhere: ['home'] }),
        node(4, 'Figma', 'figma.com', { parent: SI(1), signedIn: true, seenAt: SEEN }),
        node(5, 'Enterprise single sign-on', LONG, { parent: SI(1) }),
      ],
    },
    {
      profile: 'deep',
      nodes: Array.from({ length: 9 }, (_, index) =>
        node(
          10 + index,
          `Provider ${index + 1}`,
          `level-${index + 1}.${LONG}`,
          index === 0 ? { signedIn: true, seenAt: SEEN } : { parent: SI(9 + index) },
        ),
      ),
    },
  ],
});

const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/accounts/sign-in-trees') return answer;
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto flex max-w-[640px] flex-col gap-3 p-4" data-scene-ready="">
      {['work', 'deep', 'agent'].map(profile => (
        <section key={profile} className="kt-panel p-panel">
          <p className="m-0 pb-1 text-ui font-semibold text-fg">{profile}</p>
          <IdentityAccounts client={client as never} identity={profile} />
        </section>
      ))}
    </div>,
  );
