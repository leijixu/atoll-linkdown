import argparse
import json
import os
import sys
import threading
import time


def parse_args():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="")
    parser.add_argument("--data-dir", required=True)
    parser.add_argument("--out", default="")
    parser.add_argument("--download", action="store_true")
    parser.add_argument("--option-index", type=int, default=-1)
    parser.add_argument("--ffmpeg-dir", default="")
    parser.add_argument("--cookies-from-browser", default="",
                        help="从本机浏览器读取 cookies：edge/chrome/firefox/brave/opera/vivaldi/chromium")
    parser.add_argument("--filename-template", default="title_quality",
                        choices=("title_quality", "title", "title_id", "uploader_title"))
    parser.add_argument("--codec-preference", default="compat",
                        choices=("compat", "quality", "best"))
    parser.add_argument("--connections", type=int, default=1)
    parser.add_argument("--fragment-threads", type=int, default=1)
    parser.add_argument("--subfolder", choices=("none", "platform", "platform_uploader"), default="none")
    parser.add_argument("--save-cover", action="store_true")
    parser.add_argument("--embed-cover", action="store_true")
    parser.add_argument("--save-subs", action="store_true")
    parser.add_argument("--save-danmaku", action="store_true")
    parser.add_argument("--burn-danmaku", action="store_true")
    parser.add_argument("--sub-langs", choices=("zh_orig", "zh", "all"), default="zh_orig")
    parser.add_argument("--proxy", default="")
    parser.add_argument("--list-source", default="")
    parser.add_argument("--my-favs", action="store_true")
    parser.add_argument("--prefer-res", type=int, default=-1)
    parser.add_argument("--prefer-kind", choices=("video", "audio"), default="")
    parser.add_argument("--bili-login", action="store_true", help="B 站扫码登录并保存 Cookie")
    parser.add_argument("--bili-status", action="store_true", help="查询 B 站登录状态")
    parser.add_argument("--bili-logout", action="store_true", help="退出 B 站登录并删除本地 Cookie")
    parser.add_argument("--no-ffmpeg", action="store_true",
                        help="调用方已确认缺少 ffmpeg：需要合并/转码的清晰度直接拒绝，不要产出分离文件")
    parser.add_argument("--max-seconds", type=int, default=180)
    return parser.parse_args()


BROWSER_COOKIE_SOURCES = {"firefox", "edge", "chrome", "brave", "opera", "vivaldi", "chromium"}
PROXY_SCHEMES = ("http://", "https://", "socks5://", "socks5h://")


def normalize_cookie_browser(value):
    name = str(value or "").strip().lower()
    if not name:
        return ""
    if name not in BROWSER_COOKIE_SOURCES:
        raise ValueError("不支持的浏览器 Cookie 来源")
    return name


def normalize_proxy(value):
    proxy = str(value or "").strip()
    if not proxy:
        return ""
    if len(proxy) > 500 or any(ord(ch) < 32 or ord(ch) == 127 for ch in proxy):
        raise ValueError("代理地址无效")
    if not proxy.lower().startswith(PROXY_SCHEMES):
        raise ValueError("代理只支持 http/https/socks5/socks5h")
    return proxy


def bili_status():
    from app import bilibili
    info = bilibili.account_info()
    print(json.dumps({"ok": True, "loggedIn": info is not None, "account": info}, ensure_ascii=False))
    return 0


def bili_logout():
    from app import bilibili
    bilibili.logout()
    print(json.dumps({"ok": True}, ensure_ascii=False))
    return 0


def bili_login(max_seconds=180):
    import base64
    import io
    import time

    import segno
    from app import bilibili

    qr = bilibili.QrLogin()
    url = qr.generate()
    image = io.BytesIO()
    segno.make(url, error="m").save(image, kind="png", scale=6, border=2)
    print(json.dumps({
        "event": "qr",
        "url": url,
        "png": base64.b64encode(image.getvalue()).decode("ascii"),
    }, ensure_ascii=False), flush=True)

    deadline = time.time() + max_seconds
    last = None
    failures = 0
    while time.time() < deadline:
        try:
            status, message = qr.poll()
            failures = 0
        except Exception as error:  # noqa: BLE001 - 网络抖动不立刻判死
            failures += 1
            if failures >= 3:
                print(json.dumps({"event": "error", "status": "error",
                                  "message": str(error)}, ensure_ascii=False), flush=True)
                return 1
            time.sleep(2)
            continue
        if status != last:
            print(json.dumps({"event": "status", "status": status, "message": message},
                             ensure_ascii=False), flush=True)
            last = status
        if status == bilibili.SUCCESS:
            info = bilibili.account_info()
            print(json.dumps({"event": "success", "account": info}, ensure_ascii=False), flush=True)
            return 0
        if status in (bilibili.EXPIRED, bilibili.ERROR):
            print(json.dumps({"event": "error", "status": status, "message": message},
                             ensure_ascii=False), flush=True)
            return 1
        time.sleep(2)
    print(json.dumps({"event": "error", "status": "timeout", "message": "二维码已超时"},
                     ensure_ascii=False), flush=True)
    return 1


