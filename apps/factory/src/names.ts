import { PROTECTED_DIRS } from '@ai-factory/shared';
import { z } from 'zod';

export const PROTECTED_TOP_DIRS = PROTECTED_DIRS.map((d) => d.split('/')[0] ?? d);

export const SecretName = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits, and dashes');
