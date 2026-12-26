"""GPU 추론만 단색 프레임으로 대체한다. ZIP 검사와 결과 저장은 action_vace.py의 실제 함수를 쓴다."""
import json
from pathlib import Path
import sys
import time
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import action_vace

package, takes, gray = Path(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3])
start = time.monotonic()
args = SimpleNamespace(control="depth", steps=12)
job, images, digest = action_vace.read_job(package, args.control)
folder = takes / (job["cut"] + "-" + job["runId"])
folder.mkdir(parents=True)
pixels = bytes([gray]) * (job["width"] * job["height"] * 3 * job["frames"])
action_vace.save_result(folder, pixels, args, job, start, digest)
print(json.dumps({"folder": str(folder), "frames": job["frames"], "inputs": len(images),
                  "reference": "_reference" in job, "depth": float(images.mean())}))
