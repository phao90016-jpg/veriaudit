import hashlib
import json
import sys
from pathlib import Path


def canonical(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(2**20), b""):
            h.update(chunk)
    return h.hexdigest()


def manifest(folder):
    files = sorted(p for p in Path(folder).iterdir()
                   if p.is_file() and p.suffix in {".json", ".txt", ".safetensors", ".bin", ".model", ".jinja"})
    if not any(p.suffix in {".safetensors", ".bin"} for p in files):
        raise ValueError("Missing weights")
    hashes = {p.name: digest(p) for p in files}
    return dict(files=hashes, root="0x" + hashlib.sha256(canonical(hashes)).hexdigest())


if __name__ == "__main__":
    Path("results/model.json").write_bytes(canonical(manifest(sys.argv[1])))
