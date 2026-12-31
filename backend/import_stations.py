"""命令行一键导入脚本：把受控白名单中的研究区充电站 GeoJSON 写入 PostgreSQL / PostGIS。

使用方式（在仓库根目录执行）：
    npm run import:stations                     # 导入默认研究区（weidu）
    python -m backend.import_stations --region <region_id>   # 导入指定已注册研究区
    python -m backend.import_stations --all                  # 批量导入 regions.json 中全部已注册研究区

重复运行安全：内部采用 ON CONFLICT (station_id) DO UPDATE 并写入 region_id，不会产生重复站点。
"""
import argparse
import json
import sys

from backend.db import DatabaseUnavailableError, get_db_connection
from backend.paths import (
    DEFAULT_REGION_ID,
    load_regions_registry,
    resolve_region_asset_file,
)
from backend.geodata.spatial import import_stations_from_geojson


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="将受控研究区充电站 GeoJSON 导入 PostgreSQL / PostGIS")
    parser.add_argument("--region", default="", help="指定导入的单个研究区 ID（默认 weidu）")
    parser.add_argument("--all", action="store_true", help="批量导入 regions.json 中全部已注册研究区")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    """读取受控站点 GeoJSON 并按 region_id 写入 PostgreSQL，返回进程退出码（0 成功 / 1 失败）。"""
    args = _parse_args(argv)
    default_region, registry = load_regions_registry()

    if args.all:
        target_regions = list(registry.keys())
    else:
        target_id = args.region.strip() or default_region or DEFAULT_REGION_ID
        if target_id not in registry:
            print(f"未注册的研究区：{target_id}", file=sys.stderr)
            return 1
        target_regions = [target_id]

    try:
        with get_db_connection() as conn:
            total_imported = 0
            for region_id in target_regions:
                stations_file = resolve_region_asset_file(region_id, "stations")
                if stations_file is None or not stations_file.is_file():
                    print(f"跳过研究区 {region_id}：未找到受控站点文件", file=sys.stderr)
                    if not args.all:
                        return 1
                    continue
                geojson = json.loads(stations_file.read_text(encoding="utf-8"))
                count = import_stations_from_geojson(conn, geojson, region_id=region_id)
                total_imported += count
                print(f"已写入/更新研究区 {region_id} 的 {count} 座充电站到 PostGIS。")
    except DatabaseUnavailableError as exc:
        print(f"导入失败（数据库不可用）：{exc}", file=sys.stderr)
        return 1

    print(f"导入完成：共写入/更新 {total_imported} 座充电站（表 charging_stations，按 region_id 分区 + GIST 索引）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
