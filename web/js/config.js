/* Deployment facts for the console.
 *
 * Every value here is an address or an identifier, never a balance, a count or a status: those are
 * read from the chain at load time. The two transactions in `candidateAttempts` are pointers only —
 * the console reads each one back from the chain and shows what it finds, including "not found".
 */
(function () {
  'use strict';

  window.FISC = {
    chainId: 44005,
    chainName: 'QDay Aevum testnet',
    rpc: 'https://rpc-test.qday.info',
    explorer: 'https://explorer-test.qday.info',

    // The live company the console opens on, and the revoked exhibit behind ?company=1.
    defaultCompany: 2,
    exhibitCompany: 1,

    asset: '0x456569838f1d43009A91ebA4263147Afd7233483',
    contracts: {
      CompanyFactory: '0x92AdB0a7a3914b9e659d32b476025d98057Ef758',
      CompanyNFT: '0x913b7530Cd1aC27E2A3046572762476CeE4347A5',
      CompanyRegistry: '0xd16813c2E6fdd4b8d068123ad580C2125171dDE7',
      AgentIdentity: '0xB1729B2d4e1feCDfde616ffD0a02F83932B86744',
      AppointmentRegistry: '0x665AA37f188674bF8238b3a9399c9702a1174C2C',
      MandateRegistry: '0x4ea8f85094764a5a0460aC08BB7d1EA5ce05754a',
      ObligationManager: '0xd6e1d62389d7599f3B54fE6A2B0EC9F694e6ce3e'
    },

    // Per-company modules are resolved from the registry at load and must match these when listed;
    // they are here only so the console can say which module it expects to find.
    deployBlock: 5354230,

    /* Approval attempts to re-read from chain. These are hashes recorded in
     * deployments/aevum-testnet.json — the console treats them as candidates and displays only what
     * eth_getTransactionReceipt and a replay say about them. A candidate that does not verify is
     * shown as unverified rather than dropped. */
    candidateAttempts: [
      '0xabdb48d28dfc81e0e112778157f6de5a2ac7aecb736c31902f871c5c8bfb3eda',
      '0x6299348e5dc86079a76b31bfcb8a029c2a7682103712623746d510ed8b4b78e3',
      '0x9da172d63128b3f3f8587b09b3f57e5b927c3ed93a1dbe87175a228d61f9d1d1'
    ],

    logChunk: 900,

    /* The Company API from services/, when it is running. Left null the console reads the chain
     * directly and says so; set it with `?api=http://localhost:8787` to read through the API instead.
     * A response that does not carry the fields a screen needs is discarded rather than rendered
     * optimistically — the fallback is the chain, never a guess. */
    apiBase: null
  };
})();
