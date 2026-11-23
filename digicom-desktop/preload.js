const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('digicomDesktop', {
  isElectron: true,
  minimize: () => ipcRenderer.send('window-minimize'),
  toggleMaximize: () => ipcRenderer.send('window-toggle-maximize'),
  close: () => ipcRenderer.send('window-close'),
  onMaximizeChange: (callback) => {
    if (typeof callback === 'function') {
      ipcRenderer.on('window-maximized', (_event, isMaximized) => callback(isMaximized));
    }
  }
});
