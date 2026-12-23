import type { RunDto } from '@ai-factory/shared';
import { expectTypeOf } from 'vitest';
import type { BaseAgentInput, CodeAgentInput, SpecAgentInput } from '../src/agent/types';
import type { Store } from '../src/db/store';
import type { Task } from '../src/domain/task';
import type { CodeStepInput, StepInput, StepResult } from '../src/temporal/deps';

expectTypeOf<Task['createdAt']>().toEqualTypeOf<Date>();
expectTypeOf<Awaited<ReturnType<Store['getTask']>>>().toEqualTypeOf<Task | null>();
expectTypeOf<'other'>().not.toExtend<RunDto['role']>();

expectTypeOf<StepResult>().not.toHaveProperty('specVersion');
expectTypeOf<StepInput>().not.toHaveProperty('check');
expectTypeOf<CodeStepInput>().toHaveProperty('check');

expectTypeOf<BaseAgentInput>().not.toHaveProperty('comments');
expectTypeOf<BaseAgentInput>().not.toHaveProperty('instruction');
expectTypeOf<SpecAgentInput>().toHaveProperty('comments');
expectTypeOf<CodeAgentInput>().toHaveProperty('instruction');
