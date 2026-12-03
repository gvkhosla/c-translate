import type { StudioBridge } from './bridge.js';
import type { SessionEvent } from './session.js';
import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('studio', {
  config: () => ipcRenderer.invoke('studio:config'),
  chooseModel: () => ipcRenderer.invoke('studio:chooseModel'),
  start: () => ipcRenderer.invoke('studio:start'),
  stop: () => ipcRenderer.invoke('studio:stop'),
  discard: () => ipcRenderer.invoke('studio:discard'),
  push: (pcm: Int16Array, start: number, shareable: boolean) =>
    ipcRenderer.invoke('studio:push', pcm, start, shareable),
  setSketch: (on: boolean) => ipcRenderer.invoke('studio:setSketch', on),
  exportText: (text: string) => ipcRenderer.invoke('studio:exportText', text),
  onEvent: (cb: (event: SessionEvent) => void) => {
    const handler = (_: Electron.IpcRendererEvent, event: SessionEvent) =>
      cb(event);
    ipcRenderer.on('studio:event', handler);
    return () => ipcRenderer.removeListener('studio:event', handler);
  },
} satisfies StudioBridge);
