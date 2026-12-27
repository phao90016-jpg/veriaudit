"""Compatibility entry point. All chain benchmarks share an isolated deployment."""
from pathlib import Path
import subprocess

if __name__ == "__main__":
    subprocess.run(["node","node_modules/hardhat/internal/cli/cli.js","run","experiments/bench.js"],
                   cwd=Path(__file__).resolve().parents[1],check=True)
