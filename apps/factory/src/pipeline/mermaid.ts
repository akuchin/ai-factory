import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { blockAtLine, type MermaidError, splitBlocks } from '@ai-factory/shared';

const require = createRequire(import.meta.url);

/**
 * Checks the Mermaid diagrams of a spec. It runs the command "mermaid-check" in a child process.
 * The agent image has the same command. Returns one error for each diagram that is not correct.
 * Throws if the check itself cannot run.
 */
export async function checkMermaid(markdown: string, timeoutMs = 30_000): Promise<MermaidError[]> {
  if (!/```\s*mermaid/.test(markdown)) return [];
  const script = require.resolve('@ai-factory/mermaid-check');
  const raw = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [script, '--json'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`mermaid-check took more than ${timeoutMs} ms.`));
    }, timeoutMs);
    child.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')));
    child.stderr.on('data', (c: Buffer) => (err += c.toString('utf8')));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`mermaid-check failed (exit code ${code}): ${err.trim().slice(0, 500)}`));
    });
    child.stdin.end(markdown);
  });
  const found = JSON.parse(raw) as { index: number; line: number; message: string }[];
  const blocks = splitBlocks(markdown);
  return found.map((e) => ({
    blockId: blockAtLine(blocks, e.line)?.id ?? '',
    index: e.index,
    message: e.message,
  }));
}
