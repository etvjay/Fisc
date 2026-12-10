import type { Address } from '../src/domain/types.ts';

export function deployAddressList(contracts: Record<string, string>): Address[] {
  return Object.values(contracts).filter((value) => value.startsWith('0x')) as Address[];
}
