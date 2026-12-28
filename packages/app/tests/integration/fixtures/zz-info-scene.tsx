import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SettingGroup, SettingRow, SettingSwitch } from '../../../src/compose/setting-row.tsx';
import { SegmentedChoice } from '../../../src/ui/segmented-choice.tsx';
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'paint';
const long = 'What a ferret asks you before it does it. Auto asks only about what cannot be undone.';
function Choice({ options }: { options: readonly string[] }) {
  const [value, set] = useState(options[1] as string);
  return <SegmentedChoice label="made up" options={options.map(o => ({ value: o, label: o }))} value={value} onChange={set} />;
}
function Page() {
  const [on, set] = useState(true);
  return (
    <main className="p-panel" data-info-scene="">
      <SettingGroup label="Made-up garden">
        <SettingRow name="Garden ferrets ask" hint="Says when a ferret stops for you." explanation={long} wide control={() => <Choice options={['Every time', 'Auto', 'Never']} />} />
        <SettingRow name="Watering" explanation={long} wide control={() => <Choice options={['Morning', 'Noon', 'Evening']} />} />
        <SettingRow name="A long name for the way the beds in the back garden are watered in summer" hint="It can take two lines and more, and nothing may stand on it." explanation={long} wide control={() => <Choice options={['Slow', 'Middle', 'Fast']} />} />
        <SettingRow name="Seeds without a word" wide control={() => <Choice options={['Few', 'Some', 'Many']} />} />
        <SettingRow name="Lamp at night" hint="A switch keeps its place." explanation={long} control={id => <SettingSwitch checked={on} onChange={set} labelledBy={id} />} />
      </SettingGroup>
    </main>
  );
}
createRoot(document.getElementById('root') as HTMLElement).render(<Page />);
