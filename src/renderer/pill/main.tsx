import { useEffect, useState } from 'react';
import type { PillView } from '../../shared/ipc.ts';
import { bridgeOf, mount } from '../shared/bridge.tsx';
import { Pill } from './Pill.tsx';

const bridge = bridgeOf<'pill'>();

function App() {
  const [view, setView] = useState<PillView>();
  useEffect(() => {
    // A change told while the first answer was on its way is newer than that answer.
    let told = false;
    const off = bridge.on('pill:changed', (next) => {
      told = true;
      setView(next);
    });
    void bridge.invoke('pill:get').then((first) => {
      if (!told) setView(first);
    });
    return off;
  }, []);
  return view ? <Pill text={view.text} /> : null;
}

// The window is the pill and nothing else: a right click anywhere on it asks the main process for its menu.
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  void bridge.invoke('pill:menu');
});

mount(<App />);
