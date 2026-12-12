export function docsLink(isPublic: boolean, docsUrl: string | null): string | null {
  return isPublic ? null : docsUrl;
}
