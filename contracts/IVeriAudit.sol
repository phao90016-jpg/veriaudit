// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * VeriAudit —— 面向闭权重模型服务的分层证据审计接口
 *
 * 四块职责：
 *   1. 模型登记   registerModel / revokeModel
 *   2. 请求留痕   submitRequest / submitBatch
 *   3. 证据核验   submitEvidence / verifyRequest
 *   4. 争议仲裁   openDispute / resolveDispute
 *
 * 核心设计：每份证据带一个 Scope（声明域），
 * 只有声明域与请求一致时才能合并成「验证通过」。
 */
interface IVeriAudit {

    // ---------- 枚举 ----------
    enum Status {
        None,       // 不存在
        Submitted,  // 已提交请求，等待证据
        Verified,   // 证据通过核验
        Disputed,   // 有人发起挑战
        Resolved,   // 争议已裁决
        Expired,    // 超时未提交证据
        Refunded,   // 仲裁超时，挑战金已退回
        Rejected    // 截止后声明不符
    }

    // ---------- 结构 ----------
    struct Scope {
        bytes32 modelRoot;   // 对应哪个模型版本
        uint8   coverage;    // 覆盖范围位图：1=前向 2=采样 4=工具调用
        uint8   env;         // 执行环境位图：1=原生 2=TEE 4=ZK
        uint64  maxSkew;     // 证据提交时间与请求时间的最大偏差（秒）
        address verifier;    // 出具该证据的验证者
    }

    struct Model {
        bytes32 root;          // 规范化清单的根哈希
        bytes32 manifestHash;  // 清单文件哈希
        address publisher;
        uint64  registeredAt;
        uint256 stake;         // 发布者质押
        bool    active;
        uint32  version;
    }

    struct Request {
        bytes32 modelId;
        bytes32 inputHash;
        bytes32 outputHash;
        address provider;
        uint64  submittedAt;
        uint64  deadline;
        Status  status;
        bytes32 evidenceDigest;
    }

    struct Evidence {
        bytes32 digest;
        uint8   kind;          // 1=ZK 2=TEE 3=行为检验
        Scope   scope;
        uint64  submittedAt;
        address submitter;
        bool    exists;
    }

    struct Dispute {
        address challenger;
        uint256 stake;
        uint64  openedAt;
        uint64  deadline;
        bool    resolved;
        bool    providerFault;
    }

    // ---------- 事件 ----------
    event ModelRegistered(bytes32 indexed modelId, bytes32 root, address publisher, uint32 version);
    event ModelRevoked(bytes32 indexed modelId, uint32 version);
    event RequestSubmitted(bytes32 indexed requestId, bytes32 indexed modelId, address provider, uint64 deadline);
    event EvidenceSubmitted(bytes32 indexed requestId, bytes32 digest, uint8 kind, address verifier);
    event RequestVerified(bytes32 indexed requestId);
    event RequestExpired(bytes32 indexed requestId);
    event DisputeOpened(bytes32 indexed requestId, address challenger, uint256 stake, uint64 deadline);
    event DisputeResolved(bytes32 indexed requestId, bool providerFault, uint256 payout);
    event BatchSubmitted(bytes32 indexed batchRoot, uint32 count);

    // ---------- 写函数 ----------
    function registerModel(bytes32 modelId, bytes32 root, bytes32 manifestHash, uint32 version) external payable;
    function revokeModel(bytes32 modelId) external;
    function submitRequest(bytes32 requestId, bytes32 modelId, bytes32 inputHash, bytes32 outputHash) external;
    function submitEvidence(bytes32 requestId, bytes32 digest, uint8 kind, Scope calldata scope) external;
    function verifyRequest(bytes32 requestId) external;
    function expireRequest(bytes32 requestId) external;
    function openDispute(bytes32 requestId) external payable;
    function resolveDispute(bytes32 requestId, bool providerFault) external;
    function submitBatch(bytes32 batchRoot, uint32 count) external;

    event RequestRejected(bytes32 indexed requestId, string reason);
    function rejectRequest(bytes32 requestId) external;
    event DisputeRefunded(bytes32 indexed requestId, address challenger, uint256 amount);
    function refundDispute(bytes32 requestId) external;
    function checkScope(bytes32 requestId) external view returns (string memory);
    event VerifierUpdated(address indexed verifier, bool enabled);
    event ChallengePeriodUpdated(uint64 period);

    // ---------- 读函数 ----------
    function getModel(bytes32 modelId) external view returns (Model memory);
    function getRequest(bytes32 requestId) external view returns (Request memory);
    function getEvidence(bytes32 requestId) external view returns (Evidence memory);
    function getDispute(bytes32 requestId) external view returns (Dispute memory);
}
