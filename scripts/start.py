"""在本机启动 VeriAudit，复用已有部署，仅关闭自己启动的节点。"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from experiments.common import connect, load_contract


def main():
    os.chdir(ROOT)
    hardhat = ROOT / "node_modules/hardhat"
    package = hardhat / "package.json"
    if not package.is_file():
        sys.exit("请先运行 npm ci")
    cli = hardhat / json.loads(package.read_text())["bin"]["hardhat"]
    if not cli.exists():
        sys.exit("请先运行 npm ci")
    if os.environ.get("RPC_URL", "http://127.0.0.1:8545") != "http://127.0.0.1:8545":
        sys.exit("自动启动仅支持默认本地地址。自定义节点请单独部署和启动 app.py。")
    node = None
    try:
        subprocess.run(["node", cli, "compile"], check=True)
        Path("cache").mkdir(exist_ok=True)
        try:
            w3 = connect()
        except RuntimeError as exc:
            if "无法连接" not in str(exc):
                raise
            with open("cache/node.log", "w") as log:
                node = subprocess.Popen(["node", cli, "node", "--hostname", "127.0.0.1"],
                                        stdout=log, stderr=subprocess.STDOUT)
            for _ in range(60):
                if node.poll() is not None:
                    sys.exit("节点启动失败，请查看 cache/node.log")
                time.sleep(0.3)
                try:
                    w3 = connect()
                    break
                except RuntimeError:
                    continue
            else:
                sys.exit("等待节点超时，请查看 cache/node.log")
        try:
            contract = load_contract(w3)
            artifact = Path("artifacts/contracts/VeriAudit.sol/VeriAudit.json")
            if w3.to_hex(w3.eth.get_code(contract.address)) != json.loads(artifact.read_text())["deployedBytecode"]:
                raise RuntimeError("合约代码已更新")
        except (RuntimeError, ValueError, KeyError) as exc:
            if os.environ.get("CONTRACT_ADDRESS"):
                raise
            print(exc)
            subprocess.run(["node", cli, "run", "scripts/deploy.js", "--network", "localhost"], check=True)
        subprocess.run([sys.executable, "-m", "streamlit", "run", "app.py",
                        "--server.address=127.0.0.1"], check=True)
    finally:
        if node is not None and node.poll() is None:
            node.terminate()
            node.wait(timeout=10)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
