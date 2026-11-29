import { readFile } from 'node:fs/promises';

export const BOOTSTRAP_TEMPLATES_DIR = new URL('../../templates/ai-factory/', import.meta.url);

export interface BootstrapFile {
  path: string;
  content: string;
  executable: boolean;
}

const TEMPLATE_FILES = [
  { name: 'pipeline.yaml', executable: false },
  { name: 'check.sh', executable: true },
];

export async function readBootstrapFiles(): Promise<BootstrapFile[]> {
  return Promise.all(
    TEMPLATE_FILES.map(async ({ name, executable }) => ({
      path: `.ai-factory/${name}`,
      content: await readFile(new URL(name, BOOTSTRAP_TEMPLATES_DIR), 'utf8'),
      executable,
    })),
  );
}
