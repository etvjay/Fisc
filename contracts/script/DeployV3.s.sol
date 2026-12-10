// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {CompanyFactory} from "../src/CompanyFactory.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {SystemBootstrap} from "../src/libraries/SystemBootstrap.sol";
import {AcquisitionManager} from "../src/AcquisitionManager.sol";

/// @title DeployV3
/// @notice Deploys the v3 set, or finishes one that already started, and creates the configured companies.
/// @dev Usage:
///        CHAIN_PROFILE=aevm-testnet forge script script/DeployV3.s.sol \
///            --rpc-url $RPC --broadcast --legacy [--verify]
///
///      Two properties matter more than the addresses it prints.
///
///      1. It refuses before it spends. The remaining work is measured by deploying it in a discarded
///         local frame, converted to native token at the configured gas price with a 20% margin, and
///         compared against what the deployer holds. A shortfall reverts naming the balance, the
///         requirement and the gap. On Aevum the set cost ~25.75M gas against a 0.0131 tQDAY
///         balance; that refusal is worth more than seven contracts and an empty wallet.
///
///      2. It resumes from chain state, not from an artifact. Modules are created at consecutive
///         nonces in a fixed order, so each one has a computable address; presence is decided by
///         reading code at that address. The checkpoint file holds the anchor nonce and a readable
///         record, but the chain decides. A set that disagrees with itself — a factory whose body
///         and modules do not match, or a hole in the sequence — is refused rather than wired on top.
///
///      `--legacy` is required: the chain rejects dynamic-fee transactions.
contract DeployV3 is Script {
    error InsufficientDeployBudget(address deployer, uint256 balance, uint256 required, uint256 shortfall);
    error ChainProfileMismatch(uint256 expected, uint256 actual);
    error SequenceHole(uint256 index, string which, address at);
    error FactoryWithoutModules(string which);
    error AnchorDisagrees(string which, address fromChain, address recorded);

    uint256 internal constant MAX_COMPANIES = 16;
    uint256 internal constant BUDGET_MARGIN_BPS = 12_000;
    uint256 internal constant TX_INTRINSIC = 21_000;
    uint256 internal constant SLOTS = 12; // ten modules, the factory, then the acquisition manager
    uint256 internal constant FACTORY_SLOT = 10;
    uint256 internal constant WIRING_CALLS = 5;

    struct Cfg {
        string profile;
        string companiesJson;
        string checkpointPath;
        uint256 deployerKey;
        address deployer;
        uint256 gasPriceWei;
        uint256 companyCount;
    }

    /// @dev How far back to look for the anchor when the checkpoint file is absent. A fresh run
    ///      needs one; a resumed one is anchored one slot per contract already landed.
    uint256 internal constant NONCE_LOOKBACK = 256;

    function run() external {
        Cfg memory cfg = _config();
        address[SLOTS] memory addresses;
        bool[SLOTS] memory present;

        uint256 anchor = _anchor(cfg, addresses, present);
        uint256 landed = _landed(present);

        _refuseIncoherent(addresses, present, landed);

        SystemBootstrap.Set memory known = _known(addresses, present);

        console2.log("profile     ", cfg.profile);
        console2.log("chainId     ", block.chainid);
        console2.log("deployer    ", cfg.deployer);
        console2.log("balance     ", cfg.deployer.balance);
        console2.log("gas price   ", cfg.gasPriceWei);
        console2.log("anchor nonce", anchor);
        console2.log("on chain    ", landed);
        console2.log("remaining   ", SLOTS - landed);

        uint256 estimate = _measure(known, cfg);
        _assertBudget(cfg, estimate);
        console2.log("gas needed  ", estimate);
        console2.log("gas worth   ", (estimate * cfg.gasPriceWei));

        if (vm.envOr("DEPLOY_DRY_RUN", false)) {
            console2.log("dry run: budget approved, nothing broadcast");
            return;
        }

        uint256 nonceBefore = vm.getNonce(cfg.deployer);
        uint256 companiesBefore = landed == SLOTS ? CompanyRegistry(known.registry).companyCount() : 0;

        vm.startBroadcast(cfg.deployerKey);
        SystemBootstrap.Set memory done = SystemBootstrap.complete(known);
        _save(cfg.checkpointPath, anchor, done);
        uint256[] memory ids = _createCompanies(done, cfg);
        vm.stopBroadcast();

        _verify(done, ids, cfg);
        _report(done);

        uint256 after_ = vm.getNonce(cfg.deployer);
        uint256 budget = (SLOTS - landed) + WIRING_CALLS + (cfg.companyCount - companiesBefore);
        console2.log("nonce after ", after_);
        console2.log("txs allowed ", budget);
        require(after_ <= nonceBefore + budget, "unexpected extra transactions");
    }

    // ---------------------------------------------------------------- configuration

    function _config() private view returns (Cfg memory cfg) {
        cfg.profile = vm.envOr("CHAIN_PROFILE", string("local-anvil"));
        string memory chainJson = vm.readFile("./script/config/chain.json");
        cfg.companiesJson = vm.readFile("./script/config/companies.json");

        uint256 expectedChainId = vm.parseJsonUint(chainJson, string.concat(".chains.", cfg.profile, ".chainId"));
        if (block.chainid != expectedChainId) revert ChainProfileMismatch(expectedChainId, block.chainid);

        string memory keyName = vm.parseJsonString(chainJson, string.concat(".chains.", cfg.profile, ".deployerKeyEnv"));
        cfg.deployerKey = vm.envUint(keyName);
        cfg.deployer = vm.addr(cfg.deployerKey);

        cfg.gasPriceWei = vm.envOr(
            "DEPLOY_GAS_PRICE_WEI", vm.parseJsonUint(chainJson, string.concat(".chains.", cfg.profile, ".gasPriceWei"))
        );
        require(cfg.gasPriceWei > 0, "gasPriceWei missing from chain.json");

        cfg.companyCount = vm.parseJsonUint(cfg.companiesJson, string.concat(".profiles.", cfg.profile, ".count"));
        require(cfg.companyCount <= MAX_COMPANIES, "company count out of range");

        cfg.checkpointPath = string.concat("../deployments/v3-", vm.toString(block.chainid), ".json");
    }

    // ---------------------------------------------------------------- discovery

    /// @dev Finds the anchor nonce, in order of authority: an explicit `V3_START_NONCE`, the
    ///      checkpoint file, then a backward scan that treats a contiguous run of code-bearing
    ///      addresses immediately below the deployer's nonce as the set. On a partial run nothing
    ///      was checkpointed — the run died before it could write — so the scan is the only source,
    ///      which is why it has to work on the first retry rather than only after a clean finish.
    function _anchor(Cfg memory cfg, address[SLOTS] memory addresses, bool[SLOTS] memory present)
        private
        view
        returns (uint256 anchor)
    {
        uint256 nonce = vm.getNonce(cfg.deployer);

        uint256 explicit = vm.envOr("V3_START_NONCE", uint256(0));
        if (explicit != 0) {
            _fill(cfg.deployer, explicit, addresses, present);
            return explicit;
        }

        // The recorded anchor is trusted on presence of the key, not on its value: a first deploy
        // legitimately starts at nonce 0, and treating 0 as "absent" redeploys the whole set.
        if (vm.exists(cfg.checkpointPath)) {
            string memory json = vm.readFile(cfg.checkpointPath);
            if (vm.keyExistsJson(json, ".startNonce")) {
                uint256 recorded = vm.parseJsonUint(json, ".startNonce");
                _fill(cfg.deployer, recorded, addresses, present);
                if (_landed(present) == 0 || _isPrefix(present, _landed(present))) {
                    _assertAnchorMatches(json, addresses, present);
                    return recorded;
                }
            }
        }

        // No usable anchor: find the set in the nonce stream. Scanning downward means the most
        // recent deployment wins, so a resume can never adopt an older set that sits further back.
        uint256 lowest = nonce > NONCE_LOOKBACK ? nonce - NONCE_LOOKBACK : 0;
        for (uint256 cursor = nonce + 1; cursor > lowest;) {
            --cursor;
            _fill(cfg.deployer, cursor, addresses, present);
            uint256 landed = _landed(present);
            if (landed == 0) {
                if (cursor == lowest) break;
                continue;
            }
            // Position alone is ambiguous: a contiguous run of four code-bearing addresses looks
            // the same whether it is the head of the set or its tail. Only a CompanyRegistry answers
            // `deployer()` with the deploying account, so that is what identifies slot 0.
            if (!_looksLikeRegistry(addresses[0], cfg.deployer)) {
                if (cursor == lowest) break;
                continue;
            }
            if (landed == SLOTS) return cursor;
            // A run that died before finishing consumed exactly as many nonces as it landed.
            if (_isPrefix(present, landed) && nonce == cursor + landed) return cursor;
            if (cursor == lowest) break;
        }

        _fill(cfg.deployer, nonce, addresses, present);
        return nonce;
    }

    /// @dev The file records what the last run believed. If the chain no longer agrees, the file is
    ///      stale and silently trusting it would deploy a second set beside the first.
    function _assertAnchorMatches(string memory json, address[SLOTS] memory addresses, bool[SLOTS] memory present)
        private
        view
    {
        for (uint256 i = 0; i < SLOTS; ++i) {
            if (!present[i]) continue;
            address recorded = _recorded(json, i);
            if (recorded != address(0) && recorded != addresses[i]) {
                revert AnchorDisagrees(_name(i), addresses[i], recorded);
            }
        }
    }

    function _recorded(string memory json, uint256 i) private view returns (address) {
        if (i == 0) return _keyAddress(json, ".registry");
        if (i == 1) return _keyAddress(json, ".nft");
        if (i == 2) return _keyAddress(json, ".governance");
        if (i == 3) return _keyAddress(json, ".agents");
        if (i == 4) return _keyAddress(json, ".appointments");
        if (i == 5) return _keyAddress(json, ".mandates");
        if (i == 6) return _keyAddress(json, ".obligations");
        if (i == 7) return _keyAddress(json, ".participants");
        if (i == 8) return _keyAddress(json, ".participation");
        if (i == 9) return _keyAddress(json, ".evidence");
        if (i == FACTORY_SLOT) return _keyAddress(json, ".factory");
        return _keyAddress(json, ".acquisition");
    }

    function _keyAddress(string memory json, string memory key) private view returns (address) {
        if (!vm.keyExistsJson(json, key)) return address(0);
        return vm.parseJsonAddress(json, key);
    }

    /// @dev Identifies slot 0. `deployer()` alone is not enough — CompanyNFT, FounderGovernance and
    ///      the ExecutionModule all answer it too, so probing only that matches any address in the
    ///      middle of the sequence. `companyCount()` belongs to the registry alone.
    function _looksLikeRegistry(address at, address deployer) private view returns (bool) {
        if (at.code.length == 0) return false;
        if (!_answersAddress(at, "deployer()", deployer)) return false;
        if (!_answersAny(at, "governance()")) return false;
        return _answersAny(at, "companyCount()");
    }

    function _answersAddress(address at, string memory sig, address expected) private view returns (bool) {
        (bool ok, bytes memory data) = at.staticcall(abi.encodeWithSignature(sig));
        return ok && data.length >= 32 && abi.decode(data, (address)) == expected;
    }

    function _answersAny(address at, string memory sig) private view returns (bool) {
        (bool ok, bytes memory data) = at.staticcall(abi.encodeWithSignature(sig));
        return ok && data.length >= 32;
    }

    function _fill(address deployer, uint256 start, address[SLOTS] memory addresses, bool[SLOTS] memory present)
        private
        view
    {
        for (uint256 i = 0; i < SLOTS; ++i) {
            address at = vm.computeCreateAddress(deployer, start + i);
            addresses[i] = at;
            present[i] = at.code.length != 0;
        }
    }

    function _landed(bool[SLOTS] memory present) private pure returns (uint256 n) {
        for (uint256 i = 0; i < SLOTS; ++i) {
            if (present[i]) ++n;
        }
    }

    /// @dev The sequence must be a prefix: modules are created in order and the factory last, so a
    ///      present slot followed by an absent one is not a partial set, it is a different set. A
    ///      factory whose modules are missing cannot be repaired afterwards because its module
    ///      addresses are immutable.
    function _refuseIncoherent(address[SLOTS] memory addresses, bool[SLOTS] memory present, uint256 landed)
        private
        pure
    {
        if (landed != 0 && !_isPrefix(present, landed)) {
            revert SequenceHole(_holeAt(present), _name(_holeAt(present)), addresses[_holeAt(present)]);
        }
        // The factory is no longer the last slot: the acquisition manager is appended after it, so a
        // set that has the factory but is missing modules below it is still an incoherent set.
        if (present[FACTORY_SLOT] && landed <= FACTORY_SLOT) revert FactoryWithoutModules(_firstMissing(present));
    }

    function _isPrefix(bool[SLOTS] memory present, uint256 landed) private pure returns (bool) {
        for (uint256 i = 0; i < landed; ++i) {
            if (!present[i]) return false;
        }
        for (uint256 i = landed; i < SLOTS; ++i) {
            if (present[i]) return false;
        }
        return true;
    }

    function _holeAt(bool[SLOTS] memory present) private pure returns (uint256) {
        for (uint256 i = 0; i < SLOTS; ++i) {
            if (!present[i]) return i;
        }
        return SLOTS - 1;
    }

    function _firstMissing(bool[SLOTS] memory present) private pure returns (string memory) {
        for (uint256 i = 0; i < SLOTS; ++i) {
            if (i != FACTORY_SLOT && !present[i]) return _name(i);
        }
        return "";
    }

    function _name(uint256 i) private pure returns (string memory) {
        if (i == 0) return "CompanyRegistry";
        if (i == 1) return "CompanyNFT";
        if (i == 2) return "FounderGovernance";
        if (i == 3) return "AgentIdentity";
        if (i == 4) return "AppointmentRegistry";
        if (i == 5) return "MandateRegistry";
        if (i == 6) return "ObligationManager";
        if (i == 7) return "ParticipantRegistry";
        if (i == 8) return "ParticipationRegistry";
        if (i == 9) return "EvidenceRegistry";
        if (i == FACTORY_SLOT) return "CompanyFactory";
        return "AcquisitionManager";
    }

    function _known(address[SLOTS] memory addresses, bool[SLOTS] memory present)
        private
        pure
        returns (SystemBootstrap.Set memory s)
    {
        if (present[0]) s.registry = addresses[0];
        if (present[1]) s.nft = addresses[1];
        if (present[2]) s.governance = addresses[2];
        if (present[3]) s.agents = addresses[3];
        if (present[4]) s.appointments = addresses[4];
        if (present[5]) s.mandates = addresses[5];
        if (present[6]) s.obligations = addresses[6];
        if (present[7]) s.participants = addresses[7];
        if (present[8]) s.participation = addresses[8];
        if (present[9]) s.evidence = addresses[9];
        if (present[10]) s.factory = addresses[10];
        if (present[11]) s.acquisition = addresses[11];
    }

    // ---------------------------------------------------------------- budget

    /// @dev Deploys the remaining work in a frame that is thrown away and measures it. The local
    ///      frame charges for the creations but not for carrying each one as a transaction, so the
    ///      intrinsic cost is added per transaction instead of hiding in a multiplier.
    function _measure(SystemBootstrap.Set memory known, Cfg memory cfg) private returns (uint256) {
        // `complete` fills in the addresses it deploys. Assigning a memory struct copies the
        // reference, not the values, so the probe has to be built field by field: measuring against
        // `known` directly leaves the caller holding addresses whose code was then reverted, and the
        // broadcast reverts on an empty account.
        SystemBootstrap.Set memory probe = _copy(known);

        uint256 snapshot = vm.snapshotState();
        uint256 before = gasleft();

        // The probe runs as the deployer, not as the script. Measuring as the script would make the
        // wiring calls come from the wrong sender, and `bindFactory` checks msg.sender against the
        // address recorded at construction — so on a resume the probe reverts NotDeployer() before
        // any gas has been budgeted.
        vm.startPrank(cfg.deployer);
        SystemBootstrap.complete(probe);
        vm.stopPrank();

        uint256 used = before - gasleft();
        vm.revertToState(snapshot);

        return used + (_txCount(known, cfg.companyCount) * TX_INTRINSIC);
    }

    function _copy(SystemBootstrap.Set memory s) private pure returns (SystemBootstrap.Set memory c) {
        c.registry = s.registry;
        c.nft = s.nft;
        c.governance = s.governance;
        c.agents = s.agents;
        c.appointments = s.appointments;
        c.mandates = s.mandates;
        c.obligations = s.obligations;
        c.participants = s.participants;
        c.participation = s.participation;
        c.evidence = s.evidence;
        c.factory = s.factory;
        c.acquisition = s.acquisition;
    }

    function _txCount(SystemBootstrap.Set memory known, uint256 companyCount) private pure returns (uint256 n) {
        n = companyCount;
        if (known.registry == address(0)) ++n;
        if (known.nft == address(0)) ++n;
        if (known.governance == address(0)) ++n;
        if (known.agents == address(0)) ++n;
        if (known.appointments == address(0)) ++n;
        if (known.mandates == address(0)) ++n;
        if (known.obligations == address(0)) ++n;
        if (known.participants == address(0)) ++n;
        if (known.participation == address(0)) ++n;
        if (known.evidence == address(0)) ++n;
        if (known.factory == address(0)) ++n;
        if (known.acquisition == address(0)) ++n;
        // Wiring is five transactions whether the modules are new or reused, because each one is
        // conditional on state that a resume has to read before deciding.
        n += WIRING_CALLS;
    }

    function _assertBudget(Cfg memory cfg, uint256 estimate) private view {
        uint256 required = (estimate * cfg.gasPriceWei * BUDGET_MARGIN_BPS) / 10_000;
        uint256 balance = cfg.deployer.balance;
        if (balance < required) {
            revert InsufficientDeployBudget(cfg.deployer, balance, required, required - balance);
        }
    }

    // ---------------------------------------------------------------- checkpoint

    function _save(string memory path, uint256 anchor, SystemBootstrap.Set memory s) private {
        string memory obj = "v3";
        vm.serializeUint(obj, "chainId", block.chainid);
        vm.serializeUint(obj, "startNonce", anchor);
        vm.serializeAddress(obj, "registry", s.registry);
        vm.serializeAddress(obj, "nft", s.nft);
        vm.serializeAddress(obj, "governance", s.governance);
        vm.serializeAddress(obj, "agents", s.agents);
        vm.serializeAddress(obj, "appointments", s.appointments);
        vm.serializeAddress(obj, "mandates", s.mandates);
        vm.serializeAddress(obj, "obligations", s.obligations);
        vm.serializeAddress(obj, "participants", s.participants);
        vm.serializeAddress(obj, "participation", s.participation);
        vm.serializeAddress(obj, "evidence", s.evidence);
        vm.serializeAddress(obj, "factory", s.factory);
        string memory json = vm.serializeAddress(obj, "acquisition", s.acquisition);
        vm.writeJson(json, path);
    }

    // ---------------------------------------------------------------- companies

    function _createCompanies(SystemBootstrap.Set memory s, Cfg memory cfg) private returns (uint256[] memory ids) {
        if (cfg.companyCount == 0) return ids;
        CompanyFactory factory = CompanyFactory(s.factory);
        CompanyRegistry registry = CompanyRegistry(s.registry);

        // A resume must not create a second copy of a company that already exists. The registry
        // already knows how many it has created, so that count decides where this run picks up.
        uint256 existing = registry.companyCount();
        if (existing >= cfg.companyCount) {
            console2.log("companies already present", existing);
            return ids;
        }
        ids = new uint256[](cfg.companyCount - existing);

        for (uint256 i = existing; i < cfg.companyCount; ++i) {
            string memory base = string.concat(".profiles.", cfg.profile, ".company", vm.toString(i));
            string memory name = vm.parseJsonString(cfg.companiesJson, string.concat(base, ".name"));
            string memory raw = vm.parseJsonString(cfg.companiesJson, string.concat(base, ".controller"));
            address controller = bytes(raw).length == 0 ? cfg.deployer : vm.parseAddress(raw);

            (uint256 companyId,,,) = factory.createCompany(name, controller);
            ids[i - existing] = companyId;

            console2.log("--- company ---");
            console2.log("companyId ", companyId);
            console2.log("name      ", name);
            console2.log("controller", controller);
            console2.log("treasury  ", factory.registry().treasuryOf(companyId));
            console2.log("module    ", factory.registry().executionModuleOf(companyId));
        }
    }

    // ---------------------------------------------------------------- verification

    /// @dev Reads the result back off the chain. A half-deployed set would otherwise print plausible
    ///      addresses and read as success.
    function _verify(SystemBootstrap.Set memory s, uint256[] memory ids, Cfg memory cfg) private view {
        require(s.factory.code.length != 0, "factory not deployed");
        CompanyFactory factory = CompanyFactory(s.factory);
        require(address(factory.registry()) == s.registry, "factory.registry");
        require(address(factory.governance()) == s.governance, "factory.governance");
        require(address(factory.participants()) == s.participants, "factory.participants");
        require(address(factory.participation()) == s.participation, "factory.participation");
        require(address(factory.evidence()) == s.evidence, "factory.evidence");
        require(s.acquisition.code.length != 0, "acquisition not deployed");
        require(address(AcquisitionManager(s.acquisition).registry()) == s.registry, "acquisition.registry");
        require(address(AcquisitionManager(s.acquisition).appointments()) == s.appointments, "acquisition.appointments");

        CompanyRegistry registry = CompanyRegistry(s.registry);
        require(registry.factory() == s.factory, "registry.factory");
        require(registry.governance() == s.governance, "registry.governance");

        for (uint256 i = 0; i < ids.length; ++i) {
            require(registry.controllerOf(ids[i]) != address(0), "controller not resolved");
            require(registry.manifestVersionOf(ids[i]) == 1, "manifest not attached");
        }
        // On a resume the companies already exist and `ids` is empty, so the registry is the
        // authority on how many there are.
        require(registry.companyCount() >= cfg.companyCount, "company count");
    }

    function _report(SystemBootstrap.Set memory s) private pure {
        console2.log("=== v3 modules ===");
        console2.log("CompanyFactory        ", s.factory);
        console2.log("CompanyNFT            ", s.nft);
        console2.log("CompanyRegistry       ", s.registry);
        console2.log("FounderGovernance     ", s.governance);
        console2.log("AgentIdentity         ", s.agents);
        console2.log("AppointmentRegistry   ", s.appointments);
        console2.log("MandateRegistry       ", s.mandates);
        console2.log("ObligationManager     ", s.obligations);
        console2.log("ParticipantRegistry   ", s.participants);
        console2.log("ParticipationRegistry ", s.participation);
        console2.log("EvidenceRegistry      ", s.evidence);
        console2.log("AcquisitionManager    ", s.acquisition);
    }
}
