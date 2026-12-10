import { createHash } from 'node:crypto';
import type { Address } from '../src/domain/types.ts';
import { createKeyring, type Keyring } from '../src/evidence/crypto.ts';

export function deployAddressList(contracts: Record<string, string>): Address[] {
  return Object.values(contracts).filter((value) => value.startsWith('0x')) as Address[];
}

/**
 * A keyring for tests. Derived from a fixed placeholder string so it is obviously not a
 * secret and never a value anyone could mistake for one: no test ever needs a real key.
 */
export function testKeyring(): Keyring {
  return createKeyring(createHash('sha256').update('fisc test placeholder key').digest(), 'test');
}
