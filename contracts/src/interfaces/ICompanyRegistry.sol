// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface ICompanyRegistry {
    struct ModuleManifest {
        address treasury;
        address executionModule;
        address obligationManager;
        address mandateRegistry;
        address appointmentRegistry;
    }

    function companyIdOfToken(uint256 tokenId) external view returns (uint256);

    function tokenIdOf(uint256 companyId) external view returns (uint256);

    function controllerOf(uint256 companyId) external view returns (address);

    function controlVersion(uint256 companyId) external view returns (uint256);

    function manifestOf(uint256 companyId) external view returns (ModuleManifest memory);

    function treasuryOf(uint256 companyId) external view returns (address);

    function executionModuleOf(uint256 companyId) external view returns (address);
}
