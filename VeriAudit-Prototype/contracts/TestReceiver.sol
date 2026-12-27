// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "./VeriAudit.sol";

contract TestReceiver {
    VeriAudit immutable audit;
    bool private reject;
    constructor(VeriAudit target) { audit = target; }
    function challenge(bytes32 id) external payable {
        audit.openDispute{value: msg.value}(id, bytes32(uint256(1)));
    }
    function collect(bool refuse) external {
        reject = refuse;
        audit.withdraw();
    }
    receive() external payable {
        require(!reject);
        try audit.withdraw() { revert("nested withdrawal"); } catch {}
    }
}
