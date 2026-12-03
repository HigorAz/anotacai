import { contextBridge, ipcRenderer } from 'electron';
import { CAPTURE_CHANNEL, CAPTURE_COMMAND } from '../core/recording/captureProtocol.ts';

// The capture window's only way out: messages to the main process and its commands in. The main process checks
// both the sender and the shape of every message.
contextBridge.exposeInMainWorld('capture', {
  send: (message: unknown) => ipcRenderer.send(CAPTURE_CHANNEL, message),
  on: (listener: (command: unknown) => void) => {
    ipcRenderer.on(CAPTURE_COMMAND, (_event, command: unknown) => listener(command));
  },
});
