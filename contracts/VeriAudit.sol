// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./IVeriAudit.sol";

/**
 * VeriAudit v2 —— 可验证 AI 推理审计层的最小可信实现
 *
 * 设计取舍：
 *   - 不实现 zk/TEE 本身，但要求白名单 verifier 对绑定字段签名；
 *   - 执行证据（kind=ZK/TEE）才可以使请求 Verified；
 *   - 行为审计（MMD）是分布级证据：报告由白名单审计员签名后锚定到请求，
 *     只能作为争议裁决依据，不能把单个请求变成 Verified；
 *   - 争议裁决必须晚于 deadline；有责需有 shiftDetected 报告，无误报不得无视报告；
 *   - 质押：争议期间锁定；模型撤销且无活跃争议后可提取；有责罚没一半。
 *
 * 仍然中心化/未实现的部分见 docs/TEST_PLAN.md 与 README 的“已知限制”。
 */
contract VeriAudit is IVeriAudit {

    // ---------- 常量 ----------
    uint8 public constant KIND_ZK = 1;
    uint8 public constant KIND_TEE = 2;
    uint8 public constant KIND_BEHAVIOR = 3; // 保留：不能作为单请求执行证明

    uint8 public constant COV_FORWARD = 1;
    uint8 public constant COV_SAMPLING = 2;
    uint8 public constant COV_TOOL = 4;
    uint8 public constant COV_BEHAVIOR = 8;

    uint8 public constant ENV_NATIVE = 1;
    uint8 public constant ENV_TEE = 2;
    uint8 public constant ENV_ZK = 4;

    uint32 public constant MIN_AUDIT_SAMPLES = 4;
    uint16 public constant ALPHA_BPS_MAX = 10000;

    // ---------- 状态 ----------
    address public owner;
    uint64 public challengePeriod = 3600;      // 默认挑战期 1 小时
    uint64 public maxSkewLimit = 3600;         // 证据时间偏差协议上限
    uint256 public minStake = 0.01 ether;

    mapping(bytes32 => Model) private _models;
    mapping(bytes32 => Request) private _requests;
    mapping(bytes32 => Evidence) private _evidences;
    mapping(bytes32 => AuditReport) private _auditReports;
    mapping(bytes32 => Dispute) private _disputes;
    mapping(bytes32 => bool) private _batchSeen;
    mapping(address => bool) public verifiers;
    mapping(bytes32 => mapping(address => bool)) public providers;
    mapping(bytes32 => uint256) public activeDisputes;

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
        require(v != address(0), "bad verifier");
        verifiers[v] = ok;
    }

    function setChallengePeriod(uint64 p) external onlyOwner {
        require(p > 0 && p <= 30 days, "bad period");
        challengePeriod = p;
    }

    function setMaxSkewLimit(uint64 p) external onlyOwner {
        require(p > 0 && p <= 7 days, "bad maxSkew");
        maxSkewLimit = p;
    }

    /// 发布者授权/撤销服务商（provider）。发布者自己始终可以提交请求。
    function setProvider(bytes32 modelId, address provider, bool allowed) external {
        Model storage m = _models[modelId];
        require(m.publisher == msg.sender, "not publisher");
        require(provider != address(0), "bad provider");
        providers[modelId][provider] = allowed;
        emit ProviderSet(modelId, provider, allowed);
    }

    // ---------- 1. 模型登记 ----------
    function registerModel(bytes32 modelId, bytes32 root, bytes32 manifestHash, uint32 version)
        external
        payable
    {
        require(modelId != bytes32(0), "bad modelId");
        require(root != bytes32(0), "bad root");
        require(manifestHash != bytes32(0), "bad manifest");
        require(version > 0, "bad version");
        require(msg.value >= minStake, "stake too low");

        Model storage m = _models[modelId];
        // 首次登记：publisher 为空；重新登记：必须是原发布者，且模型已撤销。
        require(m.publisher == address(0) || m.publisher == msg.sender, "not publisher");
        require(!m.active, "already active");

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

    /// 仅原发布者、模型已撤销且无活跃争议时可提取剩余质押。
    function withdrawStake(bytes32 modelId, uint256 amount) external {
        Model storage m = _models[modelId];
        require(m.publisher == msg.sender, "not publisher");
        require(!m.active, "model active");
        require(activeDisputes[modelId] == 0, "dispute active");
        require(amount > 0 && amount <= m.stake, "bad amount");
        m.stake -= amount;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "transfer failed");
        emit StakeWithdrawn(modelId, msg.sender, amount);
    }

    // ---------- 2. 请求留痕 ----------
    function submitRequest(bytes32 requestId, bytes32 modelId, bytes32 inputHash, bytes32 outputHash)
        external
    {
        require(requestId != bytes32(0), "bad requestId");
        require(inputHash != bytes32(0) && outputHash != bytes32(0), "bad hashes");
        Model storage m = _models[modelId];
        require(m.active, "model inactive");
        require(
            msg.sender == m.publisher || providers[modelId][msg.sender],
            "provider not authorized"
        );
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

    /// 批量提交：链下把 N 个请求聚成 Merkle 根，这里只存根。
    /// 注意：当前原型尚未实现批量包含证明与逐条查询，不建议作为验证路径，
    /// 仅保留为实验性 anchoring；详见 docs/TEST_PLAN.md 的 out-of-scope 说明。
    function submitBatch(bytes32 batchRoot, uint32 count) external {
        require(batchRoot != bytes32(0), "bad root");
        require(count > 0, "count 0");
        require(!_batchSeen[batchRoot], "dup batch");
        _batchSeen[batchRoot] = true;
        totalBatches += 1;
        emit BatchSubmitted(batchRoot, count);
    }

    // ---------- 3. 执行证据核验 ----------
    /// 证据绑定：把 verifier 的签名锁死在请求、模型根、输入输出、类型与 Scope 上。
    function evidenceBindingHash(
        bytes32 requestId,
        bytes32 digest,
        uint8 kind,
        Scope calldata scope
    ) public view returns (bytes32) {
        Request storage r = _requests[requestId];
        return keccak256(
            abi.encode(
                block.chainid,
                address(this),
                requestId,
                r.modelId,
                _models[r.modelId].root,
                r.inputHash,
                r.outputHash,
                r.provider,
                digest,
                kind,
                scope.coverage,
                scope.env,
                scope.maxSkew,
                scope.verifier
            )
        );
    }

    /// 仅白名单 verifier 可以提交执行证据；kind 只接受 ZK(1)/TEE(2)。
    function submitEvidence(
        bytes32 requestId,
        bytes32 digest,
        uint8 kind,
        Scope calldata scope,
        bytes calldata signature
    ) external {
        Request storage r = _requests[requestId];
        require(r.status == Status.Submitted, "bad status");
        Model storage m = _models[r.modelId];
        require(m.active, "model inactive");
        require(digest != bytes32(0), "bad digest");
        require(kind == KIND_ZK || kind == KIND_TEE, "kind not execution proof");
        require(verifiers[msg.sender], "not verifier");
        require(scope.verifier == msg.sender, "not scope.verifier");
        require((scope.coverage & COV_FORWARD) != 0, "coverage lacks forward");
        require(
            scope.env == (kind == KIND_ZK ? ENV_ZK : ENV_TEE),
            "kind/env mismatch"
        );
        require(scope.modelRoot == m.root, "scope.modelRoot mismatch");
        require(scope.maxSkew > 0 && scope.maxSkew <= maxSkewLimit, "bad maxSkew");
        require(block.timestamp >= r.submittedAt, "bad time");
        require(block.timestamp - r.submittedAt <= scope.maxSkew, "scope.skew exceeded");
        require(block.timestamp <= r.deadline, "evidence after deadline");
        require(_evidences[requestId].digest == bytes32(0), "evidence exists");

        bytes32 binding = evidenceBindingHash(requestId, digest, kind, scope);
        address signer = _recover(binding, signature);
        require(signer == msg.sender, "bad signature");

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

    /// 行为审计报告绑定哈希：报告摘要 + 样本量 + alpha + 判定 + 当前模型根。
    function auditReportBindingHash(
        bytes32 requestId,
        bytes32 reportDigest,
        uint32 nSamples,
        uint16 alphaBps,
        bool shiftDetected
    ) public view returns (bytes32) {
        Request storage r = _requests[requestId];
        return keccak256(
            abi.encode(
                block.chainid,
                address(this),
                requestId,
                r.modelId,
                _models[r.modelId].root,
                reportDigest,
                nSamples,
                alphaBps,
                shiftDetected
            )
        );
    }

    /// 锚定行为审计报告。报告只能由白名单审计员签名，且不能使请求变为 Verified。
    function submitAuditReport(
        bytes32 requestId,
        bytes32 reportDigest,
        uint32 nSamples,
        uint16 alphaBps,
        bool shiftDetected,
        bytes calldata signature
    ) external {
        Request storage r = _requests[requestId];
        require(r.status == Status.Submitted || r.status == Status.Verified, "bad status");
        require(reportDigest != bytes32(0), "bad digest");
        require(nSamples >= MIN_AUDIT_SAMPLES, "too few samples");
        require(alphaBps > 0 && alphaBps <= ALPHA_BPS_MAX, "bad alpha");
        require(block.timestamp >= r.submittedAt, "bad time");
        require(block.timestamp <= r.deadline, "audit after deadline");
        require(!_auditReports[requestId].exists, "report exists");

        bytes32 binding = auditReportBindingHash(
            requestId, reportDigest, nSamples, alphaBps, shiftDetected);
        address signer = _recover(binding, signature);
        require(verifiers[signer], "not verifier");

        Model storage m = _models[r.modelId];
        _auditReports[requestId] = AuditReport({
            digest: reportDigest,
            modelId: r.modelId,
            modelRoot: m.root,
            auditor: signer,
            submittedAt: uint64(block.timestamp),
            nSamples: nSamples,
            alphaBps: alphaBps,
            shiftDetected: shiftDetected,
            exists: true
        });
        emit AuditReportSubmitted(requestId, reportDigest, signer, nSamples, alphaBps, shiftDetected);
    }

    /// 核验：只接受 ZK/TEE 执行证据；行为审计报告不能使单请求 Verified。
    function verifyRequest(bytes32 requestId) external {
        Request storage r = _requests[requestId];
        require(r.status == Status.Submitted, "bad status");

        Evidence storage e = _evidences[requestId];
        require(e.exists, "no evidence");
        Model storage m = _models[r.modelId];
        require(m.active, "model inactive");
        require(e.kind == KIND_ZK || e.kind == KIND_TEE, "kind not execution proof");
        require(verifiers[e.scope.verifier], "verifier removed");
        require(e.scope.modelRoot == m.root, "scope.modelRoot mismatch");
        require((e.scope.coverage & COV_FORWARD) != 0, "coverage lacks forward");
        require(
            e.scope.env == (e.kind == KIND_ZK ? ENV_ZK : ENV_TEE),
            "kind/env mismatch"
        );
        require(
            e.submittedAt >= r.submittedAt &&
            e.submittedAt - r.submittedAt <= e.scope.maxSkew,
            "scope.skew exceeded"
        );

        r.status = Status.Verified;
        r.evidenceDigest = e.digest;
        emit RequestVerified(requestId);
    }

    /// 超时且没有证据时可置为 Expired；已有证据的请求不会因 deadline 被作废。
    function expireRequest(bytes32 requestId) external {
        Request storage r = _requests[requestId];
        require(r.status == Status.Submitted, "bad status");
        require(block.timestamp > r.deadline, "not expired yet");
        require(!_evidences[requestId].exists, "evidence exists");
        r.status = Status.Expired;
        emit RequestExpired(requestId);
    }

    // ---------- 4. 争议仲裁 ----------
    function openDispute(bytes32 requestId) external payable {
        Request storage r = _requests[requestId];
        Model storage m = _models[r.modelId];
        require(r.status == Status.Submitted || r.status == Status.Verified, "bad status");
        require(m.stake >= minStake, "model stake exhausted");
        require(msg.value >= minStake, "stake too low");
        Dispute storage d = _disputes[requestId];
        require(d.challenger == address(0), "dispute exists");

        uint64 deadline = uint64(block.timestamp) + challengePeriod;
        AuditReport storage ar = _auditReports[requestId];
        _disputes[requestId] = Dispute({
            challenger: msg.sender,
            stake: msg.value,
            openedAt: uint64(block.timestamp),
            deadline: deadline,
            resolved: false,
            providerFault: false,
            reportDigest: ar.exists ? ar.digest : bytes32(0),
            reporter: ar.exists ? ar.auditor : address(0)
        });
        activeDisputes[r.modelId] += 1;
        r.status = Status.Disputed;

        emit DisputeOpened(requestId, msg.sender, msg.value, deadline);
    }

    /// 仲裁者裁决：必须等争议截止期后；判有责必须有 shiftDetected 报告。
    function resolveDispute(bytes32 requestId, bool providerFault) external onlyOwner {
        Request storage r = _requests[requestId];
        Dispute storage d = _disputes[requestId];
        require(r.status == Status.Disputed, "not disputed");
        require(d.challenger != address(0), "no dispute");
        require(!d.resolved, "resolved");
        require(block.timestamp >= d.deadline, "dispute active");

        AuditReport storage ar = _auditReports[requestId];
        if (providerFault) {
            require(ar.exists && ar.shiftDetected, "no fraud report");
        } else {
            require(!(ar.exists && ar.shiftDetected), "fraud report exists");
        }

        Model storage m = _models[r.modelId];
        uint256 payout;
        if (providerFault) {
            uint256 slash = m.stake / 2;
            m.stake -= slash;
            payout = slash + d.stake;
        } else {
            // 挑战失败：挑战者质押归发布者，作为误报成本
            payout = d.stake;
        }

        // 先更新状态，再做外部转账（CEI）
        activeDisputes[r.modelId] -= 1;
        d.resolved = true;
        d.providerFault = providerFault;
        r.status = Status.Resolved;

        address payable payee = providerFault
            ? payable(d.challenger)
            : payable(m.publisher);
        (bool ok, ) = payee.call{value: payout}("");
        require(ok, "transfer failed");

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

    function getAuditReport(bytes32 requestId) external view returns (AuditReport memory) {
        return _auditReports[requestId];
    }

    function getDispute(bytes32 requestId) external view returns (Dispute memory) {
        return _disputes[requestId];
    }

    // ---------- 内部 ----------
    /// EIP-191 personal_sign 恢复：keccak256("\x19Ethereum Signed Message:\n32" || hash)
    function _recover(bytes32 hash, bytes memory signature) internal pure returns (address) {
        require(signature.length == 65, "bad sig length");
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(signature, 32))
            s := mload(add(signature, 64))
            v := byte(0, mload(add(signature, 96)))
        }
        if (v < 27) v += 27;
        require(v == 27 || v == 28, "bad v");
        require(
            uint256(s) <= 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0,
            "high s"
        );
        address signer = ecrecover(
            keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", hash)),
            v, r, s
        );
        require(signer != address(0), "bad signature");
        return signer;
    }
}
