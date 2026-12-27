"""Seed the deployed local demo using the same adapter as Streamlit."""
import json
import subprocess
from pathlib import Path

if __name__ == "__main__":
    payload = dict(name="demo-001",action="demo",input='{"system":"","user":"demo","tools":[]}',
                   output="example",config='{"seed":0,"tools":[]}',kind=3,report='{"demo":true}')
    subprocess.run(["node","scripts/console.js"],input=json.dumps(payload),text=True,
                   cwd=Path(__file__).resolve().parents[1],check=True)
