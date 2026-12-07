const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hexigridDesktop', Object.freeze({
  chooseVmImage: () => ipcRenderer.invoke('hexigrid:choose-vm-image'),
  chooseProjectDirectory: () => ipcRenderer.invoke('hexigrid:choose-project-directory'),
  games: (action, input) => ipcRenderer.invoke('hexigrid:games', action, input),
  chooseBackupDirectory: () => ipcRenderer.invoke('hexigrid:choose-backup-directory'),
  openGuestWorkspace: () => ipcRenderer.invoke('hexigrid:open-guest-workspace'),
  browserBounds: bounds => ipcRenderer.invoke('hexigrid:browser-bounds', bounds),
  browserAction: (tool, input) => ipcRenderer.invoke('hexigrid:browser-action', tool, input)
}));
