const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('digicomDesktop', {
  isElectron: true,
  minimize: () => ipcRenderer.send('window-minimize'),
  toggleMaximize: () => ipcRenderer.send('window-toggle-maximize'),
  close: () => ipcRenderer.send('window-close'),
  downloadFile: (url, fileName) => ipcRenderer.send('download-file', { url, fileName }),
  notify: (title, body) => ipcRenderer.send('show-notification', { title, body }),
  onMaximizeChange: (callback) => {
    if (typeof callback === 'function') {
      ipcRenderer.on('window-maximized', (_event, isMaximized) => callback(isMaximized));
    }
  }
});
