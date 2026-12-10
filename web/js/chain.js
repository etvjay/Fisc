/* The read layer. Every number on every screen comes from a function in this file.
 *
 * Two sources, in order: the Company API from services/ when it answers, and direct JSON-RPC reads
 * when it does not. The console records which one answered and at which block, and every screen
 * prints that provenance, because a number without its provenance is a claim.
 */
(function () {
  'use strict';

  var C = window.FISC;
  var A = window.FiscAbi;

  var ASSET = C.asset;
  var ADDR = C.contracts;

  var S = {
    registry: {
      controllerOf: 'controllerOf(uint256)',
      treasuryOf: 'treasuryOf(uint256)',
      executionModuleOf: 'executionModuleOf(uint256)',
      controlVersion: 'controlVersion(uint256)',
      tokenIdOf: 'tokenIdOf(uint256)',
      manifestOf: 'manifestOf(uint256)'
    },
    nft: {
      companyName: 'companyName(uint256)',
      ownerOf: 'ownerOf(uint256)'
    },
    mandate: {
      currentMandateId: 'currentMandateId(uint256)',
      mandateOf: 'mandateOf(uint256)',
      isHalted: 'isHalted(uint256)',
      spendOf: 'spendOf(uint256,address)',
      headroom: 'headroom(uint256,uint256,uint256)'
    },
    obligation: {
      obligationCount: 'obligationCount()',
      obligationOf: 'obligationOf(uint256)'
    },
    agent: {
      agentCount: 'agentCount()',
      operatorOf: 'operatorOf(uint256)'
    },
    appointment: {
      appointmentOf: 'appointmentOf(uint256,uint256)',
      agentOfKey: 'agentOfKey(uint256,address)'
    },
    erc20: {
      symbol: 'symbol()',
      decimals: 'decimals()',
      balanceOf: 'balanceOf(address)'
    },
    module: {
      approvalDigest: 'approvalDigest((uint256,uint256,address,bytes32,uint256,address,address,uint256,uint256,uint256,uint256,uint256))',
      nonceUsed: 'nonceUsed(address,uint256)'
    }
  };

  var MANDATE_STATUS = ['None', 'Active', 'Suspended', 'Revoked', 'Superseded'];
  var OBLIGATION_STATUS = ['None', 'Proposed', 'Approved', 'Settled', 'Cancelled'];

  var EVENTS = [
    { name: 'CompanyRegistered', sig: 'CompanyRegistered(uint256,uint256,address,address,address)', address: ADDR.CompanyRegistry },
    { name: 'ControlVersionBumped', sig: 'ControlVersionBumped(uint256,uint256,address)', address: ADDR.CompanyRegistry },
    { name: 'ManifestAttached', sig: 'ManifestAttached(uint256,address,address)', address: ADDR.CompanyRegistry },
    { name: 'Transfer', sig: 'Transfer(address,address,uint256)', address: ADDR.CompanyNFT },
    { name: 'AgentRegistered', sig: 'AgentRegistered(uint256,address)', address: ADDR.AgentIdentity },
    { name: 'AgentAppointed', sig: 'AgentAppointed(uint256,uint256,address,uint256)', address: ADDR.AppointmentRegistry },
    { name: 'AppointmentRevoked', sig: 'AppointmentRevoked(uint256,uint256,uint256)', address: ADDR.AppointmentRegistry },
    { name: 'MandateIssued', sig: 'MandateIssued(uint256,uint256,uint256,address,uint256,uint256,uint256,uint64,uint64,uint256)', address: ADDR.MandateRegistry },
    { name: 'MandateRevised', sig: 'MandateRevised(uint256,uint256,uint256,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'MandatePaused', sig: 'MandatePaused(uint256,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'MandateResumed', sig: 'MandateResumedEvent(uint256,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'MandateRevoked', sig: 'MandateRevokedEvent(uint256,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'SpendConsumed', sig: 'SpendConsumed(uint256,address,uint256,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'ObligationProposed', sig: 'ObligationProposed(uint256,uint256,address,address,uint256,bytes32)', address: ADDR.ObligationManager },
    { name: 'ObligationApproved', sig: 'ObligationApproved(uint256,uint256)', address: ADDR.ObligationManager },
    { name: 'ObligationSettled', sig: 'ObligationSettled(uint256,uint256,bytes32,address,address,uint256)', address: ADDR.ObligationManager },
    { name: 'ObligationCancelled', sig: 'ObligationCancelled(uint256,uint256)', address: ADDR.ObligationManager },
    { name: 'PaymentSettled', sig: 'PaymentSettled(uint256,uint256,bytes32,uint256,uint256,uint256,address,address,uint256,uint256,uint256,bytes32)', address: null },
    { name: 'PaymentExecuted', sig: 'PaymentExecuted(address,address,uint256)', address: null }
  ];

  var EVENTS_BY_TOPIC = {};
  EVENTS.forEach(function (e) { EVENTS_BY_TOPIC[A.topic(e.sig)] = e; });

  /* Ethereum's per-event indexed-argument count, so decoding knows which words came from topics. */
  var INDEXED = {
    CompanyRegistered: [0, 1, 2],
    ControlVersionBumped: [0, 2],
    ManifestAttached: [],
    Transfer: [0, 1, 2],
    AgentRegistered: [0, 1],
    AgentAppointed: [0, 1, 2],
    AppointmentRevoked: [0, 1],
    MandateIssued: [0, 1, 2],
    MandateRevised: [0, 1, 2],
    MandatePaused: [0, 1],
    MandateResumed: [0, 1],
    MandateRevoked: [0, 1],
    SpendConsumed: [0, 1],
    ObligationProposed: [0, 1, 2],
    ObligationApproved: [0, 1],
    ObligationSettled: [0, 1, 2],
    ObligationCancelled: [0, 1],
    PaymentSettled: [0, 1, 2],
    PaymentExecuted: [0, 1]
  };

  // ------------------------------------------------------------------ rpc

  var requestId = 0;
  var lastBlock = null;

  function rpcCall(method, params) {
    return fetch(C.rpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++requestId, method: method, params: params })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (j.error) {
        var err = new Error(j.error.message || 'rpc error');
        err.data = j.error.data;
        err.code = j.error.code;
        throw err;
      }
      return j.result;
    });
  }

  function call(to, signature, args) {
    return rpcCall('eth_call', [{ to: to, data: A.encode(signature, args || []) }, 'latest']);
  }

  function head() {
    return rpcCall('eth_blockNumber', []).then(function (hex) { return Number(BigInt(hex)); });
  }

  // ------------------------------------------------------------------ reads

  function readCompany(companyId) {
    var cid = String(companyId);
    var out = { companyId: cid, contracts: {} };
    return call(ADDR.CompanyRegistry, 'companyCount()', []).then(function (h) {
      var n = A.uint(A.words(h), 0);
      if (BigInt(cid) < 1n || BigInt(cid) > n) {
        var err = new Error('no company ' + cid + ' exists on this chain: CompanyRegistry.companyCount() is ' + n);
        err.expected = true;
        throw err;
      }
      return null;
    }).then(function () {
      return Promise.all([
      call(ADDR.CompanyRegistry, S.registry.controllerOf, [cid]),
      call(ADDR.CompanyRegistry, S.registry.treasuryOf, [cid]),
      call(ADDR.CompanyRegistry, S.registry.executionModuleOf, [cid]),
      call(ADDR.CompanyRegistry, S.registry.controlVersion, [cid]),
      call(ADDR.CompanyRegistry, S.registry.tokenIdOf, [cid]),
      call(ADDR.MandateRegistry, S.mandate.isHalted, [cid])
    ]).then(function (r) {
      out.controller = A.address(A.words(r[0]), 0);
      out.treasury = A.address(A.words(r[1]), 0);
      out.executionModule = A.address(A.words(r[2]), 0);
      out.controlVersion = A.uint(A.words(r[3]), 0);
      out.tokenId = A.uint(A.words(r[4]), 0);
      out.halted = A.bool(A.words(r[5]), 0);
      return Promise.all([
        call(ADDR.CompanyNFT, S.nft.companyName, [out.tokenId]),
        call(ADDR.CompanyNFT, S.nft.ownerOf, [out.tokenId]),
        call(ADDR.CompanyRegistry, S.registry.manifestOf, [cid]),
        call(ASSET, S.erc20.symbol, []),
        call(ASSET, S.erc20.decimals, []),
        call(ASSET, S.erc20.balanceOf, [out.treasury])
      ]);
    }).then(function (r) {
      out.name = A.string(r[0]);
      out.nftOwner = A.address(A.words(r[1]), 0);
      var m = A.words(r[2]);
      out.manifest = {
        treasury: A.address(m, 0),
        executionModule: A.address(m, 1),
        obligationManager: A.address(m, 2),
        mandateRegistry: A.address(m, 3),
        appointmentRegistry: A.address(m, 4)
      };
      out.asset = { address: ASSET, symbol: A.string(r[3]), decimals: Number(A.uint(A.words(r[4]), 0)) };
      out.balance = A.uint(A.words(r[5]), 0);
      return out;
    });
    });
  }

  function readMandate(companyId, treasuryBalance) {
    var cid = String(companyId);
    return call(ADDR.MandateRegistry, S.mandate.currentMandateId, [cid]).then(function (h) {
      var mandateId = A.uint(A.words(h), 0);
      if (mandateId === 0n) return null;
      return Promise.all([
        call(ADDR.MandateRegistry, S.mandate.mandateOf, [mandateId]),
        call(ADDR.MandateRegistry, S.mandate.spendOf, [cid, ASSET])
      ]).then(function (r) {
        var w = A.words(r[0]);
        var sp = A.words(r[1]);
        return {
          mandateId: A.uint(w, 0),
          companyId: A.uint(w, 1),
          version: A.uint(w, 2),
          asset: A.address(w, 3),
          perTxCap: A.uint(w, 4),
          dailyCap: A.uint(w, 5),
          monthlyCap: A.uint(w, 6),
          validFrom: A.uint(w, 7),
          validUntil: A.uint(w, 8),
          status: MANDATE_STATUS[Number(A.uint(w, 9))] || 'None',
          issuedAtControlVersion: A.uint(w, 10),
          createdAt: A.uint(w, 11),
          spend: {
            dayIndex: A.uint(sp, 0),
            daySpent: A.uint(sp, 1),
            monthIndex: A.uint(sp, 2),
            monthSpent: A.uint(sp, 3)
          },
          _balance: treasuryBalance
        };
      });
    });
  }

  /* Headroom is asked of the contract with the same timestamp the chain would use, so the number
   * shown is the number the next settlement would be checked against. */
  function readHeadroom(companyId, mandateId, timestamp) {
    return call(ADDR.MandateRegistry, S.mandate.headroom, [String(companyId), String(mandateId), String(timestamp)])
      .then(function (h) {
        var w = A.words(h);
        if (w.length < 2) return null;
        return { dailyRemaining: A.uint(w, 0), monthlyRemaining: A.uint(w, 1) };
      }).catch(function () { return null; });
  }

  function readObligations(companyId) {
    var cid = String(companyId);
    var count = 0;
    return call(ADDR.ObligationManager, S.obligation.obligationCount, []).then(function (h) {
      count = Number(A.uint(A.words(h), 0));
      var ids = [];
      for (var i = 1; i <= count; i++) ids.push(i);
      return Promise.all(ids.map(function (id) {
        return call(ADDR.ObligationManager, S.obligation.obligationOf, [String(id)])
          .then(function (o) {
            var w = A.words(o);
            return {
              id: A.uint(w, 0),
              companyId: A.uint(w, 1),
              beneficiary: A.address(w, 2),
              asset: A.address(w, 3),
              amount: A.uint(w, 4),
              requestId: A.bytes32(w, 5),
              status: OBLIGATION_STATUS[Number(A.uint(w, 6))] || 'None',
              createdAt: A.uint(w, 7),
              settledAt: A.uint(w, 8)
            };
          }).catch(function () { return null; });
      }));
    }).then(function (rows) {
      var mine = rows.filter(Boolean).filter(function (o) { return String(o.companyId) === cid; });
      mine.countAll = count;
      return mine;
    });
  }

  function readAgents(companyId) {
    var cid = String(companyId);
    return call(ADDR.AgentIdentity, S.agent.agentCount, []).then(function (h) {
      var count = Number(A.uint(A.words(h), 0));
      var ids = [];
      for (var i = 1; i <= count; i++) ids.push(i);
      return Promise.all(ids.map(function (id) {
        return Promise.all([
          call(ADDR.AgentIdentity, S.agent.operatorOf, [String(id)]),
          call(ADDR.AppointmentRegistry, S.appointment.appointmentOf, [cid, String(id)])
        ]).then(function (r) {
          var w = A.words(r[1]);
          return {
            agentId: A.uint([], 0) || BigInt(id),
            operator: A.address(A.words(r[0]), 0),
            appointment: {
              companyId: A.uint(w, 0),
              agentId: A.uint(w, 1),
              executionKey: A.address(w, 2),
              appointedAt: A.uint(w, 3),
              active: A.bool(w, 4)
            }
          };
        });
      }));
    });
  }

  // ------------------------------------------------------------------ events

  var eventCache = null;

  function getLogs(address, fromBlock, toBlock) {
    return rpcCall('eth_getLogs', [{
      address: address || undefined,
      fromBlock: '0x' + fromBlock.toString(16),
      toBlock: '0x' + toBlock.toString(16)
    }]);
  }

  /* Reads the whole deployment window in chunks the node accepts (1,000 blocks max), so the
   * timeline is complete rather than a page of it. */
  function readEvents(fromBlock, toBlock, extraAddresses) {
    var targets = [];
    var seen = {};
    EVENTS.forEach(function (e) {
      if (e.address && !seen[e.address]) { seen[e.address] = true; targets.push(e.address); }
    });
    (extraAddresses || []).forEach(function (a) {
      if (a && !seen[a]) { seen[a] = true; targets.push(a); }
    });

    var jobs = [];
    var failures = [];
    targets.forEach(function (addr) {
      for (var start = fromBlock; start <= toBlock; start += C.logChunk) {
        var end = Math.min(start + C.logChunk - 1, toBlock);
        jobs.push(getLogs(addr, start, end).then(function (logs) {
          return logs.map(function (l) {
            var e = EVENTS_BY_TOPIC[l.topics[0]];
            return e ? { event: e, log: l } : null;
          }).filter(Boolean);
        }).catch(function (err) {
          // A chunk that fails is a gap in the record, so it is reported rather than ignored.
          failures.push({ address: addr, from: start, to: end, reason: err.message });
          return [];
        }));
      }
    });

    return Promise.all(jobs).then(function (chunks) {
      var all = [].concat.apply([], chunks);
      all.failures = failures;
      all.sort(function (a, b) {
        var ab = Number(BigInt(a.log.blockNumber)), bb = Number(BigInt(b.log.blockNumber));
        return ab - bb || Number(BigInt(a.log.logIndex)) - Number(BigInt(b.log.logIndex));
      });
      var decoded = all.map(decodeLog);
      decoded.failures = failures;
      return decoded;
    });
  }

  function decodeLog(entry) {
    var e = entry.event, log = entry.log;
    var indexed = INDEXED[e.name] || [];
    var dataWords = A.words(log.data);
    var words = [];
    var topicIndex = 1;
    var dataIndex = 0;
    // Walk the declared argument count; indexed args come from topics, the rest from data.
    var argCount = (e.sig.match(/,/g) || []).length + (e.sig.indexOf('(') === 0 ? 0 : 1);
    for (var i = 0; i < argCount; i++) {
      if (indexed.indexOf(i) !== -1) words.push(log.topics[topicIndex++].slice(2));
      else words.push(dataWords[dataIndex++] || '0'.repeat(64));
    }
    return {
      name: e.name,
      block: Number(BigInt(log.blockNumber)),
      logIndex: Number(BigInt(log.logIndex)),
      tx: log.transactionHash,
      address: log.address,
      args: decodeArgs(e.name, words)
    };
  }

  function decodeArgs(name, w) {
    var u = function (i) { return BigInt('0x' + w[i]); };
    var a = function (i) { return '0x' + w[i].slice(24); };
    var b = function (i) { return '0x' + w[i]; };
    switch (name) {
      case 'CompanyRegistered': return { companyId: u(0), tokenId: u(1), controller: a(2), treasury: a(3), executionModule: a(4) };
      case 'ControlVersionBumped': return { companyId: u(0), newVersion: u(1), by: a(2) };
      case 'ManifestAttached': return { companyId: u(0), treasury: a(1), executionModule: a(2) };
      case 'Transfer': return { from: a(0), to: a(1), tokenId: u(2) };
      case 'AgentRegistered': return { agentId: u(0), operator: a(1) };
      case 'AgentAppointed': return { companyId: u(0), agentId: u(1), executionKey: a(2), controlVersion: u(3) };
      case 'AppointmentRevoked': return { companyId: u(0), agentId: u(1), controlVersion: u(2) };
      case 'MandateIssued': return { mandateId: u(0), companyId: u(1), version: u(2), asset: a(3), perTxCap: u(4), dailyCap: u(5), monthlyCap: u(6), validFrom: u(7), validUntil: u(8), controlVersion: u(9) };
      case 'MandateRevised': return { mandateId: u(0), companyId: u(1), version: u(2), supersededMandateId: u(3), controlVersion: u(4) };
      case 'MandatePaused': return { mandateId: u(0), companyId: u(1), controlVersion: u(2) };
      case 'MandateResumed': return { mandateId: u(0), companyId: u(1), controlVersion: u(2) };
      case 'MandateRevoked': return { mandateId: u(0), companyId: u(1), controlVersion: u(2) };
      case 'SpendConsumed': return { companyId: u(0), asset: a(1), amount: u(2), daySpent: u(3), monthSpent: u(4) };
      case 'ObligationProposed': return { obligationId: u(0), companyId: u(1), recipient: a(2), asset: a(3), amount: u(4), requestId: b(5) };
      case 'ObligationApproved': return { obligationId: u(0), companyId: u(1) };
      case 'ObligationSettled': return { obligationId: u(0), companyId: u(1), requestId: b(2), recipient: a(3), asset: a(4), amount: u(5) };
      case 'ObligationCancelled': return { obligationId: u(0), companyId: u(1) };
      case 'PaymentSettled': return {
        companyId: u(0), obligationId: u(1), requestId: b(2), mandateId: u(3), mandateVersion: u(4),
        agentId: u(5), recipient: a(6), asset: a(7), amount: u(8), controlVersion: u(9), nonce: u(10),
        approvalDigest: b(11)
      };
      case 'PaymentExecuted': return { asset: a(0), recipient: a(1), amount: u(2) };
      default: return {};
    }
  }

  // ------------------------------------------------------------------ approval attempts

  /* An approval in v1 exists only as the calldata of a transaction that carried it. This decodes
   * the tuple back out of the transaction, so the console can show the exact bound action rather
   * than a description of one. */
  var APPROVAL_FIELDS = [
    'companyId', 'controlVersion', 'treasury', 'requestId', 'obligationId', 'recipient',
    'asset', 'amount', 'mandateId', 'mandateVersion', 'nonce', 'deadline'
  ];

  function decodeApproval(input) {
    if (!input || input.length < 10 + 32 * 12) return null;
    var body = input.slice(10);
    var w = A.words('0x' + body);
    if (w.length < 12) return null;
    var approval = {
      companyId: BigInt('0x' + w[0]),
      controlVersion: BigInt('0x' + w[1]),
      treasury: '0x' + w[2].slice(24),
      requestId: '0x' + w[3],
      obligationId: BigInt('0x' + w[4]),
      recipient: '0x' + w[5].slice(24),
      asset: '0x' + w[6].slice(24),
      amount: BigInt('0x' + w[7]),
      mandateId: BigInt('0x' + w[8]),
      mandateVersion: BigInt('0x' + w[9]),
      nonce: BigInt('0x' + w[10]),
      deadline: BigInt('0x' + w[11])
    };
    return approval;
  }

  function encodeApprovalCall(signature, approval) {
    return A.encode(signature, APPROVAL_FIELDS.map(function (k) { return approval[k]; }));
  }

  var ERROR_SIGS = [
    'NotAppointedExecutionKey(uint256,address)',
    'CompanyMismatch(uint256,uint256)',
    'TreasuryMismatch(address,address)',
    'ApprovalExpired(uint256,uint256)',
    'ApprovalNotYetValid()',
    'NonceAlreadyUsed(address,uint256)',
    'StaleControlVersion(uint256,uint256)',
    'InvalidApprovalSignature()',
    'WrongSigner()',
    'MandateRevoked(uint256)',
    'PerTxCapExceeded(uint256,uint256)',
    'DailyCapExceeded(uint256,uint256)',
    'MonthlyCapExceeded(uint256,uint256)',
    'MandateExpired(uint256)',
    'MandateNotYetValid(uint256)',
    'MandateSuspended(uint256)',
    'MandateNotActive(uint256)',
    'StaleMandateVersion(uint256,uint256)',
    'MandateAssetMismatch(uint256,address,address)',
    'MandateCompanyMismatch(uint256)',
    'CompanyHalted(uint256)',
    'UnknownMandate(uint256)',
    'ZeroAsset()',
    'InvalidWindow()'
  ];

  var ERROR_BY_SELECTOR = {};
  ERROR_SIGS.forEach(function (sig) { ERROR_BY_SELECTOR[A.selector(sig)] = sig; });

  function decodeRevert(data) {
    if (!data || data.length < 10) return null;
    var sel = data.slice(0, 10);
    var sig = ERROR_BY_SELECTOR[sel];
    if (!sig) return { name: 'unknown', signature: null, raw: data.slice(0, 74), args: [] };
    var types = sig.slice(sig.indexOf('(') + 1, sig.lastIndexOf(')')).split(',').filter(Boolean);
    // Drop the 4-byte selector first: its odd length misaligns every word if it is left in place.
    var w = A.words('0x' + data.slice(10));
    var args = types.map(function (t, i) {
      if (t === 'address') return '0x' + w[i].slice(24);
      return BigInt('0x' + w[i]);
    });
    return { name: sig.slice(0, sig.indexOf('(')), signature: sig, args: args, raw: data };
  }

  /* Reads one recorded attempt: what it carried, whether it settled, and if it was refused, the
   * reason the contract itself gave when the same call is replayed against the state just before it. */
  function readAttempt(hash) {
    return Promise.all([
      rpcCall('eth_getTransactionByHash', [hash]),
      rpcCall('eth_getTransactionReceipt', [hash])
    ]).then(function (r) {
      var tx = r[0], rc = r[1];
      if (!tx) return { hash: hash, found: false };
      var approval = decodeApproval(tx.input);
      var out = {
        hash: hash,
        found: true,
        from: tx.from,
        to: tx.to,
        block: rc ? Number(BigInt(rc.blockNumber)) : null,
        status: rc ? rc.status : null,
        approval: approval,
        digest: null,
        reason: null
      };
      if (!approval || !rc) return out;

      var jobs = [
        rpcCall('eth_call', [{
          from: tx.from, to: tx.to, data: encodeApprovalCall(S.module.approvalDigest, approval)
        }, '0x' + (Number(BigInt(rc.blockNumber)) - 1).toString(16)])
          .then(function (d) { out.digest = A.bytes32(A.words(d), 0); })
          .catch(function () { out.digest = null; })
      ];

      if (rc.status !== '0x1') {
        jobs.push(rpcCall('eth_call', [{
          from: tx.from, to: tx.to, data: tx.input
        }, '0x' + (Number(BigInt(rc.blockNumber)) - 1).toString(16)])
          .then(function () { out.replay = 'allowed'; })
          .catch(function (e) { out.reason = decodeRevert(e.data); out.replay = 'refused'; }));
      }
      return Promise.all(jobs).then(function () { return out; });
    });
  }

  // ------------------------------------------------------------------ assembly

  function loadState(companyId) {
    var startedAt = Date.now();
    var cid = Number(companyId);
    return head().then(function (block) {
      lastBlock = block;
      return readCompany(cid).then(function (company) {
        return Promise.all([
          readMandate(cid, company.balance),
          readObligations(cid),
          readAgents(cid),
          rpcCall('eth_getBlockByNumber', ['0x' + block.toString(16), false])
        ]).then(function (r) {
          var mandate = r[0], obligations = r[1], agents = r[2], blk = r[3];
          var chainTime = BigInt(blk.timestamp);
          var extraAddresses = [company.executionModule, company.treasury];
          return readEvents(C.deployBlock, block, extraAddresses).then(function (events) {
            var headroom = null;
            var chainEvents = events.filter(function (e) { return belongsTo(e, company); });
            var pending = mandate ? readHeadroom(cid, mandate.mandateId, chainTime) : Promise.resolve(null);
            return pending.then(function (h) {
              headroom = h;
              return {
                source: 'chain',
                readAt: new Date().toISOString(),
                elapsedMs: Date.now() - startedAt,
                block: block,
                chainTime: chainTime,
                company: company,
                mandate: mandate,
                headroom: headroom,
                obligations: obligations,
                obligationCount: obligations.countAll,
                agents: agents,
                events: chainEvents,
                allEvents: events,
                eventFailures: events.failures || []
              };
            });
          });
        });
      });
    });
  }

  /* Which events belong on a company's timeline. The NFT Transfer here is the mint of that company's
   * own token; PaymentExecuted is the treasury paying out, addressed from this company's treasury. */
  function belongsTo(e, company) {
    if (e.name === 'Transfer') return String(e.args.tokenId) === String(company.tokenId);
    if (e.name === 'PaymentExecuted') return e.address.toLowerCase() === String(company.treasury).toLowerCase();
    if (e.name === 'ManifestAttached') return String(e.args.companyId) === String(company.companyId);
    return e.args.companyId !== undefined && String(e.args.companyId) === String(company.companyId);
  }

  function totalSettled(state) {
    var total = 0n, count = 0;
    state.allEvents.forEach(function (e) {
      if (e.name === 'PaymentSettled' && String(e.args.companyId) === String(state.company.companyId)) {
        total += e.args.amount;
        count++;
      }
    });
    return { total: total, count: count };
  }

  window.FiscChain = {
    rpcCall: rpcCall,
    call: call,
    head: head,
    loadState: loadState,
    readAttempt: readAttempt,
    decodeApproval: decodeApproval,
    decodeRevert: decodeRevert,
    totalSettled: totalSettled,
    signatures: S
  };
})();