def option_needs_ffmpeg(option):
    """需要合并/转码的选项：多流合并（视频+音轨）、指定转换编码。纯解析不受影响。"""
    if getattr(option, "convert", ""):
        return True
    streams = getattr(option, "streams", None) or []
    fmt = str(getattr(option, "format", "") or "")
    if "+" in fmt or "bestvideo" in fmt:
        return True
    return len(streams) > 1


def choose_download_option(options, option_index=-1, prefer_res=-1, prefer_kind=""):
    if option_index >= 0:
        if option_index >= len(options):
            raise ValueError("清晰度索引超出范围")
        return options[option_index]
    if prefer_kind == "audio":
        audios = [row for row in options if row.kind == "audio"]
        if not audios:
            raise ValueError("这个视频没有可下载的音频")
        plain = [row for row in audios if not getattr(row, "convert", "")]
        return max(plain or audios, key=lambda row: row.size or 0)
    videos = [row for row in options if row.kind == "video"]
    if prefer_res >= 0:
        if not videos:
            raise ValueError("这个视频没有可下载的视频")
        if prefer_res == 0:
            return max(videos, key=lambda row: (row.res or 0, row.size or 0))
        exact = [row for row in videos if (row.res or 0) == prefer_res]
        if exact:
            return max(exact, key=lambda row: row.size or 0)
        lower = [row for row in videos if (row.res or 0) <= prefer_res]
        if lower:
            return max(lower, key=lambda row: (row.res or 0, row.size or 0))
        return min(videos, key=lambda row: (row.res or 99999, row.size or 0))
    return min(videos, key=lambda row: (row.res or 99999, row.size or 0)) if videos else options[-1]


def resolve_ffmpeg_dir(value):
    if not value:
        return None
    if not os.path.isabs(value):
        raise ValueError("--ffmpeg-dir 必须是绝对路径")
    selected = os.path.abspath(value)
    if os.path.islink(selected) or not os.path.isdir(selected):
        raise ValueError("--ffmpeg-dir 必须是普通目录")
    for name in ("ffmpeg.exe", "ffprobe.exe"):
        if not os.path.isfile(os.path.join(selected, name)):
            raise ValueError(f"--ffmpeg-dir 缺少 {name}")
    return selected


