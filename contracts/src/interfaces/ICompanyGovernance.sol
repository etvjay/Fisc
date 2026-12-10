// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ICompanyGovernance
/// @notice The replaceable authority behind a company's controller.
/// @dev `CompanyRegistry.controllerOf` delegates here, so a company has no controller stored in the
///      registry that a lost key can strand: the governance module is the authority of record, and
///      its topology (single founder today, a Safe or a board later) is an implementation detail
///      the rest of the system never sees.
interface ICompanyGovernance {
    /// @notice The address whose signature currently binds this company's decisions.
    function controllerOf(uint256 companyId) external view returns (address);

    /// @notice True when `actor` may perform a governance action for this company.
    function isGovernor(uint256 companyId, address actor) external view returns (bool);
}
