import importlib.util
import os
import tempfile
import unittest
from pathlib import Path


MODULE = Path(__file__).with_name("link_core.py")
SPEC = importlib.util.spec_from_file_location("link_core", MODULE)
LINK_CORE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(LINK_CORE)


class FfmpegDirTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / "ffmpeg.exe").write_bytes(b"ffmpeg")
        (self.root / "ffprobe.exe").write_bytes(b"ffprobe")

    def tearDown(self):
        self.temp.cleanup()

    def test_no_override_returns_none(self):
        self.assertIsNone(LINK_CORE.resolve_ffmpeg_dir(""))

    def test_relative_path_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "绝对路径"):
            LINK_CORE.resolve_ffmpeg_dir("ffmpeg")

    def test_missing_binary_is_rejected(self):
        (self.root / "ffprobe.exe").unlink()
        with self.assertRaisesRegex(ValueError, "ffprobe.exe"):
            LINK_CORE.resolve_ffmpeg_dir(str(self.root))

    def test_file_instead_of_directory_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "普通目录"):
            LINK_CORE.resolve_ffmpeg_dir(str(self.root / "ffmpeg.exe"))

    def test_valid_directory_is_returned_as_absolute_path(self):
        self.assertEqual(
            LINK_CORE.resolve_ffmpeg_dir(str(self.root)),
            os.path.abspath(self.root),
        )


if __name__ == "__main__":
    unittest.main()
