"""新增选址实时评估桥接模块（B13）。

设计说明：
- 原 scripts/lib/site-selection-router.mjs（近 2000 行）包含 SDF 距离场、Marching Squares 与 OSM 转弯限制 Dijkstra，
  已通过完整实测单测；
- 本模块通过一个线程安全的常驻 Node JSONL 子进程复用该引擎，既避免重复重写引入数值偏差，
  又在首次加载后保持毫秒级响应，同时让 FastAPI 成为唯一对外 API 服务入口。
"""
import atexit
import json
import os
import subprocess
import threading
from typing import Any

from backend.paths import PROJECT_ROOT

_WORKER_SCRIPT = PROJECT_ROOT / "scripts" / "cli" / "eval-site-point.mjs"
_lock = threading.Lock()
_proc: subprocess.Popen[str] | None = None
_proc_asset_root: str | None = None
_req_seq = 0


class SiteEvaluationError(Exception):
    """选点参数非法或评估引擎执行失败。"""


def _stop_worker() -> None:
    global _proc, _proc_asset_root
    if _proc is not None:
        try:
            _proc.terminate()
            _proc.wait(timeout=2)
        except Exception:
            try:
                _proc.kill()
            except Exception:
                pass
        _proc = None
        _proc_asset_root = None


atexit.register(_stop_worker)


def _ensure_worker() -> subprocess.Popen[str]:
    global _proc, _proc_asset_root
    current_root = os.environ.get("CHARGELINK_ASSET_ROOT", "")
    if _proc is not None and _proc.poll() is None and _proc_asset_root == current_root:
        return _proc

    _stop_worker()
    _proc = subprocess.Popen(
        ["node", str(_WORKER_SCRIPT)],
        cwd=str(PROJECT_ROOT),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        bufsize=1,
    )
    _proc_asset_root = current_root
    return _proc


def _call_worker(payload_obj: dict[str, Any]) -> dict[str, Any]:
    global _req_seq
    with _lock:
        _req_seq += 1
        req_id = _req_seq
        payload = json.dumps({"id": req_id, **payload_obj}, ensure_ascii=False)

        for attempt in range(2):
            proc = _ensure_worker()
            assert proc.stdin is not None and proc.stdout is not None
            try:
                proc.stdin.write(payload + "\n")
                proc.stdin.flush()
                line = proc.stdout.readline()
                if not line:
                    raise RuntimeError("选址评估工作进程意外退出")
                resp = json.loads(line)
            except Exception as exc:
                _stop_worker()
                if attempt == 0:
                    continue
                raise SiteEvaluationError(f"选点评估服务不可用：{exc}") from exc

            if not resp.get("ok"):
                raise SiteEvaluationError(resp.get("error") or "选点实时判别失败")
            return resp["result"]

    raise SiteEvaluationError("选点评估服务不可用")


def evaluate_site_point(params: dict[str, Any]) -> dict[str, Any]:
    """向常驻选址评估工作进程发送单点评估请求并返回计算结果。"""
    return _call_worker({"params": params})


def evaluate_district_buildable(params: dict[str, Any]) -> dict[str, Any]:
    """向常驻选址评估工作进程发送全区可建空间轮廓请求并返回 GeoJSON 汇总。"""
    return _call_worker({"action": "district_buildable", "params": params})
