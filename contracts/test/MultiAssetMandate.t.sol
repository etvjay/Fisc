// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

/// @notice Multi-asset mandates: one mandate, several assets, caps per asset.
/// @dev The compatibility claim is tested as hard as the new behaviour: a single-asset mandate must
///      behave exactly as before, including the error it raises for the wrong asset and the nesting
///      rule for its bands.
contract MultiAssetMandateTest is BaseV2 {
    MockERC20 internal eur;
    MockERC20 internal gbp;

    uint256 internal multiMandate;

    function setUp() public override {
        super.setUp();
        eur = new MockERC20("tEUR8", "tEUR8", 6);
        gbp = new MockERC20("tGBP8", "tGBP8", 6);
        eur.mint(address(treasuryA), 100e6);
        gbp.mint(address(treasuryA), 100e6);

        // Company A's mandate spans USD (primary), EUR and GBP, with different caps per asset.
        MandateRegistry.AssetCaps[] memory caps = new MandateRegistry.AssetCaps[](3);
        caps[0] = MandateRegistry.AssetCaps({asset: address(usd), perTxCap: 20e6, dailyCap: 50e6, monthlyCap: 100e6});
        caps[1] = MandateRegistry.AssetCaps({asset: address(eur), perTxCap: 10e6, dailyCap: 20e6, monthlyCap: 40e6});
        caps[2] = MandateRegistry.AssetCaps({asset: address(gbp), perTxCap: 5e6, dailyCap: 10e6, monthlyCap: 20e6});

        vm.prank(controllerA);
        multiMandate = mandates.reviseMulti(
            companyA, caps, AUTONOMOUS_LIMIT, CONDITIONAL_LIMIT, uint64(block.timestamp), uint64(block.timestamp + 60 days)
        );
        mandateA = multiMandate;
    }

    // ------------------------------------------------------------------ helpers

    function _obligationIn(address asset, bytes32 requestId, address recipient, uint256 amount)
        internal
        returns (uint256 id)
    {
        vm.prank(controllerA);
        id = obligations.propose(companyA, requestId, recipient, asset, amount, CATEGORY_COMP);
        vm.prank(controllerA);
        obligations.approve(id);
    }

    function _payIn(address asset, uint256 signerKey, uint256 amount, address recipient, string memory label)
        internal
        returns (bytes32 digest)
    {
        bytes32 requestId = _requestId(label);
        uint256 id = _obligationIn(asset, requestId, recipient, amount);
        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyA,
            treasury: address(treasuryA),
            obligationId: id,
            requestId: requestId,
            recipient: recipient,
            asset: asset,
            amount: amount,
            category: CATEGORY_COMP,
            mandateId: mandateA,
            mandateVersion: mandates.mandateOf(mandateA).version,
            controlVersion: registry.controlVersion(companyA),
            nonce: nonceCursor++,
            deadline: block.timestamp + 1 hours
        });
        bytes memory sig = _sign(signerKey, moduleA.approvalDigest(approval));
        vm.prank(execKey);
        digest = moduleA.executePayment(approval, sig);
    }

    function _expectRefusedIn(address asset, uint256 amount, string memory label, bytes memory reason) internal {
        bytes32 requestId = _requestId(label);
        uint256 id = _obligationIn(asset, requestId, contractor, amount);
        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyA,
            treasury: address(treasuryA),
            obligationId: id,
            requestId: requestId,
            recipient: contractor,
            asset: asset,
            amount: amount,
            category: CATEGORY_COMP,
            mandateId: mandateA,
            mandateVersion: mandates.mandateOf(mandateA).version,
            controlVersion: registry.controlVersion(companyA),
            nonce: nonceCursor++,
            deadline: block.timestamp + 1 hours
        });
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.prank(execKey);
        vm.expectRevert(reason);
        moduleA.executePayment(approval, sig);
    }

    function _spend(address asset, address recipient, uint256 amount, uint256 mandateId)
        internal
        view
        returns (MandateRegistry.Spend memory)
    {
        return MandateRegistry.Spend({
            companyId: companyA,
            mandateId: mandateId,
            expectedVersion: mandates.mandateOf(mandateId).version,
            asset: asset,
            amount: amount,
            recipient: recipient,
            category: CATEGORY_COMP,
            timestamp: block.timestamp
        });
    }

    // ------------------------------------------------------------------ shape

    /// @notice One mandate, three assets, three policies; the primary is the one `mandateOf` reports.
    function test_one_mandate_covers_several_assets() public {
        MandateRegistry.Mandate memory m = mandates.mandateOf(multiMandate);
        assertEq(m.asset, address(usd), "the primary asset is unchanged in the struct");
        assertEq(m.perTxCap, 20e6, "the struct's caps are the primary's");

        address[] memory covered = mandates.coveredAssets(multiMandate);
        assertEq(covered.length, 3);
        assertEq(covered[0], address(usd));
        assertEq(covered[1], address(eur));
        assertEq(covered[2], address(gbp));

        MandateRegistry.AssetPolicy memory eurPolicy = mandates.assetPolicyOf(multiMandate, address(eur));
        assertTrue(eurPolicy.covered);
        assertEq(eurPolicy.perTxCap, 10e6);
        assertEq(eurPolicy.dailyCap, 20e6);
        assertEq(eurPolicy.monthlyCap, 40e6);

        assertTrue(mandates.isAssetCovered(multiMandate, address(gbp)));
        assertFalse(mandates.isAssetCovered(multiMandate, address(0xDEAD)), "nothing else is covered");
    }

    /// @notice A single-asset mandate's policy mirrors its struct fields exactly: the old shape is
    ///         not re-derived, it is the same numbers in two places.
    function test_a_single_asset_mandate_policy_mirrors_its_fields() public {
        uint256 c = _freshCompany();
        vm.prank(controllerB);
        uint256 single = mandates.issue(c, address(usd), 7e6, 9e6, 11e6, validFrom, validUntil);

        MandateRegistry.Mandate memory m = mandates.mandateOf(single);
        MandateRegistry.AssetPolicy memory p = mandates.assetPolicyOf(single, address(usd));
        assertTrue(p.covered);
        assertEq(p.perTxCap, m.perTxCap);
        assertEq(p.dailyCap, m.dailyCap);
        assertEq(p.monthlyCap, m.monthlyCap);
        assertEq(mandates.coveredAssets(single).length, 1);
    }

    // --------------------------------------------------------------- payment

    /// @notice A payment in the secondary asset settles, is charged to that asset's counter alone.
    function test_a_payment_in_a_covered_asset_settles() public {
        _payIn(address(eur), controllerAKey, 4e6, contractor, "eur-1");

        assertEq(eur.balanceOf(contractor), 4e6);
        assertEq(usd.balanceOf(contractor), 0, "the mandate did not pay in USD");
        assertEq(mandates.spendOf(companyA, address(eur)).daySpent, 4e6);
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 0, "USD's counter is untouched");
    }

    /// @notice An asset the mandate does not cover is refused before any cap is consulted, and the
    ///         read-only twin reports the same gate.
    function test_an_uncovered_asset_is_refused() public {
        // Above the autonomous band so the refusal that lands is the asset gate, not the signer gate.
        _expectRefusedIn(
            address(0xA55E7),
            3e6,
            "uncovered",
            abi.encodeWithSelector(MandateRegistry.MandateAssetMismatch.selector, multiMandate, address(usd), address(0xA55E7))
        );

        (bool ok, bytes4 code) = mandates.previewConsume(_spend(address(0xA55E7), contractor, 3e6, multiMandate));
        assertFalse(ok);
        assertEq(code, MandateRegistry.MandateAssetMismatch.selector);

        vm.expectRevert(
            abi.encodeWithSelector(MandateRegistry.MandateAssetMismatch.selector, multiMandate, address(usd), address(0xA55E7))
        );
        mandates.headroomFor(companyA, multiMandate, address(0xA55E7), block.timestamp);
    }

    /// @notice Caps are per asset: EUR's per-tx cap of 10 refuses 11, while USD's 20 still allows it.
    function test_per_tx_cap_is_per_asset() public {
        _expectRefusedIn(
            address(eur), 11e6, "eur-tx", abi.encodeWithSelector(MandateRegistry.PerTxCapExceeded.selector, 11e6, 10e6)
        );
        _payIn(address(usd), controllerAKey, 11e6, contractor, "usd-tx");
        assertEq(usd.balanceOf(contractor), 11e6);
    }

    /// @notice Counters are independent per asset: spending USD to its daily cap leaves EUR whole.
    function test_daily_counters_are_independent_per_asset() public {
        _payIn(address(usd), controllerAKey, 20e6, contractor, "usd-d1");
        _payIn(address(usd), controllerAKey, 20e6, contractor, "usd-d2");
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 40e6);

        // USD's daily cap is 50: a third 20 payment would cross it.
        _expectRefusedIn(
            address(usd), 20e6, "usd-d3", abi.encodeWithSelector(MandateRegistry.DailyCapExceeded.selector, 60e6, 50e6)
        );

        // EUR is untouched by that pressure and still pays up to its own 20 cap.
        _payIn(address(eur), controllerAKey, 10e6, contractor, "eur-d1");
        assertEq(mandates.spendOf(companyA, address(eur)).daySpent, 10e6);
        assertEq(eur.balanceOf(contractor), 10e6);
    }

    /// @notice The monthly window is also per asset and rolls for each independently.
    function test_monthly_caps_are_per_asset_and_roll_independently() public {
        // EUR: per-tx 10, daily 20, monthly 40. Four payments over two days fill the month exactly.
        _payIn(address(eur), controllerAKey, 10e6, contractor, "eur-m1");
        _payIn(address(eur), controllerAKey, 10e6, contractor, "eur-m2");
        vm.warp(block.timestamp + 1 days);
        _payIn(address(eur), controllerAKey, 10e6, contractor, "eur-m3");
        _payIn(address(eur), controllerAKey, 10e6, contractor, "eur-m4");
        assertEq(mandates.spendOf(companyA, address(eur)).monthSpent, 40e6);

        vm.warp(block.timestamp + 1 days);
        _expectRefusedIn(
            address(eur), 10e6, "eur-m5", abi.encodeWithSelector(MandateRegistry.MonthlyCapExceeded.selector, 50e6, 40e6)
        );

        // GBP has its own monthly bucket, still empty, and pays while EUR is exhausted.
        _payIn(address(gbp), controllerAKey, 5e6, contractor, "gbp-m1");
        assertEq(gbp.balanceOf(contractor), 5e6);
    }

    /// @notice Headroom reads the asset's own policy.
    function test_headroom_for_reports_the_assets_policy() public {
        _payIn(address(eur), controllerAKey, 6e6, contractor, "eur-h1");

        (uint256 daily, uint256 monthly) = mandates.headroomFor(companyA, multiMandate, address(eur), block.timestamp);
        assertEq(daily, 14e6, "eur daily cap 20 minus 6");
        assertEq(monthly, 34e6, "eur monthly cap 40 minus 6");

        (daily, monthly) = mandates.headroom(companyA, multiMandate, block.timestamp);
        assertEq(daily, 50e6, "the old accessor still reports the primary asset");
        assertEq(monthly, 100e6);
    }

    /// @notice The authority bands are mandate-wide: a small EUR payment is still Autonomous.
    function test_authority_bands_apply_across_assets() public {
        assertEq(
            uint8(mandates.authorityClass(multiMandate, 2e6, block.timestamp)),
            uint8(MandateRegistry.AuthorityClass.Autonomous)
        );
        assertEq(
            uint8(mandates.authorityClass(multiMandate, 9e6, block.timestamp)),
            uint8(MandateRegistry.AuthorityClass.Conditional),
            "EUR's per-tx cap does not shrink the band; the class is about the amount"
        );
    }

    // ---------------------------------------------------------- lifecycle/add

    /// @notice Covering a new asset later works, and adds only that asset's authority.
    function test_cover_asset_extends_the_mandate() public {
        vm.prank(controllerA);
        mandates.coverAsset(
            multiMandate, MandateRegistry.AssetCaps({asset: address(gbp), perTxCap: 6e6, dailyCap: 12e6, monthlyCap: 24e6})
        );
        // Restating (not adding) keeps the count and changes the caps.
        assertEq(mandates.coveredAssets(multiMandate).length, 3);
        assertEq(mandates.assetPolicyOf(multiMandate, address(gbp)).perTxCap, 6e6);

        vm.prank(controllerA);
        mandates.coverAsset(
            multiMandate, MandateRegistry.AssetCaps({asset: address(0xFEE), perTxCap: 1e6, dailyCap: 1e6, monthlyCap: 1e6})
        );
        assertEq(mandates.coveredAssets(multiMandate).length, 4);
        assertTrue(mandates.isAssetCovered(multiMandate, address(0xFEE)));
    }

    /// @notice Covering an asset is a change of authority, so it advances the control epoch: an
    ///         approval signed a moment earlier is stale.
    function test_covering_an_asset_bumps_the_control_epoch() public {
        uint256 before = registry.controlVersion(companyA);
        vm.prank(controllerA);
        mandates.coverAsset(
            multiMandate, MandateRegistry.AssetCaps({asset: address(gbp), perTxCap: 1e6, dailyCap: 1e6, monthlyCap: 1e6})
        );
        assertEq(registry.controlVersion(companyA), before + 1);
    }

    function test_only_the_controller_can_cover_an_asset() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.NotController.selector, companyA));
        mandates.coverAsset(
            multiMandate, MandateRegistry.AssetCaps({asset: address(gbp), perTxCap: 1e6, dailyCap: 1e6, monthlyCap: 1e6})
        );
    }

    /// @notice A revision re-states the policy: only the asset the revision names stays covered.
    ///         Coverage does not survive a revision silently.
    function test_a_revision_narrows_coverage_to_the_asset_it_names() public {
        vm.prank(controllerA);
        uint256 revised = mandates.revise(
            companyA, address(usd), 20e6, 50e6, 100e6, AUTONOMOUS_LIMIT, CONDITIONAL_LIMIT, validFrom, validUntil
        );
        assertEq(mandates.coveredAssets(revised).length, 1);
        assertTrue(mandates.isAssetCovered(revised, address(usd)));
        assertFalse(mandates.isAssetCovered(revised, address(eur)), "the new mandate covers only what it names");
    }

    // ------------------------------------------------------------- validation

    /// @notice A company with no mandate yet can be issued one across several assets at once.
    function test_issue_multi_on_a_fresh_company() public {
        uint256 c = _freshCompany();

        MandateRegistry.AssetCaps[] memory caps = new MandateRegistry.AssetCaps[](2);
        caps[0] = MandateRegistry.AssetCaps({asset: address(usd), perTxCap: 5e6, dailyCap: 5e6, monthlyCap: 5e6});
        caps[1] = MandateRegistry.AssetCaps({asset: address(eur), perTxCap: 3e6, dailyCap: 3e6, monthlyCap: 3e6});

        vm.prank(controllerB);
        uint256 id = mandates.issueMulti(c, caps, 0, 1e6, validFrom, validUntil);

        assertEq(mandates.coveredAssets(id).length, 2);
        assertEq(mandates.currentMandateId(c), id);
        assertEq(mandates.mandateOf(id).asset, address(usd), "the first asset is primary");
    }

    function _freshCompany() internal returns (uint256 companyId) {
        vm.prank(controllerB);
        (companyId,,,) = factory.createCompany("Third Co", controllerB);
    }

    function test_issue_multi_rejects_bad_asset_sets() public {
        MandateRegistry.AssetCaps[] memory one = new MandateRegistry.AssetCaps[](1);
        one[0] = MandateRegistry.AssetCaps({asset: address(usd), perTxCap: 1e6, dailyCap: 1e6, monthlyCap: 1e6});

        MandateRegistry.AssetCaps[] memory dup = new MandateRegistry.AssetCaps[](2);
        dup[0] = one[0];
        dup[1] = one[0];

        MandateRegistry.AssetCaps[] memory zero = new MandateRegistry.AssetCaps[](1);
        zero[0] = MandateRegistry.AssetCaps({asset: address(0), perTxCap: 1e6, dailyCap: 1e6, monthlyCap: 1e6});

        MandateRegistry.AssetCaps[] memory tooMany = new MandateRegistry.AssetCaps[](9);
        for (uint256 i = 0; i < 9; i++) {
            tooMany[i] = MandateRegistry.AssetCaps({
                asset: address(uint160(0x1000 + i)),
                perTxCap: 1e6,
                dailyCap: 1e6,
                monthlyCap: 1e6
            });
        }

        uint256 c = _freshCompany();
        vm.startPrank(controllerB);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.DuplicateAsset.selector, address(usd)));
        mandates.issueMulti(c, dup, 0, 0, validFrom, validUntil);

        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.ZeroAsset.selector));
        mandates.issueMulti(c, zero, 0, 0, validFrom, validUntil);

        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.TooManyAssets.selector, 9, 8));
        mandates.issueMulti(c, tooMany, 0, 0, validFrom, validUntil);

        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.InvalidAssetBands.selector, 5e6, 4e6));
        mandates.issueMulti(c, one, 5e6, 4e6, validFrom, validUntil);
        vm.stopPrank();
    }

    /// @notice The v1/v2 nesting rule is unchanged for the single-asset entry points.
    function test_single_asset_nesting_rule_is_unchanged() public {
        vm.prank(controllerB);
        vm.expectRevert(
            abi.encodeWithSelector(MandateRegistry.InvalidAuthorityBands.selector, 0, uint256(30e6), uint256(20e6))
        );
        mandates.revise(companyB, address(usd), 20e6, 50e6, 100e6, 0, 30e6, validFrom, validUntil);
    }
}
