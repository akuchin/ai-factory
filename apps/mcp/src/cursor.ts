export interface Cursor {
  part: 'live' | 'finished';
  offset: number;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

export function decodeCursor(text: string): Cursor | null {
  try {
    const v = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Partial<Cursor>;
    if ((v.part !== 'live' && v.part !== 'finished') || !Number.isInteger(v.offset) || (v.offset as number) < 0) {
      return null;
    }
    return { part: v.part, offset: v.offset as number };
  } catch {
    return null;
  }
}
