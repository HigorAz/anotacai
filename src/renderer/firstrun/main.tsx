import { useEffect, useState } from 'react';
import type { FirstRunView } from '../../core/firstRun/view.ts';
import { bridgeOf, mount } from '../shared/bridge.tsx';
import { FirstRun } from './FirstRun.tsx';
import { firstRunModel } from './model.ts';

const bridge = bridgeOf<'firstrun'>();

function App() {
  const [view, setView] = useState<FirstRunView>();
  useEffect(() => {
    void bridge.invoke('firstrun:get').then(setView);
    return bridge.on('firstrun:changed', setView);
  }, []);
  if (!view) return null;
  return (
    <FirstRun
      model={firstRunModel(view)}
      onModel={(action) =>
        void (action === 'pause' ? bridge.invoke('firstrun:pause') : bridge.invoke('firstrun:download')).then(
          setView,
        )
      }
      onCalendar={() => void bridge.invoke('firstrun:calendar').then(setView)}
      onConnect={(account) => void bridge.invoke('firstrun:connect', account).then(setView)}
      onMicrophone={() => void bridge.invoke('firstrun:microphone').then(setView)}
      onFolder={() => void bridge.invoke('firstrun:folder').then(setView)}
      onClose={() => void bridge.invoke('firstrun:close')}
    />
  );
}

mount(<App />);
