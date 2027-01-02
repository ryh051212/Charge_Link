"""新增选址实时评估桥接模块（B13）。

设计说明：
- 原 scripts/lib/site-selection-router.mjs（近 2000 行）包含 SDF 距离场、Marching Squares 与 OSM 转弯限制 Dijkstra，
  已通过完整实测单测；
- 本模块通过一个线程安全的常驻 Node JSONL 子进程复用该引擎，既避免重复重写引入数值偏差，
  又在首次加载后保持毫秒级响应，同时让 FastAPI 成为唯一对外 API 服务入口。
"""
from collections import OrderedDict
import atexit
import json
import logging
import os
from pathlib import Path
import queue
import re
import subprocess
import threading
from typing import Any

from backend.paths import PROJECT_ROOT, asset_root

logger = logging.getLogger(__name__)

_WORKER_SCRIPT = PROJECT_ROOT / "scripts" / "cli" / "eval-site-point.mjs"
# 兼容大城市首次冷启动加载大路网/建筑，默认 60s 并允许通过环境变量调节
_WORKER_TIMEOUT_SECONDS = max(10.0, float(os.environ.get("CHARGELINK_SITE_EVAL_TIMEOUT", "60.0")))
_lock = threading.Lock()
_proc: subprocess.Popen[str] | None = None
_proc_asset_root: str | None = None
_stdout_queue: queue.Queue[str | None] | None = None
_req_seq = 0
_STATION_RINGS_CACHE_MAX = 256
_station_rings_cache: OrderedDict[tuple[str, str, str, str, str], dict[str, Any]] = OrderedDict()
_STATION_TRAVEL_CACHE_MAX = 32
_station_travel_cache_lock = threading.Lock()
_station_travel_cache: OrderedDict[tuple[int, str, str, str, str], dict[str, Any]] = OrderedDict()
_station_travel_inflight: dict[tuple[int, str, str, str, str], dict[str, Any]] = {}
_ALL_PERIOD_CACHE_MAX = 16
_all_period_cache_lock = threading.Lock()
_all_period_cache: OrderedDict[tuple[int, str, str, str, str, str, int], dict[str, Any]] = OrderedDict()
_all_period_inflight: dict[tuple[int, str, str, str, str, str, int], dict[str, Any]] = {}
_SAFE_CACHE_TOKEN_RE = re.compile(r"[^a-zA-Z0-9_-]+")


class SiteEvaluationError(Exception):
    """选点参数非法或评估引擎执行失败。"""


class SiteEvaluationUnavailableError(SiteEvaluationError):
    """常驻选址评估子进程启动失败、崩溃或响应超时（对应 HTTP 503）。"""


def _drain_stderr(stream) -> None:
    """后台持续消费子进程 stderr，防止 Windows 管道缓冲区写满导致死锁。"""
    try:
        for raw_line in stream:
            line = raw_line.strip()
            if line:
                logger.warning("[site-eval worker stderr] %s", line)
    except Exception:
        pass


def _pump_stdout(stream, target_queue: queue.Queue[str | None]) -> None:
    """后台读取子进程 stdout JSONL 并推入队列，支持带超时的主线程等待。"""
    try:
        for line in stream:
            target_queue.put(line)
    except Exception:
        pass
    finally:
        target_queue.put(None)


def _stop_worker_locked() -> None:
    global _proc, _proc_asset_root, _stdout_queue
    proc = _proc
    _proc = None
    _proc_asset_root = None
    _stdout_queue = None
    if proc is None:
        return
    for pipe in (proc.stdin, proc.stdout, proc.stderr):
        if pipe is not None:
            try:
                pipe.close()
            except Exception:
                pass
    try:
        proc.terminate()
        proc.wait(timeout=2)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def _stop_worker() -> None:
    with _lock:
        _stop_worker_locked()


atexit.register(_stop_worker)


def _ensure_worker_locked() -> tuple[subprocess.Popen[str], queue.Queue[str | None]]:
    global _proc, _proc_asset_root, _stdout_queue
    current_root = os.environ.get("CHARGELINK_ASSET_ROOT", "")
    if (
        _proc is not None
        and _proc.poll() is None
        and _proc_asset_root == current_root
        and _stdout_queue is not None
    ):
        return _proc, _stdout_queue

    _stop_worker_locked()
    proc = subprocess.Popen(
        ["node", str(_WORKER_SCRIPT)],
        cwd=str(PROJECT_ROOT),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        bufsize=1,
    )
    out_q: queue.Queue[str | None] = queue.Queue()
    if proc.stdout is not None:
        threading.Thread(
            target=_pump_stdout,
            args=(proc.stdout, out_q),
            name="site-eval-stdout",
            daemon=True,
        ).start()
    if proc.stderr is not None:
        threading.Thread(
            target=_drain_stderr,
            args=(proc.stderr,),
            name="site-eval-stderr",
            daemon=True,
        ).start()
    _proc = proc
    _proc_asset_root = current_root
    _stdout_queue = out_q
    return proc, out_q


