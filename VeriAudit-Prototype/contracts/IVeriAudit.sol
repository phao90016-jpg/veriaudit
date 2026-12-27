// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IVeriAudit {
    enum Status { None, Submitted, Verified, Disputed, Resolved, Expired, Evidenced }
    struct Model {
        bytes32 root;
        address publisher;
        bool active;
        uint64 unlockAt;
        uint256 stake;
        uint256 disputes;
    }
    struct Request {
        bytes32 modelKey;
        bytes32 inputHash;
        bytes32 outputHash;
        bytes32 configHash;
        address provider;
        uint64 submittedAt;
        Status status;
        uint64 deadline;
    }
    struct Scope {
        bytes32 modelRoot;
        uint8 coverage;
        uint8 env;
        uint64 maxSkew;
        address verifier;
    }
    struct Evidence {
        bytes32 digest;
        uint8 kind;
        Scope scope;
        uint64 issuedAt;
        uint256 nonce;
        string uri;
    }
    struct Dispute {
        address challenger;
        uint64 deadline;
        bool providerFault;
        bytes32 reason;
    }
    struct Batch {
        address submitter;
        uint64 submittedAt;
        uint32 count;
    }
    event VerifierUpdated(address indexed verifier, bool allowed);
    event ModelRegistered(bytes32 indexed key, bytes32 indexed id, uint32 version, bytes32 root, address publisher);
    event ModelRevoked(bytes32 indexed key);
    event RequestSubmitted(bytes32 indexed id, bytes32 indexed key);
    event EvidenceSubmitted(bytes32 indexed id, uint8 kind, address verifier, bytes32 digest, string uri);
    event RequestVerified(bytes32 indexed id);
    event RequestExpired(bytes32 indexed id);
    event DisputeOpened(bytes32 indexed id, address challenger, uint64 deadline, bytes32 claim);
    event DisputeResolved(bytes32 indexed id, bool fault, uint256 payout, address arbiter, bytes32 reason);
    event BatchSubmitted(bytes32 indexed root, uint32 count, address submitter, uint64 submittedAt);
    event Withdrawn(address indexed account, uint256 amount);

    function registerModel(bytes32 id, uint32 version, bytes32 root) external payable;
    function revokeModel(bytes32 key) external;
    function submitRequest(bytes32 id, bytes32 key, bytes32 input, bytes32 output, bytes32 config) external;
    function submitEvidence(bytes32 id, Evidence calldata e, bytes calldata signature) external;
    function verifyRequest(bytes32 id) external;
    function expireRequest(bytes32 id) external;
    function openDispute(bytes32 id, bytes32 claim) external payable;
    function resolveDispute(bytes32 id, bool fault, bytes32 reason) external;
    function submitBatch(bytes32 root, uint32 count) external;
    function verifyBatchInclusion(bytes32 root, bytes32 id, bytes32[] calldata proof) external view returns (bool);
    function getRequest(bytes32 id) external view returns (Request memory);
    function getEvidence(bytes32 id, uint8 kind) external view returns (Evidence memory);
}
