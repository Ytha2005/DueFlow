import type { DueFlowStoreData, PlatformCaptureSessionState } from '@dueflow/core';
import { contextBridge, ipcRenderer } from 'electron';

const ALLOWED_CHANNELS = new Set([
  'store:get',
  'store:setDataMode',
  'store:setTheme',
  'store:setYuketangVariant',
  'store:setCampusSchool',
  'task:updateOverlay',
  'platform:login',
  'platform:check',
  'platform:sync',
  'platform:syncAll',
  'platform:logout',
  'app:openExternal',
  'app:openMainWindow',
  'feedback:submitPlatform',
  'capture:start',
  'capture:begin',
  'capture:finish',
  'capture:cancel',
  'capture:navigate',
  'capture:getState',
  'capture:submit',
  'capture:exportJson',
  'mobileSync:updateConfig',
  'mobileSync:resetKeys',
  'mobileSync:syncNow',
  'update:getInfo',
  'update:check',
  'update:install',
  'update:relaunch',
]);

contextBridge.exposeInMainWorld('dueflowDesktop', {
  invoke(channel: string, payload?: unknown) {
    if (!ALLOWED_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`Blocked IPC channel: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload);
  },
  onStoreUpdated(callback: (store: DueFlowStoreData) => void) {
    const listener = (_event: Electron.IpcRendererEvent, data: DueFlowStoreData) => {
      callback(data);
    };
    ipcRenderer.on('store:updated', listener);
    return () => ipcRenderer.removeListener('store:updated', listener);
  },
  onCaptureStateUpdated(callback: (state: PlatformCaptureSessionState) => void) {
    const listener = (_event: Electron.IpcRendererEvent, data: PlatformCaptureSessionState) => {
      callback(data);
    };
    ipcRenderer.on('capture:stateUpdated', listener);
    return () => ipcRenderer.removeListener('capture:stateUpdated', listener);
  },
});