def main():
    args = parse_args()
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass
    os.makedirs(args.data_dir, exist_ok=True)
    temp = os.path.join(args.data_dir, "tmp")
    os.makedirs(temp, exist_ok=True)
    os.environ["APPDATA"] = args.data_dir
    os.environ["PYTHONIOENCODING"] = "utf-8"
    os.environ["TEMP"] = temp
    os.environ["TMP"] = temp

    if args.bili_login:
        sys.exit(bili_login())
    if args.bili_status:
        sys.exit(bili_status())
    if args.bili_logout:
        sys.exit(bili_logout())
    if not args.url and not args.my_favs:
        print(json.dumps({"ok": False, "error": "缺少 --url"}, ensure_ascii=False))
        sys.exit(2)

    if not getattr(sys, "frozen", False):
        upstream = os.environ.get("LINKDOWN_UPSTREAM")
        if upstream:
            sys.path.insert(0, upstream)

    try:
        ffmpeg_dir = resolve_ffmpeg_dir(args.ffmpeg_dir)
    except ValueError as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        sys.exit(2)

    from app import config as app_config

    if ffmpeg_dir:
        app_config.ffmpeg_dir = lambda: ffmpeg_dir

    from app import core
    from app.config import Settings

    settings = Settings.load()
    settings.max_concurrent = 1
    settings.connections = min(max(args.connections, 1), 32)
    settings.fragment_threads = min(max(args.fragment_threads, 1), 16)
    try:
        settings.proxy = normalize_proxy(args.proxy)
    except ValueError as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        sys.exit(2)
    try:
        cookie_browser = normalize_cookie_browser(args.cookies_from_browser)
    except ValueError as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        sys.exit(2)
    if cookie_browser:
        settings.cookie_mode = "browser"
        settings.cookie_browser = cookie_browser
    else:
        settings.cookie_mode = "none"
    settings.save_cover = args.save_cover
    settings.embed_cover = args.embed_cover
    settings.save_danmaku = args.save_danmaku or args.burn_danmaku
    settings.burn_danmaku = args.burn_danmaku
    settings.keep_original = True
    settings.save_subs = args.save_subs
    settings.sub_langs = args.sub_langs
    settings.subfolder = args.subfolder
    settings.filename_template = args.filename_template
    settings.codec_preference = args.codec_preference
    settings.download_dir = args.out or os.path.join(args.data_dir, "downloads")

    if args.my_favs:
        from app import bili_lists
        try:
            col = bili_lists.my_collection(proxy=settings.proxy)
            if args.list_source:
                bili_lists.switch(col, args.list_source, proxy=settings.proxy)
        except Exception as error:  # noqa: BLE001 - 未登录/接口错误要回页面
            print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False), flush=True)
            os._exit(1)
        print(json.dumps({"ok": True, "expand": col}, ensure_ascii=False), flush=True)
        os._exit(0)

    def log(level, message):
        print(f"[{level}] {message}", file=sys.stderr, flush=True)

    core.preload()
    box = {}
    done = threading.Event()

    def ok(url, video):
        box["video"] = video
        box["collection"] = getattr(video, "collection", None)
        done.set()

    def error(url, message, raw):
        box["error"] = {"message": message, "raw": raw[:1000]}
        done.set()

    def expand(url, collection):
        if args.list_source:
            from app import bili_lists
            try:
                bili_lists.switch(collection, args.list_source, proxy=settings.proxy)
            except Exception as error:  # noqa: BLE001 - 列表接口失败要回到页面
                box["error"] = {"message": str(error), "raw": ""}
                done.set()
                return
        box["expand"] = collection
        done.set()

    worker = core.Parser(lambda: settings, log, workers=1)
    worker.submit(args.url, ok, error, expand, probe=True)
    if not done.wait(args.max_seconds):
        print(json.dumps({"ok": False, "error": "parse timeout"}, ensure_ascii=False))
        sys.stdout.flush()
        os._exit(1)
    worker.pool.shutdown(wait=False)

    if "error" in box:
        print(json.dumps({"ok": False, **box["error"]}, ensure_ascii=False))
        sys.stdout.flush()
        os._exit(1)
    if "expand" in box:
        print(json.dumps({"ok": True, "expand": box["expand"]}, ensure_ascii=False))
        sys.stdout.flush()
        os._exit(0)

    video = box["video"]
    result = {
        "ok": True,
        "frozen": bool(getattr(sys, "frozen", False)),
        "platform": video.platform,
        "title": video.title,
        "duration": video.duration,
        "uploader": video.uploader,
        "locked": video.locked,
        "options": [
            {
                "label": option.label,
                "tag": option.tag,
                "format": option.format,
                "kind": option.kind,
                "res": option.res,
                "size": option.size,
                "streams": option.streams,
                "needsFfmpeg": option_needs_ffmpeg(option) if not ffmpeg_dir else False,
            }
            for option in video.options
        ],
    }
    collection = box.get("collection")
    if isinstance(collection, dict) and isinstance(collection.get("entries"), list) and len(collection["entries"]) > 1:
        result["collection"] = collection

    if args.download:
        try:
            option = choose_download_option(
                video.options,
                option_index=args.option_index,
                prefer_res=args.prefer_res,
                prefer_kind=args.prefer_kind,
            )
        except ValueError as error:
            result["download"] = {"ok": False, "error": str(error)}
            print(json.dumps(result, ensure_ascii=False))
            sys.stdout.flush()
            os._exit(1)
        if args.no_ffmpeg and not ffmpeg_dir and option_needs_ffmpeg(option):
            result["download"] = {
                "ok": False,
                "needsFfmpeg": True,
                "error": "该清晰度需要视频合并组件（ffmpeg），组件未就绪；可改用单流清晰度，或在插件页重试下载组件。",
            }
            print(json.dumps(result, ensure_ascii=False))
            sys.stdout.flush()
            os._exit(1)
        updates = []

        def on_update(task):
            row = {
                "status": task.status,
                "stage": task.stage,
                "progress": round(task.progress, 4),
                "downloaded": task.downloaded,
                "total": task.total,
                "speed": int(task.speed or 0),
                "eta": task.eta,
                "filepath": task.filepath,
                "error": task.error,
            }
            updates.append(row)
            print(json.dumps({"event": "progress", **row}, ensure_ascii=False), flush=True)

        manager = core.DownloadManager(lambda: settings, on_update, log)
        task = core.DownloadTask(video, option, settings.download_dir, save_cover=settings.save_cover)
        manager.add(task)
        deadline = time.time() + args.max_seconds
        while task.active and time.time() < deadline:
            time.sleep(0.5)
        if task.active:
            manager.cancel(task)
            result["download"] = {"ok": False, "error": "download timeout", "updates": updates[-10:]}
            print(json.dumps(result, ensure_ascii=False))
            os._exit(1)
        result["download"] = {
            "ok": task.status in ("done", "exists"),
            "status": task.status,
            "filepath": task.filepath,
            "bytes": os.path.getsize(task.filepath) if task.filepath and os.path.exists(task.filepath) else 0,
            "error": task.error,
            "updates": updates[-10:],
        }
    print(json.dumps(result, ensure_ascii=False))
    sys.stdout.flush()
    os._exit(0 if result.get("download", {}).get("ok", True) else 1)


if __name__ == "__main__":
    main()
