const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('digicomDesktop', {
  isElectron: true,
  minimize: () => ipcRenderer.send('window-minimize'),
  toggleMaximize: () => ipcRenderer.send('window-toggle-maximize'),
  close: () => ipcRenderer.send('window-close'),
  downloadFile: (url, fileName) => ipcRenderer.send('download-file', { url, fileName }),
  notify: (title, body, meta) => ipcRenderer.send('show-notification', { title, body, ...(meta || {}) }),
  setBadge: (count) => ipcRenderer.send('set-badge-count', Number(count) || 0),
  onNotificationClick: (callback) => {
    if (typeof callback === 'function') {
      ipcRenderer.on('notification-clicked', (_event, payload) => callback(payload));
    }
  },
  onMaximizeChange: (callback) => {
    if (typeof callback === 'function') {
      ipcRenderer.on('window-maximized', (_event, isMaximized) => callback(isMaximized));
    }
  }
});
