/**
 * "Subscribe with a link": the PRIMARY way to follow a registry someone shared.
 *
 * A paste field and one button. A share link goes to the same /join page the phone's camera opens, so there is one path
 * into joining. Any other link is named in a sentence; nothing is sent from here and the pasted text is cleared the
 * moment it is read, because a share link holds a live code.
 *
 * The code is carried to /join IN MEMORY (`handOff`, shell contract S3): navigating to /join#<code> would push the live
 * code into the history, so the link is never written to the address bar. Outside a shell there is no join screen to
 * carry it to, and a valid link is answered with a sentence instead. (A link that ARRIVES, from a QR code or another
 * app, lands on /join, and the shell takes its code off the address at once.)
 */

import { Link2 } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { classifyRegistryLink } from '../../lib/registry-link.ts';
import { JOIN_PATH, JOIN_SCREEN_ID } from '../../lib/routes.ts';
import { handOff, useOptionalRouter, useOwnScreen } from '@ferretry/app';

import { Button } from '@ferretry/app/ui';
import { FailureLine } from './registry-parts.tsx';

const ADD_FROM_LINK_TITLE = 'Subscribe with a link';
const ADD_FROM_LINK_HELP =
  'Paste the invite link someone sent you. Subscribing installs nothing: you pick what to install.';

/** What a valid share link is answered with where there is no join page to carry it to (outside a shell). */
export const JOINING_FROM_A_LINK_UNAVAILABLE = "Joining from a link isn't available yet.";

export function AddRegistryFromLink() {
  const inputId = useId();
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const join = useOwnScreen<string>(JOIN_SCREEN_ID);
  const navigate = useOptionalRouter()?.navigate;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const link = classifyRegistryLink(text);
    if (link.kind !== 'join') {
      setProblem(link.sentence);
      return;
    }
    setText('');
    if (join === undefined || navigate === undefined) {
      setProblem(JOINING_FROM_A_LINK_UNAVAILABLE);
      return;
    }
    handOff(join, link.fragment);
    navigate(JOIN_PATH);
  };

  return (
    <form className="flex min-w-0 flex-col gap-xs" onSubmit={submit} data-registry-link-form="">
      <label htmlFor={inputId} className="text-meta font-semibold text-muted">
        {ADD_FROM_LINK_TITLE}
      </label>
      <p className="m-0 text-meta text-muted">{ADD_FROM_LINK_HELP}</p>
      <div className="flex min-w-0 items-center gap-xs">
        <input
          id={inputId}
          className="kt-input min-w-0 flex-1"
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="Paste a link"
          value={text}
          onChange={event => {
            setText(event.target.value);
            setProblem(null);
          }}
          data-registry-link-input=""
        />
        <Button type="submit" variant="primary" data-registry-link-add="">
          <Link2 size={16} aria-hidden="true" />
          Subscribe
        </Button>
      </div>
      {problem === null ? null : <FailureLine sentence={problem} />}
    </form>
  );
}
