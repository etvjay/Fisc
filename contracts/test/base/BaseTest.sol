// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {CompanyFactory} from "../../src/CompanyFactory.sol";
import {SystemBootstrap} from "../../src/libraries/SystemBootstrap.sol";
import {CompanyRegistry} from "../../src/CompanyRegistry.sol";
import {CompanyNFT} from "../../src/CompanyNFT.sol";
import {CompanyTreasury} from "../../src/CompanyTreasury.sol";
import {AgentIdentity} from "../../src/AgentIdentity.sol";
import {AppointmentRegistry} from "../../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../../src/MandateRegistry.sol";
import {ObligationManager} from "../../src/ObligationManager.sol";
import {ExecutionModule} from "../../src/ExecutionModule.sol";
import {FounderGovernance} from "../../src/FounderGovernance.sol";
import {ParticipantRegistry} from "../../src/ParticipantRegistry.sol";
import {ParticipationRegistry} from "../../src/ParticipationRegistry.sol";
import {EvidenceRegistry} from "../../src/EvidenceRegistry.sol";
import {AcquisitionManager} from "../../src/AcquisitionManager.sol";
import {PaymentApprovalLib} from "../../src/libraries/PaymentApprovalLib.sol";
import {TimeLib} from "../../src/libraries/TimeLib.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// @notice Shared fixture: one factory (shared registries), two companies, one funded treasury each.
abstract contract BaseTest is Test {
    CompanyFactory internal factory;
    CompanyRegistry internal registry;
    CompanyNFT internal nft;
    AgentIdentity internal agents;
    AppointmentRegistry internal appointments;
    MandateRegistry internal mandates;
    ObligationManager internal obligations;
    FounderGovernance internal governance;
    ParticipantRegistry internal participants;
    ParticipationRegistry internal participation;
    EvidenceRegistry internal evidence;
    AcquisitionManager internal acquisition;

    MockERC20 internal usd;

    // --- actors -------------------------------------------------------------
    uint256 internal controllerAKey = 0xA11CE;
    uint256 internal controllerBKey = 0xB0B;
    address internal controllerA;
    address internal controllerB;

    address internal agentOperator = makeAddr("agentOperator");
    address internal agentKeyA = makeAddr("agentKeyA"); // execution key for company A
    address internal agentKeyB = makeAddr("agentKeyB");

    address internal contractor = makeAddr("contractor");
    address internal attacker = makeAddr("attacker");

    // --- company A world ----------------------------------------------------
    uint256 internal companyA;
    uint256 internal tokenA;
    CompanyTreasury internal treasuryA;
    ExecutionModule internal moduleA;
    uint256 internal agentIdA;
    uint256 internal mandateA;
    uint256 internal nonceCursor;

    // --- company B world ----------------------------------------------------
    uint256 internal companyB;
    uint256 internal tokenB;
    CompanyTreasury internal treasuryB;
    ExecutionModule internal moduleB;
    uint256 internal agentIdB;
    uint256 internal mandateB;

    // --- mandate defaults ---------------------------------------------------
    uint256 internal constant PER_TX_CAP = 20e6;
    uint256 internal constant DAILY_CAP = 50e6;
    uint256 internal constant MONTHLY_CAP = 100e6;
    uint64 internal validFrom;
    uint64 internal validUntil;

    function setUp() public virtual {
        vm.warp(1_767_225_600); // 2026-01-01T00:00:00Z, a clean UTC window boundary

        controllerA = vm.addr(controllerAKey);
        controllerB = vm.addr(controllerBKey);

        SystemBootstrap.Set memory set;
        factory = CompanyFactory(SystemBootstrap.complete(set).factory);
        acquisition = AcquisitionManager(set.acquisition);
        registry = factory.registry();
        nft = factory.nft();
        agents = factory.agents();
        appointments = factory.appointments();
        mandates = factory.mandates();
        obligations = factory.obligations();
        governance = factory.governance();
        participants = factory.participants();
        participation = factory.participation();
        evidence = factory.evidence();

        usd = new MockERC20("tUSD8", "tUSD8", 6);

        // --- company A
        address tA;
        address mA;
        (companyA, tokenA, tA, mA) = factory.createCompany("Northstar Labs", controllerA);
        treasuryA = CompanyTreasury(payable(tA));
        moduleA = ExecutionModule(mA);

        // --- company B
        address tB;
        address mB;
        (companyB, tokenB, tB, mB) = factory.createCompany("Orbit Metals", controllerB);
        treasuryB = CompanyTreasury(payable(tB));
        moduleB = ExecutionModule(mB);

        // --- agents & appointments
        vm.prank(agentOperator);
        agentIdA = agents.register(agentOperator);
        vm.prank(agentOperator);
        agentIdB = agents.register(agentOperator);

        vm.prank(controllerA);
        appointments.appoint(companyA, agentIdA, agentKeyA);
        vm.prank(controllerB);
        appointments.appoint(companyB, agentIdB, agentKeyB);

        // --- mandates
        validFrom = uint64(block.timestamp);
        validUntil = uint64(block.timestamp + 30 days);
        vm.prank(controllerA);
        mandateA = mandates.issue(companyA, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, validUntil);
        vm.prank(controllerB);
        mandateB = mandates.issue(companyB, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, validUntil);

        // --- funding
        usd.mint(address(treasuryA), 100e6);
        usd.mint(address(treasuryB), 100e6);
    }

    // ------------------------------------------------------------------ helpers

    /// @dev Build an approval bound to current company A state. `amount` is the payment size.
    function _approvalA(uint256 obligationId, bytes32 requestId, address recipient, uint256 amount)
        internal
        returns (PaymentApprovalLib.PaymentApproval memory approval)
    {
        approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyA,
            controlVersion: registry.controlVersion(companyA),
            treasury: address(treasuryA),
            requestId: requestId,
            obligationId: obligationId,
            recipient: recipient,
            asset: address(usd),
            amount: amount,
            category: bytes32(0),
            mandateId: mandateA,
            mandateVersion: mandates.mandateOf(mandateA).version,
            nonce: _nextNonce(),
            deadline: block.timestamp + 1 hours
        });
    }

    function _nextNonce() internal returns (uint256) {
        return nonceCursor++;
    }

    /// @dev Propose + approve an obligation for company A and return its id.
    function _obligationA(bytes32 requestId, address recipient, uint256 amount) internal returns (uint256 id) {
        vm.prank(controllerA);
        id = obligations.propose(companyA, requestId, recipient, address(usd), amount);
        vm.prank(controllerA);
        obligations.approve(id);
    }

    /// @dev Full happy-path settlement for company A. Returns the digest that was verified.
    function _settleA(bytes32 requestId, address recipient, uint256 amount) internal returns (bytes32 digest) {
        uint256 id = _obligationA(requestId, recipient, amount);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, recipient, amount);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.prank(agentKeyA);
        digest = moduleA.executePayment(approval, sig);
    }

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _requestId(string memory label) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(label));
    }
}
