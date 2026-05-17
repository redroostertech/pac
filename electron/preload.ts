import { contextBridge } from 'electron';
import { authBridge } from './bridges/auth-bridge';
import { captureBridge } from './bridges/capture-bridge';

const api = {
  platform: process.platform,
  versions: process.versions,
  auth: authBridge,
  capture: captureBridge,
};

contextBridge.exposeInMainWorld('lana', api);

export type LanaBridge = typeof api;
