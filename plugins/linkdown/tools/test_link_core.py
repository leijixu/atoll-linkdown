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


class OptionNeedsFfmpegTests(unittest.TestCase):
    class Option:
        def __init__(self, kind="video", fmt="137", streams=None, convert=""):
            self.kind = kind
            self.format = fmt
            self.streams = streams or []
            self.convert = convert

    def test_single_stream_video_does_not_need_ffmpeg(self):
        self.assertFalse(LINK_CORE.option_needs_ffmpeg(self.Option(streams=[("137", 10)])))

    def test_video_plus_audio_streams_need_ffmpeg(self):
        self.assertTrue(LINK_CORE.option_needs_ffmpeg(self.Option(streams=[("137", 10), ("140", 2)])))

    def test_plus_selector_needs_ffmpeg(self):
        self.assertTrue(LINK_CORE.option_needs_ffmpeg(self.Option(fmt="137+140")))
        self.assertTrue(LINK_CORE.option_needs_ffmpeg(self.Option(fmt="bestvideo+bestaudio")))

    def test_convert_needs_ffmpeg(self):
        self.assertTrue(LINK_CORE.option_needs_ffmpeg(self.Option(kind="audio", fmt="251", convert="flac")))
        self.assertTrue(LINK_CORE.option_needs_ffmpeg(self.Option(kind="audio", fmt="251", convert="mp3")))

    def test_untagged_audio_without_convert_does_not_need_ffmpeg(self):
        # 「仅音频 · 转为 MP3」在上游由 convert="mp3" 标记；只有 format 名时不能过度触发下载。
        self.assertFalse(LINK_CORE.option_needs_ffmpeg(self.Option(kind="audio", fmt="mp3")))

    def test_plain_audio_does_not_need_ffmpeg(self):
        self.assertFalse(LINK_CORE.option_needs_ffmpeg(self.Option(kind="audio", fmt="140", streams=[("140", 2)])))

    def test_gallery_does_not_need_ffmpeg(self):
        self.assertFalse(LINK_CORE.option_needs_ffmpeg(self.Option(kind="gallery", fmt="gallery")))


class CookieBrowserTests(unittest.TestCase):
    def test_supported_browser_is_normalized(self):
        self.assertEqual(LINK_CORE.normalize_cookie_browser(" Edge "), "edge")
        self.assertEqual(LINK_CORE.normalize_cookie_browser(""), "")

    def test_unknown_browser_is_rejected(self):
        with self.assertRaises(ValueError):
            LINK_CORE.normalize_cookie_browser("netscape")


class ProxyTests(unittest.TestCase):
    def test_supported_proxy_is_trimmed(self):
        self.assertEqual(LINK_CORE.normalize_proxy(" http://127.0.0.1:7890 "), "http://127.0.0.1:7890")
        self.assertEqual(LINK_CORE.normalize_proxy("socks5://127.0.0.1:1080"), "socks5://127.0.0.1:1080")
        self.assertEqual(LINK_CORE.normalize_proxy(""), "")

    def test_unsupported_or_control_character_proxy_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "代理只支持"):
            LINK_CORE.normalize_proxy("ftp://127.0.0.1")
        with self.assertRaisesRegex(ValueError, "代理地址无效"):
            LINK_CORE.normalize_proxy("http://127.0.0.1/\x00foo")
        with self.assertRaisesRegex(ValueError, "代理地址无效"):
            LINK_CORE.normalize_proxy("http://")


class AppDataCookieTests(unittest.TestCase):
    def test_browser_cookie_read_sees_real_appdata_and_restores(self):
        import types
        seen = {}

        def fake(name, logger=None):
            seen["appdata"] = os.environ.get("APPDATA")
            return ["cookie"]

        module = types.SimpleNamespace(browser_mode_cookies=fake)
        old = os.environ.get("APPDATA")
        os.environ["APPDATA"] = r"G:\plugin-data"
        try:
            self.assertTrue(LINK_CORE.patch_browser_cookies(r"C:\Users\me\AppData\Roaming", module))
            self.assertEqual(module.browser_mode_cookies("firefox"), ["cookie"])
            self.assertEqual(seen["appdata"], r"C:\Users\me\AppData\Roaming")
            self.assertEqual(os.environ.get("APPDATA"), r"G:\plugin-data")
        finally:
            if old is None:
                os.environ.pop("APPDATA", None)
            else:
                os.environ["APPDATA"] = old

    def test_patch_is_noop_when_upstream_has_no_browser_cookies(self):
        import types
        self.assertFalse(LINK_CORE.patch_browser_cookies("C:\\real", types.SimpleNamespace()))

    def test_appdata_restored_when_browser_read_raises(self):
        import types

        def boom(name, logger=None):
            raise RuntimeError("boom")

        module = types.SimpleNamespace(browser_mode_cookies=boom)
        old = os.environ.get("APPDATA")
        os.environ["APPDATA"] = r"G:\plugin-data"
        try:
            LINK_CORE.patch_browser_cookies(r"C:\Users\me\AppData\Roaming", module)
            with self.assertRaises(RuntimeError):
                module.browser_mode_cookies("firefox")
            self.assertEqual(os.environ.get("APPDATA"), r"G:\plugin-data")
        finally:
            if old is None:
                os.environ.pop("APPDATA", None)
            else:
                os.environ["APPDATA"] = old


