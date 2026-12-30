/**
 * The Claude 1-year token login, on screen: pick an id, open Claude's link, paste the code it shows, and the daemon files a
 * 1-year token in the Vault and writes the login. The token never reaches this page: the answers are `{ url }` and
 * `{ ok }`, and the code the person pastes is cleared from the field BEFORE its request settles (as the harness sign-in's
 * is), kept in no state and shown nowhere.
 *
 * The cost is said up front: a token login is for inference only (no Remote Control, no Chrome) and probably shows no
 * usage meter (G); in return it does not expire for a year and needs no renewing.
 */
import { CheckCircle2, KeyRound, TriangleAlert } from 'lucide-react';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createElement, type FormEvent, type ReactElement, useState } from 'react';
import {
  LoginTokenCodeRequestSchema,
  LoginTokenCodeResponseSchema,
  LoginTokenStartResponseSchema,
} from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from '../lib/client.ts';
import { Button, SecretInput, SentValue, takenWords, useSecretField } from '../ui.ts';

const START = 'POST /v1/logins/:loginId/token/start' as const;
const CODE = 'POST /v1/logins/:loginId/token/code' as const;
const ID_SHAPE = /^[a-z0-9][a-z0-9-]{0,49}$/u;

type Step = { readonly at: 'name' } | { readonly at: 'code'; readonly url: string } | { readonly at: 'done' };

function TokenLoginPanel({ client }: { readonly client: LoginsClient }): ReactElement {
  const [loginId, setLoginId] = useState('claude-token');
  const [step, setStep] = useState<Step>({ at: 'name' });
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const code = useSecretField(typed => typed.trim().length);
  const idOk = ID_SHAPE.test(loginId);

  const start = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!idOk || busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      const started = LoginTokenStartResponseSchema.parse(await client.call(START, { params: { loginId }, body: {} }));
      setStep({ at: 'code', url: started.url });
    } catch (error) {
      setRefusal(refusalSentence(error));
    } finally {
      setBusy(false);
    }
  };

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!code.filled || busy) return;
    // Read and cleared in the same turn: the code never sits in the page while the request is out.
    const body = LoginTokenCodeRequestSchema.parse({ code: code.read().trim() });
    code.clear();
    setBusy(true);
    setRefusal(null);
    try {
      const answer = LoginTokenCodeResponseSchema.parse(await client.call(CODE, { params: { loginId }, body }));
      if (answer.ok) setStep({ at: 'done' });
      else setRefusal(answer.reason);
    } catch (error) {
      setRefusal(refusalSentence(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="token-login-title" className="flex flex-col gap-3">
      <h3 id="token-login-title" className="m-0 flex items-center gap-2 text-ui font-semibold">
        <KeyRound size={18} aria-hidden="true" /> Claude 1-year token
      </h3>
      <p className="m-0 text-meta leading-base text-faint">
        A sign-in that lasts a year and never needs renewing. For inference only: no Remote Control, no Chrome, and
        probably no usage meter. The token goes straight into this machine’s Vault; you never see it.
      </p>
      {step.at === 'name' ? (
        <form onSubmit={start} className="flex flex-col gap-2">
          <label htmlFor="token-login-id" className="text-ui">
            Name this login
          </label>
          <input
            id="token-login-id"
            className="kt-input w-full font-mono text-meta"
            value={loginId}
            onChange={event => setLoginId(event.target.value)}
            autoComplete="off"
          />
          {idOk ? null : <p className="m-0 text-meta text-warn">Lowercase letters, digits and dashes, up to 50.</p>}
          <Button type="submit" variant="primary" disabled={!idOk || busy}>
            {busy ? 'Starting…' : 'Get a sign-in link'}
          </Button>
        </form>
      ) : null}
      {step.at === 'code' ? (
        <form onSubmit={send} className="flex flex-col gap-2">
          <p className="m-0 text-ui">
            1 · Open{' '}
            <a href={step.url} target="_blank" rel="noreferrer noopener" className="underline">
              Claude’s sign-in page
            </a>
            , sign in, and copy the code it shows.
          </p>
          {busy ? (
            <SentValue
              label="2 · Paste the code"
              words={takenWords('Claude')}
              late="Claude has not answered yet. You can wait; if it says no, the field is here again."
            />
          ) : (
            <>
              <label htmlFor="token-login-code" className="text-ui">
                2 · Paste the code
              </label>
              <SecretInput
                id="token-login-code"
                field={code}
                className="kt-input w-full font-mono text-meta"
                required
              />
              <Button type="submit" variant="primary" disabled={!code.filled}>
                Make the token
              </Button>
            </>
          )}
          <p className="m-0 text-meta leading-base text-faint">
            Goes straight to Claude on this machine. Kept nowhere, never shown back. The link works for about ten
            minutes.
          </p>
        </form>
      ) : null}
      {step.at === 'done' ? (
        <p role="status" className="m-0 flex items-center gap-2 text-ui text-ok">
          <CheckCircle2 size={17} aria-hidden="true" /> Done. {loginId} is signed in for a year.
        </p>
      ) : null}
      {refusal === null ? null : (
        <p
          role="alert"
          className="m-0 flex items-start gap-2 rounded-panel border border-warn-border bg-warn-bg px-panel py-2 text-ui text-warn"
        >
          <TriangleAlert size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
          {refusal}
        </p>
      )}
    </section>
  );
}

/** The panel this file adds to the app half (`token-login`, declared in the manifest). */
export function tokenLoginPanels(client: PluginClient) {
  return { 'token-login': () => createElement(TokenLoginPanel, { client }) } as const;
}
