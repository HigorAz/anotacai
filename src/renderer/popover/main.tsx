import { useEffect, useRef, useState } from 'react';
import { takesPress } from '../../core/display/liveControls.ts';
import type { PopoverView } from '../../shared/ipc.ts';
import { bridgeOf, localZone, mount } from '../shared/bridge.tsx';
import { popoverModel } from './model.ts';
import { Popover } from './Popover.tsx';

const bridge = bridgeOf<'popover'>();

function App() {
  const [view, setView] = useState<PopoverView>();
  const lastPress = useRef<{ action: string; at: number } | undefined>(undefined);
  useEffect(() => {
    void bridge.invoke('popover:get').then(setView);
    return bridge.on('popover:changed', setView);
  }, []);
  if (!view) return null;
  return (
    <Popover
      model={popoverModel(view, new Date(view.now), localZone())}
      onJoin={(id) => void bridge.invoke('popover:join', id)}
      onRecord={(id, language) =>
        void (language !== undefined
          ? bridge.invoke('popover:record', id ?? null, language)
          : id === undefined
            ? bridge.invoke('popover:record')
            : bridge.invoke('popover:record', id))
      }
      onSettings={() => void bridge.invoke('popover:settings')}
      onSummary={(id, answer) => void bridge.invoke('popover:summary', id, answer)}
      onLive={() => void bridge.invoke('popover:live')}
      onStop={() => void bridge.invoke('popover:stop')}
      onPause={(action) => {
        // A Resume right after a Pause is not taken (a double click on Pause); a Pause always is.
        const now = performance.now(); // not the clock of the day, which can be set back
        if (!takesPress(action, lastPress.current, now)) return;
        lastPress.current = { action, at: now };
        void bridge.invoke('popover:pause', action);
      }}
      onAnnounce={(language) => void bridge.invoke('popover:announce', language)}
      onNever={(id, scope) => void bridge.invoke('popover:never-record', id, scope)}
      onRename={(id) => void bridge.invoke('popover:rename', id)}
      onDelete={(id) => void bridge.invoke('popover:delete', id).catch(() => {})}
    />
  );
}

mount(<App />);
