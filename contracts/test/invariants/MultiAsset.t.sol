// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {BaseTest} from "../base/BaseTest.sol";
import {MandateRegistry} from "../../src/MandateRegistry.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {TimeLib} from "../../src/libraries/TimeLib.sol";

/// @notice Drives `consume` across three assets, one of which the mandate does not cover.
/// @dev `consume` is module-only and the module is the only caller in production, so the handler
///      impersonates it. That is the unit under test: the cap matrix, not the caller gate.
contract MultiAssetHandler is Test {
    MandateRegistry public immutable mandates;
    uint256 public immutable companyId;
    address public immutable moduleAddr;
    MockERC20 public immutable usd;
    MockERC20 public immutable eur;
    MockERC20 public immutable uncovered;

    mapping(address asset => uint256 charged) public ghostChargedPerAsset;
    /// @dev The window each ghost total belongs to, so the invariant compares two numbers that are
    ///      about the same day rather than resetting a local guess at midnight.
    mapping(address asset => uint256 index) public ghostDayIndex;
    mapping(address asset => uint256 index) public ghostMonthIndex;
    mapping(address asset => uint256 amount) public ghostDayPerAsset;
    mapping(address asset => uint256 amount) public ghostMonthPerAsset;
    mapping(address asset => uint256 amount) public ghostMaxPaymentIn;
    uint256 public ghostCharges;
    uint256 public ghostUncoveredAttempts;
    /// @dev A successful charge in an uncovered asset, or one that exceeded a cap in force.
    uint256 public ghostBreaches;

    constructor(
        MandateRegistry mandates_,
        uint256 companyId_,
        address moduleAddr_,
        MockERC20 usd_,
        MockERC20 eur_,
        MockERC20 uncovered_
    ) {
        mandates = mandates_;
        companyId = companyId_;
        moduleAddr = moduleAddr_;
        usd = usd_;
        eur = eur_;
        uncovered = uncovered_;
    }

    function pay(uint256 assetSeed, uint256 amount) external {
        address asset = assetSeed % 3 == 0 ? address(usd) : assetSeed % 3 == 1 ? address(eur) : address(uncovered);
        amount = bound(amount, 1, 40e6);

        uint256 mandateId = mandates.currentMandateId(companyId);
        MandateRegistry.Mandate memory m = mandates.mandateOf(mandateId);
        MandateRegistry.AssetPolicy memory policy = mandates.assetPolicyOf(mandateId, asset);
        if (!policy.covered) ghostUncoveredAttempts++;

        // Roll the ghost windows BEFORE comparing, the way the contract rolls its counters before
        // charging: otherwise a charge on the first day after a roll is measured against yesterday.
        uint256 day = TimeLib.dayIndex(block.timestamp);
        uint256 month = TimeLib.monthIndex(block.timestamp);
        if (ghostDayIndex[asset] != day) {
            ghostDayIndex[asset] = day;
            ghostDayPerAsset[asset] = 0;
        }
        if (ghostMonthIndex[asset] != month) {
            ghostMonthIndex[asset] = month;
            ghostMonthPerAsset[asset] = 0;
        }

        vm.prank(moduleAddr);
        try mandates.consume(
            MandateRegistry.Spend({
                companyId: companyId,
                mandateId: mandateId,
                expectedVersion: m.version,
                asset: asset,
                amount: amount,
                recipient: address(0xBEEF),
                category: bytes32(0),
                timestamp: block.timestamp
            })
        ) {
            if (!policy.covered) ghostBreaches++;
            if (amount > policy.perTxCap) ghostBreaches++;
            if (ghostDayPerAsset[asset] + amount > policy.dailyCap) ghostBreaches++;
            if (ghostMonthPerAsset[asset] + amount > policy.monthlyCap) ghostBreaches++;

            if (amount > ghostMaxPaymentIn[asset]) ghostMaxPaymentIn[asset] = amount;
            ghostChargedPerAsset[asset] += amount;
            ghostDayPerAsset[asset] += amount;
            ghostMonthPerAsset[asset] += amount;
            ghostCharges++;
        } catch {}
    }

    /// @notice Roll the UTC windows so the daily and monthly caps can be re-earned.
    function warp(uint256 secondsForward) external {
        vm.warp(block.timestamp + bound(secondsForward, 0, 40 days));
    }
}

