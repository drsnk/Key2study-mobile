import { ThemeMode } from '../types';

export interface KeyToStudyAndroidInterface {
  isNativeAndroid?: () => boolean;
  saveTextFile: (fileName: string, mimeType: string, content: string) => void;
  syncSystemBars: (theme: string, statusHex: string, navHex: string) => void;
  notifyAppReady: () => void;
  readIncomingPdfChunk?: (token: string, offset: number, length: number) => string;
  releaseIncomingPdf?: (token: string) => void;
}

export interface IncomingPdfMeta {
  token: string;
  fileName: string;
  size: number;
}

declare global {
  interface Window {
    KeyToStudyAndroid?: KeyToStudyAndroidInterface;
    __onKeyToStudyBackPress?: () => boolean;
    __onKeyToStudyIncomingPdf?: (meta: IncomingPdfMeta) => void;
    __onKeyToStudyBackupResult?: (ok: boolean, message: string) => void;
  }
}

export function isAndroidApk(): boolean {
  return Boolean(window.KeyToStudyAndroid);
}

export function syncAndroidSystemBars(theme: ThemeMode, statusHex: string, navHex: string): void {
  try {
    window.KeyToStudyAndroid?.syncSystemBars(theme, statusHex, navHex);
  } catch {
    // Ignore when running outside the Android APK wrapper
  }
}

export function saveBackupFileNative(fileName: string, content: string): Promise<{ ok: boolean; message: string } | null> {
  const bridge = window.KeyToStudyAndroid;
  if (!bridge) return Promise.resolve(null);

  return new Promise((resolve) => {
    const previous = window.__onKeyToStudyBackupResult;
    window.__onKeyToStudyBackupResult = (ok: boolean, message: string) => {
      window.__onKeyToStudyBackupResult = previous;
      resolve({ ok, message });
    };
    try {
      bridge.saveTextFile(fileName, 'application/json', content);
    } catch (err) {
      window.__onKeyToStudyBackupResult = previous;
      resolve({
        ok: false,
        message: err instanceof Error ? err.message : 'Unable to save backup file.',
      });
    }
  });
}

/**
 * Stream an incoming PDF from the native Android cache into an ArrayBuffer
 * in 1 MiB base64 chunks so large question bank PDFs never exceed WebView JS limits.
 */
export function readIncomingPdfBuffer(meta: IncomingPdfMeta): ArrayBuffer {
  const bridge = window.KeyToStudyAndroid;
  if (!bridge?.readIncomingPdfChunk) {
    throw new Error('Android PDF bridge is unavailable.');
  }

  const CHUNK_SIZE = 1024 * 1024;
  const output = new Uint8Array(meta.size);
  let offset = 0;

  try {
    while (offset < meta.size) {
      const length = Math.min(CHUNK_SIZE, meta.size - offset);
      const b64 = bridge.readIncomingPdfChunk(meta.token, offset, length);
      if (!b64) break;
      const binary = atob(b64);
      for (let i = 0; i < binary.length; i++) {
        output[offset + i] = binary.charCodeAt(i);
      }
      offset += binary.length;
    }
  } finally {
    try {
      bridge.releaseIncomingPdf?.(meta.token);
    } catch {
      // Best-effort cleanup
    }
  }

  return offset === meta.size ? output.buffer : output.buffer.slice(0, offset);
}
