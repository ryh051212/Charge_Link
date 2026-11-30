"""命令行一键导入脚本：把受控白名单中的 247 座充电站 GeoJSON 写入 PostgreSQL / PostGIS。

使用方式（在仓库根目录执行）：
    npm run import:stations

重复运行安全：内部采用 ON CONFLICT (station_id) DO UPDATE，不会产生重复站点。
"""
import json
import sys

from backend.db import DatabaseUnavailableError, get_db_connection
from backend.paths import ASSET_FILES, resolve_asset_file
from backend.spatial import import_stations_from_geojson


def main() -> int:
    """读取受控站点 GeoJSON 并导入 PostgreSQL，返回进程退出码（0 成功 / 1 失败）。"""
    stations_file = resolve_asset_file("stations")
    if stations_file is None or not stations_file.is_file():
        print(f"未找到受控站点文件：{ASSET_FILES['stations']}", file=sys.stderr)
        return 1

    geojson = json.loads(stations_file.read_text(encoding="utf-8"))

    try:
        with get_db_connection() as conn:
            count = import_stations_from_geojson(conn, geojson)
    except DatabaseUnavailableError as exc:
        print(f"导入失败（数据库不可用）：{exc}", file=sys.stderr)
        return 1

    print(f"导入完成：已写入/更新 {count} 座充电站到 PostgreSQL（表 charging_stations，含 PostGIS GIST 索引）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
