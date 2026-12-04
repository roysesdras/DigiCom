const { app, BrowserWindow, Tray, Menu, ipcMain, shell, session, nativeImage, Notification } = require('electron');
const path = require('path');

const APP_URL = 'https://chat.digiroys.app/';
const APP_USER_MODEL_ID = 'com.digiroys.digicom.desktop';
let mainWindow = null;
let tray = null;
let baseTrayIcon = null;
let badgedTrayIcon = null;
let baseWindowIcon = null;
let badgedWindowIcon = null;
let winOverlayBadgeIcon = null;
let currentBadgeCount = 0;
app.isQuitting = false;

// Required on Windows 10/11 so native Electron OS notifications actually appear
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}

// Ensure single instance
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (!mainWindow.isVisible()) mainWindow.show();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function createWindow() {
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  try {
    baseWindowIcon = nativeImage.createFromPath(iconPath).resize({ width: 64, height: 64 });
    badgedWindowIcon = buildRedDotOverlayImage(baseWindowIcon, 15);
  } catch (e) { }

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    title: 'DigiCom',
    icon: iconPath,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
      backgroundThrottling: false
    }
  });

  // Grant media/notification permissions for DigiCom origin
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    if (url.startsWith(APP_URL)) {
      const allowed = ['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen'];
      return callback(allowed.includes(permission));
    }
    callback(false);
  });

  Promise.allSettled([
    session.defaultSession.clearCache(),
    session.defaultSession.clearStorageData({
      storages: ['serviceworkers', 'cachestorage']
    })
  ]).finally(() => {
    mainWindow.loadURL(APP_URL);
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('maximize', () => {
    mainWindow.webContents.send('window-maximized', true);
  });

  mainWindow.on('unmaximize', () => {
    mainWindow.webContents.send('window-maximized', false);
  });

  mainWindow.on('focus', () => {
    try {
      mainWindow.flashFrame(false);
    } catch (e) { }
  });

  // Minimize to tray on close unless explicitly quitting
  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  // Open external links in default system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(APP_URL)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(APP_URL) && !url.startsWith('blob:') && !url.startsWith('data:')) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
}

function buildRedDotOverlayImage(baseImage, dotRadius = 5) {
  try {
    const size = baseImage.getSize();
    const width = size.width || 22;
    const height = size.height || 22;
    const raw = Buffer.from(baseImage.toBitmap()); // BGRA on Windows/Linux Electron

    const cx = width - dotRadius - 1;
    const cy = dotRadius + 1;
    const rOuter = dotRadius + 1;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const offset = (y * width + x) * 4;
        if (offset + 3 >= raw.length) continue;

        if (dist <= dotRadius) {
          // Bright red dot (#ef4444 -> B=68, G=68, R=239, A=255)
          raw[offset] = 68;
          raw[offset + 1] = 68;
          raw[offset + 2] = 239;
          raw[offset + 3] = 255;
        } else if (dist <= rOuter) {
          // Crisp dark border ring (#0b1216 -> B=22, G=18, R=11, A=255)
          raw[offset] = 22;
          raw[offset + 1] = 18;
          raw[offset + 2] = 11;
          raw[offset + 3] = 255;
        }
      }
    }
    return nativeImage.createFromBitmap(raw, { width, height });
  } catch (e) {
    return baseImage;
  }
}

function buildWindowsOverlayDot(size = 16) {
  try {
    const buf = Buffer.alloc(size * size * 4, 0);
    const cx = size / 2;
    const cy = size / 2;
    const r = size / 2 - 1;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - cx + 0.5;
        const dy = y - cy + 0.5;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const offset = (y * size + x) * 4;
        if (dist <= r - 1) {
          buf[offset] = 68;
          buf[offset + 1] = 68;
          buf[offset + 2] = 239;
          buf[offset + 3] = 255;
        } else if (dist <= r) {
          buf[offset] = 255;
          buf[offset + 1] = 255;
          buf[offset + 2] = 255;
          buf[offset + 3] = 230;
        }
      }
    }
    return nativeImage.createFromBitmap(buf, { width: size, height: size });
  } catch (e) {
    return null;
  }
}

