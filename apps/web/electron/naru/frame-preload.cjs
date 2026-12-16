// naru desktop: the frame page talks to the main process only through IPC
// (a file:// page would send Origin: null and be refused by the servers).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('naru', {
  getState: () => ipcRenderer.invoke('naru:get-state'),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('naru:state', listener);
    return () => ipcRenderer.removeListener('naru:state', listener);
  },
  select: (hostId) => ipcRenderer.invoke('naru:select', hostId),
  retry: () => ipcRenderer.invoke('naru:retry'),
  panel: (show) => ipcRenderer.invoke('naru:panel', show),
  onRenameStart: (callback) => {
    const listener = (_event, target) => callback(target);
    ipcRenderer.on('naru:rename-start', listener);
    return () => ipcRenderer.removeListener('naru:rename-start', listener);
  },
  renameSeal: (hostId, value) => ipcRenderer.invoke('naru:rename-seal', hostId, value),
});
