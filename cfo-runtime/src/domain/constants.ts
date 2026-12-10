import type { Hex } from './types.ts';

/**
 * The zero category: what an obligation means when nothing more specific was
 * recorded. A category cap of zero means "no cap", so this never silently
 * charges a limit — it is the honest "uncategorised" value, and it is the same
 * bytes32 a v2 `ObligationManager` stores when `propose` is called with none.
 */
export const ZERO_CATEGORY = `0x${'00'.repeat(32)}` as Hex;
