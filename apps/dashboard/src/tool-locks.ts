import type { ToolLockDto } from '@ai-factory/shared';

export const currentRows = (list: ToolLockDto[]): ToolLockDto[] => list.filter((l) => l.replacedAt === null);

export const historyOf = (list: ToolLockDto[], row: ToolLockDto): ToolLockDto[] =>
  list
    .filter((l) => l.replacedAt !== null && l.tool === row.tool && l.request === row.request)
    .sort((a, b) => b.id - a.id);

export const canRelock = (row: ToolLockDto, admin: boolean): boolean =>
  admin && row.replacedAt === null && row.floating;

export const hasFloating = (list: ToolLockDto[]): boolean => currentRows(list).some((l) => l.floating);

export function shortChecksum(text: string | null): string {
  if (!text) return '';
  const colon = text.indexOf(':');
  const algorithm = colon >= 0 ? text.slice(0, colon + 1) : '';
  return `${algorithm}${text.slice(colon + 1, colon + 13)}`;
}
