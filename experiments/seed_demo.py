"""写入三条可重复初始化的样本请求，保留已有状态。"""
from common import connect, load_contract, send_tx, keccak_hex


def run():
    w3 = connect()
    contract = load_contract(w3)
    f = contract.functions
    _, publisher, provider, verifier, challenger = w3.eth.accounts[:5]
    if not f.verifiers(verifier).call():
        raise RuntimeError("请先授权本地验证者")
    mid = keccak_hex("qwen3-0.6b-v1")
    root = keccak_hex("weights-root-qwen3-0.6b")
    manifest = keccak_hex("manifest-qwen3-0.6b-v1")
    stake = f.minStake().call()
    model = f.getModel(mid).call()
    if model[0] == bytes(32):
        send_tx(w3, f.registerModel(mid, root, manifest, 1), publisher, value=stake)
    elif not model[5] or model[0] != root:
        raise ValueError("预设模型已撤销或根不符，请改用其他登记标识")
    for i in range(1, 4):
        name = f"request-{i:03d}"
        rid = keccak_hex(name)
        if f.getRequest(rid).call()[6]:
            print(f"{name} 已存在，保留现状")
            continue
        send_tx(w3, f.submitRequest(rid, mid, keccak_hex("input-" + name),
                                    keccak_hex("output-" + name)), provider)
        if i != 3:
            scope = (root, 1, 1, 3600, verifier)
            send_tx(w3, f.submitEvidence(rid, keccak_hex("evidence-" + name), 3, scope), verifier)
            send_tx(w3, f.verifyRequest(rid), provider)
        if i == 2:
            send_tx(w3, f.openDispute(rid), challenger, value=stake)
        print(name, ["声明匹配", "争议中", "待交证"][i - 1])


if __name__ == "__main__":
    run()
