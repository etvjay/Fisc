/* Deployment facts for the console.
 *
 * Every value here is an address or an identifier, never a balance, a count or a status: those are
 * read from the chain at load time. The candidate attempt hashes are pointers only — the console
 * reads each one back from the chain and shows what it finds, including "not found".
 *
 * Four deployments are listed because four are live on chain: v1 is the first recorded exhibit,
 * v2 the governed deployment, v3 the set that closed the SPEC's domain model, and v4 the live
 * twelve-contract set (the v3 modules plus AcquisitionManager). `?deployment=v1|v2|v3` selects the
 * recorded exhibits; the default is v4, whose company 1 is live and whose company 2 is the second
 * company. A deployment with no addresses reads nothing and says so rather than guessing.
 */
(function () {
  'use strict';

  var shared = {
    chainId: 44005,
    chainName: 'QDay Aevum testnet',
    rpc: 'https://rpc-test.qday.info',
    explorer: 'https://explorer-test.qday.info',
    asset: '0x456569838f1d43009A91ebA4263147Afd7233483',
    logChunk: 900
  };

  var deployments = {
    v1: {
      label: 'v1 · the recorded exhibit',
      deployBlock: 5354230,
      // The live company the console opens on, and the revoked exhibit behind ?company=1.
      defaultCompany: 2,
      exhibitCompany: 1,
      contracts: {
        CompanyFactory: '0x92AdB0a7a3914b9e659d32b476025d98057Ef758',
        CompanyNFT: '0x913b7530Cd1aC27E2A3046572762476CeE4347A5',
        CompanyRegistry: '0xd16813c2E6fdd4b8d068123ad580C2125171dDE7',
        AgentIdentity: '0xB1729B2d4e1feCDfde616ffD0a02F83932B86744',
        AppointmentRegistry: '0x665AA37f188674bF8238b3a9399c9702a1174C2C',
        MandateRegistry: '0x4ea8f85094764a5a0460aC08BB7d1EA5ce05754a',
        ObligationManager: '0xd6e1d62389d7599f3B54fE6A2B0EC9F694e6ce3e'
      },
      candidateAttempts: [
        '0xabdb48d28dfc81e0e112778157f6de5a2ac7aecb736c31902f871c5c8bfb3eda',
        '0x6299348e5dc86079a76b31bfcb8a029c2a7682103712623746d510ed8b4b78e3',
        '0x9da172d63128b3f3f8587b09b3f57e5b927c3ed93a1dbe87175a228d61f9d1d1'
      ]
    },
    v2: {
      label: 'v2 · governance and authority classes',
      deployBlock: 5356036,
      defaultCompany: 2,
      exhibitCompany: 1,
      contracts: {
        CompanyFactory: '0x9cf2bAEd45Cdee26859C7Cd6E74A36bB99EAF56d',
        CompanyNFT: '0x369c62AeC29a011D33A71Da44bA9eF8412dC50D8',
        CompanyRegistry: '0xF5d15Ae67Ed56cfB2A5f0b0F82500DCB894810E8',
        AgentIdentity: '0xdD6A15f84d20B131b42fC561789b450C40218026',
        AppointmentRegistry: '0x35B836279D807Ec864290e393Cc76aE0f8D9E844',
        MandateRegistry: '0x19a8397581b06D26465e8CeFDb1736Ec79FFEbE8',
        ObligationManager: '0x83D55021EA8d56Ee513bfc19dC3A38Ca5DAB3b02',
        FounderGovernance: '0x0D2D6da974fEd5664bC2bfBe2D728C043e6D1F92',
        ParticipationRegistry: '0x2E912444d719a37a870418d3746493D938787C76',
        EvidenceRegistry: '0x119D0EB32281f18ba6721858e003bfEBC9E24D8A'
      },
      // No approval has been submitted on v2 yet; the list stays empty rather than pointing at v1's.
      candidateAttempts: []
    },
    v3: {
      label: 'v3 · participants, obligations with due dates, recipient allowlists',
      // Read from deployments/aevum-testnet-v3.json. The deploy block is the block that carries the
      // whole set: all 18 deployer nonces 56..73 mined there, and every module plus both companies'
      // treasuries and execution modules first have code at that height.
      deployBlock: 5361888,
      // Company 1's mandate is revoked and the company is halted: that is the revocation exhibit.
      // Company 2's mandate is active with 0.25 tUSD8, so it is the live company the console opens on.
      defaultCompany: 2,
      exhibitCompany: 1,
      contracts: {
        CompanyFactory: '0x483Cc84E16c6F242eA248eABe367AEA249E80f7B',
        CompanyRegistry: '0xdfBcC5d088f7345A3903744943D2221071Db763E',
        CompanyNFT: '0x1165EB2bEbDCD072a52d54d375bF31338123Aa2f',
        FounderGovernance: '0x967ed2b29bD874ca790Ca3d17bA5721DE68B726b',
        AgentIdentity: '0x54FBe2Dc52e49BF946F0b57ca921130a144687ef',
        AppointmentRegistry: '0xC3690A1c1Cc00b657015aAEa7fDDFE9Fd84ad57b',
        MandateRegistry: '0x6e54eE3c0C9Cb080c0A3b338bE0055Fa7368a95a',
        ObligationManager: '0x9f5f6e3cc4367003cD3ac73BcF80aEf3726E3A60',
        ParticipantRegistry: '0x68F30e9cF41002fFbCb8a59B52e03521A7A349DC',
        ParticipationRegistry: '0x75FB8ce5D7Aec4e38C01a638952a757b86498330',
        EvidenceRegistry: '0xAc893d3E3bCa9469821fCA56F2d9FC69dE2302B8'
      },
      // A refusal emits no event, so its transaction can only be found by hash. These are the three
      // the v3 scenario produced; each is re-read from the chain before the console says anything.
      candidateAttempts: [
        // company 1, 0.3 tUSD8 over the per-transaction cap, agent-signed (WrongSigner at the gate)
        '0x1651f489de991f5162ceb62fdffa42c5b97c12f5015c83e126b43d8ced3aafbf',
        // company 1, 0.05 tUSD8 after the mandate was revoked
        '0x837d8e321f1177c40a0985ce9c3d1f118932b417d5a014e47cedd811047831ac',
        // company 2, 0.3 tUSD8 over the per-transaction cap
        '0x46f50a2ab589f142340b43352b0f65174a94becb8f30a973e72345f0045db0c5'
      ]
    },
    v4: {
      label: 'v4 · the live set: acquisition, EIP-1271 controllers, timelocked rotation',
      // Read from deployments/aevum-testnet-v4.json. The 20 deployer nonces 94..113 span
      // blocks 5365480 and 5365481, so the start is the record's deployBlock, not one receipt's.
      deployBlock: 5365480,
      // Company 1 "Northstar Labs" is the live default; company 2 "Orbit Metals" is the second
      // company. There is no revocation exhibit on v4: the exhibit stays on the v1–v3 records.
      defaultCompany: 1,
      contracts: {
        CompanyFactory: '0x7C625782C3e722594CFE22Aade17DEbD94273Da8',
        CompanyRegistry: '0x00f84DBC83D072f1E2B9BBe5d46A0Cadb2bbB177',
        CompanyNFT: '0xB08E88BebE19486705CBA5e6C90F4a090aB41759',
        FounderGovernance: '0x2AeBf540dC88cb348840910fc3CEeE34CE08F3dD',
        AgentIdentity: '0xd9D96e569ddAe812ADCdbF3Ab6912A9258cB58d7',
        AppointmentRegistry: '0xe21A2616fed22183ab6b9224dBF06De39f9B9f68',
        MandateRegistry: '0xD0f2719f40cc516Da692606B2A3f46f4fC8E5963',
        ObligationManager: '0x9217a8d8bfeB9f9Cc6959BA9CDce28366B1e4f0f',
        ParticipantRegistry: '0x1607e1f625Bd75d2BF4b2a88156a972FC32b9C73',
        ParticipationRegistry: '0xc08e4E84a35f3BE87112DD25c706CB2cDe72A1F8',
        EvidenceRegistry: '0xfdC89d7ACA4dAc179520Af951016D6986CAe6CC9',
        AcquisitionManager: '0x736314CbbfDfaE89869Fdf8837992835fb4b7B75'
      },
      // The v4 scenario has not landed yet, so there is no recorded refusal to point at.
      candidateAttempts: []
    }
  };

  var params = new URLSearchParams(location.search);
  var requested = params.get('deployment');
  var key = deployments[requested] ? requested : 'v4';

  // `?rpc=http://127.0.0.1:8545` points the same screens at a local chain — how the decoders are
  // rehearsed against a fresh deployment before it exists on the public one. It changes where the
  // reads go, never what they are.
  var rpcOverride = params.get('rpc');
  if (rpcOverride) shared.rpc = rpcOverride;

  window.FISC = Object.assign({}, shared, deployments[key], {
    deployment: key,
    deployments: deployments,
    // The Company API from services/, when it is running. Set with `?api=http://localhost:8788`.
    apiBase: null
  });
})();
