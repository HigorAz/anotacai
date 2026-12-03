import { useEffect, useState } from 'react';
import type { ReminderView } from '../../core/display/reminderDesk.ts';
import { bridgeOf } from '../shared/bridge.tsx';
import { ReminderCard } from './ReminderCard.tsx';

const bridge = bridgeOf<'card' | 'alert'>();

/** The card and the alert are one page: the main process says which it is. */
export function ReminderApp() {
  const [view, setView] = useState<ReminderView | null>(null);
  useEffect(() => {
    void bridge.invoke('reminder:get').then(setView);
    return bridge.on('reminder:changed', setView);
  }, []);
  if (!view) return null;
  return (
    <ReminderCard
      view={view}
      onPress={(key, button, language) =>
        void (
          language === undefined
            ? bridge.invoke('reminder:press', key, button)
            : bridge.invoke('reminder:press', key, button, language)
        ).then(setView)
      }
      onBrief={(eventId) => void bridge.invoke('reminder:brief', eventId)}
      onNever={(eventId, scope) => void bridge.invoke('reminder:never-record', eventId, scope).then(setView)}
    />
  );
}
