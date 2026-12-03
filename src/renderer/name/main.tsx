import { useEffect, useState } from 'react';
import type { NameView } from '../../shared/ipc.ts';
import { bridgeOf, mount } from '../shared/bridge.tsx';
import { NamePrompt } from './NamePrompt.tsx';

const bridge = bridgeOf<'name'>();

function App() {
  const [view, setView] = useState<NameView>();
  useEffect(() => {
    // A change told while the first answer was on its way is newer than that answer.
    let told = false;
    const off = bridge.on('name:changed', (next) => {
      told = true;
      setView(next);
    });
    void bridge.invoke('name:get').then((first) => {
      if (!told) setView(first);
    });
    return off;
  }, []);
  return view ? (
    <NamePrompt
      key={`${view.stamp} ${view.title}`}
      view={view}
      onSave={(typed) => void bridge.invoke('name:save', typed)}
      onKeep={() => void bridge.invoke('name:keep')}
      {...(view.id &&
        view.deletable && {
          onDelete: () => void bridge.invoke('name:delete', view.id ?? '').catch(() => {}),
        })}
    />
  ) : null;
}

mount(<App />);
