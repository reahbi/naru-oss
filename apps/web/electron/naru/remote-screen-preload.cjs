// naru desktop (computer-screen.md §14, §15): preload ONLY for the remote screen's outer chrome
// (top bar, entry toast, and help side panel). The TailRemote viewer itself runs in a separate
// WebContentsView with NO preload, so remote content never touches this bridge.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('naruRemoteFrame', {
  getState: () => ipcRenderer.invoke('naru-remote-frame:get-state'),
  returnToNaru: () => ipcRenderer.send('naru-remote-frame:action', 'return-naru'),
  toggleCapture: (value) => ipcRenderer.send('naru-remote-frame:action', 'toggle-capture', value),
  toggleHangul: () => ipcRenderer.send('naru-remote-frame:action', 'toggle-hangul'),
  toggleHangulRelay: (value) => ipcRenderer.send('naru-remote-frame:action', 'toggle-hangul-relay', value),
  setKeyboardMode: (mode) => ipcRenderer.send('naru-remote-frame:action', 'set-keyboard-mode', mode),
  toggleGuide: (value) => ipcRenderer.send('naru-remote-frame:action', 'toggle-guide', value),
  dismissBanner: () => ipcRenderer.send('naru-remote-frame:action', 'dismiss-banner'),
  setBarHover: (hovering) => ipcRenderer.send('naru-remote-frame:action', 'bar-hover', Boolean(hovering)),
  closeWindow: () => ipcRenderer.send('naru-remote-frame:action', 'close'),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('naru-remote-frame:state', listener);
    return () => ipcRenderer.removeListener('naru-remote-frame:state', listener);
  },
});
