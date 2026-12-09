import { isTauriRuntime } from './externalLink';

export type LocalKeepScope = 'files' | 'prefs' | 'keys';

/**
 * 用户可见「本地保存」文案：桌面端说电脑，网页版说浏览器；不出现 IndexedDB。
 */
export function localKeepWhere(): string {
  return isTauriRuntime() ? '这台电脑上' : '这个浏览器里';
}

export function localKeepCopy(scope: LocalKeepScope): string {
  const where = localKeepWhere();
  switch (scope) {
    case 'files':
      return `支持 .pdf · .docx · .md · .epub，文件只保存在${where}`;
    case 'prefs':
      return `偏好与密钥只保存在${where}`;
    case 'keys':
      return `密钥只保存在${where}`;
  }
}
