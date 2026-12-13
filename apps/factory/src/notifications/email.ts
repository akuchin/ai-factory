import { ATTENTION_TITLES, type AttentionDto } from '@ai-factory/shared';
import type { Task } from '../domain/task';

const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ').trim();

export function attentionEmail(
  task: Pick<Task, 'id' | 'repo' | 'tracker' | 'issueKey' | 'issueNumber' | 'title'>,
  attention: AttentionDto,
  publicUrl: string,
): { subject: string; text: string } {
  const issue = task.tracker === 'jira' || task.issueNumber === null ? task.issueKey : String(task.issueNumber);
  const heading = ATTENTION_TITLES[attention.reason];
  const subject = oneLine(`[ai-factory] [${task.repo}] #${issue} ${heading}`);
  const lines = [oneLine(task.title), heading, ...attention.details.map(oneLine)];
  const link = `${publicUrl.replace(/\/+$/, '')}/tasks/${task.id}`;
  return { subject, text: `${lines.join('\n')}\n\n${link}\n` };
}
