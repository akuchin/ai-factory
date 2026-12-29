import { join } from 'node:path';

export const SCREENSHOT_FILE = /^[0-9a-f]{64}\.(png|jpg|webp)$/;

const CONTENT_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

export const extensionOf = (file: string) => file.slice(file.lastIndexOf('.') + 1);

export const contentTypeOf = (file: string) => CONTENT_TYPES[extensionOf(file)] ?? 'application/octet-stream';

export const screenshotRoot = (dataDir: string) => join(dataDir, 'screenshots');
