"""합성 단색 테이크만 사용해 선택 검증과 20컷 합성을 확인한다."""
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import action_assemble as assembly


class AssembleTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix="action-assemble-test-")
        cls.addClassCleanup(cls.temporary.cleanup)
        cls.root = Path(cls.temporary.name)
        cls.takes = cls.root / "takes with ' quote"
        cls.takes.mkdir()
        cls.selection = cls.root / "selection.json"
        cls.selected = {}
        cls.metadata = {}
        for index in range(20):
            cut = f"C{index + 1:02d}"
            run = str(UUID(int=index + 1))
            directory = cls.takes / (cut + "-" + run)
            directory.mkdir()
            video = directory / "take.mp4"
            gray = 10 + 11 * index
            cls.make_video(video, assembly.CUTS[index + 1] - assembly.CUTS[index],
                           color="0x" + f"{gray:02x}" * 3)
            entry = {"runId": run, "packageSha256": f"{index + 1:064x}", "sha256": assembly.digest(video)}
            meta = {"version": 1, "workflow": "wan-vace-1", "runId": run, "cut": cut,
                    "start": assembly.CUTS[index], "frames": assembly.CUTS[index + 1] - assembly.CUTS[index],
                    "fps": 24, "model": assembly.MODEL, "seed": index, "control": "depth", "steps": 20,
                    "seconds": 0.25, "packageSha256": entry["packageSha256"], "sha256": entry["sha256"]}
            cls.selected[cut] = entry
            cls.metadata[cut] = meta
            (directory / "take.json").write_text(json.dumps(meta), encoding="utf-8")
        cls.first = cls.takes / ("C01-" + cls.selected["C01"]["runId"])

    @staticmethod
    def make_video(path, frames=72, width=832, height=480, fps=24, codec="libx264", color="black"):
        subprocess.run([
            "ffmpeg", "-v", "error", "-nostdin", "-n", "-f", "lavfi", "-i",
            f"color=c={color}:s={width}x{height}:r={fps}", "-frames:v", str(frames), "-an",
            "-c:v", codec, "-threads", "1", "-pix_fmt", "yuv420p", str(path),
        ], capture_output=True, check=True, timeout=60, shell=False)

    def setUp(self):
        self.selection.write_text(json.dumps(dict(reversed(list(self.selected.items())))), encoding="utf-8")
        self.output = self.root / (self.id().split(".")[-1] + ".mp4")

    def attempt(self):
        return assembly.assemble(self.takes, self.selection, self.output)

    def assert_rejected(self, message=None):
        with self.assertRaises((ValueError, OSError), msg=message):
            self.attempt()
        self.assertFalse(self.output.exists())
        self.assertEqual(list(self.root.glob("action-assemble-*")), [])

    def test_cli_20_cut_order_and_output(self):
        completed = subprocess.run([
            sys.executable, "-B", str(Path(assembly.__file__)), "--takes", str(self.takes),
            "--selection", str(self.selection), "--output", str(self.output),
        ], capture_output=True, text=True, check=True, timeout=180, shell=False)
        self.assertIn(self.output.name, completed.stdout)
        assembly.probe_video(self.output, 1280, 720, 1440)
        # 프레임마다 단색 평균을 읽어 모든 경계와 컷 순서가 보존됐는지 확인한다.
        pixels = subprocess.run([
            "ffmpeg", "-v", "error", "-i", str(self.output), "-vf", "scale=1:1",
            "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
        ], capture_output=True, check=True, timeout=90, shell=False).stdout
        self.assertEqual(len(pixels), 1440 * 3)
        for index in range(20):
            expected = 10 + 11 * index
            for frame in range(assembly.CUTS[index], assembly.CUTS[index + 1]):
                self.assertLessEqual(abs(pixels[frame * 3] - expected), 4, (index, frame))

    def test_invalid_selections(self):
        variants = []
        missing = copy.deepcopy(self.selected)
        del missing["C20"]
        variants.append(missing)
        extra = copy.deepcopy(self.selected)
        extra["C21"] = copy.deepcopy(extra["C01"])
        variants.extend([extra, [], None])
        missing_hash = copy.deepcopy(self.selected)
        del missing_hash["C01"]["sha256"]
        variants.append(missing_hash)
        for field, value in (("runId", "../../escape"), ("runId", "1"), ("runId", None),
                             ("runId", "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA"),
                             ("runId", "00000000000000000000000000000001"),
                             ("packageSha256", "A" * 64), ("packageSha256", "0" * 63),
                             ("sha256", "A" * 64), ("sha256", "0" * 63), ("sha256", None),
                             ("sha256", "f" * 64)):
            selected = copy.deepcopy(self.selected)
            selected["C01"][field] = value
            variants.append(selected)
        for selected in variants:
            with self.subTest(selected=selected):
                self.selection.write_text(json.dumps(selected), encoding="utf-8")
                self.assert_rejected()

    def test_duplicate_json_keys(self):
        for content in ('{"C01":{},' + json.dumps(self.selected)[1:],
                        json.dumps(self.selected).replace('"runId":', '"runId":"duplicate","runId":', 1)):
            with self.subTest(content=content[:100]):
                self.selection.write_text(content, encoding="utf-8")
                self.assert_rejected()
        meta_path = self.first / "take.json"
        original = meta_path.read_text(encoding="utf-8")
        try:
            meta_path.write_text('{"fps":24,' + original[1:], encoding="utf-8")
            self.selection.write_text(json.dumps(self.selected), encoding="utf-8")
            self.assert_rejected()
        finally:
            meta_path.write_text(original, encoding="utf-8")

    def test_invalid_metadata_and_hash(self):
        path = self.first / "take.json"
        original = path.read_text(encoding="utf-8")
        cases = [(key, value) for key, value in (
            ("version", True), ("workflow", "other"), ("runId", self.selected["C02"]["runId"]),
            ("cut", "C02"), ("start", 1), ("frames", 71), ("fps", 24.0), ("model", "other"),
            ("seed", -1), ("seed", True), ("steps", 0), ("steps", True), ("control", "other"),
            ("seconds", -1), ("seconds", float("inf")), ("seconds", float("nan")),
            ("packageSha256", "f" * 64), ("sha256", "f" * 64), ("sha256", "F" * 64),
        )]
        try:
            for key, value in cases:
                with self.subTest(key=key, value=value):
                    meta = copy.deepcopy(self.metadata["C01"])
                    meta[key] = value
                    path.write_text(json.dumps(meta), encoding="utf-8")
                    self.assert_rejected()
            meta = copy.deepcopy(self.metadata["C01"])
            del meta["steps"]
            path.write_text(json.dumps(meta), encoding="utf-8")
            self.assert_rejected()
        finally:
            path.write_text(original, encoding="utf-8")

    def test_missing_and_extra_files(self):
        for name in ("take.json", "take.mp4"):
            path = self.first / name
            saved = self.root / (name + ".saved")
            path.rename(saved)
            try:
                self.assert_rejected()
            finally:
                saved.rename(path)
        extra = self.first / "unexpected.txt"
        extra.write_text("extra", encoding="utf-8")
        try:
            self.assert_rejected()
        finally:
            extra.unlink()

    def test_directory_escape(self):
        outside = self.root / "outside"
        self.first.rename(outside)
        try:
            try:
                self.first.symlink_to(outside, target_is_directory=True)
            except OSError as error:
                self.skipTest("디렉터리 심볼릭 링크 권한 없음: " + str(error))
            self.assert_rejected()
        finally:
            if self.first.is_symlink():
                self.first.unlink()
            outside.rename(self.first)

    def test_file_escape(self):
        path = self.first / "take.mp4"
        outside = self.root / "outside.mp4"
        path.rename(outside)
        try:
            try:
                path.symlink_to(outside)
            except OSError as error:
                self.skipTest("파일 심볼릭 링크 권한 없음: " + str(error))
            self.assert_rejected()
        finally:
            if path.is_symlink():
                path.unlink()
            outside.rename(path)

    def test_invalid_real_video_specs(self):
        video = self.first / "take.mp4"
        meta_path = self.first / "take.json"
        original_meta = meta_path.read_text(encoding="utf-8")
        original_selection = self.selection.read_text(encoding="utf-8")
        saved = self.root / "original.mp4"
        video.rename(saved)
        try:
            for settings in ({"width": 640}, {"fps": 25}, {"frames": 71}, {"codec": "mpeg4"}):
                with self.subTest(settings=settings):
                    self.make_video(video, **settings)
                    meta = copy.deepcopy(self.metadata["C01"])
                    meta["sha256"] = assembly.digest(video)
                    meta_path.write_text(json.dumps(meta), encoding="utf-8")
                    selected = copy.deepcopy(self.selected)
                    selected["C01"]["sha256"] = meta["sha256"]
                    self.selection.write_text(json.dumps(selected), encoding="utf-8")
                    self.assert_rejected()
                    video.unlink()
            video.write_bytes(b"not an mp4")
            meta["sha256"] = assembly.digest(video)
            meta_path.write_text(json.dumps(meta), encoding="utf-8")
            selected["C01"]["sha256"] = meta["sha256"]
            self.selection.write_text(json.dumps(selected), encoding="utf-8")
            with self.assertRaises(subprocess.CalledProcessError):
                self.attempt()
            self.assertFalse(self.output.exists())
        finally:
            if video.exists():
                video.unlink()
            saved.rename(video)
            meta_path.write_text(original_meta, encoding="utf-8")
            self.selection.write_text(original_selection, encoding="utf-8")

    def test_replaced_take_cannot_reuse_package_approval(self):
        video = self.first / "take.mp4"
        meta_path = self.first / "take.json"
        original_meta = meta_path.read_text(encoding="utf-8")
        saved = self.root / "approved.mp4"
        video.rename(saved)
        try:
            self.make_video(video, color="blue")
            replacement_hash = assembly.digest(video)
            self.assertNotEqual(replacement_hash, self.selected["C01"]["sha256"])
            for replace_meta in (False, True):
                with self.subTest(replace_meta=replace_meta):
                    meta = copy.deepcopy(self.metadata["C01"])
                    if replace_meta:
                        meta["sha256"] = replacement_hash
                    self.assertEqual(meta["packageSha256"], self.selected["C01"]["packageSha256"])
                    meta_path.write_text(json.dumps(meta), encoding="utf-8")
                    message = "메타 불일치: sha256" if replace_meta else "영상 SHA256 불일치"
                    with self.assertRaisesRegex(ValueError, message):
                        self.attempt()
                    self.assertFalse(self.output.exists())
                    self.assertEqual(list(self.root.glob("action-assemble-*")), [])
        finally:
            if video.exists():
                video.unlink()
            saved.rename(video)
            meta_path.write_text(original_meta, encoding="utf-8")

    def test_audio_and_bad_probe_specs(self):
        stream = {"codec_type": "video", "codec_name": "h264", "width": 832, "height": 480,
                  "avg_frame_rate": "24/1", "r_frame_rate": "24/1", "nb_read_frames": "72",
                  "start_time": "0.000000", "duration_ts": 36864, "time_base": "1/12288"}
        valid = {"streams": [stream], "format": {"format_name": "mov,mp4,m4a,3gp,3g2,mj2"}}
        variants = []
        audio = copy.deepcopy(valid)
        audio["streams"].append({"codec_type": "audio", "codec_name": "aac"})
        variants.append(audio)
        for key, value in (("avg_frame_rate", "24000/1001"), ("r_frame_rate", "25/1"),
                           ("nb_read_frames", "71"), ("start_time", "1"), ("duration_ts", 36865)):
            data = copy.deepcopy(valid)
            data["streams"][0][key] = value
            variants.append(data)
        for data in variants:
            with self.subTest(data=data), patch.object(assembly, "run_tool", return_value=json.dumps(data)):
                with self.assertRaises(ValueError):
                    assembly.probe_video(Path("synthetic.mp4"), 832, 480, 72)

    def test_existing_output_preserved(self):
        self.output.write_bytes(b"existing output")
        with self.assertRaisesRegex(ValueError, "기존 출력"):
            self.attempt()
        self.assertEqual(self.output.read_bytes(), b"existing output")

    def test_failed_output_validation_does_not_publish(self):
        real_probe = assembly.probe_video

        def probe(path, width, height, frames):
            if width == 1280:
                raise ValueError("출력 검사 실패")
            return real_probe(path, width, height, frames)

        with patch.object(assembly, "probe_video", side_effect=probe), patch.object(assembly, "run_tool") as tool:
            # 입력 검사는 실제 ffprobe로 수행하고 합성 명령만 생략한다.
            real_tool = self.real_run_tool
            tool.side_effect = lambda command: real_tool(command) if command[0] == "ffprobe" else ""
            self.assert_rejected()

    real_run_tool = staticmethod(assembly.run_tool)


if __name__ == "__main__":
    unittest.main(verbosity=2)
