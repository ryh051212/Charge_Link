"""仅把车主端成品写入已有桥接的独立目录，不修改桥接主页和原下载地址。"""
import json
from pathlib import Path
from sys import argv
from tempfile import NamedTemporaryFile
from zipfile import ZipFile


ROOT = Path("../ChargeLink_AI/deploy-mobile").resolve(strict=True)
TARGET = ROOT / "owner"


def publish(name: str, data: bytes):
    dest = TARGET / name
    if not dest.resolve().is_relative_to(TARGET):
        raise ValueError("文件超出车主端预览目录")
    dest.parent.mkdir(exist_ok=True, parents=True)
    # 同目录原子替换，避免手机下载到尚未写完的文件。
    out = NamedTemporaryFile(dir=dest.parent, delete=False)
    temp = Path(out.name)
    try:
        with out:
            out.write(data)
        temp.replace(dest)
    finally:
        temp.unlink(missing_ok=True)


def publish_preview(apk: Path):
    if TARGET.resolve() != TARGET:
        raise ValueError("预览目录不能是指向其他位置的链接")
    if TARGET.exists() and not (TARGET / "start.html").is_file() and any(TARGET.iterdir()):
        raise ValueError("预览目录已有其他文件，请先核对")
    with ZipFile(apk) as package:
        prefix = "assets/public/"
        index = package.read(prefix + "index.html")
        for entry in package.namelist():
            if not entry.startswith(prefix):
                continue
            name = entry.removeprefix(prefix)
            if name == "manifest.webmanifest":
                # 桥接按文件名读取，收藏后需要明确指向页面文件。
                manifest = json.loads(package.read(entry))
                manifest["start_url"] = "./index.html?mode=app"
                publish(name, json.dumps(manifest, ensure_ascii=False).encode("utf-8"))
            elif name.startswith("assets/") or name.endswith((".png", ".jpg")) or name == "ai-voice-worklet.js":
                publish(name, package.read(entry))
    publish("ChargeLink.apk", apk.read_bytes())
    publish("index.html", index)
    publish("start.html", Path("mobile/preview.html").read_bytes())
    print("桥接预览入口 /owner/start.html")


if __name__ == "__main__":
    publish_preview(Path(argv[1]))
