// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./IVeriAudit.sol";

/**
 * VeriAudit v2 实现。
 *
 * 说明：
 *   - 模型登记不可覆盖，modelId 同时绑定发布者、模型承诺和验证密钥摘要；
 *   - 用户发起请求，指定服务商提交输出与证明摘要；
 *   - 链下验证器运行 zk/linearProof.js，白名单验证者用 EIP-712 签名提交复验结论；
 *   - 合约不冒充已经直接在 EVM 内验证 secp256k1 证明；
 *   - 仲裁者由 owner 配置，仲裁必须等待争议期结束，服务商自己的质押承担罚没。
 */
contract VeriAudit is IVeriAudit {
    bytes32 public constant KIND_ZK_INFERENCE =
        keccak256("veriaudit-pedersen-linear-v1");
    uint8 public constant COV_FORWARD = 1;
    uint8 public constant ENV_ZK = 4;

    bytes32 private constant _EIP712_DOMAIN_TYPEHASH =
        keccak256(
            "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
        );
    bytes32 private constant _ATTESTATION_TYPEHASH =
        keccak256(
            "VerificationAttestation(bytes32 requestId,bytes32 modelId,bytes32 inputHash,bytes32 outputHash,bytes32 evidenceDigest,bytes32 statementHash,bytes32 verificationKeyDigest,bytes32 scopeModelRoot,uint8 coverage,uint8 env,uint64 maxSkew,address scopeVerifier,bool valid)"
        );
    bytes32 private constant _HASHED_NAME = keccak256("VeriAudit");
    bytes32 private constant _HASHED_VERSION = keccak256("2");
    uint256 private constant _SECP256K1_HALF_N =
        0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    address public immutable owner;
    uint64 public responsePeriod = 1 hours;
    uint64 public challengePeriod = 1 hours;
    uint64 public disputeResolutionPeriod = 1 hours;
    uint256 public minModelStake = 0.01 ether;
    uint256 public minProviderStake = 0.02 ether;
    uint256 public minChallengeStake = 0.01 ether;

    mapping(bytes32 => Model) private _models;
    mapping(bytes32 => Request) private _requests;
    mapping(bytes32 => Evidence) private _evidences;
    mapping(bytes32 => Dispute) private _disputes;
    mapping(address => uint256) public providerStake;
    mapping(address => bool) public verifiers;
    mapping(address => bool) public arbitrators;
    bool private _entered;

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    modifier onlyArbitrator() {
        require(arbitrators[msg.sender], "not arbitrator");
        _;
    }

    modifier nonReentrant() {
        require(!_entered, "reentrant call");
        _entered = true;
        _;
        _entered = false;
    }

    constructor() {
        owner = msg.sender;
        verifiers[msg.sender] = true;
        arbitrators[msg.sender] = true;
    }

    // ------------------------------------------------------------------
    // 治理与角色
    // ------------------------------------------------------------------

    function setVerifier(address account, bool allowed) external onlyOwner {
        require(account != address(0), "zero verifier");
        verifiers[account] = allowed;
    }

    function setArbitrator(address account, bool allowed) external onlyOwner {
        require(account != address(0), "zero arbitrator");
        arbitrators[account] = allowed;
    }

    function setPeriods(
        uint64 newResponsePeriod,
        uint64 newChallengePeriod,
        uint64 newDisputeResolutionPeriod
    ) external onlyOwner {
        require(newResponsePeriod > 0, "zero response period");
        require(newChallengePeriod > 0, "zero challenge period");
        require(newDisputeResolutionPeriod > 0, "zero resolution period");
        responsePeriod = newResponsePeriod;
        challengePeriod = newChallengePeriod;
        disputeResolutionPeriod = newDisputeResolutionPeriod;
    }

    function setMinimumStakes(
        uint256 modelStake,
        uint256 providerStakeAmount,
        uint256 challengeStake
    ) external onlyOwner {
        minModelStake = modelStake;
        minProviderStake = providerStakeAmount;
        minChallengeStake = challengeStake;
    }

    function registerProvider() external payable override {
        require(msg.value >= minProviderStake, "provider stake too low");
        providerStake[msg.sender] += msg.value;
        emit ProviderRegistered(msg.sender, providerStake[msg.sender]);
    }

    function addProviderStake() external payable override {
        require(msg.value > 0, "zero stake");
        providerStake[msg.sender] += msg.value;
        emit ProviderStakeAdded(msg.sender, msg.value, providerStake[msg.sender]);
    }

    // ------------------------------------------------------------------
    // 不可覆盖的模型版本
    // ------------------------------------------------------------------

    function deriveModelId(
        address publisher,
        bytes32 root,
        bytes32 manifestHash,
        bytes32 proofSystem,
        bytes32 verificationKeyDigest,
        uint32 version
    ) public view returns (bytes32) {
        return
            keccak256(
                abi.encode(
                    block.chainid,
                    address(this),
                    publisher,
                    root,
                    manifestHash,
                    proofSystem,
                    verificationKeyDigest,
                    version
                )
            );
    }

    function registerModel(
        bytes32 modelId,
        bytes32 root,
        bytes32 manifestHash,
        bytes32 proofSystem,
        bytes32 verificationKeyDigest,
        uint32 version,
        string calldata artifactURI
    ) external payable override {
        require(msg.value >= minModelStake, "model stake too low");
        require(root != bytes32(0), "bad model root");
        require(manifestHash != bytes32(0), "bad manifest hash");
        require(proofSystem != bytes32(0), "bad proof system");
        require(verificationKeyDigest != bytes32(0), "bad verification key");
        require(bytes(artifactURI).length != 0, "empty model URI");
        require(version > 0, "bad version");
        require(
            modelId ==
                deriveModelId(
                    msg.sender,
                    root,
                    manifestHash,
                    proofSystem,
                    verificationKeyDigest,
                    version
                ),
            "model id mismatch"
        );

        Model storage model = _models[modelId];
        require(model.publisher == address(0), "model already registered");
        model.root = root;
        model.manifestHash = manifestHash;
        model.proofSystem = proofSystem;
        model.verificationKeyDigest = verificationKeyDigest;
        model.artifactURI = artifactURI;
        model.publisher = msg.sender;
        model.registeredAt = uint64(block.timestamp);
        model.stake = msg.value;
        model.active = true;
        model.version = version;

        emit ModelRegistered(
            modelId,
            root,
            proofSystem,
            verificationKeyDigest,
            msg.sender,
            version
        );
    }

    function revokeModel(bytes32 modelId) external override {
        Model storage model = _models[modelId];
        require(model.publisher == msg.sender, "not publisher");
        require(model.active, "already inactive");
        model.active = false;
        emit ModelRevoked(modelId, model.version);
    }

    // ------------------------------------------------------------------
    // 用户下单与服务商响应
    // ------------------------------------------------------------------

    function deriveRequestId(
        address requester,
        address provider,
        bytes32 modelId,
        bytes32 inputHash,
        bytes32 configHash,
        bytes32 nonce
    ) public view returns (bytes32) {
        return
            keccak256(
                abi.encode(
                    block.chainid,
                    address(this),
                    requester,
                    provider,
                    modelId,
                    inputHash,
                    configHash,
                    nonce
                )
            );
    }

    function createRequest(
        bytes32 requestId,
        bytes32 modelId,
        bytes32 inputHash,
        bytes32 configHash,
        bytes32 nonce,
        address provider
    ) external override {
        require(provider != address(0), "zero provider");
        require(provider != msg.sender, "requester cannot be provider");
        require(providerStake[provider] >= minProviderStake, "provider not bonded");
        require(inputHash != bytes32(0), "bad input hash");
        require(configHash != bytes32(0), "bad config hash");
        require(nonce != bytes32(0), "bad nonce");

        Model storage model = _models[modelId];
        require(model.publisher != address(0), "model not registered");
        require(model.active, "model inactive");
        require(
            requestId ==
                deriveRequestId(
                    msg.sender,
                    provider,
                    modelId,
                    inputHash,
                    configHash,
                    nonce
                ),
            "request id mismatch"
        );
        require(_requests[requestId].status == Status.None, "duplicate request");

        uint64 deadline = uint64(block.timestamp) + responsePeriod;
        Request storage request = _requests[requestId];
        request.modelId = modelId;
        request.inputHash = inputHash;
        request.configHash = configHash;
        request.nonce = nonce;
        request.requester = msg.sender;
        request.provider = provider;
        request.submittedAt = uint64(block.timestamp);
        request.responseDeadline = deadline;
        request.status = Status.Requested;

        emit RequestSubmitted(
            requestId,
            modelId,
            msg.sender,
            provider,
            nonce,
            deadline
        );
    }

    function submitResponse(
        bytes32 requestId,
        bytes32 outputHash,
        bytes32 evidenceDigest,
        bytes32 statementHash,
        Scope calldata scope,
        string calldata proofURI
    ) external override {
        Request storage request = _requests[requestId];
        require(request.status == Status.Requested, "bad request status");
        require(msg.sender == request.provider, "not assigned provider");
        require(block.timestamp <= request.responseDeadline, "response expired");
        require(outputHash != bytes32(0), "bad output hash");
        require(evidenceDigest != bytes32(0), "bad evidence digest");
        require(statementHash != bytes32(0), "bad statement hash");
        require(bytes(proofURI).length != 0, "empty proof URI");

        Model storage model = _models[request.modelId];
        require(model.active, "model inactive");
        require(scope.modelRoot == model.root, "scope model mismatch");
        // 最小内核只证明确定性前向线性运算，不允许声称覆盖采样或工具调用。
        require(scope.coverage == COV_FORWARD, "scope coverage unsupported");
        require(scope.env == ENV_ZK, "scope env must be ZK");
        require(scope.maxSkew > 0, "zero max skew");
        require(scope.verifier != address(0), "zero scope verifier");

        request.outputHash = outputHash;
        request.evidenceDigest = evidenceDigest;
        request.statementHash = statementHash;
        request.verificationKeyDigest = model.verificationKeyDigest;
        request.scope = scope;
        request.proofURI = proofURI;
        request.status = Status.ResponseSubmitted;

        emit ResponseSubmitted(
            requestId,
            msg.sender,
            outputHash,
            evidenceDigest,
            statementHash,
            proofURI
        );
    }

    // ------------------------------------------------------------------
    // EIP-712 链下复验签名
    // ------------------------------------------------------------------

    function domainSeparator() public view returns (bytes32) {
        return
            keccak256(
                abi.encode(
                    _EIP712_DOMAIN_TYPEHASH,
                    _HASHED_NAME,
                    _HASHED_VERSION,
                    block.chainid,
                    address(this)
                )
            );
    }

    function verificationDigest(
        bytes32 requestId,
        bool valid,
        Scope memory scope
    )
        public
        view
        returns (bytes32)
    {
        Request storage request = _requests[requestId];
        require(request.status == Status.ResponseSubmitted, "no response");
        bytes32 structHash = keccak256(
            _attestationPreimage(request, requestId, scope, valid)
        );
        return
            keccak256(
                abi.encodePacked("\x19\x01", domainSeparator(), structHash)
            );
    }

    /**
     * 分段构造与 abi.encode 完全相同的静态字序列。
     *
     * 直接在一个 abi.encode 中放入十四个字段会触发 Solidity 0.8.20
     * 旧代码生成器的 Stack too deep；分段后仍保持原 EIP-712 类型和摘要。
     */
    function _attestationPreimage(
        Request storage request,
        bytes32 requestId,
        Scope memory scope,
        bool valid
    ) private view returns (bytes memory) {
        bytes memory requestPart = abi.encode(
            _ATTESTATION_TYPEHASH,
            requestId,
            request.modelId,
            request.inputHash,
            request.outputHash,
            request.evidenceDigest,
            request.statementHash,
            request.verificationKeyDigest
        );
        bytes memory scopePart = abi.encode(
            scope.modelRoot,
            scope.coverage,
            scope.env,
            scope.maxSkew,
            scope.verifier
        );
        return
            abi.encodePacked(
                requestPart,
                scopePart,
                valid ? bytes32(uint256(1)) : bytes32(0)
            );
    }

    function attestVerification(
        bytes32 requestId,
        bool valid,
        Scope calldata scope,
        bytes calldata signature
    ) external override {
        Request storage request = _requests[requestId];
        require(request.status == Status.ResponseSubmitted, "no response");
        require(block.timestamp <= request.responseDeadline, "response expired");

        require(scope.modelRoot == request.scope.modelRoot, "scope model mismatch");
        require(scope.coverage == request.scope.coverage, "scope coverage mismatch");
        require(scope.env == request.scope.env, "scope env mismatch");
        require(scope.maxSkew == request.scope.maxSkew, "scope skew mismatch");
        require(scope.verifier == request.scope.verifier, "scope verifier mismatch");
        require(
            uint64(block.timestamp) - request.submittedAt <= scope.maxSkew,
            "scope skew exceeded"
        );

        bytes32 digest = verificationDigest(requestId, valid, scope);
        address signer = _recover(digest, signature);
        require(verifiers[signer], "signature not from verifier");
        require(signer == scope.verifier, "scope verifier not signer");

        uint64 challengeDeadline = uint64(block.timestamp) + challengePeriod;
        request.verifiedAt = uint64(block.timestamp);
        request.challengeDeadline = challengeDeadline;
        request.verificationValid = valid;
        request.status = valid ? Status.ProofVerified : Status.ProofRejected;

        Evidence storage evidence = _evidences[requestId];
        evidence.digest = request.evidenceDigest;
        evidence.statementHash = request.statementHash;
        evidence.proofURI = request.proofURI;
        evidence.scope = scope;
        evidence.verifier = signer;
        evidence.submittedAt = uint64(block.timestamp);
        evidence.valid = valid;
        evidence.exists = true;

        emit VerificationAttested(
            requestId,
            signer,
            valid,
            request.evidenceDigest,
            request.statementHash
        );
    }

    // ------------------------------------------------------------------
    // 超时、确认、争议与结算
    // ------------------------------------------------------------------

    function expireRequest(bytes32 requestId) external override {
        Request storage request = _requests[requestId];
        require(
            request.status == Status.Requested ||
                request.status == Status.ResponseSubmitted,
            "bad request status"
        );
        require(block.timestamp > request.responseDeadline, "not expired");
        request.status = Status.Expired;
        emit RequestExpired(requestId);
    }

    function finalizeRequest(bytes32 requestId) external override {
        Request storage request = _requests[requestId];
        require(
            request.status == Status.ProofVerified ||
                request.status == Status.ProofRejected,
            "not finalized-ready"
        );
        require(
            request.challengeDeadline != 0 &&
                block.timestamp > request.challengeDeadline,
            "challenge period active"
        );
        request.status = Status.Finalized;
        emit RequestFinalized(requestId, request.verificationValid);
    }

    function openDispute(bytes32 requestId) external payable override {
        Request storage request = _requests[requestId];
        require(
            request.status == Status.ProofVerified ||
                request.status == Status.ProofRejected,
            "request not attestable"
        );
        require(
            request.challengeDeadline != 0 &&
                block.timestamp <= request.challengeDeadline,
            "challenge period closed"
        );
        require(msg.value >= minChallengeStake, "challenge stake too low");
        Dispute storage dispute = _disputes[requestId];
        require(dispute.challenger == address(0), "dispute exists");

        uint64 deadline = uint64(block.timestamp) + disputeResolutionPeriod;
        _disputes[requestId] = Dispute({
            challenger: msg.sender,
            stake: msg.value,
            openedAt: uint64(block.timestamp),
            deadline: deadline,
            resolved: false,
            providerFault: false
        });
        request.status = Status.Disputed;

        emit DisputeOpened(requestId, msg.sender, msg.value, deadline);
    }

    function resolveDispute(bytes32 requestId, bool providerFault)
        external
        override
        onlyArbitrator
        nonReentrant
    {
        Request storage request = _requests[requestId];
        Dispute storage dispute = _disputes[requestId];
        require(request.status == Status.Disputed, "not disputed");
        require(dispute.challenger != address(0), "no dispute");
        require(!dispute.resolved, "already resolved");
        require(block.timestamp >= dispute.deadline, "dispute period active");

        dispute.resolved = true;
        dispute.providerFault = providerFault;
        request.status = Status.Resolved;

        uint256 payout;
        address provider = request.provider;
        if (providerFault) {
            uint256 slashable = providerStake[provider];
            uint256 slash = slashable / 2;
            providerStake[provider] = slashable - slash;
            payout = slash + dispute.stake;
            _sendValue(dispute.challenger, payout);
        } else {
            payout = dispute.stake;
            _sendValue(provider, payout);
        }

        emit DisputeResolved(
            requestId,
            msg.sender,
            providerFault,
            payout
        );
    }

    function _sendValue(address recipient, uint256 amount) private {
        if (amount == 0) return;
        (bool ok, ) = payable(recipient).call{value: amount}("");
        require(ok, "native transfer failed");
    }

    function _recover(bytes32 digest, bytes calldata signature)
        private
        pure
        returns (address)
    {
        require(signature.length == 65, "bad signature length");
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly ("memory-safe") {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        require(v == 27 || v == 28, "bad signature v");
        require(
            uint256(s) <= _SECP256K1_HALF_N,
            "signature s too high"
        );
        address signer = ecrecover(digest, v, r, s);
        require(signer != address(0), "invalid signature");
        return signer;
    }

    // ------------------------------------------------------------------
    // 查询
    // ------------------------------------------------------------------

    function getModel(bytes32 modelId) external view override returns (Model memory) {
        return _models[modelId];
    }

    function getRequest(bytes32 requestId)
        external
        view
        override
        returns (Request memory)
    {
        return _requests[requestId];
    }

    function getEvidence(bytes32 requestId)
        external
        view
        override
        returns (Evidence memory)
    {
        return _evidences[requestId];
    }

    function getDispute(bytes32 requestId)
        external
        view
        override
        returns (Dispute memory)
    {
        return _disputes[requestId];
    }
}