class DownloadOptionTests(unittest.TestCase):
    class Option:
        def __init__(self, kind, res=0, size=0, convert=""):
            self.kind = kind
            self.res = res
            self.size = size
            self.convert = convert

    def setUp(self):
        self.options = [
            self.Option("video", 2160, 100),
            self.Option("video", 1080, 80),
            self.Option("video", 1080, 60),
            self.Option("video", 720, 40),
            self.Option("video", 360, 10),
            self.Option("audio", 0, 5),
            self.Option("audio", 0, 5, "mp3"),
        ]

    def test_best_video_prefers_highest_resolution(self):
        option = LINK_CORE.choose_download_option(self.options, prefer_res=0, prefer_kind="video")
        self.assertEqual(option.res, 2160)

    def test_resolution_cap_falls_back_to_lower_available(self):
        option = LINK_CORE.choose_download_option(self.options, prefer_res=1440, prefer_kind="video")
        self.assertEqual(option.res, 1080)
        self.assertEqual(option.size, 80)

    def test_exact_resolution_picks_largest_size(self):
        option = LINK_CORE.choose_download_option(self.options, prefer_res=1080, prefer_kind="video")
        self.assertEqual(option.res, 1080)
        self.assertEqual(option.size, 80)

    def test_audio_prefers_non_converted_stream(self):
        option = LINK_CORE.choose_download_option(self.options, prefer_kind="audio")
        self.assertEqual(option.kind, "audio")
        self.assertEqual(option.convert, "")

    def test_empty_options_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "没有可下载的清晰度"):
            LINK_CORE.choose_download_option([])


class ErrorPayloadTests(unittest.TestCase):
    """parse 失败回给上层的结构要同时带 message 和 error，避免服务层只读 error 时把真实原因丢掉。"""

    def test_error_payload_carries_message_and_error(self):
        payload = LINK_CORE.error_payload("该视频需要登录", "raw line")
        self.assertEqual(payload["message"], "该视频需要登录")
        self.assertEqual(payload["error"], "该视频需要登录")
        self.assertEqual(payload["raw"], "raw line")

    def test_error_payload_truncates_raw(self):
        payload = LINK_CORE.error_payload("失败", "x" * 2000)
        self.assertEqual(len(payload["raw"]), 1000)
        self.assertEqual(payload["error"], "失败")


class ErrorKindTests(unittest.TestCase):
    def test_login_errors(self):
        self.assertEqual(LINK_CORE.classify_error("该内容需要登录：在 设置 → 网络与登录 里登录这个网站"), "login")
        self.assertEqual(LINK_CORE.classify_error("登录已过期"), "login")

    def test_unavailable_errors(self):
        self.assertEqual(LINK_CORE.classify_error("[youtube] x: This video is unavailable"), "unavailable")
        self.assertEqual(LINK_CORE.classify_error("该视频是私享视频"), "unavailable")
        self.assertEqual(LINK_CORE.classify_error("This video is private"), "unavailable")
        self.assertEqual(LINK_CORE.classify_error("视频不可用（可能已删除、私密或地区限制）"), "unavailable")
        self.assertEqual(LINK_CORE.classify_error("视频为私密内容：需要用有权限的账号登录（设置 → 网络与登录）"), "unavailable")
        self.assertEqual(LINK_CORE.classify_error("This video has been deleted"), "unavailable")
        self.assertEqual(LINK_CORE.classify_error("视频不见了"), "unavailable")
        self.assertEqual(LINK_CORE.classify_error(
            "This video is no longer available because the YouTube account associated with this video has been terminated."
        ), "unavailable")

    def test_network_errors(self):
        self.assertEqual(LINK_CORE.classify_error("网络连接失败：请检查网络或代理设置"), "network")
        self.assertEqual(LINK_CORE.classify_error("YouTube 暂时拦截了当前网络（多半是代理 / VPN 节点被风控）"), "network")
        self.assertEqual(LINK_CORE.classify_error(
            "YouTube 暂时拦截了当前网络（多半是代理 / VPN 节点被风控）：换一个节点后重试；"
            "经常出现的话，在 设置 → 网络与登录 里登录 YouTube"
        ), "network")
        self.assertEqual(LINK_CORE.classify_error("parse timeout"), "network")
        self.assertEqual(LINK_CORE.classify_error("download timeout"), "network")
        self.assertEqual(LINK_CORE.classify_error("请求过于频繁 (429)，请稍后再试"), "network")
        self.assertEqual(LINK_CORE.classify_error("Connection terminated unexpectedly"), "network")
        self.assertEqual(LINK_CORE.classify_error("HTTP Error 503 Service Unavailable"), "network")
        self.assertEqual(LINK_CORE.classify_error("Sign in to confirm you are not a bot"), "network")

    def test_region_errors(self):
        self.assertEqual(LINK_CORE.classify_error("地区限制：请尝试更换代理节点"), "region")
        self.assertEqual(LINK_CORE.classify_error("This video is unavailable in your country"), "region")
        self.assertEqual(LINK_CORE.classify_error("This video is not available in your location"), "region")

    def test_unknown_returns_empty(self):
        self.assertEqual(LINK_CORE.classify_error(""), "")
        self.assertEqual(LINK_CORE.classify_error("随便一个错误"), "")
        self.assertEqual(LINK_CORE.classify_error("ffmpeg 处理失败（请确认程序目录下的 ffmpeg 文件夹完整）"), "")
        self.assertEqual(LINK_CORE.classify_error("磁盘空间不足"), "")

    def test_error_payload_includes_error_kind(self):
        self.assertEqual(LINK_CORE.error_payload("需要登录", "")["errorKind"], "login")


