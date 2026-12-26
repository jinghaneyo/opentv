"""로컬 또는 대여 GPU에서 한 컷을 처리한다. 서버·외부 API를 시작하지 않는다."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from uuid import UUID
from zipfile import ZipFile

CUTS = [0, 72, 120, 168, 240, 312, 408, 480, 552, 624, 720, 792, 864, 960, 1032, 1104, 1200, 1248, 1320, 1368, 1440]
MODEL = "wan2.1_vace_1.3B_fp16.safetensors"
MODELS = (MODEL, "wan2.1_vace_14B_fp16.safetensors")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read_job(path, control):
    from PIL import Image
    import numpy as np
    limit = 256 * 1024**2
    require(path.stat().st_size < limit, "작업 파일 크기 초과")
    with path.open("rb") as source:
        snapshot = source.read(limit)
    require(len(snapshot) < limit, "작업 파일 크기 초과")
    with ZipFile(io.BytesIO(snapshot)) as z:
        require(z.getinfo("job.json").file_size < 1024**2, "명세 크기 초과")
        job = json.loads(z.read("job.json"))
        require(job["version"] == 1 and job["workflow"] == "wan-vace-1" and job["model"] in MODELS,
                "지원하지 않는 버전 또는 모델")
        require(str(UUID(job["runId"])) == job["runId"], "잘못된 실행 ID")
        i = [f"C{n:02d}" for n in range(1, 21)].index(job["cut"])
        n = CUTS[i+1] - CUTS[i]
        require((job["start"], job["frames"], job["fps"], job["width"], job["height"]) ==
                (CUTS[i], n, 24, 832, 480), "시간축 또는 크기 불일치")
        require([c["frame"] for c in job["cameras"]] == list(range(CUTS[i], CUTS[i+1])), "카메라 시간축 불일치")
        require(isinstance(job["prompt"], str) and job["prompt"].strip() and len(job["prompt"]) <= 4000
                and type(job["seed"]) is int and 0 <= job["seed"] < 2**53, "프롬프트 또는 시드 오류")
        files = [f"{kind}/{f:04d}.png" for kind in ("pose", "depth") for f in range(n)]
        if "reference.png" in job["inputs"]:
            files.append("reference.png")
        require(sorted(z.namelist()) == sorted(files + ["job.json"]) and sorted(job["inputs"]) == sorted(files), "입력 파일 불일치")
        images = []
        for name in files:
            require(z.getinfo(name).file_size <= 2 * 1024**2, "프레임 크기 초과")
            data = z.read(name)
            require(hashlib.sha256(data).hexdigest() == job["inputs"][name], "프레임 손상")
            with Image.open(io.BytesIO(data)) as image:
                require(image.format == "PNG" and image.size == (832, 480), "PNG 규격 오류")
                if name == "reference.png":
                    job["_reference"] = np.array(image.convert("RGB"))
                elif name.startswith(control + "/"):
                    images.append(np.asarray(image.convert("RGB")))
                else:
                    image.verify()
        # 4n+1 제약을 맞추기 위해 마지막 자세를 반복하고 디코딩 후 제거한다.
        return job, np.stack(images + [images[-1]]), hashlib.sha256(snapshot).hexdigest()


def generate(args, job, images):
    sys.path.insert(0, str(args.comfy.resolve(strict=True)))
    sys.argv = [sys.argv[0]]
    import torch
    import nodes
    from comfy_extras.nodes_wan import WanVaceToVideo
    from comfy_extras.nodes_model_advanced import ModelSamplingSD3
    require(torch.cuda.is_available(), "CUDA 장치가 필요합니다")
    require(job["model"] in nodes.UNETLoader.INPUT_TYPES()["required"]["unet_name"][0],
            "ComfyUI에 선택한 가중치가 없습니다. " + job["model"])
    with torch.inference_mode():
        clip, = nodes.CLIPLoader().load_clip("umt5_xxl_fp8_e4m3fn_scaled.safetensors", "wan")
        encode = nodes.CLIPTextEncode().encode
        pos, = encode(clip, job["prompt"])
        neg, = encode(clip, "static, blurry, extra limbs, merged bodies, duplicate people, subtitles, watermark")
        del clip
        vae, = nodes.VAELoader().load_vae("wan_2.1_vae.safetensors")
        ref = job.get("_reference")
        out = WanVaceToVideo.execute(pos, neg, vae, 832, 480, len(images), 1, 1.0,
                                     control_video=torch.from_numpy(images).float() / 255,
                                     reference_image=None if ref is None else torch.from_numpy(ref)[None].float() / 255)
        model, = nodes.UNETLoader().load_unet(job["model"], "default")
        model, = ModelSamplingSD3().patch(model, 8.0)
        samples, = nodes.KSampler().sample(model, job["seed"], args.steps, 5.0, "uni_pc", "simple", out[0], out[1], out[2])
        if out[3]:
            samples = {**samples, "samples": samples["samples"][:, :, out[3]:]}
        video, = nodes.VAEDecode().decode(vae, samples)
        require(len(video) == len(images), "생성 프레임 수 불일치")
        print("최대 CUDA 할당 MiB", round(torch.cuda.max_memory_allocated() / 1024**2))
        return (video[:-1].clamp(0, 1) * 255).byte().cpu().numpy().tobytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--comfy", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--control", choices=("depth", "pose"), default="depth")
    parser.add_argument("--steps", type=int, default=20, choices=range(1, 51))
    args = parser.parse_args()
    start = time.monotonic()
    job, images, package_hash = read_job(args.package, args.control)
    target = args.output / (job["cut"] + "-" + job["runId"])
    require(not target.exists(), "이미 처리한 실행 ID입니다")
    print(job["cut"], args.control, job["frames"], "프레임 생성 시작", flush=True)
    data = generate(args, job, images)
    args.output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output, prefix=".vace-") as stage:
        folder = Path(stage) / "result"
        folder.mkdir()
        save_result(folder, data, args, job, start, package_hash)
        require(not target.exists(), "같은 실행 결과가 이미 저장되었습니다")
        folder.rename(target)
    print(target / "take.mp4", round(time.monotonic() - start, 2), "초")


def save_result(folder, data, args, job, start, package_hash):
    result = folder / "take.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-n", "-f", "rawvideo", "-pix_fmt", "rgb24",
                    "-s", "832x480", "-r", "24", "-i", "pipe:0", "-an", "-c:v", "libx264",
                    "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(result)], input=data, check=True)
    meta = {key: job[key] for key in ("version", "workflow", "runId", "cut", "start", "frames", "fps", "model", "seed")}
    meta.update(control=args.control, steps=args.steps, seconds=round(time.monotonic() - start, 2),
                packageSha256=package_hash,
                sha256=hashlib.sha256(result.read_bytes()).hexdigest())
    (folder / "take.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
