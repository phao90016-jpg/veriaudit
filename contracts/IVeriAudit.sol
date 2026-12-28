// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * VeriAudit v2：可验证推理的最小可信闭环。
 *
 * 链上职责：
 *   1. 登记与密码学模型承诺绑定的不可覆盖版本；
 *   2. 让用户发起请求，让指定服务商用输出和证明摘要响应；
 *   3. 验证白名单验证者对公开验证结果的 EIP-712 签名；
 *   4. 管理响应超时、争议、质押与服务商罚没。
 *
 * 密码学证明在链下生成并由任何第三方公开复验。最小原型不在 EVM 内重算
 * secp256k1 零知识证明，而是由验证者把复验结果签名后交给合约记录。
 */
interface IVeriAudit {
    enum Status {
        None,
        Requested,
        ResponseSubmitted,
        ProofVerified,
        ProofRejected,
        Disputed,
        Resolved,
        Expired,
        Finalized
    }

    struct Scope {
        bytes32 modelRoot;
        uint8 coverage;
        uint8 env;
        uint64 maxSkew;
        address verifier;
    }

    struct Model {
        bytes32 root;
        bytes32 manifestHash;
        bytes32 proofSystem;
        bytes32 verificationKeyDigest;
        string artifactURI;
        address publisher;
        uint64 registeredAt;
        uint256 stake;
        bool active;
        uint32 version;
    }

    struct Request {
        bytes32 modelId;
        bytes32 inputHash;
        bytes32 configHash;
        bytes32 nonce;
        bytes32 outputHash;
        bytes32 evidenceDigest;
        bytes32 statementHash;
        bytes32 verificationKeyDigest;
        string proofURI;
        address requester;
        address provider;
        uint64 submittedAt;
        uint64 responseDeadline;
        uint64 verifiedAt;
        uint64 challengeDeadline;
        Scope scope;
        Status status;
        bool verificationValid;
    }

    struct Evidence {
        bytes32 digest;
        bytes32 statementHash;
        string proofURI;
        Scope scope;
        address verifier;
        uint64 submittedAt;
        bool valid;
        bool exists;
    }

    struct Dispute {
        address challenger;
        uint256 stake;
        uint64 openedAt;
        uint64 deadline;
        bool resolved;
        bool providerFault;
    }

    event ModelRegistered(
        bytes32 indexed modelId,
        bytes32 root,
        bytes32 proofSystem,
        bytes32 verificationKeyDigest,
        address publisher,
        uint32 version
    );
    event ModelRevoked(bytes32 indexed modelId, uint32 version);
    event ProviderRegistered(address indexed provider, uint256 stake);
    event ProviderStakeAdded(address indexed provider, uint256 amount, uint256 total);
    event RequestSubmitted(
        bytes32 indexed requestId,
        bytes32 indexed modelId,
        address requester,
        address provider,
        bytes32 nonce,
        uint64 responseDeadline
    );
    event ResponseSubmitted(
        bytes32 indexed requestId,
        address provider,
        bytes32 outputHash,
        bytes32 evidenceDigest,
        bytes32 statementHash,
        string proofURI
    );
    event VerificationAttested(
        bytes32 indexed requestId,
        address verifier,
        bool valid,
        bytes32 evidenceDigest,
        bytes32 statementHash
    );
    event RequestExpired(bytes32 indexed requestId);
    event RequestFinalized(bytes32 indexed requestId, bool verificationValid);
    event DisputeOpened(
        bytes32 indexed requestId,
        address challenger,
        uint256 stake,
        uint64 deadline
    );
    event DisputeResolved(
        bytes32 indexed requestId,
        address arbitrator,
        bool providerFault,
        uint256 payout
    );

    function registerModel(
        bytes32 modelId,
        bytes32 root,
        bytes32 manifestHash,
        bytes32 proofSystem,
        bytes32 verificationKeyDigest,
        uint32 version,
        string calldata artifactURI
    ) external payable;

    function revokeModel(bytes32 modelId) external;
    function registerProvider() external payable;
    function addProviderStake() external payable;

    function createRequest(
        bytes32 requestId,
        bytes32 modelId,
        bytes32 inputHash,
        bytes32 configHash,
        bytes32 nonce,
        address provider
    ) external;

    function submitResponse(
        bytes32 requestId,
        bytes32 outputHash,
        bytes32 evidenceDigest,
        bytes32 statementHash,
        Scope calldata scope,
        string calldata proofURI
    ) external;

    function attestVerification(
        bytes32 requestId,
        bool valid,
        Scope calldata scope,
        bytes calldata signature
    ) external;

    function expireRequest(bytes32 requestId) external;
    function finalizeRequest(bytes32 requestId) external;
    function openDispute(bytes32 requestId) external payable;
    function resolveDispute(bytes32 requestId, bool providerFault) external;

    function getModel(bytes32 modelId) external view returns (Model memory);
    function getRequest(bytes32 requestId) external view returns (Request memory);
    function getEvidence(bytes32 requestId) external view returns (Evidence memory);
    function getDispute(bytes32 requestId) external view returns (Dispute memory);
}
