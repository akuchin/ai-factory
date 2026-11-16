import { describe, expectTypeOf, it } from 'vitest';
import type { RunDto } from '@ai-factory/shared';
import type { Store, Task as StoreTask } from '../src/db/store';
import type { Task } from '../src/temporal/deps';

describe('types', () => {
  it('T1: the workflow code uses the store Task with Date values', () => {
    expectTypeOf<Task['createdAt']>().toEqualTypeOf<Date>();
    expectTypeOf<Awaited<ReturnType<Store['getTask']>>>().toEqualTypeOf<StoreTask | null>();
  });

  it('T9: the run role is a StepRole', () => {
    // @ts-expect-error 'other' is not a StepRole
    const role: RunDto['role'] = 'other';
    expectTypeOf(role).not.toBeNever();
  });
});
