import { app } from 'electron';
import type { LoginItem } from '../core/settings/service.ts';

/** The system's own switch for starting Anotaçaí at login. */
export const loginItem: LoginItem = {
  get() {
    const state = app.getLoginItemSettings();
    // On Windows the task manager can turn off an entry that is still registered.
    return process.platform === 'win32' ? state.executableWillLaunchAtLogin : state.openAtLogin;
  },
  set: (on) => app.setLoginItemSettings({ openAtLogin: on }),
};
