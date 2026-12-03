import { useEffect, useState } from 'react';
import type { AskView } from '../../core/display/ask.ts';
import { bridgeOf, mount } from '../shared/bridge.tsx';
import { AskCard } from './AskCard.tsx';

const bridge = bridgeOf<'ask'>();

function App() {
  const [view, setView] = useState<AskView | null>(null);
  useEffect(() => {
    // A change told while the first answer was on its way is newer than that answer.
    let told = false;
    const off = bridge.on('ask:changed', (next) => {
      told = true;
      setView(next);
    });
    void bridge.invoke('ask:get').then((first) => {
      if (!told) setView(first);
    });
    return off;
  }, []);
  return view ? (
    <AskCard
      view={view}
      onPress={(action, language) =>
        void (language === undefined
          ? bridge.invoke('ask:press', view.id, action)
          : bridge.invoke('ask:press', view.id, action, language))
      }
    />
  ) : null;
}

mount(<App />);
