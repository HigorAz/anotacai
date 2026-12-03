import type { ServiceEvent } from './service.ts';

// What the owner and the log hear of a stream the capture found dead (captureHealth.ts). The owner is told once
// in a recording that the sound from the computer stopped and was started again, through the notices of the app
// (a notification without the meeting's title). When it could not be, or stopped once more, the service's own
// reacquires take over as for any stream that ends; if they run out, the side is lost, and that is told by the
// notice desk from the status (notices.ts, otherSideLost), as for a side lost any other way. The log gets one
// line for each step the service tells (each once a recording), codes and counts only.

type Health = Extract<ServiceEvent, { type: 'health' }>;

export const REBUILT_TEXT =
  'The sound from the computer stopped during the recording, and Anotaçaí started it again. A few seconds of the other side of the call may be missing.';

/** The log line of one: `capture health others ended rebuilt 1`. */
export function healthLine(e: Health): string {
  return `capture health ${e.channel} ${e.fault} ${e.step} ${e.count}`;
}

export function createHealthTeller(deps: { notify: (text: string) => void; log: (line: string) => void }) {
  const told = new Set<string>(); // sessions
  return (e: ServiceEvent): void => {
    if (e.type === 'ended') told.delete(e.meta.sessionId);
    if (e.type !== 'health') return;
    deps.log(healthLine(e));
    if (e.step !== 'rebuilt' || told.has(e.sessionId)) return;
    told.add(e.sessionId);
    try {
      deps.notify(REBUILT_TEXT);
    } catch {
      // A notice that cannot be shown changes nothing.
    }
  };
}