/// @notice Invariants of a multi-asset mandate: coverage gates the asset, caps are per asset, and the
///         per-asset counters are independent ledgers.
contract MultiAssetInvariantsTest is BaseTest {
    MockERC20 internal eur;
    MockERC20 internal gbp;
    uint256 internal multiMandate;
    MultiAssetHandler internal handler;

    function setUp() public override {
        super.setUp();
        eur = new MockERC20("tEUR8", "tEUR8", 6);
        gbp = new MockERC20("tGBP8", "tGBP8", 6);

        MandateRegistry.AssetCaps[] memory caps = new MandateRegistry.AssetCaps[](2);
        caps[0] = MandateRegistry.AssetCaps({asset: address(usd), perTxCap: 20e6, dailyCap: 50e6, monthlyCap: 100e6});
        caps[1] = MandateRegistry.AssetCaps({asset: address(eur), perTxCap: 8e6, dailyCap: 16e6, monthlyCap: 30e6});

        vm.prank(controllerA);
        multiMandate = mandates.reviseMulti(companyA, caps, 0, 20e6, validFrom, uint64(block.timestamp + 60 days));

        handler = new MultiAssetHandler(mandates, companyA, address(moduleA), usd, eur, gbp);
        targetContract(address(handler));

        bytes4[] memory selectors = new bytes4[](2);
        selectors[0] = MultiAssetHandler.pay.selector;
        selectors[1] = MultiAssetHandler.warp.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// @notice A payment in an asset the mandate does not cover never charges anything.
    function invariant_noUncoveredAssetIsEverCharged() public view {
        assertEq(handler.ghostBreaches(), 0, "a charge in an uncovered asset, or above a cap, slipped through");
        assertEq(mandates.spendOf(companyA, address(gbp)).daySpent, 0, "the uncovered asset has no spend");
        assertEq(mandates.spendOf(companyA, address(gbp)).monthSpent, 0);
        assertEq(
            mandates.assetPolicyOf(multiMandate, address(gbp)).covered, false, "coverage never appears by itself"
        );
    }

    /// @notice The counters are per asset and independent: each equals exactly what was charged in it.
    function invariant_perAssetCountersEqualTheirOwnCharges() public view {
        _assertWindow(address(usd));
        _assertWindow(address(eur));

        // Lifetime counters are asset-keyed and never reset: each equals its own charges exactly.
        assertEq(mandates.assetSpentOf(companyA, address(usd)), handler.ghostChargedPerAsset(address(usd)));
        assertEq(mandates.assetSpentOf(companyA, address(eur)), handler.ghostChargedPerAsset(address(eur)));
    }

    /// @dev One asset's window counters against the ghost for the SAME window: equal when the window
    ///      is current, zero when it has rolled. Bleed from another asset would show up as a mismatch.
    function _assertWindow(address asset) internal view {
        MandateRegistry.WindowSpend memory spend = mandates.spendOf(companyA, asset);
        uint256 ghostDay = handler.ghostDayIndex(asset) == spend.dayIndex ? handler.ghostDayPerAsset(asset) : 0;
        uint256 ghostMonth = handler.ghostMonthIndex(asset) == spend.monthIndex ? handler.ghostMonthPerAsset(asset) : 0;
        assertEq(spend.daySpent, ghostDay, "day counter is exactly this asset's charges in this day");
        assertEq(spend.monthSpent, ghostMonth, "month counter is exactly this asset's charges in this month");
    }

    /// @notice Each asset's own caps hold at the moment of the charge, independent of the other asset.
    function invariant_eachAssetStaysInsideItsOwnCaps() public view {
        MandateRegistry.AssetPolicy memory usdPolicy = mandates.assetPolicyOf(multiMandate, address(usd));
        MandateRegistry.AssetPolicy memory eurPolicy = mandates.assetPolicyOf(multiMandate, address(eur));

        // No cap changes in this handler, so the window totals must sit inside their own caps at
        // every instant — a bleed from one asset's counter into another's would break this.
        MandateRegistry.WindowSpend memory usdSpend = mandates.spendOf(companyA, address(usd));
        MandateRegistry.WindowSpend memory eurSpend = mandates.spendOf(companyA, address(eur));

        assertLe(usdSpend.daySpent, usdPolicy.dailyCap, "USD day spend inside USD's daily cap");
        assertLe(usdSpend.monthSpent, usdPolicy.monthlyCap, "USD month spend inside USD's monthly cap");
        assertLe(eurSpend.daySpent, eurPolicy.dailyCap, "EUR day spend inside EUR's daily cap");
        assertLe(eurSpend.monthSpent, eurPolicy.monthlyCap, "EUR month spend inside EUR's monthly cap");
        assertLe(handler.ghostMaxPaymentIn(address(usd)), usdPolicy.perTxCap, "no USD payment above its per-tx cap");
        assertLe(handler.ghostMaxPaymentIn(address(eur)), eurPolicy.perTxCap, "no EUR payment above its per-tx cap");
        assertEq(handler.ghostBreaches(), 0);
    }

    /// @notice A single-asset mandate is unchanged: its policy is its struct, and another asset is
    ///         refused exactly as before.
    function test_a_single_asset_mandate_keeps_its_old_semantics() public {
        vm.prank(controllerB);
        uint256 single = mandates.revise(companyB, address(usd), 20e6, 50e6, 100e6, validFrom, validUntil);

        MandateRegistry.Mandate memory m = mandates.mandateOf(single);
        MandateRegistry.AssetPolicy memory p = mandates.assetPolicyOf(single, address(usd));
        assertEq(p.perTxCap, m.perTxCap);
        assertEq(p.dailyCap, m.dailyCap);
        assertEq(p.monthlyCap, m.monthlyCap);
        assertEq(mandates.coveredAssets(single).length, 1);

        (bool ok, bytes4 code) = mandates.previewConsume(
            MandateRegistry.Spend({
                companyId: companyB,
                mandateId: single,
                expectedVersion: m.version,
                asset: address(eur),
                amount: 1e6,
                recipient: address(0xBEEF),
                category: bytes32(0),
                timestamp: block.timestamp
            })
        );
        assertFalse(ok);
        assertEq(code, MandateRegistry.MandateAssetMismatch.selector, "the v3 selector, unchanged");
    }

    /// @notice Adding coverage later broadens the mandate by exactly one asset, never duplicates one.
    function test_covered_assets_grow_by_one_and_only_one() public {
        assertEq(mandates.coveredAssets(multiMandate).length, 2);
        vm.prank(controllerA);
        mandates.coverAsset(
            multiMandate, MandateRegistry.AssetCaps({asset: address(gbp), perTxCap: 4e6, dailyCap: 4e6, monthlyCap: 4e6})
        );
        assertEq(mandates.coveredAssets(multiMandate).length, 3);
        assertEq(mandates.coveredAssets(multiMandate)[2], address(gbp));

        vm.prank(controllerA);
        mandates.coverAsset(
            multiMandate, MandateRegistry.AssetCaps({asset: address(gbp), perTxCap: 5e6, dailyCap: 5e6, monthlyCap: 5e6})
        );
        assertEq(mandates.coveredAssets(multiMandate).length, 3, "restating is not adding");
        assertEq(mandates.assetPolicyOf(multiMandate, address(gbp)).perTxCap, 5e6);
    }

    /// @notice Non-vacuity: the campaign must charge more than one asset, or independence proves
    ///         nothing. Deterministic, so it does not depend on the corpus the fuzzer picked.
    function test_both_covered_assets_are_charged() public {
        handler.pay(0, 5e6); // usd
        handler.pay(1, 5e6); // eur
        handler.pay(2, 5e6); // gbp: refused
        assertGt(handler.ghostChargedPerAsset(address(usd)), 0);
        assertGt(handler.ghostChargedPerAsset(address(eur)), 0);
        assertGt(handler.ghostUncoveredAttempts(), 0, "an uncovered attempt was made");
        assertEq(handler.ghostChargedPerAsset(address(gbp)), 0);
        assertEq(handler.ghostBreaches(), 0);

        invariant_noUncoveredAssetIsEverCharged();
        invariant_perAssetCountersEqualTheirOwnCharges();
        invariant_eachAssetStaysInsideItsOwnCaps();
    }
}
