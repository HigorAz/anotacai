import { useEffect, useState } from 'react';
import type { DictationStrip } from '../../core/dictation/strip.ts';
import { bridgeOf, mount } from '../shared/bridge.tsx';
import { Strip } from './Strip.tsx';

const bridge = bridgeOf<'dictation'>();

function App() {
  const [view, setView] = useState<DictationStrip>();
  useEffect(() => {
    // A change told while the first answer was on its way is newer than that answer.
    let told = false;
    const off = bridge.on('dictation:strip-changed', (next) => {
      told = true;
      setView(next);
    });
    void bridge.invoke('dictation:strip').then((first) => {
      if (!told) setView(first);
    });
    return off;
  }, []);
  return view ? <Strip view={view} /> : null;
}

mount(<App />);
