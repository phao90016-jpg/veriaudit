// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./IVeriAudit.sol";

/**
 * VeriAudit 实现（最小可用版）
 *
 * 设计取舍：
 *   - 不做真实 zk 验证，只存证据摘要与声明域（验证在链下做，结果上链）
 *   - 争议仲裁由 owner（仲裁者）裁决，后续可换多签或陪审
 *   - 质押与罚没为简化模型：罚没发布者质押的一半
 */
contract VeriAudit is IVeriAudit {

    // ---------- 常量 ----------
    uint8 public constant KIND_ZK = 1;
    uint8 public constant KIND_TEE = 2;
    uint8 public constant KIND_BEHAVIOR = 3;

    uint8 public constant COV_FORWARD = 1;
    uint8 public constant COV_SAMPLING = 2;
    uint8 public constant COV_TOOL = 4;

    uint8 public constant ENV_NATIVE = 1;
    uint8 public constant ENV_TEE = 2;
    uint8 public constant ENV_ZK = 4;

    // ---------- 状态 ----------
    address public owner;
    uint64 public challengePeriod = 3600;      // 默认挑战期 1 小时
    uint256 public minStake = 0.01 ether;

    mapping(bytes32 => Model) private _models;
    mapping(bytes32 => Request) private _requests;
    mapping(bytes32 => Evidence) private _evidences;
    mapping(bytes32 => Dispute) private _disputes;
    mapping(bytes32 => bool) private _batchSeen;
    mapping(address => bool) public verifiers;

    uint256 public totalBatches;

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    constructor() {
        owner = msg.sender;
        verifiers[msg.sender] = true;
    }

    // ---------- 管理 ----------
    function setVerifier(address v, bool ok) external onlyOwner {
        verifiers[v] = ok;
    }

    function setChallengePeriod(uint64 p) external onlyOwner {
        challengePeriod = p;
    }

    // ---------- 1. 模型登记 ----------
    function registerModel(bytes32 modelId, bytes32 root, bytes32 manifestHash, uint32 version)
        external
        payable
    {
        require(modelId != bytes32(0), "bad modelId");
        require(root != bytes32(0), "bad root");
        require(msg.value >= minStake, "stake too low");

        Model storage m = _models[modelId];
        m.root = root;
        m.manifestHash = manifestHash;
        m.publisher = msg.sender;
        m.registeredAt = uint64(block.timestamp);
        m.stake += msg.value;
        m.active = true;
        m.version = version;

        emit ModelRegistered(modelId, root, msg.sender, version);
    }

    function revokeModel(bytes32 modelId) external {
        Model storage m = _models[modelId];
        require(m.publisher == msg.sender, "not publisher");
        require(m.active, "already inactive");
        m.active = false;
        emit ModelRevoked(modelId, m.version);
    }

    // ---------- 2. 请求留痕 ----------
    function submitRequest(bytes32 requestId, bytes32 modelId, bytes32 inputHash, bytes32 outputHash)
        external
    {
        require(requestId != bytes32(0), "bad requestId");
        Model storage m = _models[modelId];
        require(m.active, "model inactive");
        require(_requests[requestId].status == Status.None, "dup request");

        uint64 deadline = uint64(block.timestamp) + challengePeriod;
        _requests[requestId] = Request({
            modelId: modelId,
            inputHash: inputHash,
            outputHash: outputHash,
            provider: msg.sender,
            submittedAt: uint64(block.timestamp),
            deadline: deadline,
            status: Status.Submitted,
            evidenceDigest: bytes32(0)
        });

        emit RequestSubmitted(requestId, modelId, msg.sender, deadline);
    }

    /// 批量提交：链下把 N 个请求聚成 Merkle 根，这里只存根
    function submitBatch(bytes32 batchRoot, uint32 count) external {
        require(batchRoot != bytes32(0), "bad root");
        require(count > 0, "count 0");
        require(!_batchSeen[batchRoot], "dup batch");
        _batchSeen[batchRoot] = true;
        totalBatches += 1;
        emit BatchSubmitted(batchRoot, count);
    }

    // ---------- 3. 证据核验 ----------
    function submitEvidence(bytes32 requestId, bytes32 digest, uint8 kind, Scope calldata scope)
        external
    {
        Request storage r = _requests[requestId];
        require(
            r.status == Status.Submitted || r.status == Status.Disputed,
            "bad status"
        );
        require(digest != bytes32(0), "bad digest");
        require(kind >= 1 && kind <= 3, "bad kind");
        require(scope.verifier == msg.sender, "not scope.verifier");
        require(_evidences[requestId].digest == bytes32(0), "evidence exists");

        _evidences[requestId] = Evidence({
            digest: digest,
            kind: kind,
            scope: scope,
            submittedAt: uint64(block.timestamp),
            submitter: msg.sender,
            exists: true
        });

        emit EvidenceSubmitted(requestId, digest, kind, msg.sender);
    }

    /// 核验：检查声明域是否与请求匹配，匹配则置为 Verified
    function verifyRequest(bytes32 requestId) external {
        Request storage r = _requests[requestId];
        require(r.status == Status.Submitted, "bad status");

        Evidence storage e = _evidences[requestId];
        require(e.exists, "no evidence");

        // ---- 声明域一致性检查（核心）----
        require(e.scope.modelRoot == _models[r.modelId].root, "scope.modelRoot mismatch");
        require((e.scope.coverage & COV_FORWARD) != 0, "coverage lacks forward");
        require(e.scope.env != 0, "scope.env empty");
        require(
            e.submittedAt >= r.submittedAt &&
            e.submittedAt - r.submittedAt <= e.scope.maxSkew,
            "scope.skew exceeded"
        );

        r.status = Status.Verified;
        r.evidenceDigest = e.digest;
        emit RequestVerified(requestId);
    }

    /// 超时未提交证据，置为 Expired
    function expireRequest(bytes32 requestId) external {
        Request storage r = _requests[requestId];
        require(r.status == Status.Submitted, "bad status");
        require(block.timestamp > r.deadline, "not expired yet");
        r.status = Status.Expired;
        emit RequestExpired(requestId);
    }

    // ---------- 4. 争议仲裁 ----------
    function openDispute(bytes32 requestId) external payable {
        Request storage r = _requests[requestId];
        require(
            r.status == Status.Submitted || r.status == Status.Verified,
            "bad status"
        );
        require(msg.value >= minStake, "stake too low");
        Dispute storage d = _disputes[requestId];
        require(d.challenger == address(0), "dispute exists");

        uint64 deadline = uint64(block.timestamp) + challengePeriod;
        _disputes[requestId] = Dispute({
            challenger: msg.sender,
            stake: msg.value,
            openedAt: uint64(block.timestamp),
            deadline: deadline,
            resolved: false,
            providerFault: false
        });
        r.status = Status.Disputed;

        emit DisputeOpened(requestId, msg.sender, msg.value, deadline);
    }

    /// 仲裁者裁决：providerFault=true 罚没发布者质押，否则挑战者损失质押
    function resolveDispute(bytes32 requestId, bool providerFault) external onlyOwner {
        Request storage r = _requests[requestId];
        Dispute storage d = _disputes[requestId];
        require(d.challenger != address(0), "no dispute");
        require(!d.resolved, "resolved");

        uint256 payout = 0;
        Model storage m = _models[r.modelId];

        if (providerFault) {
            uint256 slash = m.stake / 2;
            m.stake -= slash;
            payout = slash + d.stake;
            (bool ok, ) = payable(d.challenger).call{value: payout}("");
            require(ok, "transfer failed");
        } else {
            // 挑战失败：挑战者质押归发布者，作为误报成本
            payout = d.stake;
            (bool ok, ) = payable(m.publisher).call{value: payout}("");
            require(ok, "transfer failed");
        }

        d.resolved = true;
        d.providerFault = providerFault;
        r.status = Status.Resolved;
        emit DisputeResolved(requestId, providerFault, payout);
    }

    // ---------- 读函数 ----------
    function getModel(bytes32 modelId) external view returns (Model memory) {
        return _models[modelId];
    }

    function getRequest(bytes32 requestId) external view returns (Request memory) {
        return _requests[requestId];
    }

    function getEvidence(bytes32 requestId) external view returns (Evidence memory) {
        return _evidences[requestId];
    }

    function getDispute(bytes32 requestId) external view returns (Dispute memory) {
        return _disputes[requestId];
    }
}
