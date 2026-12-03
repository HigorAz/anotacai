import type { ElectronApplication } from '@playwright/test';

type Service = { pause(): boolean; resume(): { ok: boolean } };

/**
 * A pause and, `gapMs` later, a resume, each a task of its own as clicks and hotkeys are. app.evaluate alone may
 * run a call in the middle of the app's own JavaScript (measured), and by inference also inside Node's timer loop
 * (recording.spec.ts, on act).
 */
export function pauseThenResume(
  app: ElectronApplication,
  gapMs = 0,
): Promise<{ paused: boolean | undefined; resumed: { ok: boolean } | undefined }> {
  return app.evaluate(
    (_electron, ms) =>
      new Promise((resolve) => {
        setImmediate(() => {
          const service = (globalThis as { anotacaiRecording?: { service: Service } }).anotacaiRecording
            ?.service;
          const paused = service?.pause();
          setTimeout(() => resolve({ paused, resumed: service?.resume() }), ms);
        });
      }),
    gapMs,
  );
}

/**
 * A stop as a task of its own, for the same reason. A stop closes windows, and app.evaluate ran one in the
 * middle of a window's layout on Windows (measured 2026-11-29, in the crash dump: BrowserWindow.destroy called
 * from the inspector under electron::api::View::OnViewBoundsChanged), which ends the app in Chromium's check
 * that no compositor is destroyed inside its own frame (cc::LayerTreeHost::~LayerTreeHost). 4 of 27 runs.
 */
export function stopAsTask(app: ElectronApplication): Promise<boolean | undefined> {
  return app.evaluate(
    () =>
      new Promise((resolve) => {
        setImmediate(() =>
          resolve(
            (
              globalThis as { anotacaiRecording?: { service: { stop(): boolean } } }
            ).anotacaiRecording?.service.stop(),
          ),
        );
      }),
  );
}
