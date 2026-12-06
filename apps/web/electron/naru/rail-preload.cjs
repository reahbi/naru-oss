// naru desktop: the rail page talks to the main process only through IPC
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
  showAdd: (show) => ipcRenderer.invoke('naru:show-add', show),
  add: (address) => ipcRenderer.invoke('naru:add', address),
  hostMenu: (hostId) => ipcRenderer.invoke('naru:host-menu', hostId),
  onRenameStart: (callback) => ipcRenderer.on('naru:rename-start', (_event, target) => callback(target)),
  onOpenAdd: (callback) => ipcRenderer.on('naru:open-add', () => callback()),
  renameSeal: (hostId, value) => ipcRenderer.invoke('naru:rename-seal', hostId, value),
  reconnectTsNet: () => ipcRenderer.invoke('naru:reconnect-tsnet'),
});
