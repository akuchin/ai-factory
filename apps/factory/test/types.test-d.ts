import type { RunDto } from '@ai-factory/shared';
import { expectTypeOf } from 'vitest';
import type { Store } from '../src/db/store';
import type { Task } from '../src/domain/task';
import type { CodeStepInput, StepInput, StepResult } from '../src/temporal/step-types';

expectTypeOf<Task['createdAt']>().toEqualTypeOf<Date>();
expectTypeOf<Awaited<ReturnType<Store['tasks']['getTask']>>>().toEqualTypeOf<Task | null>();
expectTypeOf<'other'>().not.toExtend<RunDto['role']>();

expectTypeOf<StepResult>().not.toHaveProperty('specVersion');
expectTypeOf<StepInput>().not.toHaveProperty('check');
expectTypeOf<CodeStepInput>().toHaveProperty('check');
