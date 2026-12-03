import { type MacHotkey, parseHotkeyLine } from '../../core/hotkeyKeys.ts';
import type { Timers } from '../../core/recording/captures.ts';
import type { WatchChild } from '../micWatch/mac.ts';

// The helper's `hotkey watch` for one hotkey, as a process that runs as long as the hotkey is wanted. On macOS it is
// the Swift helper; on Windows the key script (resources/win/anotacai-keys.ps1), which says the same lines:
// Electron's global shortcuts say when keys go down, never when they come up, which a key held to talk needs. Each
// line says the key went down or up. When another app holds the keys the helper says so and ends; that is told once
// through `failed` and the watch is not started again (the hotkey is then as one another app holds). A helper that
// crashes is started again after a while, longer each time, and a key it left down is told up. stop closes its stdin,
// which ends it, and kills it as well. Only codes are logged.

export type HotkeyWatchDeps = {
  spawn(args: string[]): WatchChild;
  timers: Timers;
  keys: MacHotkey;
  down(isDown: boolean): void;
  failed(code: 'register'): void;
  /** The watch cannot run on this computer at all (Windows with PowerShell restricted). It is not tried again. */
  unavailable?(): void;
  log(code: string): void;
};

const AGAIN_MS = [1000, 5000, 15_000, 60_000];
const GIVE_UP = 3;

export function startHotkeyWatch(deps: HotkeyWatchDeps): { stop(): void } {
  const args = ['hotkey', 'watch', String(deps.keys.keyCode), String(deps.keys.modifiers)];
  let child: WatchChild | undefined;
  let stopped = false;
  let refused = false;
  let isDown = false;
  let tries = 0;
  let timer: unknown;

  const tell = (now: boolean) => {
    if (now === isDown) return;
    isDown = now;
    deps.down(now);
  };

  function begin(): void {
    timer = undefined;
    if (stopped || refused) return;
    let c: WatchChild;
    try {
      c = deps.spawn(args);
    } catch {
      deps.log('hotkey-watch-spawn');
      again();
      return;
    }
    child = c;
    let rest = '';
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      if (child === c) child = undefined;
      tell(false);
      again();
    };
    c.stdout?.setEncoding('utf8');
    c.stdout?.on('data', (text: string) => {
      rest += text;
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      if (rest.length > 1000) rest = '';
      for (const line of lines) {
        const m = parseHotkeyLine(line);
        if (!m) continue;
        if ('down' in m) {
          tries = 0;
          tell(m.down);
        } else if (m.error === 'register') {
          if (!refused) deps.failed('register');
          refused = true;
        } else if (m.error === 'restricted') {
          if (!refused) deps.unavailable?.();
          refused = true;
        } else deps.log(`hotkey-watch-${m.error}`);
      }
    });
    c.on('exit', end);
    c.on('error', () => {
      deps.log('hotkey-watch-error');
      end();
    });
  }

  function again(): void {
    if (stopped || refused) return;
    // Where the watch may be one that cannot run here at all: three ends in a row without a press are that.
    if (deps.unavailable && tries >= GIVE_UP) {
      refused = true;
      deps.unavailable();
      return;
    }
    const wait = AGAIN_MS[Math.min(tries, AGAIN_MS.length - 1)] ?? 60_000;
    tries++;
    timer = deps.timers.set(begin, wait);
  }

  begin();
  return {
    stop() {
      stopped = true;
      if (timer !== undefined) deps.timers.clear(timer);
      const c = child;
      child = undefined;
      c?.stdin?.end();
      c?.kill();
      tell(false);
    },
  };
}