function applyDesktopBadge(count) {
  const cleanCount = Math.max(0, Number(count) || 0);
  currentBadgeCount = cleanCount;

  // 1. OS Dock / Launcher Badge (Linux Mint/Unity/GNOME/KDE & macOS)
  try {
    if (typeof app.setBadgeCount === 'function') {
      app.setBadgeCount(cleanCount);
    }
  } catch (e) { }

  // 2. System Tray icon red dot + live tooltip (Linux Mint Cinnamon & Windows)
  try {
    if (tray && baseTrayIcon) {
      tray.setImage(cleanCount > 0 && badgedTrayIcon ? badgedTrayIcon : baseTrayIcon);
      tray.setToolTip(
        cleanCount > 0
          ? `DigiCom — ${cleanCount} message${cleanCount > 1 ? 's' : ''} non lu${cleanCount > 1 ? 's' : ''}`
          : 'DigiCom'
      );
    }
  } catch (e) { }

  // 2b. Linux Window / Taskbar Icon red dot (guaranteed visible on Linux Mint Cinnamon panel)
  if (process.platform === 'linux' && mainWindow && baseWindowIcon && typeof mainWindow.setIcon === 'function') {
    try {
      mainWindow.setIcon(cleanCount > 0 && badgedWindowIcon ? badgedWindowIcon : baseWindowIcon);
    } catch (e) { }
  }

  // 3. Windows Taskbar Overlay Badge Icon
  if (process.platform === 'win32' && mainWindow && typeof mainWindow.setOverlayIcon === 'function') {
    try {
      if (cleanCount > 0) {
        if (!winOverlayBadgeIcon) winOverlayBadgeIcon = buildWindowsOverlayDot(16);
        mainWindow.setOverlayIcon(winOverlayBadgeIcon, `${cleanCount} message(s) non lu(s)`);
      } else {
        mainWindow.setOverlayIcon(null, '');
      }
    } catch (e) { }
  }
}

function createTray() {
  const trayIconPath = path.join(__dirname, 'assets', 'tray-icon.png');
  baseTrayIcon = nativeImage.createFromPath(trayIconPath).resize({ width: 22, height: 22 });
  badgedTrayIcon = buildRedDotOverlayImage(baseTrayIcon, 5);

  tray = new Tray(baseTrayIcon);
  tray.setToolTip('DigiCom');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Ouvrir DigiCom',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Quitter DigiCom',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

ipcMain.on('window-minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window-toggle-maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
});

ipcMain.on('window-close', () => {
  if (mainWindow) mainWindow.close();
});

ipcMain.on('download-file', (_event, payload) => {
  if (!mainWindow || !payload || !payload.url) return;
  try {
    mainWindow.webContents.downloadURL(String(payload.url));
  } catch (e) { }
});

ipcMain.on('set-badge-count', (_event, count) => {
  applyDesktopBadge(count);
});

ipcMain.on('show-notification', (_event, payload) => {
  if (!payload || !Notification.isSupported()) return;
  const isMeeting = Boolean(
    payload.type === 'meeting'
    || payload.roomName
    || (typeof payload.messageId === 'string' && payload.messageId.startsWith('meeting:'))
  );
  const n = new Notification({
    title: String(payload.title || 'DigiCom'),
    body: String(payload.body || ''),
    icon: path.join(__dirname, 'assets', 'icon.png'),
    silent: payload.silent !== undefined ? Boolean(payload.silent) : true,
    urgency: isMeeting ? 'critical' : 'normal'
  });
  n.on('click', () => {
    if (mainWindow) {
      if (!mainWindow.isVisible()) mainWindow.show();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      try {
        mainWindow.webContents.send('notification-clicked', {
          type: payload.type || (isMeeting ? 'meeting' : null),
          channel: payload.channel || null,
          contactId: payload.contactId || null,
          salonId: payload.salonId || null,
          salonName: payload.salonName || null,
          roomName: payload.roomName || null,
          messageId: payload.messageId || null
        });
      } catch (e) { }
    }
  });
  n.show();

  // Gently flash taskbar button on Windows/Linux when window is unfocused
  if (mainWindow && !mainWindow.isFocused()) {
    try {
      mainWindow.flashFrame(true);
    } catch (e) { }
  }
});

app.whenReady().then(() => {
  createWindow();
  createTray();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else if (mainWindow) {
      mainWindow.show();
    }
  });
});

app.on('before-quit', () => {
  app.isQuitting = true;
});
