/**
 * Tags… — the short words on a ferret, in the Actions popover or sheet: each with a button that takes it away, and a field that
 * adds one. Every press is its own change, sent at once; the form shows what the daemon answered.
 */
import { X } from 'lucide-react';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import {
  type FerretSummary,
  FerretTagSchema,
  MAX_FERRET_TAG_LENGTH,
  MAX_FERRET_TAGS,
} from '../../../contract/index.ts';
import { useDrawn } from '../../lib/use-drawn.ts';
import { FormFailure, FormField, FormFoot } from '../../ui.ts';
import type { FerretActionFormHost } from './registry.ts';

/** One change of a ferret's tags; answers the ferret as it is then. */
export interface TagChange {
  readonly add?: readonly string[];
  readonly remove?: readonly string[];
}

/** The most words offered to tap: two lines of a phone. */
const MAX_OFFERED = 6;

/** The one spelling of a typed tag, as the daemon makes it. */
const spelled = (text: string): string => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, '-');

export function TagsForm({
  ferret,
  host,
  change,
  known,
}: {
  readonly ferret: FerretSummary;
  readonly host: FerretActionFormHost;
  readonly change: (change: TagChange) => Promise<FerretSummary>;
  /** The words other ferrets carry, the most used first. Offered to tap, so one thing does not get two spellings; none when they cannot be read. */
  readonly known: () => Promise<readonly string[]>;
}) {
  const id = useId();
  // What the last press here answered; before the first one, the ferret as it is read.
  const [answered, setAnswered] = useState<Pick<FerretSummary, 'tags' | 'tagsByAgents'>>();
  const shown = answered ?? ferret;
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ readonly field?: string; readonly form?: string }>({});
  const drawn = useDrawn();
  const [words, setWords] = useState<readonly string[]>([]);
  const ask = useRef(known);
  useEffect(() => {
    void ask.current().then(
      read => {
        if (drawn.current) setWords(read);
      },
      () => undefined,
    );
  }, [drawn]);
  const tags = shown.tags ?? [];
  const full = tags.length >= MAX_FERRET_TAGS;
  const begun = spelled(typed);
  const offered = words.filter(word => !tags.includes(word) && word.startsWith(begun)).slice(0, MAX_OFFERED);

  const send = async (next: TagChange): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setRefused({});
    try {
      const answer = await change(next);
      if (!drawn.current) return;
      setAnswered(answer);
      if (next.add !== undefined) setTyped('');
    } catch (reason) {
      if (drawn.current) setRefused({ form: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      if (drawn.current) setBusy(false);
    }
  };
  const add = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const parsed = FerretTagSchema.safeParse(spelled(typed));
    if (!parsed.success) setRefused({ field: 'Use letters, digits and hyphens.' });
    else if (tags.includes(parsed.data) && shown.tagsByAgents?.includes(parsed.data) !== true) setTyped('');
    else void send({ add: [parsed.data] });
  };

  return (
    <form className="fy-action-form__body" data-ferret-tags="" noValidate onSubmit={add}>
      {tags.length === 0 ? (
        <p className="fy-action-form__note">No tags yet. A tag is a short word to find this ferret by.</p>
      ) : (
        <ul aria-label="Tags" className="m-0 flex min-w-0 list-none flex-wrap gap-1 p-0">
          {tags.map(tag => (
            <li className="fy-tag" data-ferret-tag={tag} key={tag}>
              {tag}
              {shown.tagsByAgents?.includes(tag) === true ? <span className="text-muted">by a ferret</span> : null}
              <button
                aria-label={`Remove the tag ${tag}`}
                className="fy-tag-remove"
                disabled={busy}
                onClick={() => void send({ remove: [tag] })}
                type="button"
              >
                <X aria-hidden="true" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {full ? (
        <p className="fy-action-form__note">{`A ferret has at most ${MAX_FERRET_TAGS} tags. Remove one to add another.`}</p>
      ) : (
        <FormField error={refused.field} id={`${id}-tag`} label="New tag">
          <input
            autoCapitalize="none"
            autoComplete="off"
            className="kt-input w-full"
            data-ferret-tag-input=""
            id={`${id}-tag`}
            maxLength={MAX_FERRET_TAG_LENGTH}
            onChange={event => setTyped(event.target.value)}
            readOnly={busy}
            spellCheck={false}
            value={typed}
          />
        </FormField>
      )}
      {full || offered.length === 0 ? null : (
        <fieldset aria-label="Tags other ferrets have" className="fy-tag-offer">
          {offered.map(word => (
            <button
              className="fy-tag fy-tag--offer"
              data-ferret-tag-offer={word}
              disabled={busy}
              key={word}
              onClick={() => void send({ add: [word] })}
              type="button"
            >
              {word}
            </button>
          ))}
        </fieldset>
      )}
      <FormFailure message={refused.form ?? null} />
      <FormFoot
        cancelLabel="Done"
        disabled={full || typed.trim() === ''}
        onCancel={host.close}
        submitLabel="Add"
        submitting={busy}
      />
    </form>
  );
}
