// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./IVeriAudit.sol";

/**
 * VeriAudit v2.1 —— 可验证 AI 推理审计层的最小可信实现
 *
 * 设计取舍（详见 README / docs/TEST_PLAN.md）：
 *   - 不做真实 zk/TEE 计算，但要求白名单 verifier 对绑定字段做 EIP-191 签名；
 *   - 执行证据（kind=ZK/TEE）才可使请求 Verified（界面称「声明匹配」）；
 *   - 行为审计（MMD）是分布级证据：报告由白名单审计员签名后锚定到请求，
 *     只能作为争议裁决依据，不能把单个请求变成 Verified；
 *   - 模型 ID 不可覆盖/复用，撤销后仍保留历史根用于核验；
 *   - 争议须在请求挑战期内发起、在仲裁期内裁决；有责需 shiftDetected 报告；
 *     仲裁逾期可退款；活跃争议期间质押锁定；撤销且无活跃争议后可提取质押。
 *
 * 仍中心化/未实现的部分：见 README 已知限制。
 */
contract VeriAudit is IVeriAudit {

    // ---------- 常量 ----------
    uint8 public constant KIND_ZK = 1;
    uint8 public constant KIND_TEE = 2;
    uint8 public constant KIND_BEHAVIOR = 3; // 保留：不能作为单请求执行证明

    uint8 public constant COV_FORWARD = 1;
    uint8 public constant COV_SAMPLING = 2;
    uint8 public constant COV_TOOL = 4;

    uint8 public constant ENV_NATIVE = 1;
    uint8 public constant ENV_TEE = 2;
    uint8 public constant ENV_ZK = 4;

    uint32 public constant MIN_AUDIT_SAMPLES = 4;
    uint16 public constant ALPHA_BPS_MAX = 10000;

    // ---------- 状态 ----------
    address public owner;
    uint64 public challengePeriod = 3600;      // 默认挑战/仲裁期 1 小时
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
        emit VerifierUpdated(v, ok);
    }

    function setChallengePeriod(uint64 p) external onlyOwner {
        require(p > 0, "bad period");
        challengePeriod = p;
        emit ChallengePeriodUpdated(p);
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
    /// 模型版本 ID 不可复用；撤销后仍保留原根用于历史请求核验。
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
        require(m.publisher == address(0), "model exists");

        m.root = root;
        m.manifestHash = manifestHash;
        m.publisher = msg.sender;
        m.registeredAt = uint64(block.timestamp);
        m.stake = msg.value;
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
    /// 注意：当前原型尚未实现批量包含证明与逐条查询，仅保留为实验性 anchoring。
    function submitBatch(bytes32 batchRoot, uint32 count) external {
        require(batchRoot != bytes32(0), "bad root");
        require(count > 0, "count 0");
        require(!_batchSeen[batchRoot], "dup batch");
        _batchSeen[batchRoot] = true;
        totalBatches += 1;
        emit BatchSubmitted(batchRoot, count);
    }

    // ---------- 3. 执行证据与行为审计 ----------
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

    /// 仅白名单 verifier 可以提交执行证据；kind 只接受 ZK(1)/TEE(2)；
    /// coverage 只允许前向/采样/工具位（1/2/4）；env 必须与 kind 匹配。
    function submitEvidence(
        bytes32 requestId,
        bytes32 digest,
        uint8 kind,
        Scope calldata scope,
        bytes calldata signature
    ) external {
        Request storage r = _requests[requestId];
        require(r.status == Status.Submitted, "bad status");
        require(block.timestamp <= r.deadline, "evidence deadline passed");
        require(digest != bytes32(0), "bad digest");
        require(kind == KIND_ZK || kind == KIND_TEE, "kind not execution proof");
        require(verifiers[msg.sender], "unauthorized verifier");
        require(scope.verifier == msg.sender, "not scope.verifier");
        require((scope.coverage & COV_FORWARD) != 0, "coverage lacks forward");
        require(scope.coverage <= 7, "invalid coverage");
        require(scope.env == (kind == KIND_ZK ? ENV_ZK : ENV_TEE), "kind/env mismatch");
        require(scope.modelRoot == _models[r.modelId].root, "scope.modelRoot mismatch");
        require(scope.maxSkew > 0 && scope.maxSkew <= maxSkewLimit, "bad maxSkew");
        require(block.timestamp >= r.submittedAt, "bad time");
        require(block.timestamp - r.submittedAt <= scope.maxSkew, "scope.skew exceeded");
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

    /// 供界面/读模型解释当前证据声明域问题；返回空串表示声明域通过。
    function checkScope(bytes32 requestId) public view returns (string memory) {
        Request storage r = _requests[requestId];
        Evidence storage e = _evidences[requestId];
        if (r.status == Status.None) return "unknown request";
        if (!e.exists) return "no evidence";
        Model storage m = _models[r.modelId];
        if (e.scope.modelRoot != m.root) return "scope.modelRoot mismatch";
        if ((e.scope.coverage & COV_FORWARD) == 0) return "coverage lacks forward";
        if (e.scope.coverage > 7) return "invalid coverage";
        if (e.scope.env == 0) return "scope.env empty";
        if (e.scope.env > 7) return "invalid environment";
        if (e.kind != KIND_ZK && e.kind != KIND_TEE) return "kind not execution proof";
        if (e.scope.env != (e.kind == KIND_ZK ? ENV_ZK : ENV_TEE)) return "kind/env mismatch";
        if (e.submittedAt < r.submittedAt || e.submittedAt > r.deadline ||
            e.submittedAt - r.submittedAt > e.scope.maxSkew) return "scope.skew exceeded";
        return "";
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
        require(verifiers[signer], "unauthorized verifier");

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
    /// 验证者授权在提交证据时检查；撤权不影响此前已合法提交的证据核验。
    function verifyRequest(bytes32 requestId) external {
        Request storage r = _requests[requestId];
        require(r.status == Status.Submitted, "bad status");
        string memory reason = checkScope(requestId);
        require(bytes(reason).length == 0, reason);
        Evidence storage e = _evidences[requestId];

        r.status = Status.Verified;
        r.evidenceDigest = e.digest;
        emit RequestVerified(requestId);
    }

    /// 截止后仍无法通过核验的声明可被标记拒绝（保留原始证据）；有效声明不可拒绝。
    function rejectRequest(bytes32 requestId) external {
        Request storage r = _requests[requestId];
        require(r.status == Status.Submitted, "bad status");
        require(block.timestamp > r.deadline, "challenge pending");
        require(_evidences[requestId].exists, "no evidence");
        string memory reason = checkScope(requestId);
        require(bytes(reason).length > 0, "scope matches");
        r.status = Status.Rejected;
        emit RequestRejected(requestId, reason);
    }

    /// 超时且没有证据时可置为 Expired；已有证据的请求不会被 expire 作废。
    function expireRequest(bytes32 requestId) external {
        Request storage r = _requests[requestId];
        require(r.status == Status.Submitted, "bad status");
        require(block.timestamp > r.deadline, "not expired yet");
        require(!_evidences[requestId].exists, "evidence exists");
        r.status = Status.Expired;
        emit RequestExpired(requestId);
    }

    // ---------- 4. 争议仲裁 ----------
    /// 挑战须在请求挑战期内发起；挑战金 >= minStake；模型须有可罚没质押。
    function openDispute(bytes32 requestId) external payable {
        Request storage r = _requests[requestId];
        Model storage m = _models[r.modelId];
        require(r.status == Status.Submitted || r.status == Status.Verified, "bad status");
        require(m.stake >= minStake, "model stake exhausted");
        require(msg.value >= minStake, "stake too low");
        require(block.timestamp <= r.deadline, "challenge closed");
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

    /// 仲裁者在仲裁窗口内裁决：判有责必须有 shiftDetected=true 报告；
    /// 存在欺诈报告时不得判无责；误报时挑战者质押归发布者。
    function resolveDispute(bytes32 requestId, bool providerFault) external onlyOwner {
        Request storage r = _requests[requestId];
        Dispute storage d = _disputes[requestId];
        require(r.status == Status.Disputed, "not disputed");
        require(d.challenger != address(0), "no dispute");
        require(!d.resolved, "resolved");
        require(block.timestamp <= d.deadline, "arbitration closed");

        AuditReport storage ar = _auditReports[requestId];
        if (providerFault) {
            require(ar.exists && ar.shiftDetected, "no fraud report");
        } else {
            require(!(ar.exists && ar.shiftDetected), "fraud report exists");
        }

        Model storage m = _models[r.modelId];
        uint256 slash = providerFault ? m.stake / 2 : 0;
        m.stake -= slash;
        uint256 payout = d.stake + slash;
        address payee = providerFault ? d.challenger : m.publisher;

        // 先更新状态，再做外部转账（CEI）
        activeDisputes[r.modelId] -= 1;
        d.resolved = true;
        d.providerFault = providerFault;
        r.status = Status.Resolved;

        (bool ok, ) = payable(payee).call{value: payout}("");
        require(ok, "transfer failed");
        emit DisputeResolved(requestId, providerFault, payout);
    }

    /// 仲裁超时后退还挑战金，未作责任判定；不扣发布者质押。
    function refundDispute(bytes32 requestId) external {
        Request storage r = _requests[requestId];
        Dispute storage d = _disputes[requestId];
        require(r.status == Status.Disputed, "bad status");
        require(block.timestamp > d.deadline, "arbitration pending");
        require(!d.resolved, "resolved");

        activeDisputes[r.modelId] -= 1;
        d.resolved = true;
        r.status = Status.Refunded;

        (bool ok, ) = payable(d.challenger).call{value: d.stake}("");
        require(ok, "transfer failed");
        emit DisputeRefunded(requestId, d.challenger, d.stake);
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
