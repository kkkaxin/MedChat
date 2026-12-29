import type {
  ActionResult,
  AppEvent,
  BootstrapState,
  ImageFile,
  LoginParams,
  Message,
  OcrResult,
  ProfilePatch,
  RegisterParams,
  SessionSummary,
} from '../../shared/types';

export interface MedchatApi {
  window: {
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    close(): Promise<void>;
    isMaximized(): Promise<boolean>;
    setOverlay(theme: 'light' | 'dark'): Promise<void>;
  };
  auth: {
    login(p: LoginParams): Promise<ActionResult>;
    register(p: RegisterParams): Promise<ActionResult>;
    logout(): Promise<void>;
    getSecQuestion(p: { host: string; port: number; username: string }): Promise<{ ok: boolean; question?: string; error?: string }>;
    resetPassword(p: { username: string; answer: string; newPassword: string }): Promise<ActionResult>;
    changePassword(p: { oldPassword: string; newPassword: string }): Promise<ActionResult>;
  };
  app: {
    getBootstrap(): Promise<BootstrapState>;
    setActivePeer(peer: string | null): Promise<void>;
    onEvent(cb: (ev: AppEvent) => void): () => void;
  };
  chat: {
    sendText(to: string, text: string): Promise<Message | null>;
    sendFile(to: string, filePath: string): Promise<Message | null>;
    recall(to: string, ts: number, msgType: number): Promise<void>;
    listSessions(): Promise<SessionSummary[]>;
    listMessages(peer: string): Promise<Message[]>;
    clearUnread(peer: string): Promise<void>;
    deleteMessage(peer: string, ts: number, direction: 'in' | 'out'): Promise<void>;
    forward(to: string, msg: Message): Promise<boolean>;
  };
  friends: {
    request(to: string, text: string): Promise<{ ok: boolean; message: string }>;
    respond(to: string, requestId: number, action: 'accept' | 'reject'): Promise<{ ok: boolean; message: string }>;
  };
  profile: {
    update(patch: ProfilePatch): Promise<ActionResult>;
    chooseAvatar(): Promise<{ ok: boolean; dataUrl?: string; error?: string; path?: string }>;
  };
  files: {
    accept(fileId: string): Promise<boolean>;
    reject(fileId: string): Promise<boolean>;
    open(path: string): Promise<string>;
    showInFolder(path: string): Promise<void>;
    exists(path: string): Promise<boolean>;
    choose(): Promise<string[]>;
  };
  image: {
    chooseImages(): Promise<ImageFile[]>;
    chooseFolder(): Promise<ImageFile[]>;
    chooseDirectory(): Promise<string | null>;
    writeFile(path: string, dataUrl: string): Promise<{ ok: boolean; path?: string; error?: string }>;
    saveAs(defaultName: string, dataUrl: string): Promise<{ saved: boolean; path?: string; error?: string }>;
    urlFor(path: string): string;
  };
  ocr: {
    run(path: string): Promise<OcrResult>;
  };
}

declare global {
  interface Window {
    medchat: MedchatApi;
  }
}

export const api: MedchatApi = window.medchat;
