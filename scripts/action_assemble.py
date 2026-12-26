"""승인한 20개 테이크를 검증하고 60초 무음 MP4로 합성한다."""
import argparse
from fractions import Fraction
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from uuid import UUID

from action_vace import CUTS, MODEL, MODELS


def require(ok, message):
    if not ok:
        raise ValueError(message)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "JSON 중복 키: " + key)
        result[key] = value
    return result


def reject_constant(value):
    raise ValueError("JSON에 유한하지 않은 수를 사용할 수 없습니다: " + value)


def read_json(path):
    require(path.stat().st_size <= 1024**2, "JSON 크기 초과")
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_object,
                      parse_constant=reject_constant)


def valid_hash(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def read_selection(path):
    selected = read_json(path)
    expected = {f"C{i:02d}" for i in range(1, len(CUTS))}
    require(isinstance(selected, dict) and set(selected) == expected, "C01~C20을 각각 선택해야 합니다")
    for cut, entry in selected.items():
        require(isinstance(entry, dict) and set(entry) == {"runId", "packageSha256", "sha256"},
                cut + ": 선택 항목 형식 오류")
        run = entry["runId"]
        require(isinstance(run, str) and str(UUID(run)) == run, cut + ": 표준 소문자 UUID 필요")
        require(valid_hash(entry["packageSha256"]), cut + ": 패키지 SHA256 형식 오류")
        require(valid_hash(entry["sha256"]), cut + ": 승인 영상 SHA256 형식 오류")
    return selected


def validate_meta(meta, cut, index, entry):
    keys = {"version", "workflow", "runId", "cut", "start", "frames", "fps", "model", "seed",
            "control", "steps", "seconds", "packageSha256", "sha256"}
    require(isinstance(meta, dict) and set(meta) == keys, cut + ": 테이크 메타 형식 오류")
    values = {"version": 1, "workflow": "wan-vace-1", "runId": entry["runId"], "cut": cut,
              "start": CUTS[index], "frames": CUTS[index + 1] - CUTS[index], "fps": 24,
              "packageSha256": entry["packageSha256"], "sha256": entry["sha256"]}
    require(meta["model"] in MODELS, cut + ": 모델 오류")
    for key, value in values.items():
        require(type(meta[key]) is type(value) and meta[key] == value, cut + ": 메타 불일치: " + key)
    require(type(meta["seed"]) is int and 0 <= meta["seed"] < 2**53, cut + ": 시드 오류")
    require(meta["control"] in ("depth", "pose"), cut + ": 제어 종류 오류")
    require(type(meta["steps"]) is int and 1 <= meta["steps"] <= 50, cut + ": 스텝 오류")
    require(type(meta["seconds"]) in (int, float) and math.isfinite(meta["seconds"])
            and meta["seconds"] >= 0, cut + ": 생성 시간 오류")
    require(valid_hash(meta["sha256"]), cut + ": 영상 SHA256 형식 오류")


def run_tool(command):
    completed = subprocess.run(command, capture_output=True, text=True, encoding="utf-8",
                               errors="replace", check=True, timeout=900, shell=False)
    require(not completed.stderr.strip(), command[0] + ": 영상 처리 오류: " + completed.stderr.strip())
    return completed.stdout


def probe_video(path, width, height, frames):
    data = json.loads(run_tool([
        "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-count_frames",
        "-show_streams", "-show_format", "-of", "json", str(path),
    ]))
    streams = data.get("streams", [])
    require(len(streams) == 1 and streams[0].get("codec_type") == "video", "단일 무음 영상만 허용합니다")
    stream = streams[0]
    require("mp4" in data.get("format", {}).get("format_name", "").split(","), "MP4 형식이 아닙니다")
    require(stream.get("codec_name") == "h264", "H264 영상이 아닙니다")
    require((stream.get("width"), stream.get("height")) == (width, height), "영상 해상도 불일치")
    require(Fraction(stream.get("avg_frame_rate", "0")) == 24
            and Fraction(stream.get("r_frame_rate", "0")) == 24, "영상 FPS 불일치")
    require(int(stream.get("nb_read_frames", "0")) == frames, "영상 프레임 수 불일치")
    require(Fraction(stream.get("start_time", "-1")) == 0, "영상 시작 시각 불일치")
    require(int(stream.get("duration_ts", "0")) * Fraction(stream.get("time_base", "0"))
            == Fraction(frames, 24), "영상 길이 불일치")


def assemble(takes, selection, output):
    selected = read_selection(selection)
    root = takes.resolve(strict=True)
    require(root.is_dir(), "테이크 루트가 디렉터리가 아닙니다")
    require(output.suffix.lower() == ".mp4", "출력 확장자는 .mp4여야 합니다")
    output = output.parent.resolve(strict=True) / output.name
    require(not os.path.lexists(output), "기존 출력 파일을 덮어쓸 수 없습니다")
    with tempfile.TemporaryDirectory(prefix="action-assemble-", dir=output.parent) as temp:
        work = Path(temp)
        names = []
        for index in range(len(CUTS) - 1):
            cut = f"C{index + 1:02d}"
            entry = selected[cut]
            directory = root / (cut + "-" + entry["runId"])
            require(directory.resolve(strict=True) == directory and directory.is_dir(), cut + ": 경로 이탈")
            require({p.name for p in directory.iterdir()} == {"take.json", "take.mp4"},
                    cut + ": take.json 및 take.mp4만 허용합니다")
            for name in ("take.json", "take.mp4"):
                source = directory / name
                require(source.resolve(strict=True) == source and source.is_file(), cut + ": 파일 경로 이탈")
            meta = read_json(directory / "take.json")
            validate_meta(meta, cut, index, entry)
            name = f"{index + 1:02d}.mp4"
            snapshot = work / name
            shutil.copyfile(directory / "take.mp4", snapshot)
            require(digest(snapshot) == entry["sha256"], cut + ": 영상 SHA256 불일치")
            probe_video(snapshot, 832, 480, CUTS[index + 1] - CUTS[index])
            names.append("file '" + name + "'\n")
        manifest = work / "inputs.txt"
        manifest.write_text("".join(names), encoding="utf-8")
        result = work / "assembled.mp4"
        run_tool([
            "ffmpeg", "-v", "error", "-nostdin", "-n", "-protocol_whitelist", "file",
            "-f", "concat", "-safe", "1", "-i", str(manifest), "-map", "0:v:0",
            "-vf", "scale=1280:720,setsar=1", "-r", "24", "-fps_mode", "cfr", "-an", "-sn", "-dn",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-threads", "2",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(result),
        ])
        probe_video(result, 1280, 720, CUTS[-1])
        # 같은 파일시스템의 검증 완료 파일을 기존 경로를 덮어쓰지 않고 원자적으로 등록한다.
        os.link(result, output)
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--takes", type=Path, required=True)
    parser.add_argument("--selection", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        print(assemble(args.takes, args.selection, args.output))
    except (ValueError, OSError, KeyError, TypeError, OverflowError, ZeroDivisionError,
            subprocess.SubprocessError) as error:
        print("합성 실패: " + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
