const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('matt', {
  acceptTicket: input => ipcRenderer.invoke('matt:accept-ticket', input),
  setHumanAcceptance: input => ipcRenderer.invoke('matt:set-human-acceptance', input),
  onProjectsChanged: listener => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = () => listener();
    ipcRenderer.on('matt:projects-changed', wrapped);
    return () => ipcRenderer.removeListener('matt:projects-changed', wrapped);
  },
  pickFolder: () => ipcRenderer.invoke('matt:pick-folder'),
  pickSkillFolder: () => ipcRenderer.invoke('matt:pick-skill-folder'),
  pickMarkdownFile: () => ipcRenderer.invoke('matt:pick-markdown'),
  openFolder: targetPath => ipcRenderer.invoke('matt:open-folder', targetPath),
  revealFile: targetPath => ipcRenderer.invoke('matt:reveal-file', targetPath),
  openFile: targetPath => ipcRenderer.invoke('matt:open-file', targetPath),
  openTerminal: targetPath => ipcRenderer.invoke('matt:open-terminal', targetPath),
  getSkillsCliStatus: () => ipcRenderer.invoke('matt:skills-cli-status'),
  runSkillsCli: input => ipcRenderer.invoke('matt:skills-cli-run', input),
  cancelSkillsCli: jobId => ipcRenderer.invoke('matt:skills-cli-cancel', jobId),
  onSkillsCliEvent: listener => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on('matt:skills-cli-event', wrapped);
    return () => ipcRenderer.removeListener('matt:skills-cli-event', wrapped);
  },
  buildInfo: () => ipcRenderer.invoke('matt:build-info'),
  getLocale: () => ipcRenderer.invoke('matt:get-locale'),
  setLocale: locale => ipcRenderer.invoke('matt:set-locale', locale),
});
