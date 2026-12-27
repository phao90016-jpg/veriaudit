// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * VeriAudit —— 面向闭权重模型服务的分层证据审计接口（v2）
 *
 * 四块职责：
 *   1. 模型登记   registerModel / revokeModel / setProvider / withdrawStake
 *   2. 请求留痕   submitRequest / submitBatch
 *   3. 证据核验   submitEvidence / verifyRequest / submitAuditReport
 *   4. 争议仲裁   openDispute / resolveDispute
 *
 * v2 关键约束：
 *   - 模型只能由原发布者重新登记，禁止抢注/覆盖；
 *   - 请求只能由发布者或其授权的 provider 提交；
 *   - 证据只能由白名单 verifier 提交，且必须对绑定字段做 EIP-191 签名；
 *   - 只有 ZK / TEE 执行证据可使请求成为 Verified；
 *     行为审计报告（MMD）是分布级证据，单独提交、绑定到请求，用于争议裁决；
 *   - 裁决必须在争议截止期后；判有责必须有 shiftDetected=true 的审计报告，
 *     存在欺诈报告时不得判无责；解争议期间质押不可提现。
 */
interface IVeriAudit {

    // ---------- 枚举 ----------
    enum Status {
        None,       // 不存在
        Submitted,  // 已提交请求，等待执行证据
        Verified,   // ZK/TEE 执行证据通过核验
        Disputed,   // 争议中
        Resolved,   // 争议已裁决
        Expired     // 超时未提交证据
    }

    // ---------- 结构 ----------
    struct Scope {
        bytes32 modelRoot;   // 对应哪个模型版本
        uint8   coverage;    // 覆盖范围位图：1=前向 2=采样 4=工具调用 8=行为审计
        uint8   env;         // 执行环境位图：1=原生 2=TEE 4=ZK
        uint64  maxSkew;     // 证据提交时间与请求时间的最大偏差（秒）
        address verifier;    // 出具该证据的验证者
    }

    struct Model {
        bytes32 root;          // 规范化清单的根哈希
        bytes32 manifestHash;  // 清单文件哈希
        address publisher;
        uint64  registeredAt;
        uint256 stake;         // 发布者质押（可按规则罚没/撤销后提取）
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
        uint8   kind;          // 1=ZK 2=TEE（3=行为保留）
        Scope   scope;
        uint64  submittedAt;
        address submitter;
        bool    exists;
    }

    struct AuditReport {
        bytes32 digest;        // 链下审计报告 JSON 的 keccak 摘要
        bytes32 modelId;
        bytes32 modelRoot;
        address auditor;       // 白名单审计员签名者
        uint64  submittedAt;
        uint32  nSamples;
        uint16  alphaBps;      // 显著性阈值，bps（100 = 0.01）
        bool    shiftDetected; // 是否检出行为分布偏移
        bool    exists;
    }

    struct Dispute {
        address challenger;
        uint256 stake;
        uint64  openedAt;
        uint64  deadline;
        bool    resolved;
        bool    providerFault;
        bytes32 reportDigest;  // 关联的行为审计报告摘要（可为空）
        address reporter;      // 审计员地址（可为空）
    }

    // ---------- 事件 ----------
    event ModelRegistered(bytes32 indexed modelId, bytes32 root, address publisher, uint32 version);
    event ModelRevoked(bytes32 indexed modelId, uint32 version);
    event ProviderSet(bytes32 indexed modelId, address indexed provider, bool allowed);
    event StakeWithdrawn(bytes32 indexed modelId, address indexed publisher, uint256 amount);
    event RequestSubmitted(bytes32 indexed requestId, bytes32 indexed modelId, address provider, uint64 deadline);
    event EvidenceSubmitted(bytes32 indexed requestId, bytes32 digest, uint8 kind, address verifier);
    event RequestVerified(bytes32 indexed requestId);
    event RequestExpired(bytes32 indexed requestId);
    event AuditReportSubmitted(bytes32 indexed requestId, bytes32 digest, address auditor, uint32 nSamples, uint16 alphaBps, bool shiftDetected);
    event DisputeOpened(bytes32 indexed requestId, address challenger, uint256 stake, uint64 deadline);
    event DisputeResolved(bytes32 indexed requestId, bool providerFault, uint256 payout);
    event BatchSubmitted(bytes32 indexed batchRoot, uint32 count);

    // ---------- 写函数 ----------
    function registerModel(bytes32 modelId, bytes32 root, bytes32 manifestHash, uint32 version) external payable;
    function revokeModel(bytes32 modelId) external;
    function setProvider(bytes32 modelId, address provider, bool allowed) external;
    function withdrawStake(bytes32 modelId, uint256 amount) external;
    function submitRequest(bytes32 requestId, bytes32 modelId, bytes32 inputHash, bytes32 outputHash) external;
    function submitEvidence(bytes32 requestId, bytes32 digest, uint8 kind, Scope calldata scope, bytes calldata signature) external;
    function verifyRequest(bytes32 requestId) external;
    function expireRequest(bytes32 requestId) external;
    function submitAuditReport(bytes32 requestId, bytes32 reportDigest, uint32 nSamples, uint16 alphaBps, bool shiftDetected, bytes calldata signature) external;
    function openDispute(bytes32 requestId) external payable;
    function resolveDispute(bytes32 requestId, bool providerFault) external;
    function submitBatch(bytes32 batchRoot, uint32 count) external;

    // ---------- 读函数 ----------
    function getModel(bytes32 modelId) external view returns (Model memory);
    function getRequest(bytes32 requestId) external view returns (Request memory);
    function getEvidence(bytes32 requestId) external view returns (Evidence memory);
    function getAuditReport(bytes32 requestId) external view returns (AuditReport memory);
    function getDispute(bytes32 requestId) external view returns (Dispute memory);
    function evidenceBindingHash(bytes32 requestId, bytes32 digest, uint8 kind, Scope calldata scope) external view returns (bytes32);
    function auditReportBindingHash(bytes32 requestId, bytes32 reportDigest, uint32 nSamples, uint16 alphaBps, bool shiftDetected) external view returns (bytes32);
}
