import { describe, expect, it } from 'vitest';
import { ClaudeStreamParser } from '../src/agent/claude-stream';
import { CopilotStreamParser } from '../src/agent/copilot-stream';
import { OpenCodeStreamParser } from '../src/agent/opencode-stream';

const DATA = 'iVBORw0KGgoSECRETDATA';

describe('an image in a tool result', () => {
  it.each([
    [
      'Claude Code',
      new ClaudeStreamParser(),
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't1',
              content: [
                { type: 'text', text: 'read it' },
                { type: 'image', source: { type: 'base64', data: DATA } },
              ],
            },
          ],
        },
      },
    ],
    [
      'Copilot CLI',
      new CopilotStreamParser(),
      {
        type: 'tool.execution_complete',
        data: {
          toolCallId: 't1',
          success: true,
          result: { content: 'read it', contents: [{ type: 'image', data: DATA }] },
        },
      },
    ],
    [
      'Copilot CLI with blocks as content',
      new CopilotStreamParser(),
      {
        type: 'tool.execution_complete',
        data: {
          toolCallId: 't1',
          success: true,
          result: {
            content: [
              { type: 'text', text: 'read it' },
              { type: 'image', data: DATA },
            ],
          },
        },
      },
    ],
    [
      'OpenCode',
      new OpenCodeStreamParser(),
      {
        type: 'tool_use',
        part: {
          callID: 't1',
          tool: 'read',
          state: {
            status: 'completed',
            output: 'read it',
            attachments: [{ type: 'file', mime: 'image/png', url: `data:image/png;base64,${DATA}` }],
          },
        },
      },
    ],
  ])('is [image] in the log of %s, with no data', (_name, parser, line) => {
    const events = parser.push(JSON.stringify(line));
    expect(events.find((e) => e.type === 'tool.result')).toMatchObject({ output: 'read it\n[image]' });
    expect(JSON.stringify(events)).not.toContain(DATA);
  });
});