def _call_worker(payload_obj: dict[str, Any]) -> dict[str, Any]:
    global _req_seq
    with _lock:
        _req_seq += 1
        req_id = _req_seq
        try:
            payload = json.dumps({"id": req_id, **payload_obj}, ensure_ascii=False, allow_nan=False)
        except ValueError as exc:
            raise SiteEvaluationError(f"选点评估请求参数包含非法数值：{exc}") from exc

        for attempt in range(2):
            try:
                proc, out_q = _ensure_worker_locked()
                assert proc.stdin is not None
                proc.stdin.write(payload + "\n")
                proc.stdin.flush()
                line = out_q.get(timeout=_WORKER_TIMEOUT_SECONDS)
                if not line:
                    raise RuntimeError("选址评估工作进程意外退出")
                resp = json.loads(line)
                if resp.get("id") != req_id:
                    raise RuntimeError("选址评估响应序号失配")
            except queue.Empty as exc:
                _stop_worker_locked()
                raise SiteEvaluationUnavailableError("选点评估服务响应超时，请稍后重试") from exc
            except Exception as exc:
                _stop_worker_locked()
                if attempt == 0:
                    continue
                raise SiteEvaluationUnavailableError(f"选点评估服务不可用：{exc}") from exc

            if not resp.get("ok"):
                raise SiteEvaluationError(resp.get("error") or "选点实时判别失败")
            return resp["result"]

    raise SiteEvaluationUnavailableError("选点评估服务不可用")


_DEFAULT_CALL_WORKER = _call_worker


def evaluate_site_point(params: dict[str, Any]) -> dict[str, Any]:
    """向常驻选址评估工作进程发送单点评估请求并返回计算结果。"""
    return _call_worker({"params": params})


def evaluate_district_buildable(params: dict[str, Any]) -> dict[str, Any]:
    """向常驻选址评估工作进程发送全区可建空间轮廓请求并返回 GeoJSON 汇总。"""
    return _call_worker({"action": "district_buildable", "params": params})


def clear_station_travel_cache() -> None:
    """清空路网矩阵、单站等时圈与全时段预聚合后端内存缓存（资产更新或测试隔离时调用）。"""
    with _station_travel_cache_lock:
        _station_travel_cache.clear()
    with _all_period_cache_lock:
        _all_period_cache.clear()
    with _lock:
        _station_rings_cache.clear()


def _all_period_disk_cache_path(
    region: str,
    asset_version: str,
    stat: str,
    weight_profile: str,
    p_bps: int,
) -> Path:
    def clean(val: str) -> str:
        return _SAFE_CACHE_TOKEN_RE.sub("_", str(val or "default")).strip("_") or "default"

    cache_dir = asset_root() / "01_业务数据" / "managed" / "cache"
    filename = (
        f"all_period_baseline_{clean(region)}_{clean(asset_version)}"
        f"_{clean(stat)}_{clean(weight_profile)}_p{p_bps}.json"
    )
    return cache_dir / filename