class YouTubeChannelTests(unittest.TestCase):
    def test_handle_root_and_tabs(self):
        self.assertEqual(
            LINK_CORE.parse_youtube_channel("https://www.youtube.com/@YouTube"),
            {"base": "https://www.youtube.com/@YouTube", "tab": ""},
        )
        self.assertEqual(
            LINK_CORE.parse_youtube_channel("https://www.youtube.com/@YouTube/videos"),
            {"base": "https://www.youtube.com/@YouTube", "tab": "videos"},
        )
        self.assertEqual(
            LINK_CORE.parse_youtube_channel("https://m.youtube.com/@handle/shorts?si=abc"),
            {"base": "https://www.youtube.com/@handle", "tab": "shorts"},
        )

    def test_channel_c_user_forms(self):
        self.assertEqual(
            LINK_CORE.parse_youtube_channel("https://www.youtube.com/channel/UCabc123/streams"),
            {"base": "https://www.youtube.com/channel/UCabc123", "tab": "streams"},
        )
        self.assertEqual(
            LINK_CORE.parse_youtube_channel("https://www.youtube.com/c/SomeName/playlists"),
            {"base": "https://www.youtube.com/c/SomeName", "tab": "playlists"},
        )
        self.assertEqual(
            LINK_CORE.parse_youtube_channel("https://www.youtube.com/user/oldname/"),
            {"base": "https://www.youtube.com/user/oldname", "tab": ""},
        )

    def test_non_channel_urls_are_ignored(self):
        self.assertIsNone(LINK_CORE.parse_youtube_channel("https://www.youtube.com/watch?v=abc"))
        self.assertIsNone(LINK_CORE.parse_youtube_channel("https://www.youtube.com/playlist?list=PL1"))
        self.assertIsNone(LINK_CORE.parse_youtube_channel("https://example.com/@foo"))
        self.assertIsNone(LINK_CORE.parse_youtube_channel("https://www.youtube.com/@han dle"))
        self.assertIsNone(LINK_CORE.parse_youtube_channel(""))

    def test_resolve_tab_defaults_and_override(self):
        root = {"base": "https://www.youtube.com/@x", "tab": ""}
        shorts = {"base": "https://www.youtube.com/@x", "tab": "shorts"}
        self.assertEqual(LINK_CORE.resolve_youtube_tab(root, ""), "videos")
        self.assertEqual(LINK_CORE.resolve_youtube_tab(shorts, ""), "shorts")
        self.assertEqual(LINK_CORE.resolve_youtube_tab(root, "yt:streams"), "streams")
        self.assertEqual(LINK_CORE.resolve_youtube_tab(shorts, "yt:playlists"), "playlists")
        self.assertEqual(LINK_CORE.resolve_youtube_tab(root, "yt:bogus"), "videos")
        # B站来源 key 不会误伤频道：不认识的 list-source 退回频道自身子页/默认。
        self.assertEqual(LINK_CORE.resolve_youtube_tab(shorts, "fav:123"), "shorts")

    def test_channel_sources_shape(self):
        sources = LINK_CORE.youtube_channel_sources("shorts")
        self.assertEqual([s["key"] for s in sources], ["yt:videos", "yt:shorts", "yt:streams", "yt:playlists"])
        self.assertEqual([s["label"] for s in sources], ["Videos", "Shorts", "Streams", "Playlists"])
        current = [s for s in sources if s["current"]]
        self.assertEqual(len(current), 1)
        self.assertEqual(current[0]["key"], "yt:shorts")


if __name__ == "__main__":
    unittest.main()
