/**
 * ABIs, generated from `contracts/out` by `scripts/sync-abi.mjs`.
 *
 * Do not edit the JSON by hand. `pnpm abi:sync` regenerates it after a contract change, and
 * `test/abi-drift.test.ts` fails when these files no longer agree with `src/surface.ts`.
 */
import type { Abi } from 'viem';

import AcquisitionManagerJson from './AcquisitionManager.json' with { type: 'json' };
import AgentIdentityJson from './AgentIdentity.json' with { type: 'json' };
import AppointmentRegistryJson from './AppointmentRegistry.json' with { type: 'json' };
import CompanyFactoryJson from './CompanyFactory.json' with { type: 'json' };
import CompanyNFTJson from './CompanyNFT.json' with { type: 'json' };
import CompanyRegistryJson from './CompanyRegistry.json' with { type: 'json' };
import CompanyTreasuryJson from './CompanyTreasury.json' with { type: 'json' };
import EvidenceRegistryJson from './EvidenceRegistry.json' with { type: 'json' };
import ExecutionModuleJson from './ExecutionModule.json' with { type: 'json' };
import FounderGovernanceJson from './FounderGovernance.json' with { type: 'json' };
import MandateRegistryJson from './MandateRegistry.json' with { type: 'json' };
import ObligationManagerJson from './ObligationManager.json' with { type: 'json' };
import ParticipantRegistryJson from './ParticipantRegistry.json' with { type: 'json' };
import ParticipationRegistryJson from './ParticipationRegistry.json' with { type: 'json' };

export const CompanyFactoryAbi = CompanyFactoryJson as unknown as Abi;
export const CompanyRegistryAbi = CompanyRegistryJson as unknown as Abi;
export const CompanyNFTAbi = CompanyNFTJson as unknown as Abi;
export const FounderGovernanceAbi = FounderGovernanceJson as unknown as Abi;
export const AgentIdentityAbi = AgentIdentityJson as unknown as Abi;
export const AppointmentRegistryAbi = AppointmentRegistryJson as unknown as Abi;
export const MandateRegistryAbi = MandateRegistryJson as unknown as Abi;
export const ObligationManagerAbi = ObligationManagerJson as unknown as Abi;
export const ParticipantRegistryAbi = ParticipantRegistryJson as unknown as Abi;
export const ParticipationRegistryAbi = ParticipationRegistryJson as unknown as Abi;
export const EvidenceRegistryAbi = EvidenceRegistryJson as unknown as Abi;
export const ExecutionModuleAbi = ExecutionModuleJson as unknown as Abi;
export const CompanyTreasuryAbi = CompanyTreasuryJson as unknown as Abi;
export const AcquisitionManagerAbi = AcquisitionManagerJson as unknown as Abi;

export const ABIS = {
  CompanyFactory: CompanyFactoryAbi,
  CompanyRegistry: CompanyRegistryAbi,
  CompanyNFT: CompanyNFTAbi,
  FounderGovernance: FounderGovernanceAbi,
  AgentIdentity: AgentIdentityAbi,
  AppointmentRegistry: AppointmentRegistryAbi,
  MandateRegistry: MandateRegistryAbi,
  ObligationManager: ObligationManagerAbi,
  ParticipantRegistry: ParticipantRegistryAbi,
  ParticipationRegistry: ParticipationRegistryAbi,
  EvidenceRegistry: EvidenceRegistryAbi,
  ExecutionModule: ExecutionModuleAbi,
  CompanyTreasury: CompanyTreasuryAbi,
  AcquisitionManager: AcquisitionManagerAbi,
} as const;
