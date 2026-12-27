"""请求读模型。历史和回执均取自当前合约。"""
from datetime import datetime, timezone

from web3 import Web3

STATUS = ["未登记", "已提交", "声明匹配", "争议中", "已裁决", "已过期", "已退款", "已拒绝"]
KINDS = ["无证据", "ZK 证明", "TEE 报告", "行为检验（仅报告）"]
EVENTS = {
    "RequestSubmitted": "提交请求", "EvidenceSubmitted": "提交证据",
    "RequestVerified": "声明匹配", "RequestExpired": "标记过期",
    "AuditReportSubmitted": "锚定行为审计",
    "DisputeOpened": "发起挑战", "DisputeResolved": "裁决完成",
    "RequestRejected": "拒绝不匹配声明",
    "DisputeRefunded": "退还质押",
}
REASONS = {
    "unknown request": "请求不存在",
    "no evidence": "等待验证者提交证据",
    "scope.modelRoot mismatch": "证据中的模型根与登记记录不一致",
    "coverage lacks forward": "覆盖范围缺少前向计算",
    "invalid coverage": "覆盖范围包含未知标记",
    "scope.env empty": "未声明执行环境",
    "invalid environment": "执行环境包含未知标记",
    "scope.skew exceeded": "证据提交时间超出声明允许的偏差",
    "evidence deadline passed": "超过请求截止时间才提交证据",
    "kind not execution proof": "行为检验报告不能作为单请求执行证明",
    "kind/env mismatch": "证据类型与执行环境不匹配",
    "invalid coverage": "覆盖范围包含未知标记",
    "bad maxSkew": "maxSkew 超出协议上限",
    "unauthorized verifier": "验证者未获授权",
    "not scope.verifier": "声明的验证者与提交者不一致",
    "bad signature": "证据签名与绑定字段不匹配",
}


def timestamp(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")


def identifier(value):
    value = value.strip()
    if not value:
        raise ValueError("请输入标识")
    if value.startswith("0x"):
        if len(value) != 66 or any(x not in "0123456789abcdefABCDEF" for x in value[2:]):
            raise ValueError("链上标识需要 64 位十六进制字符")
        return Web3.to_bytes(hexstr=value)
    return Web3.keccak(text=value)


def history(contract, start, end):
    """按区块倒序查询，限制单次查询范围。"""
    for high in range(end, start - 1, -2000):
        logs = contract.events.RequestSubmitted.get_logs(
            from_block=max(start, high - 1999), to_block=high)
        for entry in reversed(logs):
            yield Web3.to_hex(entry.args.requestId)


def record(w3, contract, rid, start, head):
    f = contract.functions
    def read(fn):
        return fn.call(block_identifier=head.number)

    request = read(f.getRequest(rid))
    if not request[6]:
        raise ValueError("当前合约中没有这条请求")
    evidence = read(f.getEvidence(rid))
    audit_report = read(f.getAuditReport(rid))
    dispute = read(f.getDispute(rid))
    model = read(f.getModel(request[0]))
    reason = read(f.checkScope(rid))
    submitted = contract.events.RequestSubmitted.get_logs(
        from_block=start, to_block=head.number, argument_filters={"requestId": rid})
    if not submitted:
        raise RuntimeError("缺少请求登记事件，请刷新节点状态")
    start = submitted[0].blockNumber
    events = []
    for name, label in EVENTS.items():
        logs = submitted if name == "RequestSubmitted" else getattr(contract.events, name).get_logs(
                from_block=start, to_block=head.number, argument_filters={"requestId": rid})
        for log in logs:
            receipt = w3.eth.get_transaction_receipt(log.transactionHash)
            if receipt.blockHash != log.blockHash:
                raise RuntimeError("交易回执与事件所属区块不一致，请刷新")
            events.append({
                "sender": receipt["from"], "gasUsed": receipt.gasUsed,
                "timestamp": w3.eth.get_block(log.blockNumber).timestamp,
                "event": name, "action": label, "block": log.blockNumber,
                "transaction": Web3.to_hex(log.transactionHash),
                "args": dict(log.args), "index": log.logIndex,
            })
    events.sort(key=lambda event: (event["block"], event["index"]))
    def fields(method, values):
        components = method.abi["outputs"][0]["components"]
        return dict(zip((item["name"] for item in components), values, strict=True))

    named_evidence = fields(f.getEvidence(rid), evidence)
    scope = f.getEvidence(rid).abi["outputs"][0]["components"][2]["components"]
    named_evidence["scope"] = dict(zip((x["name"] for x in scope), evidence[2], strict=True))
    named_audit = fields(f.getAuditReport(rid), audit_report)
    snapshot = {
        "request": fields(f.getRequest(rid), request),
        "model": fields(f.getModel(request[0]), model),
        "dispute": fields(f.getDispute(rid), dispute),
        "evidence": named_evidence,
        "audit_report": named_audit,
    }
    if w3.eth.get_block(head.number).hash != head.hash:
        raise RuntimeError("读取期间节点已重置，请刷新")
    return {
        "snapshot": snapshot, "chainId": w3.eth.chain_id, "contract": contract.address,
        "block": head.number, "blockHash": head.hash, "requestId": rid,
        "scopeError": reason, "events": events,
    }