def evaluate_all_period_baseline(
    region: str,
    asset_version: str = "baseline",
    stat: str = "weighted_mean",
    weight_profile: str = "standard",
    p_threshold: float = 0.10,
) -> dict[str, Any]:
    """返回研究区全 8 情景预聚合双口径基线（内存 LRU + 磁盘快照 + 并发在途合并）。"""
    asset_key = os.environ.get("CHARGELINK_ASSET_ROOT", "")
    worker_fn = _call_worker
    p_bps = int(round(max(0.0, min(1.0, float(p_threshold))) * 10000))
    cache_key = (id(worker_fn), asset_key, region, asset_version, stat, weight_profile, p_bps)
    disk_path = _all_period_disk_cache_path(region, asset_version, stat, weight_profile, p_bps)

    with _all_period_cache_lock:
        cached = _all_period_cache.get(cache_key)
        if cached is not None:
            _all_period_cache.move_to_end(cache_key)
            return cached
        inflight = _all_period_inflight.get(cache_key)
        if inflight is None:
            inflight = {"event": threading.Event(), "result": None, "error": None}
            _all_period_inflight[cache_key] = inflight
            is_owner = True
        else:
            is_owner = False

    if not is_owner:
        inflight["event"].wait(timeout=_WORKER_TIMEOUT_SECONDS + 15.0)
        if inflight["error"] is not None:
            raise inflight["error"]
        if inflight["result"] is not None:
            return inflight["result"]
        raise SiteEvaluationUnavailableError("全时段基线计算超时，请稍后重试")

    try:
        # 优先命中同地区、同 asset_version 的磁盘快照缓存（仅在真实默认 worker 下读取，防止测试 mock 污染）
        result: dict[str, Any] | None = None
        is_default_worker = worker_fn is _DEFAULT_CALL_WORKER
        if is_default_worker and disk_path.is_file():
            try:
                loaded = json.loads(disk_path.read_text(encoding="utf-8"))
                if (
                    isinstance(loaded, dict)
                    and loaded.get("region_id") == region
                    and str(loaded.get("asset_version", "")) == str(asset_version)
                    and isinstance(loaded.get("per_scenario"), dict)
                ):
                    result = loaded
            except Exception as exc:
                logger.warning("[all-period disk cache read skipped] %s", exc)

        if result is None:
            result = worker_fn({
                "action": "all_period_baseline",
                "params": {
                    "region": region,
                    "stat": stat,
                    "weightProfile": weight_profile,
                    "pThreshold": p_bps / 10000.0,
                },
            })
            if is_default_worker and isinstance(result, dict):
                try:
                    disk_path.parent.mkdir(parents=True, exist_ok=True)
                    tmp_path = disk_path.with_suffix(f".tmp.{os.getpid()}.{threading.get_ident()}")
                    tmp_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
                    os.replace(tmp_path, disk_path)
                except Exception as exc:
                    logger.warning("[all-period disk cache write skipped] %s", exc)

        with _all_period_cache_lock:
            _all_period_cache[cache_key] = result
            _all_period_cache.move_to_end(cache_key)
            while len(_all_period_cache) > _ALL_PERIOD_CACHE_MAX:
                _all_period_cache.popitem(last=False)
            inflight["result"] = result
            _all_period_inflight.pop(cache_key, None)
            inflight["event"].set()
        return result
    except Exception as exc:
        with _all_period_cache_lock:
            inflight["error"] = exc
            _all_period_inflight.pop(cache_key, None)
            inflight["event"].set()
        raise


def evaluate_station_travel(scenario: str, region: str, asset_version: str = "baseline") -> dict[str, Any]:
    """复用选址路网，返回按网格和既有站索引的车程分钟数（按地区/资产版本/情景 LRU 缓存与并发在途合并）。"""
    asset_key = os.environ.get("CHARGELINK_ASSET_ROOT", "")
    worker_fn = _call_worker
    version_key = str(asset_version or "baseline")
    cache_key = (id(worker_fn), asset_key, region, version_key, scenario)

    with _station_travel_cache_lock:
        cached = _station_travel_cache.get(cache_key)
        if cached is not None:
            _station_travel_cache.move_to_end(cache_key)
            return cached
        inflight = _station_travel_inflight.get(cache_key)
        if inflight is None:
            inflight = {"event": threading.Event(), "result": None, "error": None}
            _station_travel_inflight[cache_key] = inflight
            is_owner = True
        else:
            is_owner = False

    if not is_owner:
        inflight["event"].wait(timeout=_WORKER_TIMEOUT_SECONDS + 5.0)
        if inflight["error"] is not None:
            raise inflight["error"]
        if inflight["result"] is not None:
            return inflight["result"]
        raise SiteEvaluationUnavailableError("选点评估服务响应超时，请稍后重试")

    try:
        result = worker_fn({"action": "station_travel", "params": {"scenario": scenario, "region": region}})
        with _station_travel_cache_lock:
            _station_travel_cache[cache_key] = result
            _station_travel_cache.move_to_end(cache_key)
            while len(_station_travel_cache) > _STATION_TRAVEL_CACHE_MAX:
                _station_travel_cache.popitem(last=False)
            inflight["result"] = result
            _station_travel_inflight.pop(cache_key, None)
            inflight["event"].set()
        return result
    except Exception as exc:
        with _station_travel_cache_lock:
            inflight["error"] = exc
            _station_travel_inflight.pop(cache_key, None)
            inflight["event"].set()
        raise


def evaluate_station_rings(
    station_id: str,
    scenario: str,
    region: str,
    asset_version: str = "baseline",
) -> dict[str, Any]:
    """基于常驻 OSM 路网返回单站 3/6/9 分钟光滑等时圈与圈内站点精确车程（按地区/资产版本/情景内存 LRU 缓存）。"""
    asset_key = os.environ.get("CHARGELINK_ASSET_ROOT", "")
    version_key = str(asset_version or "baseline")
    cache_key = (asset_key, region, version_key, scenario, station_id)
    with _lock:
        cached = _station_rings_cache.get(cache_key)
        if cached is not None:
            _station_rings_cache.move_to_end(cache_key)
            return cached

    result = _call_worker({
        "action": "station_isochrone_rings",
        "params": {"stationId": station_id, "scenario": scenario, "region": region},
    })
    with _lock:
        _station_rings_cache[cache_key] = result
        _station_rings_cache.move_to_end(cache_key)
        while len(_station_rings_cache) > _STATION_RINGS_CACHE_MAX:
            _station_rings_cache.popitem(last=False)
    return result
