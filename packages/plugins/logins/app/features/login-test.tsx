/**
 * The **Test** of an environment login (docs/provider-presets.md): one request, the cheapest its provider allows, and
 * the daemon's one-sentence answer. A provider with no free check is tested with one token, so the button asks first —
 * inline, never a dialog — and only then sends `allowInference`.
 *
 * A Test is the owner's act: it never runs on load or on a timer. Only the save that sets up one tool runs it at once (`now`), for
 * that tool's part alone, and even then a provider with no free check is asked about first: the daemon answers `consent_required` and
 * nothing is sent.
 */

import { FlaskConical } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AddressedHalf, LoginTestAct, LoginTestResult } from '../../contract/index.ts';
import { refusalSentence, type LoginsClient } from '../lib/client.ts';
import { testLogin } from '../lib/logins-api.ts';
import { TEST_CONSENT, testNote, testResultLine, testSpentLine } from '../lib/logins-view.ts';
import { Badge, Button } from '../ui.ts';

export interface LoginTestProps {
  readonly loginId: string;
  readonly act: LoginTestAct;
  readonly client: LoginsClient;
  readonly disabled?: boolean;
  /** One tool's part alone: its key, at its address. */
  readonly half?: AddressedHalf;
  /** Test once as soon as it is drawn. */
  readonly now?: boolean;
}

export function LoginTest({ loginId, act, client, disabled = false, half, now = false }: LoginTestProps) {
  const [asking, setAsking] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<LoginTestResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const asked = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it is drawn
  useEffect(() => {
    if (!now || asked.current) return;
    asked.current = true;
    void run(false);
  }, []);

  if (!act.available)
    return (
      <p className="m-0 text-cell leading-base text-muted" data-login-test="unavailable">
        {act.reason}
      </p>
    );

  async function run(allowInference: boolean): Promise<void> {
    setAsking(false);
    setTesting(true);
    setFailure(null);
    try {
      const answer = await testLogin(client, loginId, {
        ...(allowInference ? { allowInference: true } : {}),
        ...(half === undefined ? {} : { half }),
      });
      const consent = answer.code === 'consent_required' && !allowInference;
      setAsking(consent);
      setResult(consent ? null : answer);
    } catch (error) {
      setResult(null);
      setFailure(refusalSentence(error));
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2" data-login-test="">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          data-login-test-run=""
          disabled={disabled || testing || asking}
          onClick={() => (act.spends === 'one-token' ? setAsking(true) : void run(false))}
        >
          <FlaskConical size={14} aria-hidden="true" />
          {testing ? 'Testing…' : 'Test'}
        </Button>
        {result === null ? (
          <span className="min-w-0 text-meta leading-base text-muted">{testNote(act)}</span>
        ) : result.code === 'not_testable' ? (
          <span
            role="status"
            className="min-w-0 text-meta leading-base text-muted"
            data-login-test-result={result.code}
          >
            {result.message}
          </span>
        ) : result.ok ? (
          // A badge shortens its text with an ellipsis, and the whole answer ("Test passed — nothing spent.") is longer than a
          // phone's line: the verdict is the badge, what it cost is a line that wraps beside it.
          <span className="flex min-w-0 flex-wrap items-center gap-2" role="status" data-login-test-result="ok">
            <Badge tone="ok">Test passed</Badge>{' '}
            <span className="min-w-0 text-meta leading-base text-muted">{testSpentLine(result)}</span>
          </span>
        ) : (
          <span role="alert" className="min-w-0 text-meta leading-base text-err" data-login-test-result={result.code}>
            {testResultLine(result)}
          </span>
        )}
      </div>
      {asking ? (
        <div role="alert" className="fy-lg-open flex flex-col gap-2" data-login-test-consent="">
          <p className="m-0 text-cell leading-base text-fg">{TEST_CONSENT}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="primary" data-login-test-send="" onClick={() => void run(true)}>
              Send one token
            </Button>
            <Button type="button" size="sm" data-login-test-cancel="" onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {failure === null ? null : (
        <p role="alert" className="m-0 text-meta leading-base text-err" data-login-test-failure="">
          {failure}
        </p>
      )}
    </div>
  );
}
