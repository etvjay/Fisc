export const source = 'https://github.com/etvjay/Fisc/blob/0c53f93820ba8eadea7a18f9bf33851954341d98/deployments/aevum-testnet-spec-44005.json';
export const explorer = 'https://explorer-test.qday.info/tx/';
export const company = 'Northstar Spec 100';
export const asset = 'tFISC';
export const balances = { funded: 100, treasury: 85, payee: 15, block: 5374490 };
export const mandate = { perTransaction: 20, daily: 50, monthly: 100, id: 5 };
export const transactions = {
  create: { title: 'Company created', block: 5374402, status: 1, hash: '0x2346843556d286d3471c5a6e97fc36338ee9dc0d96ff300c0ec28742fd25c6ca', from: 'creation' },
  fund: { title: 'Treasury funded', block: 5374414, status: 1, hash: '0x8c087360fbb96e62981056fe75bdcf1c382c7f2a75190d7ee18e1e4cb242046a', from: 'creation' },
  appoint: { title: 'CFO appointed', block: 5374428, status: 1, hash: '0x13ae77ca19a58b074b42af0e0a6b6e563aabd694454416406b218497a58aac3a', from: 'authority' },
  mandate: { title: 'Mandate issued', block: 5374432, status: 1, hash: '0xe75d9c87698022010f48bc61d087ac8b5af61ecd3f070b3d48e8d5e0b30910fc', from: 'authority' },
  paid: { title: 'Payment settled', block: 5374452, status: 1, hash: '0xb8dabdf350c4bbec2d33bf85fc90e9fc5eeb504bf4d7e185ed85094d6f7abe58', from: 'pay' },
  cap: { title: 'Over-cap payment refused', block: 5374469, status: 0, hash: '0x6763d9a12e0bf2a0766a879986b0ae4a4ceafa44e07be9f0de58c2f5e12491ef', from: 'refusal', selector: '0xc154b3a8', gate: 'PerTxCapExceeded(uint256,uint256)' },
  revoke: { title: 'Mandate revoked', block: 5374476, status: 1, hash: '0x7039da5881a4457b6acd28bdcf4e30ed0d0958b2111f155c1d15e095d0736c1f', from: 'revoke' },
  halted: { title: 'Post-revocation payment refused', block: 5374490, status: 0, hash: '0x2f531b4237d3a42c566bb594766ca51a352076a43f8f0de9bcfd817711b1ee5e', from: 'revoke', selector: '0x24d3298a', gate: 'MandateRevoked(uint256)' }
};
