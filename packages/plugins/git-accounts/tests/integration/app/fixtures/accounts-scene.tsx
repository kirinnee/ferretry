/**
 * The browser entry for the GitHub accounts screen over FAKE data (no daemon): the REAL surface, read from a scripted client.
 *
 *   ?theme=<family>-<mode>   ?accounts=none|two   ?poll=pending|expired|done|stepup|wrong   (the clock is pinned at 08:00, 15:00 left)
 *   ?expected=<login>   draws the connect card Projects mounts for ONE login (B5-19 S7), not the settings tab
 */
import { createRoot } from 'react-dom/client';
import { ConnectPanel } from '../../../../app/features/connect/connect-panel.tsx';
import { AccountsSurface } from '../../../../app/features/accounts/accounts-surface.tsx';
import { hubot, NOW, octo, scriptedGithub } from '../../../support/scripted-github.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const poll = params.get('poll') ?? 'pending';
const expected = params.get('expected');
const script = scriptedGithub({
  accounts:
    params.get('accounts') === 'two'
      ? [octo, { ...hubot, scopes: ['admin:gpg_key'] }]
      : params.get('accounts') === 'pending'
        ? [
            {
              ...hubot,
              keys: {
                signing: {
                  title: 'Ferretry test',
                  format: 'gpg',
                  source: 'generated',
                  revoking: true,
                  registrationPending: true,
                  openpgpFingerprint: 'A'.repeat(40),
                },
              },
            },
          ]
        : [],
  gpgUploadsToCheck: params.get('uploads') === 'uncertain' ? ['A'.repeat(40)] : [],
  pollNeedsPress: poll === 'stepup',
  polls: [
    poll === 'expired'
      ? { status: 'expired' }
      : poll === 'wrong'
        ? { status: 'wrong_login', expectedLogin: 'adelphi-liong', signedInAs: 'kirinnee' }
        : { status: 'pending', interval: 1 },
  ],
});

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-3xl p-4" data-scene-ready="">
      {expected === null ? (
        <AccountsSurface client={script.client} pollDelay={() => 300} now={() => NOW} />
      ) : (
        <div data-testid="git-accounts" className="flex flex-col gap-3">
          <ConnectPanel
            client={script.client}
            connected={0}
            expectedLogin={expected}
            onConnected={() => undefined}
            pollDelay={() => 300}
            now={() => NOW}
          />
        </div>
      )}
    </div>,
  );
