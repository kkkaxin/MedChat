import { contextBridge, ipcRenderer } from 'electron';
import type { AppEvent, LoginParams, Message, ProfilePatch, RegisterParams } from '../shared/types';

const invoke = ipcRenderer.invoke.bind(ipcRenderer);

const api = {
  window: {
    minimize: (): Promise<void> => invoke('window:minimize'),
    toggleMaximize: (): Promise<void> => invoke('window:toggle-maximize'),
    close: (): Promise<void> => invoke('window:close'),
    isMaximized: (): Promise<boolean> => invoke('window:is-maximized'),
    setOverlay: (theme: 'light' | 'dark'): Promise<void> => invoke('window:set-overlay', theme),
  },
  auth: {
    login: (p: LoginParams) => invoke('auth:login', p),
    register: (p: RegisterParams) => invoke('auth:register', p),
    logout: (): Promise<void> => invoke('auth:logout'),
    getSecQuestion: (p: { host: string; port: number; username: string }) => invoke('auth:get-sec-question', p),
    resetPassword: (p: { username: string; answer: string; newPassword: string }) => invoke('auth:reset-password', p),
    changePassword: (p: { oldPassword: string; newPassword: string }) => invoke('auth:change-password', p),
  },
  app: {
    getBootstrap: () => invoke('app:get-bootstrap'),
    setActivePeer: (peer: string | null): Promise<void> => invoke('app:set-active-peer', peer),
    onEvent: (cb: (ev: AppEvent) => void): (() => void) => {
      const listener = (_e: unknown, ev: AppEvent): void => cb(ev);
      ipcRenderer.on('medchat:event', listener);
      return () => ipcRenderer.removeListener('medchat:event', listener);
    },
  },
  chat: {
    sendText: (to: string, text: string): Promise<Message | null> => invoke('chat:send-text', to, text),
    sendFile: (to: string, filePath: string): Promise<Message | null> => invoke('chat:send-file', to, filePath),
    recall: (to: string, ts: number, msgType: number): Promise<void> => invoke('chat:recall', to, ts, msgType),
    listSessions: () => invoke('chat:list-sessions'),
    listMessages: (peer: string) => invoke('chat:list-messages', peer),
    clearUnread: (peer: string): Promise<void> => invoke('chat:clear-unread', peer),
    deleteMessage: (peer: string, ts: number, direction: 'in' | 'out'): Promise<void> => invoke('chat:delete-message', peer, ts, direction),
    forward: (to: string, msg: Message): Promise<boolean> => invoke('chat:forward', to, msg),
  },
  friends: {
    request: (to: string, text: string) => invoke('friends:request', to, text),
    respond: (to: string, requestId: number, action: 'accept' | 'reject') => invoke('friends:respond', to, requestId, action),
  },
  profile: {
    update: (patch: ProfilePatch) => invoke('profile:update', patch),
    chooseAvatar: () => invoke('profile:choose-avatar'),
  },
  files: {
    accept: (fileId: string): Promise<boolean> => invoke('files:accept', fileId),
    reject: (fileId: string): Promise<boolean> => invoke('files:reject', fileId),
    open: (path: string): Promise<string> => invoke('files:open', path),
    showInFolder: (path: string): Promise<void> => invoke('files:show-in-folder', path),
    exists: (path: string): Promise<boolean> => invoke('files:exists', path),
    choose: (): Promise<string[]> => invoke('dialog:choose-files'),
  },
  image: {
    chooseImages: () => invoke('image:choose-images'),
    chooseFolder: () => invoke('image:choose-folder'),
    chooseDirectory: (): Promise<string | null> => invoke('dialog:choose-directory'),
    writeFile: (path: string, dataUrl: string) => invoke('image:write-file', path, dataUrl),
    saveAs: (defaultName: string, dataUrl: string) => invoke('image:save-as', defaultName, dataUrl),
    urlFor: (path: string): string => `medimg://local/?p=${encodeURIComponent(path)}`,
  },
  ocr: {
    run: (path: string) => invoke('ocr:run', path),
  },
};

contextBridge.exposeInMainWorld('medchat', api);

export type MedchatApi = typeof api;
