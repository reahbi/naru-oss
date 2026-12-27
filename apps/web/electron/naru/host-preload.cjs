// naru desktop (M17, docs/specs/side-view.md §15): what a computer's naru page may ask
// of this app — only the real browser pane beside its conversation. The main process
// checks that the sender is one of its computer views on that computer's origin.
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (callback) => {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('naruDesktop', {
  setLanguage: (language) => ipcRenderer.send('naru:language', language),
  // naru (perf-lightweight): push theme look changes to Electron instead of 1.5 s polling.
  setLook: (look) => ipcRenderer.send('naru:look', look),
  // naru (2026-11-27): the sidebar's computer button — the app's computers, switch and right-click menu.
  computers: {
    // 2: addAddress — a computer the page's naru added, into the app's list without switching to it.
    // 3: refresh — follow the hub's list now (one-list: added, removed, renamed, role changed).
    // 4 (2026-12-06): no add() any more — the page has its own add window, and the app has no rail.
    version: 4,
    getState: () => ipcRenderer.invoke('naru-computers:get'),
    onState: on('naru-computers:state'),
    select: (hostId) => ipcRenderer.invoke('naru-computers:select', hostId),
    menu: (hostId) => ipcRenderer.invoke('naru-computers:menu', hostId),
    addAddress: (address) => ipcRenderer.invoke('naru-computers:add-address', address),
    refresh: () => ipcRenderer.invoke('naru-computers:refresh'),
  },
  browserPane: {
    // 3: openLink — a link opened as if on the page's computer (a terminal's sign-in link):
    // the system browser here, its localhost return address carried to that computer.
    // (2 had openWindow, an app window Google refused to sign in from.)
    version: 3,
    ensure: (options) => ipcRenderer.invoke('naru-browser:ensure', options),
    attach: (options) => ipcRenderer.invoke('naru-browser:attach', options),
    detach: (sessionId) => ipcRenderer.invoke('naru-browser:detach', sessionId),
    setRect: (sessionId, rect) => ipcRenderer.send('naru-browser:rect', sessionId, rect),
    open: (sessionId, url, options) => ipcRenderer.invoke('naru-browser:open', sessionId, url, options),
    openLink: (options) => ipcRenderer.invoke('naru-browser:open-link', options),
    nav: (sessionId, tabId, action, url) => ipcRenderer.invoke('naru-browser:nav', sessionId, tabId, action, url),
    select: (sessionId, tabId) => ipcRenderer.invoke('naru-browser:select', sessionId, tabId),
    close: (sessionId, tabId) => ipcRenderer.invoke('naru-browser:close', sessionId, tabId),
    zoom: (sessionId, step) => ipcRenderer.invoke('naru-browser:zoom', sessionId, step),
    viewport: (sessionId, mode) => ipcRenderer.invoke('naru-browser:viewport', sessionId, mode),
    devtools: (sessionId) => ipcRenderer.invoke('naru-browser:devtools', sessionId),
    annotate: (sessionId, onOrMode) => ipcRenderer.invoke('naru-browser:annotate', sessionId, onOrMode),
    restorePins: (sessionId, pins) => ipcRenderer.invoke('naru-browser:restore-pins', sessionId, pins),
    clearMemos: (sessionId) => ipcRenderer.invoke('naru-browser:clear-memos', sessionId),
    removeMemo: (sessionId, number) => ipcRenderer.invoke('naru-browser:remove-memo', sessionId, number),
    focus: (sessionId) => ipcRenderer.invoke('naru-browser:focus', sessionId),
    capture: (sessionId) => ipcRenderer.invoke('naru-browser:capture', sessionId),
    onState: on('naru-browser:state'),
    onCommand: on('naru-browser:command'),
  },
  // computer-screen.md §12, §14: a computer's whole screen in a window of its own (one per computer).
  remoteScreen: {
    version: 2,
    open: (options) => ipcRenderer.invoke('naru-remote-screen:open', options),
    close: (key) => ipcRenderer.invoke('naru-remote-screen:close', key),
    list: () => ipcRenderer.invoke('naru-remote-screen:list'),
    focusLast: () => ipcRenderer.invoke('naru-remote-screen:focus-last'),
    onState: on('naru-remote-screen:state'),
  },
});
