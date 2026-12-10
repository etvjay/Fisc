/* Deployment facts for the console.
 *
 * Every value here is an address or an identifier, never a balance, a count or a status: those are
 * read from the chain at load time. The candidate attempt hashes are pointers only — the console
 * reads each one back from the chain and shows what it finds, including "not found".
 *
 * Three deployments are listed because three exist or are being deployed: v1 is the recorded exhibit
 * (a real settlement, a real refusal), v2 is the governed deployment, v3 closes the SPEC's domain model
 * and is `null` until its addresses are recorded. `?deployment=v2` and `?deployment=v3` select; the
 * default is v1. A deployment with no addresses reads nothing and says so rather than guessing.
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
      // Filled in from deployments/aevum-testnet-v3.json the moment it exists. Until then the console
      // has no address to read and refuses to invent one: the screens show why they are empty.
      deployBlock: null,
      defaultCompany: 1,
      exhibitCompany: 1,
      contracts: null,
      candidateAttempts: []
    }
  };

  var params = new URLSearchParams(location.search);
  var requested = params.get('deployment');
  var key = deployments[requested] ? requested : 'v1';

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
