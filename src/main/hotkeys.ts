import { globalShortcut } from 'electron';
import type { HotkeyAction } from '../core/hotkeys.ts';

/**
 * `failed`: the actions whose keys another app holds, as of the last time they were registered. `suspend`: a hotkey
 * field in Settings listens, so every hotkey is let go (its own keys would run it instead of being recorded) until
 * `resume`, or for 30 s at most, so that nothing can leave them off.
 */
export type Hotkeys = {
  apply(): void;
  close(): void;
  failed(): HotkeyAction[];
  /** The actions whose key is held with its release now. */
  held(): HotkeyAction[];
  suspend(): void;
  resume(): void;
};

export const LISTEN_MS = 30_000;

/** A key watched by the helper, which says when it goes down and when it comes up (main/hotkeyWatch/mac.ts). */
export type HeldKey = { stop(): void };

/**
 * The global hotkeys of the plan, registered again only when the plan changed. `hold`, where it gives a watch for
 * an action, holds that key instead of Electron (which never says when a key comes up), and its presses and
 * releases go to `held`; a key the watch cannot hold is one another app holds. A watch that cannot run on this
 * computer at all says `unavailable`: Electron then holds the key, and a press of it is a tap.
 */
export function createHotkeys(deps: {
  plan: () => { action: HotkeyAction; accelerator: string }[];
  run: (action: HotkeyAction) => void;
  log: (line: string) => void;
  hold?: (
    action: HotkeyAction,
    accelerator: string,
    tell: { down(isDown: boolean): void; failed(): void; unavailable(): void },
  ) => HeldKey | undefined;
  held?: (action: HotkeyAction, isDown: boolean) => void;
}): Hotkeys {
  let held: string[] = [];
  let watches: HeldKey[] = [];
  let watched: HotkeyAction[] = [];
  let failed: HotkeyAction[] = [];
  let applied = '';
  let listening: ReturnType<typeof setTimeout> | undefined;

  function release(): void {
    for (const accelerator of held) globalShortcut.unregister(accelerator);
    held = [];
    for (const w of watches) w.stop();
    watches = [];
    watched = [];
  }

  function register(action: HotkeyAction, accelerator: string): void {
    const run = () => {
      try {
        deps.run(action);
      } catch {
        deps.log(`hotkeys: ${action} failed`);
      }
    };
    if (globalShortcut.register(accelerator, run)) held.push(accelerator);
    else {
      if (!failed.includes(action)) failed.push(action);
      deps.log(`hotkeys: ${action} could not be registered`);
    }
  }

  function apply(): void {
    if (listening !== undefined) return;
    const plan = deps.plan();
    const text = JSON.stringify(plan);
    if (text === applied) return;
    applied = text;
    release();
    failed = [];
    for (const { action, accelerator } of plan) {
      const round = text;
      let own: HeldKey | undefined;
      const watch = deps.hold?.(action, accelerator, {
        down: (isDown) => {
          try {
            deps.held?.(action, isDown);
          } catch {
            deps.log(`hotkeys: ${action} failed`);
          }
        },
        failed: () => {
          if (!failed.includes(action)) failed.push(action);
          deps.log(`hotkeys: ${action} could not be registered`);
        },
        unavailable: () => {
          // Told later, by the watch's own process: only while this plan is still the one in force.
          if (applied !== round || listening !== undefined || !watched.includes(action)) return;
          watched = watched.filter((a) => a !== action);
          if (own) {
            own.stop();
            watches = watches.filter((w) => w !== own);
          }
          deps.log(`hotkeys: ${action} is held without its release`);
          register(action, accelerator);
        },
      });
      if (watch) {
        own = watch;
        watches.push(watch);
        watched.push(action);
        continue;
      }
      register(action, accelerator);
    }
  }

  function resume(): void {
    if (listening === undefined) return;
    clearTimeout(listening);
    listening = undefined;
    apply();
  }

  apply();
  return {
    apply,
    failed: () => [...failed],
    held: () => [...watched],
    suspend() {
      if (listening === undefined) {
        release();
        applied = '';
      }
      clearTimeout(listening);
      listening = setTimeout(resume, LISTEN_MS);
    },
    resume,
    close() {
      clearTimeout(listening);
      listening = undefined;
      release();
      applied = '';
    },
  };
}
