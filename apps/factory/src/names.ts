import { PROTECTED_DIRS } from '@ai-factory/shared';
import { z } from 'zod';

const PROTECTED_TOP_DIRS = PROTECTED_DIRS.map((d) => d.split('/')[0] ?? d);

/** Stricter than PROTECTED_DIRS: all of .github/ is reserved, not only .github/workflows/. */
export const isReservedTopDir = (path: string) => PROTECTED_TOP_DIRS.includes(path.split('/')[0] ?? '');

export const SecretName = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits, and dashes');
