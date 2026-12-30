/**
 * AMAZON BEDROCK, ASKED FOR IN TWO LINES: which AWS profile of this computer, and which region. The profile is only NAMED (Claude Code signs
 * in with AWS's own files, nothing is copied); a person who has a Bedrock key pastes that instead. Amazon has no free check for either, so
 * nothing here says "works": the first answer is the check, and the next page asks for it.
 */
import { Button } from '@ferretry/app/ui';
import { ExternalLink, TriangleAlert } from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import type { Have } from './express-model.ts';
import { KeyField, type KeyFieldHandle } from './key-field.tsx';
import { Page, progressAt } from './pages.tsx';

/** What the person gave: a profile's name, or the key's reader; and the region either is used in. */
export type CloudGiven =
  | { readonly way: 'profile'; readonly region: string; readonly profile: string }
  | { readonly way: 'key'; readonly region: string; readonly read: () => string };

const FIRST_PROFILE = 'default';
const FIRST_REGION = 'us-east-1';
/** A profile's name as a login may hold it, and an AWS region's own form. */
const PROFILE = /^[A-Za-z0-9_.+=,@-]{1,64}$/u;
const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/u;

export function CloudPage({
  have,
  busy,
  problem,
  onBack,
  onGive,
}: {
  readonly have: Have;
  readonly busy: boolean;
  /** Why the machine did not take it. */
  readonly problem: string | undefined;
  readonly onBack: () => void;
  readonly onGive: (given: CloudGiven) => void;
}): ReactNode {
  const [way, setWay] = useState<CloudGiven['way']>('profile');
  const [profile, setProfile] = useState(FIRST_PROFILE);
  const [region, setRegion] = useState(FIRST_REGION);
  const [filled, setFilled] = useState(false);
  const field = useRef<KeyFieldHandle | null>(null);
  const said = useId();
  const place = region.trim();
  const name = profile.trim();
  const right = REGION.test(place) && (way === 'key' ? filled : PROFILE.test(name));
  const give = (): void => {
    if (!right || busy) return;
    onGive(
      way === 'profile'
        ? { way, region: place, profile: name }
        : { way, region: place, read: () => field.current?.read() ?? '' },
    );
  };
  return (
    <Page
      title={`Use ${have.name}`}
      page={`express.cloud.${have.id}`}
      pose={problem === undefined ? 'sit' : 'worried'}
      progress={progressAt(2)}
      back={{ onClick: onBack, disabled: busy }}
      next={{ label: 'Next', disabled: !right, busy, onClick: give }}
    >
      <form
        className="fy-ex-stack"
        data-express-cloud={way}
        onSubmit={event => {
          event.preventDefault();
          give();
        }}
      >
        {way === 'profile' ? (
          <label className="fy-ex-field">
            <span>AWS profile on this computer</span>
            <input
              className="kt-input"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={profile}
              readOnly={busy}
              aria-describedby={said}
              onChange={event => setProfile(event.target.value)}
              data-express-profile=""
            />
          </label>
        ) : (
          <KeyField
            label={`${have.keyOf} key`}
            invalid={false}
            busy={busy}
            describedBy={said}
            // A paste waits for the region: Next takes both.
            onKey={how => {
              if (how === 'enter') give();
            }}
            onFilled={setFilled}
            handle={field}
          />
        )}
        <label className="fy-ex-field">
          <span>AWS region</span>
          <input
            className="kt-input"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={region}
            readOnly={busy}
            onChange={event => setRegion(event.target.value)}
            data-express-region=""
          />
        </label>
        <p id={said} className="fy-ex-small" data-express-cloud-line="">
          {right
            ? way === 'profile'
              ? 'We only use its name. Your AWS files stay as they are.'
              : 'Kept in the secret store on this computer. Sent only to Amazon.'
            : REGION.test(place)
              ? way === 'profile'
                ? 'Enter the name of a profile from your AWS files.'
                : 'Paste the key first.'
              : 'Enter a region like us-east-1.'}
        </p>
        {problem === undefined ? null : (
          <p role="alert" className="fy-ex-said" data-tone="err" data-express-problem="">
            <TriangleAlert size={20} aria-hidden="true" />
            <span>{problem}</span>
          </p>
        )}
        <div className="fy-ex-actions">
          <Button
            type="button"
            variant="quiet"
            disabled={busy}
            onClick={() => {
              setFilled(false);
              setWay(way === 'profile' ? 'key' : 'profile');
            }}
            data-express-other-way=""
          >
            {way === 'profile' ? 'Use a Bedrock key instead' : 'Use an AWS profile instead'}
          </Button>
        </div>
        {way === 'profile' ? null : (
          <p className="fy-ex-small">
            <a
              className="fy-inline-action"
              href={have.keyPage}
              target="_blank"
              rel="noreferrer noopener"
              data-express-key-page=""
            >
              Get a key from {have.keyOf} <ExternalLink size={14} aria-hidden="true" />
            </a>
          </p>
        )}
      </form>
    </Page>
  );
}
