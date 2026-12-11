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
  // A deployment with no recorded addresses reads nothing; every lookup is undefined and loadState
  // refuses with a reason rather than calling address (undefined).
  var ADDR = C.contracts || {};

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
    schedule: {
      scheduleCount: 'scheduleCount()',
      scheduleOf: 'scheduleOf(uint256)',
      runsRemaining: 'runsRemaining(uint256)',
      nextRunAt: 'nextRunAt(uint256)'
    },
    agent: {
      agentCount: 'agentCount()',
      operatorOf: 'operatorOf(uint256)'
    },
    appointment: {
      appointmentOf: 'appointmentOf(uint256,uint256)',
      appointmentOfId: 'appointmentOf(uint256)',
      currentAppointmentId: 'currentAppointmentId(uint256,uint256)',
      agentOfKey: 'agentOfKey(uint256,address)'
    },
    erc20: {
      symbol: 'symbol()',
      decimals: 'decimals()',
      balanceOf: 'balanceOf(address)'
    },
    governance: {
      pendingFounderOf: 'pendingFounderOf(uint256)'
    },
    participation: {
      instrumentsOf: 'instrumentsOf(uint256)',
      instrumentOf: 'instrumentOf(uint256)'
    },
    evidence: {
      evidenceOf: 'evidenceOf(bytes32)',
      isRecorded: 'isRecorded(bytes32)'
    },
    participants: {
      participantsOf: 'participantsOf(uint256)',
      participantOf: 'participantOf(uint256)',
      activeParticipantCount: 'activeParticipantCount(uint256)'
    },
    allowlist: {
      hasRecipientAllowlist: 'hasRecipientAllowlist(uint256)',
      isRecipientAllowed: 'isRecipientAllowed(uint256,address)'
    },
    company: {
      statusOf: 'statusOf(uint256)'
    },
    authority: {
      authorityClass: 'authorityClass(uint256,uint256,uint256)',
      previewConsume: 'previewConsume((uint256,uint256,uint256,address,uint256,address,bytes32,uint256))',
      paidCount: 'paidCount(address)'
    },
    module: {
      approvalDigest: 'approvalDigest((uint256,uint256,address,bytes32,uint256,address,address,uint256,uint256,uint256,uint256,uint256))',
      nonceUsed: 'nonceUsed(address,uint256)'
    }
  };

  var MANDATE_STATUS = ['None', 'Active', 'Suspended', 'Revoked', 'Superseded'];
  // v3 inserts Funded between Approved and Settled.
  var OBLIGATION_STATUS_V3 = ['None', 'Proposed', 'Approved', 'Funded', 'Settled', 'Cancelled'];
  var OBLIGATION_STATUS = ['None', 'Proposed', 'Approved', 'Settled', 'Cancelled'];
  var APPOINTMENT_STATUS = ['None', 'Pending', 'Active', 'Suspended', 'Revoked', 'Expired'];
  var PARTICIPANT_STATUS = ['None', 'Proposed', 'Active', 'Suspended', 'Terminated'];
  var COMPANY_STATUS = ['None', 'Created', 'Active', 'Suspended', 'Closed'];
  var SCHEDULE_STATUS = ['None', 'Active', 'Cancelled', 'Completed'];

  var EVENTS = [
    { name: 'CompanyRegistered', sig: 'CompanyRegistered(uint256,uint256,address,address,address)', address: ADDR.CompanyRegistry },
    { name: 'ControlVersionBumped', sig: 'ControlVersionBumped(uint256,uint256,address)', address: ADDR.CompanyRegistry },
    { name: 'ManifestAttached', sig: 'ManifestAttached(uint256,address,address)', address: ADDR.CompanyRegistry },
    { name: 'Transfer', sig: 'Transfer(address,address,uint256)', address: ADDR.CompanyNFT },
    { name: 'AgentRegistered', sig: 'AgentRegistered(uint256,address)', address: ADDR.AgentIdentity },
    { name: 'AgentAppointed', sig: 'AgentAppointed(uint256,uint256,address,uint256)', address: ADDR.AppointmentRegistry },
    { name: 'AppointmentRevoked', sig: 'AppointmentRevoked(uint256,uint256,uint256)', address: ADDR.AppointmentRegistry },
    { name: 'MandateIssued', sig: 'MandateIssued(uint256,uint256,uint256,address,uint256,uint256,uint256,uint64,uint64,uint256)', address: ADDR.MandateRegistry },
    { name: 'MandateIssued', sig: 'MandateIssued(uint256,uint256,uint256,address,uint256,uint256,uint256,uint256,uint256,uint64,uint64,uint256)', address: ADDR.MandateRegistry },
    { name: 'MandateRevised', sig: 'MandateRevised(uint256,uint256,uint256,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'MandatePaused', sig: 'MandatePaused(uint256,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'MandateResumed', sig: 'MandateResumedEvent(uint256,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'MandateRevoked', sig: 'MandateRevokedEvent(uint256,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'SpendConsumed', sig: 'SpendConsumed(uint256,address,uint256,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'SpendConsumed', sig: 'SpendConsumed(uint256,address,uint256,address,bytes32,uint8,uint256,uint256)', address: ADDR.MandateRegistry },
    { name: 'RecipientCapSet', sig: 'RecipientCapSet(uint256,address,uint256)', address: ADDR.MandateRegistry },
    { name: 'CategoryCapSet', sig: 'CategoryCapSet(uint256,bytes32,uint256)', address: ADDR.MandateRegistry },
    { name: 'InstrumentProposed', sig: 'InstrumentProposed(uint256,uint256,address,uint8,bytes32,uint64,uint64)', address: ADDR.ParticipationRegistry || null },
    { name: 'InstrumentAccepted', sig: 'InstrumentAccepted(uint256,uint256,address)', address: ADDR.ParticipationRegistry || null },
    { name: 'InstrumentActivated', sig: 'InstrumentActivated(uint256,uint256)', address: ADDR.ParticipationRegistry || null },
    { name: 'InstrumentSuspended', sig: 'InstrumentSuspended(uint256,uint256)', address: ADDR.ParticipationRegistry || null },
    { name: 'InstrumentResumed', sig: 'InstrumentResumed(uint256,uint256)', address: ADDR.ParticipationRegistry || null },
    { name: 'InstrumentTerminated', sig: 'InstrumentTerminated(uint256,uint256,uint256)', address: ADDR.ParticipationRegistry || null },
    { name: 'InstrumentAccrued', sig: 'InstrumentAccrued(uint256,uint256,uint256)', address: ADDR.ParticipationRegistry || null },
    { name: 'ParticipantRegistered', sig: 'ParticipantRegistered(uint256,uint256,address,bytes32)', address: ADDR.ParticipantRegistry || null },
    { name: 'ParticipantStatusChanged', sig: 'ParticipantStatusChanged(uint256,uint256,uint8)', address: ADDR.ParticipantRegistry || null },
    { name: 'ParticipantConsentSet', sig: 'ParticipantConsentSet(uint256,bytes32)', address: ADDR.ParticipantRegistry || null },
    { name: 'RecipientAllowedSet', sig: 'RecipientAllowedSet(uint256,address,bool)', address: ADDR.MandateRegistry },
    { name: 'CompanyStatusChanged', sig: 'CompanyStatusChanged(uint256,uint8)', address: ADDR.CompanyRegistry },
    { name: 'AppointmentMandateUpdated', sig: 'AppointmentMandateUpdated(uint256,uint256,uint256)', address: ADDR.AppointmentRegistry },
    { name: 'AgentAppointed', sig: 'AgentAppointed(uint256,uint256,uint256,address,uint64,uint256)', address: ADDR.AppointmentRegistry },
    { name: 'AppointmentRevoked', sig: 'AppointmentRevoked(uint256,uint256,uint256,uint256)', address: ADDR.AppointmentRegistry },
    { name: 'EvidenceRecorded', sig: 'EvidenceRecorded(bytes32,uint256,uint256,address,uint8,uint8)', address: ADDR.EvidenceRegistry || null },
    { name: 'EvidenceRecorded', sig: 'EvidenceRecorded(bytes32,uint256,uint256,uint8,uint8)', address: ADDR.EvidenceRegistry || null },
    { name: 'PaymentDenied', sig: 'PaymentDenied(uint256,uint256,bytes32,uint8,bytes4,bytes32)', address: null },
    { name: 'ObligationProposed', sig: 'ObligationProposed(uint256,uint256,address,address,uint256,bytes32)', address: ADDR.ObligationManager },
    { name: 'ObligationFunded', sig: 'ObligationFunded(uint256,uint256,uint256)', address: ADDR.ObligationManager },
    { name: 'ObligationApproved', sig: 'ObligationApproved(uint256,uint256)', address: ADDR.ObligationManager },
    { name: 'ObligationSettled', sig: 'ObligationSettled(uint256,uint256,bytes32,address,address,uint256)', address: ADDR.ObligationManager },
    { name: 'ObligationSettled', sig: 'ObligationSettled(uint256,uint256,bytes32,address,address,uint256,uint256)', address: ADDR.ObligationManager },
    { name: 'ObligationCancelled', sig: 'ObligationCancelled(uint256,uint256)', address: ADDR.ObligationManager },
    { name: 'ScheduleCreated', sig: 'ScheduleCreated(uint256,uint256,address,address,uint256,bytes32,uint64,uint64,uint64,uint32)', address: ADDR.ObligationManager },
    { name: 'ScheduleRan', sig: 'ScheduleRan(uint256,uint256,uint256,uint32)', address: ADDR.ObligationManager },
    { name: 'ScheduleCancelled', sig: 'ScheduleCancelled(uint256,uint256,uint32)', address: ADDR.ObligationManager },
    { name: 'ScheduleCompleted', sig: 'ScheduleCompleted(uint256,uint256,uint32)', address: ADDR.ObligationManager },
    { name: 'PaymentSettled', sig: 'PaymentSettled(uint256,uint256,bytes32,uint256,uint256,uint256,address,address,uint256,uint256,uint256,bytes32)', address: null },
    { name: 'PaymentSettled', sig: 'PaymentSettled(uint256,uint256,bytes32,uint256,uint256,uint256,address,address,uint256,uint8,bytes32,uint256,uint256,bytes32)', address: null },
    { name: 'PaymentExecuted', sig: 'PaymentExecuted(address,address,uint256)', address: null }
  ];

  var EVENTS_BY_TOPIC = {};

  /* Ethereum's per-event indexed-argument count, so decoding knows which words came from topics. */
  /* Which argument positions are indexed, per signature. Two versions of the same event can index
   * different arguments (v2's SpendConsumed adds `recipient`), so this is keyed by the signature and
   * not by the event name. */
  var INDEXED = {
    'CompanyRegistered(uint256,uint256,address,address,address)': [0, 1, 2],
    'ControlVersionBumped(uint256,uint256,address)': [0, 2],
    'ManifestAttached(uint256,address,address)': [],
    'Transfer(address,address,uint256)': [0, 1, 2],
    'AgentRegistered(uint256,address)': [0, 1],
    'AgentAppointed(uint256,uint256,address,uint256)': [0, 1, 2],
    'AppointmentRevoked(uint256,uint256,uint256)': [0, 1],
    'MandateIssued(uint256,uint256,uint256,address,uint256,uint256,uint256,uint64,uint64,uint256)': [0, 1, 2],
    'MandateIssued(uint256,uint256,uint256,address,uint256,uint256,uint256,uint256,uint256,uint64,uint64,uint256)': [0, 1, 2],
    'MandateRevised(uint256,uint256,uint256,uint256,uint256)': [0, 1, 2],
    'MandatePaused(uint256,uint256,uint256)': [0, 1],
    'MandateResumedEvent(uint256,uint256,uint256)': [0, 1],
    'MandateRevokedEvent(uint256,uint256,uint256)': [0, 1],
    'SpendConsumed(uint256,address,uint256,uint256,uint256)': [0, 1],
    'SpendConsumed(uint256,address,uint256,address,bytes32,uint8,uint256,uint256)': [0, 1, 3],
    'ObligationProposed(uint256,uint256,address,address,uint256,bytes32)': [0, 1, 2],
    'ObligationApproved(uint256,uint256)': [0, 1],
    'ObligationSettled(uint256,uint256,bytes32,address,address,uint256)': [0, 1, 2],
    'ObligationSettled(uint256,uint256,bytes32,address,address,uint256,uint256)': [0, 1, 2],
    'ObligationFunded(uint256,uint256,uint256)': [0, 1],
    'ParticipantRegistered(uint256,uint256,address,bytes32)': [0, 1, 2],
    'ParticipantStatusChanged(uint256,uint256,uint8)': [0, 1],
    'ParticipantConsentSet(uint256,bytes32)': [0],
    'RecipientAllowedSet(uint256,address,bool)': [0, 1],
    'CompanyStatusChanged(uint256,uint8)': [0],
    'AppointmentMandateUpdated(uint256,uint256,uint256)': [0, 1],
    'AgentAppointed(uint256,uint256,uint256,address,uint64,uint256)': [0, 1, 2],
    'AppointmentRevoked(uint256,uint256,uint256,uint256)': [0, 1, 2],
    'EvidenceRecorded(bytes32,uint256,uint256,address,uint8,uint8)': [0, 1, 2],
    'ObligationCancelled(uint256,uint256)': [0, 1],
    'ScheduleCreated(uint256,uint256,address,address,uint256,bytes32,uint64,uint64,uint64,uint32)': [0, 1, 2],
    'ScheduleRan(uint256,uint256,uint256,uint32)': [0, 1, 2],
    'ScheduleCancelled(uint256,uint256,uint32)': [0, 1],
    'ScheduleCompleted(uint256,uint256,uint32)': [0, 1],
    'RecipientCapSet(uint256,address,uint256)': [0, 1],
    'CategoryCapSet(uint256,bytes32,uint256)': [0, 1],
    'InstrumentProposed(uint256,uint256,address,uint8,bytes32,uint64,uint64)': [0, 1, 2],
    'InstrumentAccepted(uint256,uint256,address)': [0, 1, 2],
    'InstrumentActivated(uint256,uint256)': [0, 1],
    'InstrumentSuspended(uint256,uint256)': [0, 1],
    'InstrumentResumed(uint256,uint256)': [0, 1],
    'InstrumentTerminated(uint256,uint256,uint256)': [0, 1],
    'InstrumentAccrued(uint256,uint256,uint256)': [0],
    'EvidenceRecorded(bytes32,uint256,uint256,uint8,uint8)': [0, 1, 2],
    'PaymentSettled(uint256,uint256,bytes32,uint256,uint256,uint256,address,address,uint256,uint256,uint256,bytes32)': [0, 1, 2],
    'PaymentSettled(uint256,uint256,bytes32,uint256,uint256,uint256,address,address,uint256,uint8,bytes32,uint256,uint256,bytes32)': [0, 1, 2],
    'PaymentDenied(uint256,uint256,bytes32,uint8,bytes4,bytes32)': [0, 1, 2],
    'PaymentExecuted(address,address,uint256)': [0, 1]
  };

  EVENTS.forEach(function (e) {
    if (!INDEXED[e.sig]) {
      // A signature without an indexed map would decode every argument from the wrong place and
      // render a plausible but wrong event, so this refuses to build the table at all.
      throw new Error('no indexed map for event signature: ' + e.sig);
    }
    EVENTS_BY_TOPIC[A.topic(e.sig)] = e;
  });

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

  /* v1 and v2 return different manifest shapes from the same getter, and the fields are in a
   * different order. The word count is the discriminator: v1 has five addresses, v2 has eight plus a
   * version counter, with governance first. Reading v2's words as v1's would put governance where the
   * treasury belongs, so this is decoded by shape rather than assumed. */
  function readManifest(w) {
    // v3 inserts participantRegistry after participationRegistry and before evidenceRegistry, so a
    // v3 manifest read as v2 would name the wrong contract for evidence. Length is the discriminator.
    if (w.length >= 10) {
      return {
        governance: A.address(w, 0),
        treasury: A.address(w, 1),
        executionModule: A.address(w, 2),
        obligationManager: A.address(w, 3),
        mandateRegistry: A.address(w, 4),
        appointmentRegistry: A.address(w, 5),
        participationRegistry: A.address(w, 6),
        participantRegistry: A.address(w, 7),
        evidenceRegistry: A.address(w, 8),
        manifestVersion: A.uint(w, 9)
      };
    }
    if (w.length >= 9) {
      return {
        governance: A.address(w, 0),
        treasury: A.address(w, 1),
        executionModule: A.address(w, 2),
        obligationManager: A.address(w, 3),
        mandateRegistry: A.address(w, 4),
        appointmentRegistry: A.address(w, 5),
        participationRegistry: A.address(w, 6),
        evidenceRegistry: A.address(w, 7),
        manifestVersion: A.uint(w, 8)
      };
    }
    return {
      treasury: A.address(w, 0),
      executionModule: A.address(w, 1),
      obligationManager: A.address(w, 2),
      mandateRegistry: A.address(w, 3),
      appointmentRegistry: A.address(w, 4)
    };
  }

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
      out.manifest = readManifest(A.words(r[2]));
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
        // v2 inserts autonomousLimit and conditionalLimit after the three caps; everything from
        // validFrom on shifts by two. Detect on length so neither layout is read as the other.
        var v2 = w.length >= 14;
        var off = v2 ? 2 : 0;
        return {
          mandateId: A.uint(w, 0),
          companyId: A.uint(w, 1),
          version: A.uint(w, 2),
          asset: A.address(w, 3),
          perTxCap: A.uint(w, 4),
          dailyCap: A.uint(w, 5),
          monthlyCap: A.uint(w, 6),
          autonomousLimit: v2 ? A.uint(w, 7) : 0n,
          conditionalLimit: v2 ? A.uint(w, 8) : 0n,
          validFrom: A.uint(w, 7 + off),
          validUntil: A.uint(w, 8 + off),
          status: MANDATE_STATUS[Number(A.uint(w, 9 + off))] || 'None',
          issuedAtControlVersion: A.uint(w, 10 + off),
          createdAt: A.uint(w, 11 + off),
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
            // v3 renames amount to totalAmount and inserts settledAmount, termsHash and dueDate before
            // status; v2 inserts category and createdBy. Three layouts, told apart by length: v1 has 9
            // words, v2 has 11, v3 has 14.
            if (w.length >= 14) {
              return {
                id: A.uint(w, 0),
                companyId: A.uint(w, 1),
                beneficiary: A.address(w, 2),
                asset: A.address(w, 3),
                totalAmount: A.uint(w, 4),
                settledAmount: A.uint(w, 5),
                amount: A.uint(w, 4),
                requestId: A.bytes32(w, 6),
                category: A.bytes32(w, 7),
                termsHash: A.bytes32(w, 8),
                createdBy: A.address(w, 9),
                dueDate: A.uint(w, 10),
                status: OBLIGATION_STATUS_V3[Number(A.uint(w, 11))] || 'None',
                createdAt: A.uint(w, 12),
                settledAt: A.uint(w, 13),
                layout: 'v3'
              };
            }
            var v2 = w.length >= 11;
            var off = v2 ? 2 : 0;
            return {
              id: A.uint(w, 0),
              companyId: A.uint(w, 1),
              beneficiary: A.address(w, 2),
              asset: A.address(w, 3),
              amount: A.uint(w, 4),
              totalAmount: A.uint(w, 4),
              settledAmount: null,
              termsHash: null,
              dueDate: null,
              requestId: A.bytes32(w, 5),
              category: v2 ? A.bytes32(w, 6) : null,
              createdBy: v2 ? A.address(w, 7) : null,
              status: OBLIGATION_STATUS[Number(A.uint(w, 6 + off))] || 'None',
              createdAt: A.uint(w, 7 + off),
              settledAt: A.uint(w, 8 + off),
              layout: v2 ? 'v2' : 'v1'
            };
          }).catch(function () { return null; });
      }));
    }).then(function (rows) {
      var mine = rows.filter(Boolean).filter(function (o) { return String(o.companyId) === cid; });
      mine.countAll = count;
      return mine;
    });
  }

  /* v4's standing payment instructions. Three of the five facts a row shows are the contract's own
   * answers rather than this page's arithmetic: `runsRemaining` and `nextRunAt` are views computed on
   * the contract's clock and its own window rules, so a row says "none left" exactly when a run would
   * revert `RunCapReached`. `createdBy` is read from the struct: `ScheduleCreated` carries no sender,
   * and an EIP-1271 controller can reach `createSchedule` through a relayer the event would not name.
   *
   * Resolves to `{ supported, rows, countAll }`. `supported: false` means the deployment's
   * ObligationManager predates `createSchedule` (v1–v3 revert on `scheduleCount`) — a fact about the
   * deployment, which the screen states separately from a company that simply has no schedules. A
   * transport failure is re-thrown so it reaches the shell's "could not read chain state" path
   * instead of being dressed up as "none". */
  function readSchedules(companyId) {
    var cid = String(companyId);
    return call(ADDR.ObligationManager, S.schedule.scheduleCount, []).then(function (h) {
      var count = Number(A.uint(A.words(h), 0));
      var ids = [];
      for (var i = 1; i <= count; i++) ids.push(i);
      return Promise.all(ids.map(function (id) {
        return call(ADDR.ObligationManager, S.schedule.scheduleOf, [String(id)]).then(function (r) {
          var w = A.words(r);
          // Fourteen words is this struct's own shape. A shorter answer is some other struct, and
          // decoding it at these offsets would render plausible, wrong fields.
          if (w.length < 14) return null;
          var row = {
            id: A.uint(w, 0),
            companyId: A.uint(w, 1),
            beneficiary: A.address(w, 2),
            asset: A.address(w, 3),
            amount: A.uint(w, 4),
            category: A.bytes32(w, 5),
            interval: A.uint(w, 6),
            start: A.uint(w, 7),
            end: A.uint(w, 8),
            maxRuns: Number(A.uint(w, 9)),
            runsDone: Number(A.uint(w, 10)),
            lastRunAt: A.uint(w, 11),
            createdBy: A.address(w, 12),
            status: SCHEDULE_STATUS[Number(A.uint(w, 13))] || 'None'
          };
          return Promise.all([
            call(ADDR.ObligationManager, S.schedule.runsRemaining, [String(id)])
              .then(function (x) { return Number(A.uint(A.words(x), 0)); })
              .catch(function () { return null; }),
            call(ADDR.ObligationManager, S.schedule.nextRunAt, [String(id)])
              .then(function (x) { return A.uint(A.words(x), 0); })
              .catch(function () { return null; })
          ]).then(function (v) {
            row.runsRemaining = v[0];
            row.nextRunAt = v[1];
            return row;
          });
        }).catch(function () { return null; });
      })).then(function (rows) {
        var mine = rows.filter(Boolean).filter(function (s) { return String(s.companyId) === cid; });
        return { supported: true, rows: mine, countAll: count };
      });
    }, function (e) {
      if (!/revert/i.test(String(e && e.message))) throw e;
      return { supported: false, rows: [], countAll: 0 };
    });
  }

  /* v3 keys appointments by their own id and adds the mandate they are bound to, a status enum and an
   * expiry; v1 and v2 answer `appointmentOf(companyId, agentId)` with a boolean. Both are normalised to
   * the same shape here so the screens do not branch. */
  function readAgents(companyId, manifest) {
    var cid = String(companyId);
    var v3 = !!(manifest && manifest.participantRegistry);
    return call(ADDR.AgentIdentity, S.agent.agentCount, []).then(function (h) {
      var count = Number(A.uint(A.words(h), 0));
      var ids = [];
      for (var i = 1; i <= count; i++) ids.push(i);
      return Promise.all(ids.map(function (id) {
        var operator = call(ADDR.AgentIdentity, S.agent.operatorOf, [String(id)]);
        var appointment = v3
          ? call(ADDR.AppointmentRegistry, S.appointment.currentAppointmentId, [cid, String(id)])
            .then(function (a) {
              var appointmentId = A.uint(A.words(a), 0);
              if (appointmentId === 0n) return null;
              return call(ADDR.AppointmentRegistry, S.appointment.appointmentOfId, [String(appointmentId)]);
            })
          : call(ADDR.AppointmentRegistry, S.appointment.appointmentOf, [cid, String(id)]);
        return Promise.all([operator, appointment.catch(function () { return null; })]).then(function (r) {
          // v3 answers `currentAppointmentId` with 0 for an agent this company never appointed, and the
          // screens read `appointment.active` on every agent in the registry. So "no appointment" is a
          // shape, not a null: same fields, active false, company 0.
          var out = {
            agentId: BigInt(id),
            operator: A.address(A.words(r[0]), 0),
            appointment: {
              appointmentId: null, companyId: 0n, agentId: BigInt(id), executionKey: null,
              mandateId: null, mandateVersion: null, status: null, appointedAt: null, expiresAt: null,
              active: false
            }
          };
          if (!r[1]) return out;
          var w = A.words(r[1]);
          if (w.length >= 9) {
            out.appointment = {
              appointmentId: A.uint(w, 0),
              companyId: A.uint(w, 1),
              agentId: A.uint(w, 2),
              executionKey: A.address(w, 3),
              mandateId: A.uint(w, 4),
              mandateVersion: A.uint(w, 5),
              status: APPOINTMENT_STATUS[Number(A.uint(w, 6))] || 'None',
              appointedAt: A.uint(w, 7),
              expiresAt: A.uint(w, 8),
              active: Number(A.uint(w, 6)) === 2
            };
            return out;
          }
          out.appointment = {
            appointmentId: null,
            companyId: A.uint(w, 0),
            agentId: A.uint(w, 1),
            executionKey: A.address(w, 2),
            mandateId: null,
            mandateVersion: null,
            status: null,
            appointedAt: A.uint(w, 3),
            expiresAt: null,
            active: A.bool(w, 4)
          };
          return out;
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
    var indexed = INDEXED[e.sig] || [];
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
      signature: e.sig,
      block: Number(BigInt(log.blockNumber)),
      logIndex: Number(BigInt(log.logIndex)),
      tx: log.transactionHash,
      address: log.address,
      args: decodeArgs(e.sig, words)
    };
  }

  function decodeArgs(sig, w) {
    var u = function (i) { return BigInt('0x' + w[i]); };
    var a = function (i) { return '0x' + w[i].slice(24); };
    var b = function (i) { return '0x' + w[i]; };
    var name = sig.slice(0, sig.indexOf('('));
    switch (name) {
      case 'CompanyRegistered': return { companyId: u(0), tokenId: u(1), controller: a(2), treasury: a(3), executionModule: a(4) };
      case 'ControlVersionBumped': return { companyId: u(0), newVersion: u(1), by: a(2) };
      case 'ManifestAttached': return { companyId: u(0), treasury: a(1), executionModule: a(2) };
      case 'Transfer': return { from: a(0), to: a(1), tokenId: u(2) };
      case 'AgentRegistered': return { agentId: u(0), operator: a(1) };
      case 'AgentAppointed': {
        if (w.length >= 6) {
          return { appointmentId: u(0), companyId: u(1), agentId: u(2), executionKey: a(3),
                   expiresAt: u(4), controlVersion: u(5) };
        }
        return { companyId: u(0), agentId: u(1), executionKey: a(2), controlVersion: u(3) };
      }
      case 'AppointmentRevoked': {
        if (w.length >= 4) {
          return { appointmentId: u(0), companyId: u(1), agentId: u(2), controlVersion: u(3) };
        }
        return { companyId: u(0), agentId: u(1), controlVersion: u(2) };
      }
      case 'AppointmentMandateUpdated': return { appointmentId: u(0), mandateId: u(1), mandateVersion: u(2) };
      case 'CompanyStatusChanged': return { companyId: u(0), status: COMPANY_STATUS[Number(u(1))] || ('status ' + u(1)) };
      case 'RecipientAllowedSet': return { mandateId: u(0), recipient: a(1), allowed: A.bool(w, 2) };
      case 'ParticipantRegistered': return { participantId: u(0), companyId: u(1), account: a(2), role: b(3) };
      case 'ParticipantStatusChanged': return { participantId: u(0), companyId: u(1), status: PARTICIPANT_STATUS[Number(u(2))] || ('status ' + u(2)) };
      case 'ParticipantConsentSet': return { participantId: u(0), consentRef: b(1) };
      case 'MandateIssued': {
        var mv2 = w.length >= 12;
        var mo = mv2 ? 2 : 0;
        return {
          mandateId: u(0), companyId: u(1), version: u(2), asset: a(3),
          perTxCap: u(4), dailyCap: u(5), monthlyCap: u(6),
          autonomousLimit: mv2 ? u(7) : null, conditionalLimit: mv2 ? u(8) : null,
          validFrom: u(7 + mo), validUntil: u(8 + mo), controlVersion: u(9 + mo)
        };
      }
      case 'MandateRevised': return { mandateId: u(0), companyId: u(1), version: u(2), supersededMandateId: u(3), controlVersion: u(4) };
      case 'MandatePaused': return { mandateId: u(0), companyId: u(1), controlVersion: u(2) };
      case 'MandateResumed': return { mandateId: u(0), companyId: u(1), controlVersion: u(2) };
      case 'MandateRevoked': return { mandateId: u(0), companyId: u(1), controlVersion: u(2) };
      case 'SpendConsumed': {
        if (w.length >= 8) {
          return { companyId: u(0), asset: a(1), amount: u(2), recipient: a(3), category: b(4),
                   authorityClass: Number(u(5)), daySpent: u(6), monthSpent: u(7) };
        }
        return { companyId: u(0), asset: a(1), amount: u(2), daySpent: u(3), monthSpent: u(4) };
      }
      case 'RecipientCapSet': return { mandateId: u(0), recipient: a(1), cap: u(2) };
      case 'CategoryCapSet': return { mandateId: u(0), category: b(1), cap: u(2) };
      case 'InstrumentProposed': return { instrumentId: u(0), companyId: u(1), participant: a(2), kind: Number(u(3)), termsHash: b(4), effectiveFrom: u(5), effectiveUntil: u(6) };
      case 'InstrumentAccepted': return { instrumentId: u(0), companyId: u(1), participant: a(2) };
      case 'InstrumentActivated': return { instrumentId: u(0), companyId: u(1) };
      case 'InstrumentSuspended': return { instrumentId: u(0), companyId: u(1) };
      case 'InstrumentResumed': return { instrumentId: u(0), companyId: u(1) };
      case 'InstrumentTerminated': return { instrumentId: u(0), companyId: u(1), accruedAmount: u(2) };
      case 'InstrumentAccrued': return { instrumentId: u(0), amount: u(1), accruedAmount: u(2) };
      case 'EvidenceRecorded': {
        if (w.length >= 6) {
          return { settlementDigest: b(0), companyId: u(1), obligationId: u(2), actor: a(3),
                   decision: Number(u(4)), authorityClass: Number(u(5)) };
        }
        return { settlementDigest: b(0), companyId: u(1), obligationId: u(2), decision: Number(u(3)), authorityClass: Number(u(4)) };
      }
      case 'PaymentDenied': return { companyId: u(0), obligationId: u(1), requestId: b(2), authorityClass: Number(u(3)), reason: b(4).slice(0, 10), approvalDigest: b(5) };
      case 'ObligationProposed': return { obligationId: u(0), companyId: u(1), recipient: a(2), asset: a(3), amount: u(4), requestId: b(5) };
      case 'ObligationApproved': return { obligationId: u(0), companyId: u(1) };
      case 'ObligationSettled': {
        if (w.length >= 7) {
          return { obligationId: u(0), companyId: u(1), requestId: b(2), beneficiary: a(3), asset: a(4),
                   totalAmount: u(5), settledAmount: u(6), recipient: a(3), amount: u(5) };
        }
        return { obligationId: u(0), companyId: u(1), requestId: b(2), recipient: a(3), asset: a(4), amount: u(5) };
      }
      case 'ObligationFunded': return { obligationId: u(0), companyId: u(1), available: u(2) };
      case 'ObligationCancelled': return { obligationId: u(0), companyId: u(1) };
      case 'ScheduleCreated': return { scheduleId: u(0), companyId: u(1), beneficiary: a(2), asset: a(3),
        amount: u(4), category: b(5), interval: u(6), start: u(7), end: u(8), maxRuns: u(9) };
      case 'ScheduleRan': return { scheduleId: u(0), companyId: u(1), obligationId: u(2), runIndex: u(3) };
      case 'ScheduleCancelled': return { scheduleId: u(0), companyId: u(1), runsDone: u(2) };
      case 'ScheduleCompleted': return { scheduleId: u(0), companyId: u(1), runsDone: u(2) };
      case 'PaymentSettled': {
        if (w.length >= 14) {
          return {
            companyId: u(0), obligationId: u(1), requestId: b(2), mandateId: u(3), mandateVersion: u(4),
            agentId: u(5), recipient: a(6), asset: a(7), amount: u(8), authorityClass: Number(u(9)),
            category: b(10), controlVersion: u(11), nonce: u(12), approvalDigest: b(13)
          };
        }
        return {
          companyId: u(0), obligationId: u(1), requestId: b(2), mandateId: u(3), mandateVersion: u(4),
          agentId: u(5), recipient: a(6), asset: a(7), amount: u(8), controlVersion: u(9), nonce: u(10),
          approvalDigest: b(11)
        };
      }
      case 'PaymentExecuted': return { asset: a(0), recipient: a(1), amount: u(2) };
      default: return {};
    }
  }

  // ------------------------------------------------------------------ v2 modules
  //
  // Read only when the deployment's manifest names the module, so the console reads what exists at
  // the address the company's own root resolves, and shows nothing where a module is absent.

  var AUTHORITY = ['None', 'Autonomous', 'Conditional', 'Human'];
  var INSTRUMENT_KIND = ['None', 'Compensation', 'EquityReference', 'ProfitParticipation', 'RevenueParticipation'];
  var INSTRUMENT_STATUS = ['None', 'Proposed', 'Accepted', 'Active', 'Suspended', 'Terminated', 'Expired'];

  function readInstruments(companyId, registry) {
    if (!registry) return Promise.resolve([]);
    return call(registry, S.participation.instrumentsOf, [String(companyId)]).then(function (h) {
      var ids = A.uintArray(h);
      return Promise.all(ids.map(function (id) {
        return call(registry, S.participation.instrumentOf, [String(id)]).then(function (r) {
          var w = A.words(r);
          return {
            instrumentId: A.uint(w, 0),
            companyId: A.uint(w, 1),
            participant: A.address(w, 2),
            kind: INSTRUMENT_KIND[Number(A.uint(w, 3))] || 'None',
            termsHash: A.bytes32(w, 4),
            effectiveFrom: A.uint(w, 5),
            effectiveUntil: A.uint(w, 6),
            status: INSTRUMENT_STATUS[Number(A.uint(w, 7))] || 'None',
            accruedAmount: A.uint(w, 8),
            version: A.uint(w, 9)
          };
        }).catch(function () { return null; });
      }));
    }).then(function (rows) { return rows.filter(Boolean); })
      .catch(function () { return []; });
  }

  /* A role on chain is a bytes32 category, and the natural encoding is keccak256 of a word. The
   * console names a role only when the hash equals the hash of one of these words, computed here
   * rather than compared against a pasted table; anything else stays a hash. */
  var ROLE_WORDS = ['contractor', 'employee', 'advisor', 'investor', 'supplier', 'customer', 'founder', 'director'];
  var ROLE_BY_HASH = (function () {
    var map = {};
    ROLE_WORDS.forEach(function (word) {
      map[window.FiscKeccak.keccak256(word)] = word;
    });
    return map;
  })();

  function roleName(hex) {
    if (!hex) return null;
    return ROLE_BY_HASH[String(hex).toLowerCase()] || bytes32Text(hex);
  }

  /* A role on chain is a bytes32 category — keccak256("contractor") is the usual one — so it is shown
   * as text only when the bytes really are text, and as the hash otherwise. Guessing would name a
   * stranger "contractor" from a hash that is not a word. */
  function bytes32Text(hex) {
    if (!hex || hex === '0x' + '0'.repeat(64)) return null;
    var body = hex.slice(2).replace(/(?:00)+$/, '');
    if (!body.length || body.length % 2) return null;
    var out = '';
    for (var i = 0; i < body.length; i += 2) {
      var c = parseInt(body.slice(i, i + 2), 16);
      if (c < 32 || c > 126) return null;
      out += String.fromCharCode(c);
    }
    return out;
  }

  /* v3's ParticipantRegistry: the relationship a company has with a person or entity. Read only when
   * the manifest names the module, so v1 and v2 show no participants rather than an empty section. */
  function readParticipants(participantRegistry, companyId) {
    if (!participantRegistry) return Promise.resolve([]);
    return call(participantRegistry, S.participants.participantsOf, [String(companyId)]).then(function (h) {
      var ids = A.uintArray(h);
      return Promise.all(ids.map(function (id) {
        return call(participantRegistry, S.participants.participantOf, [String(id)]).then(function (r) {
          var w = A.words(r);
          var role = A.bytes32(w, 3);
          return {
            participantId: A.uint(w, 0),
            companyId: A.uint(w, 1),
            account: A.address(w, 2),
            role: role,
            roleText: roleName(role),
            consentRef: A.bytes32(w, 4),
            status: PARTICIPANT_STATUS[Number(A.uint(w, 5))] || 'None',
            createdAt: A.uint(w, 6),
            terminatedAt: A.uint(w, 7)
          };
        }).catch(function () { return null; });
      }));
    }).then(function (rows) { return rows.filter(Boolean); })
      .catch(function () { return []; });
  }

  /* The recipient allowlist, asked of the mandate. Returns null where the view does not exist (v1 and
   * v2), so a screen can say "this deployment has no allowlist" rather than "not allowed". */
  function readAllowlist(mandateId, recipient) {
    if (!mandateId) return Promise.resolve(null);
    return Promise.all([
      call(ADDR.MandateRegistry, S.allowlist.hasRecipientAllowlist, [String(mandateId)]),
      call(ADDR.MandateRegistry, S.allowlist.isRecipientAllowed, [String(mandateId), recipient])
    ]).then(function (r) {
      return { hasList: A.bool(A.words(r[0]), 0), allowed: A.bool(A.words(r[1]), 0) };
    }).catch(function () { return null; });
  }

  /* v3's company lifecycle. null where the view does not exist, so the screens never print "None"
   * for a deployment that simply has no such state. */
  function readCompanyStatus(companyId) {
    return call(ADDR.CompanyRegistry, S.company.statusOf, [String(companyId)])
      .then(function (h) { return COMPANY_STATUS[Number(A.uint(A.words(h), 0))] || 'None'; })
      .catch(function () { return null; });
  }

  /* The class the mandate would assign to this amount right now, asked of the contract so returns
   * a revert for a dead mandate exactly as a settlement would. */
  /* Returns { supported, value } so a caller can tell "this deployment has no authority classes" (v1,
   * where the view does not exist) from "the mandate refused this amount" (v2, with a reason). */
  function readAuthorityClass(mandateId, amount, timestamp) {
    return call(ADDR.MandateRegistry, S.authority.authorityClass, [String(mandateId), String(amount), String(timestamp)])
      .then(function (h) { return { supported: true, value: AUTHORITY[Number(A.uint(A.words(h), 0))] || 'None' }; })
      .catch(function (e) {
        if (!e.data || e.data === '0x') return { supported: false, value: null };
        var reason = decodeRevert(e.data);
        return { supported: reason && reason.name !== 'unknown', value: null, reason: reason };
      });
  }

  /* v3 inserts controlVersion, actor and storageRef, so nine words became twelve. The digest stays in
   * word 0 either way, which is what the empty check reads. */
  function readEvidence(evidenceRegistry, digest) {
    if (!evidenceRegistry) return Promise.resolve(null);
    return call(evidenceRegistry, S.evidence.evidenceOf, [digest]).then(function (r) {
      var w = A.words(r);
      if (A.bytes32(w, 0) === '0x' + '0'.repeat(64)) return null;
      if (w.length >= 12) {
        // v3's record is twelve words; a later revision appends governanceVersion and
        // agentImplementationVersion, so a wider answer keeps the same first twelve.
        var v3 = {
          settlementDigest: A.bytes32(w, 0),
          companyId: A.uint(w, 1),
          controlVersion: A.uint(w, 2),
          obligationId: A.uint(w, 3),
          requestId: A.bytes32(w, 4),
          actor: A.address(w, 5),
          contextHash: A.bytes32(w, 6),
          policyVersion: A.bytes32(w, 7),
          storageRef: A.bytes32(w, 8),
          decision: Number(A.uint(w, 9)),
          authorityClass: AUTHORITY[Number(A.uint(w, 10))] || 'None',
          recordedAt: A.uint(w, 11),
          layout: 'v3'
        };
        if (w.length >= 14) {
          v3.governanceVersion = A.uint(w, 12);
          v3.agentImplementationVersion = A.bytes32(w, 13);
          v3.layout = 'v3-versioned';
        }
        return v3;
      }
      return {
        settlementDigest: A.bytes32(w, 0),
        companyId: A.uint(w, 1),
        obligationId: A.uint(w, 2),
        requestId: A.bytes32(w, 3),
        contextHash: A.bytes32(w, 4),
        policyVersion: A.bytes32(w, 5),
        decision: Number(A.uint(w, 6)),
        authorityClass: AUTHORITY[Number(A.uint(w, 7))] || 'None',
        recordedAt: A.uint(w, 8),
        layout: 'v2'
      };
    }).catch(function () { return null; });
  }

  /* The inner gate, asked of the mandate directly. `recordDenial` and a status-0 revert both surface
   * MandateRefused(bytes4) — a wrapper — so rendering that to a person would name the wrapper and not
   * the gate that actually fired. previewConsume is the read-only twin of consume and returns the
   * gate's own selector. */
  function previewConsume(spend) {
    var args = [String(spend.companyId), String(spend.mandateId), String(spend.expectedVersion),
      spend.asset, String(spend.amount), spend.recipient, spend.category, String(spend.timestamp)];
    return call(ADDR.MandateRegistry, S.authority.previewConsume, args).then(function (h) {
      var w = A.words(h);
      var ok = A.bool(w, 0);
      // A.words returns bare 64-character words; the selector is the first four bytes.
      var code = '0x' + w[1].replace(/^0x/, '').slice(0, 8);
      return { ok: ok, code: code, reason: ok ? null : nameOfSelector(code) };
    }).catch(function (e) {
      return { ok: null, code: null, reason: null, unavailable: e.message };
    });
  }

  function nameOfSelector(code) {
    var sig = ERROR_BY_SELECTOR[code];
    if (!sig) return { name: 'unknown', selector: code, args: [] };
    return { name: sig.slice(0, sig.indexOf('(')), selector: code, signature: sig };
  }

  /* How many times this company has settled to a payee. The autonomous class requires this to be
   * non-zero, so it is the second half of "may an agent act alone here" and belongs on screen. */
  function readPaidCount(moduleAddress, recipient) {
    return call(moduleAddress, S.authority.paidCount, [recipient])
      .then(function (h) { return A.uint(A.words(h), 0); })
      .catch(function () { return null; });
  }

  function readGovernancePending(governance, companyId) {
    if (!governance) return Promise.resolve(null);
    return call(governance, S.governance.pendingFounderOf, [String(companyId)])
      .then(function (h) {
        var addr = A.address(A.words(h), 0);
        return addr === '0x' + '0'.repeat(40) ? null : addr;
      }).catch(function () { return null; });
  }

  // ------------------------------------------------------------------ approval attempts

  /* An approval in v1 exists only as the calldata of a transaction that carried it. This decodes
   * the tuple back out of the transaction, so the console can show the exact bound action rather
   * than a description of one. */
  var APPROVAL_FIELDS = {
    v1: ['companyId', 'controlVersion', 'treasury', 'requestId', 'obligationId', 'recipient',
      'asset', 'amount', 'mandateId', 'mandateVersion', 'nonce', 'deadline'],
    v2: ['companyId', 'treasury', 'obligationId', 'requestId', 'recipient', 'asset', 'amount',
      'category', 'mandateId', 'mandateVersion', 'controlVersion', 'nonce', 'deadline']
  };

  var APPROVAL_SIG = {
    v1: 'approvalDigest((uint256,uint256,address,bytes32,uint256,address,address,uint256,uint256,uint256,uint256,uint256))',
    v2: 'approvalDigest((uint256,address,uint256,bytes32,address,address,uint256,bytes32,uint256,uint256,uint256,uint256,uint256))'
  };

  /* A refusal leaves two possible traces, and they are not the same trace: a reverting
   * `executePayment` (receipt status 0), or a successful `recordDenial` (receipt status 1) whose whole
   * purpose was to store the refusal as evidence. Reading the selector is what tells them apart —
   * receipt status alone would report a recorded denial as a settlement. */
  var CALL_SELECTORS = {};
  ['executePayment', 'recordDenial'].forEach(function (name) {
    Object.keys(APPROVAL_SIG).forEach(function (layout) {
      // 'approvalDigest((uint256,…,uint256))' → '((uint256,…,uint256)' → '(tuple,bytes)'
      var tuple = APPROVAL_SIG[layout].slice('approvalDigest'.length, -1);
      CALL_SELECTORS[A.topic(name + tuple + ',bytes)').slice(0, 10)] = name;
    });
  });

  function callName(input) {
    if (!input || input.length < 10) return null;
    return CALL_SELECTORS[input.slice(0, 10).toLowerCase()] || null;
  }

  /* Two tuple layouts exist. v1: companyId, controlVersion, treasury, requestId, obligationId,
   * recipient, asset, amount, mandateId, mandateVersion, nonce, deadline (12 words). v2 inserts
   * `category` after amount and moves controlVersion after mandateVersion (13 words). The word count
   * is the discriminator; decoding one as the other would read controlVersion where the treasury is. */
  function decodeApproval(input) {
    if (!input || input.length < 10 + 32 * 12) return null;
    var w = A.words('0x' + input.slice(10));
    // The call is executePayment(tuple, bytes), so the words after the tuple are the bytes offset,
    // its length and the signature — never part of the tuple. The deployment, not the word count,
    // decides which tuple layout applies.
    var isV2 = C.deployment === 'v2' || C.deployment === 'v3' || C.deployment === 'v4';
    if (isV2) {
      return {
        companyId: BigInt('0x' + w[0]),
        treasury: '0x' + w[1].slice(24),
        obligationId: BigInt('0x' + w[2]),
        requestId: '0x' + w[3],
        recipient: '0x' + w[4].slice(24),
        asset: '0x' + w[5].slice(24),
        amount: BigInt('0x' + w[6]),
        category: '0x' + w[7],
        mandateId: BigInt('0x' + w[8]),
        mandateVersion: BigInt('0x' + w[9]),
        controlVersion: BigInt('0x' + w[10]),
        nonce: BigInt('0x' + w[11]),
        deadline: BigInt('0x' + w[12]),
        layout: 'v2'
      };
    }
    if (w.length < 12) return null;
    return {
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
      deadline: BigInt('0x' + w[11]),
      category: null,
      layout: 'v1'
    };
  }

  function encodeApprovalCall(approval) {
    var layout = approval.layout === 'v2' ? 'v2' : 'v1';
    return A.encode(APPROVAL_SIG[layout], APPROVAL_FIELDS[layout].map(function (k) { return approval[k]; }));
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
    'InvalidWindow()',
    'RecipientCapExceeded(address,uint256,uint256)',
    'CategoryCapExceeded(bytes32,uint256,uint256)',
    'AssetCapExceeded(address,uint256,uint256)',
    'RecipientNotEstablished(address)',
    'ObligationNotControllerOriginated(uint256,address)',
    'CategoryMismatch(bytes32,bytes32)',
    'CompanyPaused(uint256)',
    'MandateRefused(bytes4)',
    'DenialWouldSucceed()',
    'VerificationFailed(bytes32,bytes32)',
    // v3
    'RecipientNotAllowed(address)',
    'CompanyClosed(uint256)',
    'UnknownParticipant(uint256)',
    'ParticipantTerminated(uint256)',
    'UnknownObligation(uint256)',
    'TreasuryUnderfunded(uint256,uint256)',
    'NotAgent(uint256)',
    'ZeroBeneficiary()',
    'ZeroAmount()'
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
        // 'executePayment' settles, 'recordDenial' reports a refusal the module already refused.
        call: callName(tx.input),
        approval: approval,
        digest: null,
        reason: null
      };
      if (!approval || !rc) return out;

      var jobs = [
        rpcCall('eth_call', [{
          from: tx.from, to: tx.to, data: encodeApprovalCall(approval)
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
        // Ask the mandate the same question directly, so a wrapper error can be resolved to its gate.
        // The timestamp is the refusing block's own, so a window that has since rolled over cannot
        // change the answer the contract gave at the time.
        jobs.push(rpcCall('eth_getBlockByNumber', [rc.blockNumber, false]).then(function (blk) {
          return previewConsume({
            companyId: approval.companyId,
            mandateId: approval.mandateId,
            expectedVersion: approval.mandateVersion,
            asset: approval.asset,
            amount: approval.amount,
            recipient: approval.recipient,
            category: approval.category || ('0x' + '0'.repeat(64)),
            timestamp: BigInt(blk.timestamp)
          });
        }).then(function (p) { out.preview = p; }).catch(function () { out.preview = null; }));
      }
      return Promise.all(jobs).then(function () { return out; });
    });
  }

  // ------------------------------------------------------------------ assembly

  function loadState(companyId) {
    var startedAt = Date.now();
    var cid = Number(companyId);
    if (!ADDR.CompanyRegistry) {
      var err = new Error('deployment “' + C.deployment + '” has no contracts recorded in web/js/config.js, so ' +
        'there is no address to read. The console will not guess one.');
      err.expected = true;
      err.code = 'no-addresses';
      return Promise.reject(err);
    }
    return head().then(function (block) {
      lastBlock = block;
      return readCompany(cid).then(function (company) {
        return Promise.all([
          readMandate(cid, company.balance),
          readObligations(cid),
          readAgents(cid, company.manifest),
          rpcCall('eth_getBlockByNumber', ['0x' + block.toString(16), false]),
          readSchedules(cid)
        ]).then(function (r) {
          var mandate = r[0], obligations = r[1], agents = r[2], blk = r[3], schedules = r[4];
          var chainTime = BigInt(blk.timestamp);
          var extraAddresses = [company.executionModule, company.treasury];
          return readEvents(C.deployBlock, block, extraAddresses).then(function (events) {
            var chainEvents = events.filter(function (e) { return belongsTo(e, company); });
            // Each run the manager materialised names its own obligation, so a schedule row can link
            // the debt a run created rather than inferring one from ordering. The event is the record;
            // nothing here is counted from `runsDone`.
            var runsBySchedule = {};
            chainEvents.forEach(function (e) {
              if (e.name !== 'ScheduleRan') return;
              var key = String(e.args.scheduleId);
              (runsBySchedule[key] = runsBySchedule[key] || []).push({
                runIndex: Number(e.args.runIndex),
                obligationId: e.args.obligationId,
                block: e.block,
                tx: e.tx
              });
            });
            schedules.rows.forEach(function (sc) {
              var runs = (runsBySchedule[String(sc.id)] || []).slice().sort(function (a, b) {
                return a.runIndex - b.runIndex;
              });
              sc.runs = runs;
              sc.lastRun = runs.length ? runs[runs.length - 1] : null;
            });
            return Promise.all([
              mandate ? readHeadroom(cid, mandate.mandateId, chainTime) : Promise.resolve(null),
              mandate ? readAuthorityClass(mandate.mandateId, mandate.perTxCap, chainTime) : Promise.resolve(null),
              readInstruments(cid, company.manifest.participationRegistry),
              readParticipants(company.manifest.participantRegistry, cid),
              readCompanyStatus(cid),
              readGovernancePending(company.manifest.governance, cid),
              Promise.all(obligations.map(function (o) {
                var jobs = [
                  readPaidCount(company.executionModule, o.beneficiary).then(function (n) { o.paidCount = n; })
                ];
                if (mandate) {
                  jobs.push(readAuthorityClass(mandate.mandateId, o.amount, chainTime).then(function (c) {
                    o.authorityClass = c.value;
                    o.authorityReason = c.reason || null;
                    o.authoritySupported = c.supported;
                  }));
                  jobs.push(previewConsume({
                    companyId: cid, mandateId: mandate.mandateId, expectedVersion: mandate.version,
                    asset: o.asset, amount: o.amount, recipient: o.beneficiary,
                    category: o.category || ('0x' + '0'.repeat(64)), timestamp: chainTime
                  }).then(function (p) { o.preview = p; }));
                  jobs.push(readAllowlist(mandate.mandateId, o.beneficiary).then(function (a) { o.allowlist = a; }));
                }
                return Promise.all(jobs);
              })),
              Promise.all(chainEvents.filter(function (e) {
                return e.name === 'PaymentSettled' || e.name === 'PaymentDenied';
              }).map(function (e) {
                var digest = e.args.approvalDigest;
                return readEvidence(company.manifest.evidenceRegistry, digest).then(function (ev) {
                  e.evidence = ev;
                });
              }))
            ]).then(function (m) {
              return {
                source: 'chain',
                readAt: new Date().toISOString(),
                elapsedMs: Date.now() - startedAt,
                block: block,
                chainTime: chainTime,
                company: company,
                mandate: mandate,
                headroom: m[0],
                perTxClass: m[1] ? m[1].value : null,
                perTxClassReason: m[1] ? m[1].reason || null : null,
                authoritySupported: m[1] ? m[1].supported : false,
                instruments: m[2],
                participants: m[3],
                companyStatus: m[4],
                pendingFounder: m[5],
                obligations: obligations,
                obligationCount: obligations.countAll,
                schedules: schedules.rows,
                schedulesSupported: schedules.supported,
                scheduleCount: schedules.countAll,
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
    callName: callName,
    decodeApproval: decodeApproval,
    decodeRevert: decodeRevert,
    previewConsume: previewConsume,
    nameOfSelector: nameOfSelector,
    readAllowlist: readAllowlist,
    bytes32Text: bytes32Text,
    roleName: roleName,
    readPaidCount: readPaidCount,
    totalSettled: totalSettled,
    signatures: S
  };
})();
