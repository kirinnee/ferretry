/**
 * VIEW-MODEL OF THE LOOP FORM (pure), for "new from a template" and "edit". The form holds text; this turns it into the exact
 * request body (or says what is wrong), and says which of the edited fields LOOSEN, using the contract's own `loopFileLoosens`,
 * so the screen warns before send what the daemon will hold. The daemon's answer stays the truth.
 */
import {
  LoopEditRequestSchema,
  type LoopEditRequest,
  type LoopFile,
  LoopFileSchema,
  type LoopNewRequest,
  LoopNewRequestSchema,
  type LoopRow,
  type LoopTemplate,
  type LoopTrigger,
  LOOP_TEMPLATES,
  loopFileLoosens,
} from '../../contract/index.ts';

export type TriggerKind = 'every' | 'event' | 'after' | 'manual';

export interface LoopForm {
  readonly project: string;
  readonly runtime: string;
  readonly title: string;
  readonly goal: string;
  readonly brief: string;
  readonly kind: TriggerKind;
  /** The cron, the event name or the wait; empty for `manual`. */
  readonly trigger: string;
  readonly tz: string;
  readonly card: string;
}

export const TRIGGER_LABELS: Readonly<Record<TriggerKind, string>> = {
  every: 'On a schedule (cron)',
  event: 'When something happens',
  after: 'After the last run ends',
  manual: 'Only when I press Run now',
};

const kindOf = (on: LoopTrigger): { readonly kind: TriggerKind; readonly trigger: string } =>
  'every' in on
    ? { kind: 'every', trigger: on.every }
    : 'event' in on
      ? { kind: 'event', trigger: on.event }
      : 'after' in on
        ? { kind: 'after', trigger: on.after }
        : { kind: 'manual', trigger: '' };

export const triggerOf = (kind: TriggerKind, text: string): LoopTrigger =>
  kind === 'every'
    ? { every: text.trim() }
    : kind === 'event'
      ? { event: text.trim() }
      : kind === 'after'
        ? { after: text.trim() }
        : { manual: true };

/** A blank form for a project and runtime, filled from a template. */
export const formFromTemplate = (template: LoopTemplate, project: string, runtime: string): LoopForm => {
  const body = template.body;
  return {
    project,
    runtime,
    title: body.title,
    goal: body.goal,
    brief: body.brief,
    ...kindOf(LoopFileSchema.shape.on.parse(body.on)),
    tz: body.tz ?? '',
    card: body.card ?? '',
  };
};

export const formFromLoop = (loop: LoopRow): LoopForm => ({
  project: loop.project,
  runtime: loop.definition.runtime,
  title: loop.definition.title,
  goal: loop.definition.goal,
  brief: loop.definition.brief,
  ...kindOf(loop.definition.on),
  tz: loop.definition.tz ?? '',
  card: loop.definition.card ?? '',
});

export const findTemplate = (id: string): LoopTemplate | undefined => LOOP_TEMPLATES.find(each => each.id === id);

export type Built<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

const problemOf = (error: {
  readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[];
}): string => {
  const issue = error.issues[0];
  return issue === undefined
    ? 'The form is not usable.'
    : `${issue.path.map(String).join(' ')} ${issue.message}`.trim();
};

/** The body of `POST /v1/loops`: a template's id (so the daemon fills what the form leaves) and the form's own fields. */
export const buildNew = (form: LoopForm, templateId: string | undefined): Built<LoopNewRequest> => {
  const parsed = LoopNewRequestSchema.safeParse({
    ...(templateId === undefined ? {} : { template: templateId }),
    project: form.project,
    runtime: form.runtime.trim(),
    title: form.title.trim(),
    goal: form.goal.trim(),
    brief: form.brief,
    on: triggerOf(form.kind, form.trigger),
    ...(form.tz.trim() === '' ? {} : { tz: form.tz.trim() }),
    ...(form.card.trim() === '' ? {} : { card: form.card.trim() }),
  });
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, problem: problemOf(parsed.error) };
};

/** The fields of `after` that differ from the loop now, as an edit; `ok: false` with nothing to change says so. */
export const buildEdit = (loop: LoopRow, form: LoopForm): Built<LoopEditRequest> => {
  const now = formFromLoop(loop);
  const edit: Record<string, unknown> = {};
  if (form.title.trim() !== now.title) edit.title = form.title.trim();
  if (form.goal.trim() !== now.goal) edit.goal = form.goal.trim();
  if (form.brief !== now.brief) edit.brief = form.brief;
  if (form.runtime.trim() !== now.runtime) edit.runtime = form.runtime.trim();
  if (form.kind !== now.kind || form.trigger.trim() !== now.trigger) edit.on = triggerOf(form.kind, form.trigger);
  if (form.tz.trim() !== now.tz) edit.tz = form.tz.trim() === '' ? null : form.tz.trim();
  if (form.card.trim() !== now.card) edit.card = form.card.trim() === '' ? null : form.card.trim();
  const parsed = LoopEditRequestSchema.safeParse(edit);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, problem: Object.keys(edit).length === 0 ? 'Nothing was changed.' : problemOf(parsed.error) };
};

/** The sentences for what an edit would loosen (held for your OK); empty when it only tightens or changes nothing risky. */
export const looseningOf = (loop: LoopRow, edit: LoopEditRequest): readonly string[] => {
  const after: Record<string, unknown> = { ...loop.definition };
  for (const [key, value] of Object.entries(edit)) {
    if (value === null) delete after[key];
    else after[key] = value;
  }
  const parsed = LoopFileSchema.safeParse(after);
  return parsed.success ? loopFileLoosens(loop.definition satisfies LoopFile, parsed.data) : [];
};
