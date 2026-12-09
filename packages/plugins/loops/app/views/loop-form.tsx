/** THE FIELDS OF A LOOP, shared by "new from a template" and "edit". Text in, text out: the view-model (`vm-form`) judges it. */
import { Label, SelectBox } from '@ferretry/app/ui';
import { type LoopForm, TRIGGER_LABELS, type TriggerKind } from '../lib/vm-form.ts';

const KINDS = Object.keys(TRIGGER_LABELS) as readonly TriggerKind[];

export const LoopFormFields = ({
  form,
  onChange,
  projects,
  lockProject,
}: {
  readonly form: LoopForm;
  readonly onChange: (next: LoopForm) => void;
  readonly projects: readonly string[];
  /** The project of an existing loop cannot be moved from here (moving it is a loosening). */
  readonly lockProject: boolean;
}) => {
  const set = <K extends keyof LoopForm>(key: K, value: LoopForm[K]) => onChange({ ...form, [key]: value });
  return (
    <div className="fy-loops-form">
      <label>
        <Label>Title</Label>
        <input value={form.title} onChange={event => set('title', event.target.value)} />
      </label>
      <label>
        <Label>Goal (one outcome)</Label>
        <input value={form.goal} onChange={event => set('goal', event.target.value)} />
      </label>
      <label>
        <Label>Project</Label>
        <input
          list="fy-loops-projects"
          value={form.project}
          disabled={lockProject}
          onChange={event => set('project', event.target.value)}
        />
        <datalist id="fy-loops-projects">
          {['unfiled', ...projects.filter(project => project !== 'unfiled')].map(project => (
            <option key={project} value={project} />
          ))}
        </datalist>
      </label>
      <label>
        <Label>Runtime</Label>
        <input value={form.runtime} onChange={event => set('runtime', event.target.value)} />
      </label>
      <div>
        <Label>When it starts</Label>
        <SelectBox
          label="When it starts"
          value={form.kind}
          onChange={kind => set('kind', kind as TriggerKind)}
          options={KINDS.map(kind => ({ value: kind, label: TRIGGER_LABELS[kind] }))}
        />
      </div>
      {form.kind === 'manual' ? null : (
        <label>
          <Label>
            {form.kind === 'every'
              ? 'Cron (five fields)'
              : form.kind === 'event'
                ? 'Event, e.g. pr.opened'
                : 'Wait, e.g. 10m'}
          </Label>
          <input value={form.trigger} onChange={event => set('trigger', event.target.value)} />
        </label>
      )}
      <label>
        <Label>Time zone (blank: this machine's)</Label>
        <input value={form.tz} onChange={event => set('tz', event.target.value)} />
      </label>
      <label>
        <Label>Task it works toward (optional, e.g. &amp;F8400)</Label>
        <input value={form.card} onChange={event => set('card', event.target.value)} />
      </label>
      <label>
        <Label>What every run is told</Label>
        <textarea rows={6} value={form.brief} onChange={event => set('brief', event.target.value)} />
      </label>
    </div>
  );
};
