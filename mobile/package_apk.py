"""将构建后的 Web 资源写入同版本 Capacitor 外壳，保留原生代码和资源。"""
from hashlib import sha256
from pathlib import Path
import re
import struct
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

BASE = Path("../ChargeLink_AI/dist-apk/ChargeLink-Weidu-AI离线助手版-debug.apk")
WORK = Path(".tmp/cl-apk")
DIST = WORK / "dist"
PREFIX = "assets/public/"
SIGNATURE = re.compile(r"META-INF/(?:MANIFEST\.MF|[^/]+\.(?:RSA|SF|DSA|EC))$", re.I)


def assemble():
    if sha256(BASE.read_bytes()).hexdigest() != "2a22959b1132e6e0949ed62faae3ad79a109aa6056f930f2270bb937c13d6a1c":
        raise ValueError("底包已变化，请核对版本及签名")
    if not (DIST / "index.html").is_file():
        raise FileNotFoundError("请先构建手机端")
    with ZipFile(BASE) as original, ZipFile(WORK / "unsigned.apk", "w") as out:
        for info in original.infolist():
            name = info.filename
            if SIGNATURE.fullmatch(name) or name.startswith(PREFIX + "assets/"):
                continue
            if name.startswith(PREFIX) and (DIST / name.removeprefix(PREFIX)).is_file():
                continue
            data = original.read(info)
            info.extra = b""
            if info.compress_type == ZIP_STORED:
                # 资源表及其他未压缩项必须按 4 字节对齐。
                padding = -(out.fp.tell() + 30 + len(name.encode())) % 4
                if padding:
                    info.extra = struct.pack("<HH", 0xFFFF, padding) + bytes(padding)
            out.writestr(info, data)
        for asset in sorted(DIST.rglob("*")):
            if asset.is_file():
                out.write(asset, PREFIX + asset.relative_to(DIST).as_posix(), ZIP_DEFLATED)


def verify(path):
    with ZipFile(BASE) as base, ZipFile(path) as package, path.open("rb") as stream:
        assert not package.testzip()
        assert len(set(package.namelist())) == len(package.namelist())
        for name in base.namelist():
            if not SIGNATURE.fullmatch(name) and not name.startswith(PREFIX):
                assert package.read(name) == base.read(name), name
        for entry in package.infolist():
            if entry.compress_type == ZIP_STORED:
                stream.seek(entry.header_offset + 26)
                lengths = struct.unpack("<HH", stream.read(4))
                assert (entry.header_offset + 30 + sum(lengths)) % 4 == 0, entry.filename
        for asset in DIST.rglob("*"):
            if asset.is_file():
                assert package.read(PREFIX + asset.relative_to(DIST).as_posix()) == asset.read_bytes()
        for link in re.findall(r'(?:src|href)="\./([^"]+)"', package.read(PREFIX + "index.html").decode()):
            assert PREFIX + link in package.namelist(), link
        print(path, path.stat().st_size, sha256(path.read_bytes()).hexdigest())


if __name__ == "__main__":
    import sys
    if len(sys.argv) == 2:
        verify(Path(sys.argv[1]))
    else:
        assemble()
        verify(WORK / "unsigned.apk")
