export function bundlePrerequisites(bundle: Uint8Array): string[] {
  const bytes = Buffer.from(bundle.buffer, bundle.byteOffset, bundle.byteLength);
  const end = bytes.indexOf('\n\n');
  return bytes
    .subarray(0, Math.max(end, 0))
    .toString('utf8')
    .split('\n')
    .flatMap((line) => /^-([0-9a-f]{40,64})/.exec(line)?.[1] ?? []);
}
