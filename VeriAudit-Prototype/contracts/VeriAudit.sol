// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./IVeriAudit.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

contract VeriAudit is IVeriAudit, Ownable2Step, ReentrancyGuard, EIP712 {
    uint256 public constant minStake = 0.01 ether;
    uint64 public constant PERIOD = 1 hours;
    uint64 public constant MAX_SKEW = 1 hours;
    uint64 public constant TTL = 15 minutes;
    bytes32 private constant TYPEHASH = keccak256(
        "Evidence(bytes32 requestId,bytes32 requestHash,bytes32 digest,uint8 kind,bytes32 scopeHash,uint64 issuedAt,uint256 nonce,string uri)"
    );
    address public immutable arbiter;
    mapping(address => bool) public verifiers;
    mapping(address => mapping(uint256 => bool)) public used;
    mapping(bytes32 => address) public modelPublisher;
    mapping(bytes32 => Model) public models;
    mapping(bytes32 => Request) private requests;
    mapping(bytes32 => mapping(uint8 => Evidence)) private evidence;
    mapping(bytes32 => Dispute) public disputes;
    mapping(address => uint256) public pendingWithdrawals;
    mapping(bytes32 => Batch) public batches;
    uint256 public totalBatches;

    constructor(address judge) Ownable(msg.sender) EIP712("VeriAudit", "2") {
        require(judge != address(0) && judge != msg.sender, "invalid arbiter");
        arbiter = judge;
    }

    function setVerifier(address account, bool allowed) external onlyOwner {
        verifiers[account] = allowed;
        emit VerifierUpdated(account, allowed);
    }

    function registerModel(bytes32 id, uint32 version, bytes32 root) external payable {
        require(msg.value >= minStake, "stake too low");
        require(root != 0 && id != 0, "empty model");
        bytes32 key = keccak256(abi.encode(id, version));
        require(models[key].publisher == address(0), "version exists");
        address publisher = modelPublisher[id];
        require(publisher == address(0) || publisher == msg.sender, "not publisher");
        modelPublisher[id] = msg.sender;
        models[key] = Model(root, msg.sender, true, 0, msg.value, 0);
        emit ModelRegistered(key, id, version, root, msg.sender);
    }

    function revokeModel(bytes32 key) external {
        Model storage m = models[key];
        require(m.publisher == msg.sender && m.active, "not active publisher");
        m.active = false;
        uint64 release = uint64(block.timestamp) + PERIOD;
        if (release > m.unlockAt) m.unlockAt = release;
        emit ModelRevoked(key);
    }

    function releaseStake(bytes32 key) external {
        Model storage m = models[key];
        require(m.publisher == msg.sender && !m.active && m.stake > 0, "not releasable");
        require(block.timestamp > m.unlockAt && m.disputes == 0, "locked");
        pendingWithdrawals[msg.sender] += m.stake;
        m.stake = 0;
    }

    function submitRequest(bytes32 id, bytes32 key, bytes32 input, bytes32 output, bytes32 config) external {
        Model storage m = models[key];
        require(m.active && m.stake >= minStake, "inactive");
        require(m.publisher == msg.sender, "not publisher");
        require(requests[id].status == Status.None, "duplicate request");
        require(input != 0 && output != 0 && config != 0, "empty commitment");
        uint64 nowTs = uint64(block.timestamp);
        requests[id] = Request(key, input, output, config, msg.sender, nowTs, Status.Submitted, nowTs + PERIOD);
        m.unlockAt = nowTs + 2 * PERIOD;
        emit RequestSubmitted(id, key);
    }

    // Stable across later status changes. The model key points to an immutable root.
    function requestHash(bytes32 id) public view returns (bytes32) {
        Request storage r = requests[id];
        require(r.status != Status.None, "unknown request");
        return keccak256(abi.encode(id, r.modelKey, r.inputHash, r.outputHash, r.configHash, r.provider, r.submittedAt));
    }

    function submitEvidence(bytes32 id, Evidence calldata e, bytes calldata signature) external {
        Request storage r = requests[id];
        require(r.status == Status.Submitted || r.status == Status.Evidenced, "not pending");
        require(block.timestamp <= r.deadline, "evidence late");
        require(e.kind >= 1 && e.kind <= 3 && e.digest != 0, "invalid evidence");
        require(evidence[id][e.kind].digest == 0, "duplicate evidence");
        Scope calldata s = e.scope;
        require(s.modelRoot == models[r.modelKey].root, "root mismatch");
        require(s.coverage & 1 != 0 && s.coverage <= 7 && s.env > 0 && s.env <= 7, "scope mismatch");
        require(s.maxSkew <= MAX_SKEW && block.timestamp - r.submittedAt <= s.maxSkew, "invalid skew");
        require(e.issuedAt >= r.submittedAt && e.issuedAt <= block.timestamp &&
            block.timestamp - e.issuedAt <= TTL, "invalid time");
        bytes32 envelope = keccak256(abi.encode(TYPEHASH, id, requestHash(id), e.digest, e.kind,
            keccak256(abi.encode(s)), e.issuedAt, e.nonce, keccak256(bytes(e.uri))));
        address signer = ECDSA.recover(_hashTypedDataV4(envelope), signature);
        require(signer == s.verifier, "signature mismatch");
        require(verifiers[signer], "not verifier");
        require(!used[signer][e.nonce], "nonce used");
        used[signer][e.nonce] = true;
        evidence[id][e.kind] = e;
        r.status = Status.Evidenced;
        emit EvidenceSubmitted(id, e.kind, signer, e.digest, e.uri);
    }

    function verifyRequest(bytes32 id) external {
        Request storage r = requests[id];
        // Evidenced requires at least one signed, matching scope at admission.
        require(r.status == Status.Evidenced, "no pending evidence");
        r.status = Status.Verified;
        emit RequestVerified(id);
    }

    function expireRequest(bytes32 id) external {
        Request storage r = requests[id];
        require(r.status == Status.Submitted && block.timestamp > r.deadline, "not expirable");
        r.status = Status.Expired;
        emit RequestExpired(id);
    }

    function openDispute(bytes32 id, bytes32 claim) external payable {
        Request storage r = requests[id];
        require(r.status == Status.Verified || r.status == Status.Evidenced || r.status == Status.Expired, "not challengeable");
        require(msg.sender != r.provider, "self challenge");
        require(block.timestamp <= r.deadline + PERIOD, "window closed");
        require(msg.value == minStake && claim != 0, "invalid challenge");
        uint64 end = uint64(block.timestamp) + PERIOD;
        disputes[id] = Dispute(msg.sender, end, false, 0);
        models[r.modelKey].disputes++;
        r.status = Status.Disputed;
        emit DisputeOpened(id, msg.sender, end, claim);
    }

    function resolveDispute(bytes32 id, bool fault, bytes32 reason) external {
        require(msg.sender == arbiter, "not arbiter");
        Request storage r = requests[id];
        Dispute storage d = disputes[id];
        require(r.status == Status.Disputed, "not disputed");
        require(block.timestamp >= d.deadline && reason != 0, "early or missing reason");
        Model storage m = models[r.modelKey];
        uint256 penalty = fault ? m.stake / 2 : 0;
        m.stake -= penalty;
        m.disputes--;
        d.providerFault = fault;
        d.reason = reason;
        r.status = Status.Resolved;
        pendingWithdrawals[fault ? d.challenger : r.provider] += minStake + penalty;
        emit DisputeResolved(id, fault, minStake + penalty, msg.sender, reason);
    }

    function withdraw() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        require(amount > 0, "nothing due");
        pendingWithdrawals[msg.sender] = 0;
        (bool ok,) = payable(msg.sender).call{value: amount}("");
        require(ok, "transfer failed");
        emit Withdrawn(msg.sender, amount);
    }

    function submitBatch(bytes32 root, uint32 count) external {
        require(root != 0 && count > 0 && batches[root].count == 0, "invalid batch");
        batches[root] = Batch(msg.sender, uint64(block.timestamp), count);
        totalBatches++;
        emit BatchSubmitted(root, count, msg.sender, uint64(block.timestamp));
    }

    function verifyBatchInclusion(bytes32 root, bytes32 id, bytes32[] calldata proof) external view returns (bool) {
        return batches[root].count > 0 && batches[root].submitter == requests[id].provider &&
            MerkleProof.verifyCalldata(proof, root, requestHash(id));
    }

    function getRequest(bytes32 id) external view returns (Request memory) { return requests[id]; }
    function getEvidence(bytes32 id, uint8 kind) external view returns (Evidence memory) { return evidence[id][kind]; }
}
