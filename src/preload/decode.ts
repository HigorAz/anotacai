import { contextBridge, ipcRenderer } from 'electron';
import { DECODE_INPUT, DECODE_OUTPUT } from '../core/recording/decodeProtocol.ts';

// The decode window's only way out: its answers to the main process, and the file it is given. The main process
// checks the sender and the shape of every message.
contextBridge.exposeInMainWorld('decode', {
  send: (message: unknown) => ipcRenderer.send(DECODE_OUTPUT, message),
  on: (listener: (input: unknown) => void) => {
    ipcRenderer.on(DECODE_INPUT, (_event, input: unknown) => listener(input));
  },
});
