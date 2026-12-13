import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const text = readFileSync(join(import.meta.dirname, '..', 'src', 'views', 'TaskView.vue'), 'utf8');
const start = text.indexOf('<div class="flex flex-wrap items-center gap-1.5 font-mono text-xs');
const row = text.slice(start, text.indexOf('</div>', start));
const title = text.slice(text.indexOf('<h1'), text.indexOf('<p v-if="task.story"'));

describe('task page bell', () => {
  it('is in the breadcrumb row after the issue link and before the badges', () => {
    expect(start).toBeGreaterThan(-1);
    expect(row).toContain('clickBell');
    expect(row).toContain('i-lucide-bell-ring');
    expect(row.indexOf('task.issueUrl')).toBeLessThan(row.indexOf('clickBell'));
    expect(row.indexOf('clickBell')).toBeLessThan(row.indexOf("task.kind === 'epic'"));
  });

  it('is not in the title row', () => {
    expect(title).not.toContain('clickBell');
  });

  it('is an extra small button that keeps its attributes', () => {
    expect(row).toContain('size="xs"');
    expect(row).toContain(':disabled="bell.disabled"');
    expect(row).toContain(':aria-label="bell.tooltip"');
  });
});
