"""选址方案的 PostgreSQL 增删改查（CRUD）数据访问层（B6–B7）。

核心学习点：
1. 全部 SQL 均采用 psycopg2 的 %s 参数化占位符，绝不用 f-string 拼接用户输入，彻底防 SQL 注入。
2. 建表与建索引使用 IF NOT EXISTS，首次调用自动初始化、重复调用安全幂等。
3. 列表查询支持按研究区与情景筛选、关键词模糊搜索（ILIKE）与 LIMIT/OFFSET 分页，并同步用 COUNT(*) 查真实总数。
4. 局部更新（PATCH）使用“列名白名单 + 只更新传入字段”，绝不误改未传字段，也防止注入非法列名。
"""
import json
import threading

from backend.paths import DEFAULT_REGION_ID

_plans_schema_lock = threading.Lock()
_plans_schema_dsns: set[str] = set()

# 建表 + 复合索引 SQL：
# - id SERIAL PRIMARY KEY：自增主键
# - region：方案所属研究区；旧表升级时用 ADD COLUMN IF NOT EXISTS 补列并把历史方案归到默认研究区
# - selected_candidate_ids JSONB：PostgreSQL 原生二进制 JSON，直接存候选点列表
# - idx_siting_plans_scenario_created：按情景查最近方案时走索引，避免全表扫描
CREATE_PLANS_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS siting_plans (
    id SERIAL PRIMARY KEY,
    region VARCHAR(50) NOT NULL DEFAULT 'weidu',
    name VARCHAR(100) NOT NULL,
    scenario VARCHAR(50) NOT NULL DEFAULT 'weekday_night',
    threshold_minutes DOUBLE PRECISION NOT NULL DEFAULT 10.0,
    max_stations INTEGER NOT NULL DEFAULT 5,
    selected_candidate_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    coverage_rate DOUBLE PRECISION,
    note TEXT NOT NULL DEFAULT '',
    snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE siting_plans
    ADD COLUMN IF NOT EXISTS snapshot JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE siting_plans
    ADD COLUMN IF NOT EXISTS region VARCHAR(50) NOT NULL DEFAULT 'weidu';
CREATE INDEX IF NOT EXISTS idx_siting_plans_scenario_created
    ON siting_plans (scenario, created_at DESC);
"""

# 固定返回列顺序，保证各条 SELECT / RETURNING 映射到字典时字段一一对应
_PLAN_COLUMNS = (
    "id",
    "region",
    "name",
    "scenario",
    "threshold_minutes",
    "max_stations",
    "selected_candidate_ids",
    "coverage_rate",
    "note",
    "snapshot",
    "created_at",
)

# 允许通过 PATCH 局部更新的列白名单（绝不允许改 id 和 created_at，也防止拼入非法列名）
_UPDATABLE_COLUMNS = frozenset(
    {
        "region",
        "name",
        "scenario",
        "threshold_minutes",
        "max_stations",
        "selected_candidate_ids",
        "coverage_rate",
        "note",
        "snapshot",
    }
)


def _row_to_plan_dict(row: tuple) -> dict:
    """把数据库返回的一行元组转换成前端易读的普通字典。"""
    (
        plan_id,
        region,
        name,
        scenario,
        threshold_min,
        max_stations,
        selected_ids,
        coverage_rate,
        note,
        snapshot,
        created_at,
    ) = row

    # psycopg2 读取 JSONB 时通常已自动解成 Python list/dict；若遇到字符串则兜底解析一次
    if isinstance(selected_ids, str):
        selected_ids = json.loads(selected_ids)
    if isinstance(snapshot, str):
        snapshot = json.loads(snapshot)

    # TIMESTAMPTZ 转成标准 ISO 8601 字符串，便于 JSON 序列化与前端展示
    created_at_str = created_at.isoformat() if hasattr(created_at, "isoformat") else str(created_at)

    return {
        "id": int(plan_id),
        "region": region or DEFAULT_REGION_ID,
        "name": name,
        "scenario": scenario,
        "threshold_minutes": float(threshold_min),
        "max_stations": int(max_stations),
        "selected_candidate_ids": list(selected_ids or []),
        "coverage_rate": float(coverage_rate) if coverage_rate is not None else None,
        "note": note,
        "snapshot": dict(snapshot or {}),
        "created_at": created_at_str,
    }


def ensure_plans_table(conn) -> None:
    """确保 siting_plans 表与复合索引已存在；对同一真实连接库按进程单次初始化，避免每次只读 GET 申请表级 DDL 锁。"""
    dsn = getattr(conn, "dsn", None)
    if isinstance(dsn, str) and dsn:
        with _plans_schema_lock:
            if dsn in _plans_schema_dsns:
                return
            with conn.cursor() as cur:
                cur.execute(CREATE_PLANS_TABLE_SQL)
            _plans_schema_dsns.add(dsn)
        return
    with conn.cursor() as cur:
        cur.execute(CREATE_PLANS_TABLE_SQL)


def create_plan(
    conn,
    *,
    name: str,
    scenario: str,
    threshold_minutes: float,
    max_stations: int,
    selected_candidate_ids: list[str],
    coverage_rate: float | None,
    note: str = "",
    snapshot: dict | None = None,
    region: str = DEFAULT_REGION_ID,
) -> dict:
    """新增一条选址方案（Create），利用 RETURNING 直接拿回数据库生成的自增 id 和时间。"""
    ensure_plans_table(conn)
    sql = f"""
    INSERT INTO siting_plans (
        region, name, scenario, threshold_minutes, max_stations,
        selected_candidate_ids, coverage_rate, note, snapshot
    )
    VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s::jsonb)
    RETURNING {', '.join(_PLAN_COLUMNS)};
    """
    params = (
        region,
        name,
        scenario,
        threshold_minutes,
        max_stations,
        json.dumps(selected_candidate_ids, ensure_ascii=False),
        coverage_rate,
        note,
        json.dumps(snapshot or {}, ensure_ascii=False),
    )
    with conn.cursor() as cur:
        cur.execute(sql, params)
        row = cur.fetchone()
    return _row_to_plan_dict(row)


def list_plans(
    conn,
    *,
    region: str | None = None,
    scenario: str | None = None,
    keyword: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[dict], int]:
    """按条件筛选并分页查询选址方案列表，同时返回满足条件的真实总条数 (items, total)。"""
    ensure_plans_table(conn)

    # 动态拼接 WHERE 子句：条件片段全由后端代码写死，用户输入值一律放进 where_params 走 %s
    where_clauses: list[str] = []
    where_params: list = []

    if region and region.strip():
        where_clauses.append("region = %s")
        where_params.append(region.strip())

    if scenario and scenario.strip():
        where_clauses.append("scenario = %s")
        where_params.append(scenario.strip())

    if keyword and keyword.strip():
        # PostgreSQL ILIKE 默认以 \ 作为转义符，先转义 \ % _ 避免用户输入通配符命中全表
        escaped = keyword.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        where_clauses.append("(name ILIKE %s OR note ILIKE %s)")
        pattern = f"%{escaped}%"
        where_params.extend([pattern, pattern])

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

    # 第 1 条 SQL：统计满足筛选条件的真实总数，供前端计算总页数
    count_sql = f"SELECT COUNT(*) FROM siting_plans {where_sql};"
    # 第 2 条 SQL：按时间倒序取当前分页（LIMIT 条数 + OFFSET 跳过前多少条）
    page_sql = f"""
    SELECT {', '.join(_PLAN_COLUMNS)}
    FROM siting_plans
    {where_sql}
    ORDER BY created_at DESC, id DESC
    LIMIT %s OFFSET %s;
    """

    with conn.cursor() as cur:
        cur.execute(count_sql, tuple(where_params))
        total = int(cur.fetchone()[0])

        cur.execute(page_sql, tuple(where_params + [limit, offset]))
        rows = cur.fetchall()

    return [_row_to_plan_dict(row) for row in rows], total


def get_plan(conn, plan_id: int) -> dict | None:
    """按主键 id 查询单条选址方案（Read 详情）；不存在时返回 None，由接口层转成 404。"""
    ensure_plans_table(conn)
    sql = f"""
    SELECT {', '.join(_PLAN_COLUMNS)}
    FROM siting_plans
    WHERE id = %s;
    """
    with conn.cursor() as cur:
        cur.execute(sql, (plan_id,))
        row = cur.fetchone()
    if row is None:
        return None
    return _row_to_plan_dict(row)


def update_plan(conn, plan_id: int, updates: dict) -> dict | None:
    """局部更新一条选址方案（Update / PATCH）：只修改 updates 中实际传入的白名单字段。

    返回更新后的完整方案字典；若 plan_id 不存在则返回 None，由接口层转成 404。
    """
    ensure_plans_table(conn)

    set_clauses: list[str] = []
    params: list = []

    for col, value in updates.items():
        # 严格校验列名在白名单内，防止外部传入非法字段名拼进 SQL
        if col not in _UPDATABLE_COLUMNS:
            raise ValueError(f"不允许更新的字段：{col}")

        if col == "selected_candidate_ids":
            set_clauses.append("selected_candidate_ids = %s::jsonb")
            params.append(json.dumps(value, ensure_ascii=False))
        elif col == "snapshot":
            set_clauses.append("snapshot = %s::jsonb")
            params.append(json.dumps(value or {}, ensure_ascii=False))
        else:
            set_clauses.append(f"{col} = %s")
            params.append(value)

    # 如果调用方传了空更新字典 {}，不发空 UPDATE SQL，直接返回当前记录（不存在同样返回 None）
    if not set_clauses:
        return get_plan(conn, plan_id)

    sql = f"""
    UPDATE siting_plans
    SET {', '.join(set_clauses)}
    WHERE id = %s
    RETURNING {', '.join(_PLAN_COLUMNS)};
    """
    params.append(plan_id)

    with conn.cursor() as cur:
        cur.execute(sql, tuple(params))
        row = cur.fetchone()

    if row is None:
        return None
    return _row_to_plan_dict(row)


def delete_plan(conn, plan_id: int) -> bool:
    """按主键 id 删除一条选址方案（Delete）；返回 True 表示确实删到了记录，False 表示记录本就不存在。"""
    ensure_plans_table(conn)
    sql = "DELETE FROM siting_plans WHERE id = %s RETURNING id;"
    with conn.cursor() as cur:
        cur.execute(sql, (plan_id,))
        deleted = cur.fetchone()
    return deleted is not None
