"""新地区导入 AI 增强与渐进替换服务（闭环 C）。

职责划分：
1. 官方白名单/授权网址合规抓取 + AI 结构化指标抽取（EV 保有量、地价、电价、服务费）：
   - 严格 SSRF 防护（拒绝内网/回环地址）与域名白名单校验；
   - 识别登录墙/验证码/访问受限页面，明确提示人工访问绝不绕过反爬；
   - 强制要求大模型附带原文摘录（evidence_quote）且 source_url 必须来自本次真实抓取 URL 列表，
     防止 AI 凭空编造网址或数字。
2. 自然语言模拟需求解析：
   - 将用户的中文模拟需求解析为可审计的结构化参数（优先调用已配置大模型，无 Key 或上游波动时回退本地规则解析器），
     交由前端表单回填，必须经用户肉眼确认后才执行模拟生成。
3. 已有地区单文件渐进替换重算：
   - 从已注册研究区反向克隆出完整导入草稿，保留既有文件与 provenance.json，
     允许用户仅替换某个模拟项为真实数据并重新运行多城市 ETL。
"""
from __future__ import annotations

from datetime import date
from html.parser import HTMLParser
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import shutil
import socket
from uuid import uuid4
from typing import Any
from urllib.parse import urlparse

from dotenv import load_dotenv
import httpx

from backend.paths import (
    DEFAULT_REGION_ID,
    asset_root,
    is_valid_region_id,
    load_regions_registry,
    resolve_region_asset_info,
)
from backend.region_intake import (
    INTAKE_ITEM_MAP,
    INTAKE_ITEM_SPECS,
    RegionIntakeError,
    _decorate_draft_response,
    _draft_dir,
    _read_draft_meta,
    _sync_region_json_file,
    _utc_now_iso,
    _validate_http_url,
    _write_draft_meta_and_provenance,
    load_source_profile,
    validate_meta_number,
)

_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env.local", override=False)

DEFAULT_AI_BASE_URL = "https://api.deepseek.com/v1"
DEFAULT_AI_MODEL = "deepseek-chat"
MAX_WEB_TEXT_CHARS = 10000
MAX_URLS_PER_EXTRACT = 4

_AUTH_OR_CAPTCHA_MARKERS: tuple[str, ...] = (
    "请先登录",
    "用户登录",
    "滑动验证",
    "人机验证",
    "安全验证",
    "请输入验证码",
    "access denied",
    "captcha",
    "verify you are human",
)


class _VisibleTextExtractor(HTMLParser):
    """零第三方依赖的轻量 HTML 正文提取器，自动跳过 script/style/noscript。"""

    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() in ("script", "style", "noscript", "svg"):
            self._skip_depth += 1

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() in ("script", "style", "noscript", "svg") and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            text = data.strip()
            if text:
                self._parts.append(text)

    def get_text(self) -> str:
        joined = "\n".join(self._parts)
        return re.sub(r"\n{3,}", "\n\n", joined)


def _strip_html_to_text(html_or_text: str) -> str:
    parser = _VisibleTextExtractor()
    try:
        parser.feed(html_or_text)
        parser.close()
    except Exception:  # noqa: BLE001
        return re.sub(r"<[^>]+>", " ", html_or_text)
    return parser.get_text()


def _is_host_public_safe(hostname: str) -> bool:
    """拦截 localhost 与内网/保留 IP，防止服务端 SSRF 探测本机或局域网服务。"""
    host = (hostname or "").strip().lower().rstrip(".")
    if not host or host in ("localhost", "localhost.localdomain"):
        return False
    try:
        ip_obj = ipaddress.ip_address(host)
        return ip_obj.is_global
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    except OSError:
        return True  # DNS 解析交由真实请求或测试 Mock 处理
    for info in infos:
        addr = info[4][0]
        try:
            ip_obj = ipaddress.ip_address(addr)
            if not ip_obj.is_global:
                return False
        except ValueError:
            continue
    return True


def _is_url_allowed_by_profile(url: str, profile: dict[str, Any]) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if not host:
        return False

    for domain in profile.get("official_domains") or []:
        d = str(domain or "").strip().lower()
        if d and (host == d or host.endswith(f".{d}")):
            return True

    for src in profile.get("custom_sources") or []:
        if not isinstance(src, dict) or not src.get("enabled", True):
            continue
        custom_host = (urlparse(str(src.get("url") or "")).hostname or "").lower()
        if custom_host and (host == custom_host or host.endswith(f".{custom_host}")):
            return True
    return False


def _http_fetch_public_page(url: str, *, timeout: float = 14.0) -> tuple[int, str, str]:
    """抓取公开网页，返回 (status_code, content_type, body_text)。"""
    headers = {
        "User-Agent": "ChargeLink-OfficialDataIntake/1.0",
        "Accept": "text/html,application/json,text/plain;q=0.9",
    }
    with httpx.Client(timeout=timeout, follow_redirects=True, headers=headers) as client:
        resp = client.get(url)
        return resp.status_code, str(resp.headers.get("content-type") or ""), resp.text


def _call_ai_json_completion(system_prompt: str, user_prompt: str, *, timeout: float = 28.0) -> dict[str, Any]:
    """复用 backend/.env.local 的 OpenAI 兼容配置执行结构化 JSON 抽取或解析。"""
    api_key = os.environ.get("AI_API_KEY", "").strip()
    if not api_key:
        raise RegionIntakeError("尚未在 backend/.env.local 配置 AI_API_KEY，无法调用大模型抽取", 503)

    base_url = (os.environ.get("AI_BASE_URL") or DEFAULT_AI_BASE_URL).strip().rstrip("/")
    model = (os.environ.get("AI_MODEL") or DEFAULT_AI_MODEL).strip()
    endpoint = f"{base_url}/chat/completions"

    payload = {
        "model": model,
        "temperature": 0.1,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(endpoint, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:  # noqa: BLE001
        raise RegionIntakeError(f"调用大模型服务失败：{exc}", 502) from exc

    choices = data.get("choices") if isinstance(data, dict) else None
    content = ""
    if isinstance(choices, list) and choices:
        content = str(((choices[0] or {}).get("message") or {}).get("content") or "").strip()

    # 剥离可能出现的 ```json ... ``` 包裹
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", content, re.DOTALL)
    raw_json = fenced.group(1) if fenced else content
    start_idx = raw_json.find("{")
    end_idx = raw_json.rfind("}")
    if start_idx >= 0 and end_idx > start_idx:
        raw_json = raw_json[start_idx:end_idx + 1]

    try:
        parsed = json.loads(raw_json)
    except ValueError as exc:
        raise RegionIntakeError(f"大模型未返回合法 JSON：{exc}", 502) from exc
    if not isinstance(parsed, dict):
        raise RegionIntakeError("大模型返回结构不是 JSON 对象", 502)
    return parsed


# 正则兜底与模型引文复核共用同一套字段、单位与数值边界。
_META_PATTERNS = {
    "ev_total_vehicles": (r"新能源汽车(?:保有量|达|突破|共计)", r"万辆|辆", 1, 50_000_000),
    "base_land_price_per_m2": (r"基准地价|工业用地|商服用地|公共设施用地", r"元\s*/?\s*(?:平方米|㎡|m2)", 50, 200_000),
    "electricity_price_yuan_kwh": (r"电价|代理购电|平段电价|电度电价", r"元\s*/?\s*(?:千瓦时|度|kWh)", 0.05, 5),
    "service_fee_yuan_kwh": (r"充电服务费|服务费上限|服务费标准|服务费", r"元\s*/?\s*(?:千瓦时|度|kWh)", 0, 5),
}


def _parse_indicator(field, text):
    label, unit, low, high = _META_PATTERNS[field]
    pattern = rf"(?:{label})[：:为达约共计是上限不超过标准\s]{{0,12}}(\d+(?:\.\d+)?)\s*({unit})(?![/／])"
    matches = list(re.finditer(pattern, text, re.IGNORECASE))
    if len(matches) != 1:
        return None
    match = matches[0]
    raw_value, raw_unit = match.groups()
    value = round(float(raw_value) * (10000 if raw_unit == "万辆" else 1), 6)
    if not low <= value <= high:
        return None
    return {"field": field, "quote": match[0], "raw_value": raw_value, "unit": raw_unit, "value": value}


def _regex_fallback_extract_meta(pages: list[dict[str, str]]) -> dict[str, Any]:
    result = {"evidence": []}
    for page in pages:
        for field in _META_PATTERNS:
            if field in result:
                continue
            evidence = _parse_indicator(field, page["text"])
            if evidence:
                result[field] = evidence["value"]
                result["evidence"].append({**evidence, "source_url": page["url"]})
    return result


def extract_region_meta_from_web(
    draft_id: str,
    *,
    urls: list[str] | None = None,
    allow_custom_unlisted: bool = False,
) -> dict[str, Any]:
    """合规抓取官方白名单/自定义网页正文，并由 AI 抽取带原文摘录与 URL 核验的元信息指标。"""
    _, meta = _read_draft_meta(draft_id)
    profile = load_source_profile()

    candidate_urls: list[str] = []
    for raw in urls or []:
        if str(raw or "").strip():
            candidate_urls.append(_validate_http_url(raw))
    if not candidate_urls:
        for src in profile.get("custom_sources") or []:
            if isinstance(src, dict) and src.get("enabled", True) and src.get("category") == "region_meta":
                candidate_urls.append(_validate_http_url(src["url"]))

    # 去重并限流最多 4 个网页
    dedup_urls: list[str] = []
    for u in candidate_urls:
        if u not in dedup_urls:
            dedup_urls.append(u)
    dedup_urls = dedup_urls[:MAX_URLS_PER_EXTRACT]

    if not dedup_urls:
        raise RegionIntakeError(
            "请至少提供 1 个官方公告或统计公报网址（或在「渠道与官网设置」中绑定研究区元信息自定义网站）",
            422,
        )

    fetched_pages: list[dict[str, str]] = []
    blocked_sources: list[dict[str, str]] = []

    for url in dedup_urls:
        host = urlparse(url).hostname or ""
        if not _is_host_public_safe(host):
            blocked_sources.append({"url": url, "reason": "出于安全策略，禁止抓取本机或内网地址"})
            continue
        if not allow_custom_unlisted and not _is_url_allowed_by_profile(url, profile):
            blocked_sources.append({
                "url": url,
                "reason": "该域名不在官方域名白名单或自定义来源列表中，请先将其加入「渠道与官网设置」",
            })
            continue
        try:
            status_code, content_type, body = _http_fetch_public_page(url)
        except Exception as exc:  # noqa: BLE001
            blocked_sources.append({"url": url, "reason": f"请求失败或超时（需人工访问）：{exc}"})
            continue

        if status_code in (401, 403, 429):
            blocked_sources.append({"url": url, "reason": f"网站返回 HTTP {status_code}（存在访问限制或需登录，请人工打开查阅）"})
            continue
        if status_code >= 400:
            blocked_sources.append({"url": url, "reason": f"页面不可访问（HTTP {status_code}）"})
            continue

        plain_text = _strip_html_to_text(body) if "html" in content_type.lower() or "<html" in body[:500].lower() else body
        lower_sample = plain_text[:2000].lower()
        if any(marker in lower_sample for marker in _AUTH_OR_CAPTCHA_MARKERS) and len(plain_text) < 2500:
            blocked_sources.append({"url": url, "reason": "页面触发登录墙或人机验证码，按合规原则不绕过，请人工查看后手动录入"})
            continue

        cleaned_text = plain_text.strip()[:MAX_WEB_TEXT_CHARS]
        if not cleaned_text:
            blocked_sources.append({"url": url, "reason": "页面未解析出可读正文（可能是纯图片或扫描 PDF）"})
            continue
        fetched_pages.append({"url": url, "text": cleaned_text})

    if not fetched_pages:
        return {
            "ok": False,
            "method": "none",
            "extracted": {
                "ev_total_vehicles": None,
                "base_land_price_per_m2": None,
                "electricity_price_yuan_kwh": None,
                "service_fee_yuan_kwh": None,
                "publish_date": None,
            },
            "evidence": [],
            "fetched_urls": [],
            "blocked_sources": blocked_sources,
            "notice": "所有指定网址均受限或未提取到正文，请点击下方直链人工核验后手动填入，或使用规则估算。",
        }

    page_text = {p["url"]: p["text"] for p in fetched_pages}
    method = "regex_fallback"
    raw_extracted: dict[str, Any]

    if os.environ.get("AI_API_KEY", "").strip():
        system_prompt = (
            "你是严谨的城市能源规划资料抽取助手。只能从提供的官方网页正文中提取真实数值，严禁猜数或编造 URL。"
            "若正文中未明确出现某指标，必须返回 null。保有量及其证据 value 统一换算为辆，地价为元/平方米，电价及服务费为元/千瓦时，quote 保留原单位。"
            "仅输出合法 JSON，格式严格为："
            '{"ev_total_vehicles": number|null, "base_land_price_per_m2": number|null, '
            '"electricity_price_yuan_kwh": number|null, "service_fee_yuan_kwh": number|null, '
            '"publish_date": "YYYY-MM-DD"|null, '
            '"evidence": [{"field": "ev_total_vehicles|base_land_price_per_m2|electricity_price_yuan_kwh|service_fee_yuan_kwh", '
            '"value": number, "quote": "原文短摘录", "source_url": "必须完全等于提供的 URL"}]}'
        )
        chunks = [
            f"目标研究区：{meta['name']}（{meta['city']} {meta['district']}）\n请从以下网页正文提取指标：\n"
        ]
        for idx, page in enumerate(fetched_pages, start=1):
            chunks.append(f"--- 网页 {idx} URL: {page['url']} ---\n{page['text'][:3500]}\n")
        try:
            raw_extracted = _call_ai_json_completion(system_prompt, "\n".join(chunks))
            method = "ai_llm"
        except RegionIntakeError:
            raw_extracted = _regex_fallback_extract_meta(fetched_pages)
            method = "regex_fallback"
    else:
        raw_extracted = _regex_fallback_extract_meta(fetched_pages)

    verified_evidence = []
    extracted = dict.fromkeys(_META_PATTERNS)
    evidence_list = raw_extracted.get("evidence")
    for ev in evidence_list if isinstance(evidence_list, list) else []:
        if not isinstance(ev, dict):
            continue
        field = str(ev.get("field") or "")
        url = str(ev.get("source_url") or "").strip()
        quote = str(ev.get("quote") or "").strip()
        if field not in _META_PATTERNS or url not in page_text or not quote or len(quote) > 160:
            continue
        if extracted[field] is not None or quote not in page_text[url]:
            continue
        parsed = _parse_indicator(field, quote)
        if not parsed:
            continue
        values = (ev.get("value"), raw_extracted.get(field))
        if any(type(n) not in (int, float) or n != parsed["value"] for n in values):
            continue
        extracted[field] = parsed["value"]
        verified_evidence.append({**parsed, "quote": quote, "source_url": url})
    pending = [key for key in _META_PATTERNS if raw_extracted.get(key) is not None and extracted[key] is None]
    found_count = sum(v is not None for v in extracted.values())
    published = str(raw_extracted.get("publish_date") or "").strip()
    extracted["publish_date"] = None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", published) and any(published in text for text in page_text.values()):
        try:
            extracted["publish_date"] = date.fromisoformat(published).isoformat()
        except ValueError:
            pass
    # 采纳时只接收本草稿下的凭据编号，不能由客户端自行拼装已核验证据。
    evidence_id = None
    if verified_evidence:
        evidence_id = uuid4().hex
        path = _draft_dir(draft_id) / f"evidence_{evidence_id}.json"
        path.write_text(json.dumps(verified_evidence, ensure_ascii=False), encoding="utf-8")

    return {
        "ok": found_count > 0,
        "method": method,
        "extracted": extracted,
        "evidence": verified_evidence,
        "evidence_id": evidence_id,
        "pending_fields": pending,
        "fetched_urls": [p["url"] for p in fetched_pages],
        "blocked_sources": blocked_sources,
        "notice": (
            f"已核验抽取到 {found_count} 项带原文出处的官方指标，请复核后点击「采纳并保存元信息」。"
            if found_count > 0
            else "已抓取页面正文，但未发现明确的 EV 保有量/地价/电价数值，请更换更具体的公告链接或手动填写。"
        ),
    }


def _rule_parse_simulation_requirement(item_key: str, text: str) -> tuple[dict[str, Any], str]:
    """零依赖确定性中文模拟需求解析器（无 AI Key 或上游异常时的安全兜底）。"""
    cleaned = str(text or "").strip()
    if item_key == "region_meta":
        params: dict[str, Any] = {"mode": "city_ratio", "user_requirement": cleaned}
        m_pop = re.search(r"(-?\d+(?:\.\d+)?)\s*万(?:人|人口|常住)", cleaned)
        m_rate = re.search(r"千人[^\d-]{0,6}(-?\d+(?:\.\d+)?)", cleaned)
        m_city = re.search(r"(?:全市|市级)[^\d-]{0,8}(-?\d+(?:\.\d+)?)\s*(万)?", cleaned)
        m_pct = re.search(r"(?:占比|占)[^\d-]{0,4}(-?\d+(?:\.\d+)?)\s*%", cleaned)
        m_land = re.search(r"地价[^\d-]{0,6}(-?\d+(?:\.\d+)?)", cleaned)
        m_elec = re.search(r"电价[^\d-]{0,6}(-?\d+(?:\.\d+)?)", cleaned)
        m_fee = re.search(r"服务费[^\d-]{0,6}(-?\d+(?:\.\d+)?)", cleaned)
        if m_pop:
            params["mode"] = "poi_rate"
            params["estimated_population_wan"] = float(m_pop.group(1))
            if m_rate:
                params["ev_per_1000_residents"] = float(m_rate.group(1))
        else:
            if m_city:
                params["city_ev_total"] = float(m_city.group(1)) * (10000.0 if m_city.group(2) else 1.0)
            if m_pct:
                params["district_share_ratio"] = float(m_pct.group(1)) / 100.0
        if m_land:
            params["base_land_price_per_m2"] = float(m_land.group(1))
        if m_elec:
            params["electricity_price_yuan_kwh"] = float(m_elec.group(1))
        if m_fee:
            params["service_fee_yuan_kwh"] = float(m_fee.group(1))
        for key in params.keys() - {"mode", "user_requirement"}:
            validate_meta_number(key, params[key])
        return params, "已按中文规则解析为研究区元信息估算参数，请核对后执行。"

    if item_key == "pois":
        profile = "balanced"
        if any(k in cleaned for k in ("高校", "大学", "科教", "校园")):
            profile = "campus"
        elif any(k in cleaned for k in ("产业", "经开", "工业", "高新", "园区")):
            profile = "industrial"
        elif any(k in cleaned for k in ("商圈", "老城", "中心", "商业")):
            profile = "urban_core"
        m_cnt = re.search(r"(\d{2,4})\s*(?:个|条)", cleaned)
        count = max(20, min(1000, int(m_cnt.group(1)))) if m_cnt else 160
        return {"profile": profile, "count": count, "user_requirement": cleaned}, f"已识别片区画像为「{profile}」、目标数量 {count} 条。"

    if item_key == "stations":
        mode = "fill_missing_fields" if any(k in cleaned for k in ("补全", "缺失", "保留站位", "补齐枪数")) else "generate_from_scratch"
        tier = "baseline"
        if any(k in cleaned for k in ("保守", "县城", "县域", "偏少")):
            tier = "conservative"
        elif any(k in cleaned for k in ("充裕", "超充", "高配", "乐观", "枢纽")):
            tier = "optimistic"
        strategy = "uniform" if any(k in cleaned for k in ("均匀", "平均")) else "road_arterial"
        m_sta = re.search(r"(\d{1,3})\s*(?:座|个)?[^\d，。,；;]{0,8}站", cleaned)
        m_dc = re.search(r"(\d{1,2})\s*(?:把|根|个)?[^\d，。,；;]{0,4}枪", cleaned)
        params = {
            "mode": mode,
            "tier": tier,
            "strategy": strategy,
            "user_requirement": cleaned,
        }
        if m_sta:
            params["station_count"] = max(3, min(120, int(m_sta.group(1))))
        if m_dc:
            params["dc_guns_avg"] = max(2, min(40, int(m_dc.group(1))))
        return params, f"已解析为模式「{mode}」、档位「{tier}」、分布策略「{strategy}」。"

    if item_key == "substations":
        m_cnt = re.search(r"(\d{1,2})\s*(?:座|个)", cleaned)
        count = max(1, min(12, int(m_cnt.group(1)))) if m_cnt else 3
        return {"count": count, "user_requirement": cleaned}, f"已解析为生成 {count} 座参考变电站。"

    raise RegionIntakeError(f"{item_key} 不支持模拟参数解析", 422)


def parse_simulation_requirement(draft_id: str, item_key: str, requirement_text: str) -> dict[str, Any]:
    """将用户自然语言模拟要求转为白名单收敛后的 JSON 参数，供前端表单回填确认。"""
    spec = INTAKE_ITEM_MAP.get(item_key)
    if not spec or not spec["simulatable"]:
        raise RegionIntakeError(f"{item_key} 不支持模拟生成", 422)
    cleaned = str(requirement_text or "").strip()
    if not cleaned:
        raise RegionIntakeError("请输入您的模拟要求，例如：按县域水平生成 20 座主干道快充站，平均 8 枪", 422)

    _, meta = _read_draft_meta(draft_id)
    fallback_params, fallback_explanation = _rule_parse_simulation_requirement(item_key, cleaned)

    if not os.environ.get("AI_API_KEY", "").strip():
        return {
            "method": "rule_parser",
            "params": fallback_params,
            "explanation": fallback_explanation,
        }

    schema_hints = {
        "region_meta": '{"mode":"city_ratio|poi_rate","city_ev_total":number,"district_share_ratio":0.01..1,"estimated_population_wan":number,"ev_per_1000_residents":number,"base_land_price_per_m2":number,"electricity_price_yuan_kwh":number,"service_fee_yuan_kwh":number,"explanation":"中文说明"}',
        "pois": '{"profile":"balanced|urban_core|campus|industrial","count":20..1000,"explanation":"中文说明"}',
        "stations": '{"mode":"generate_from_scratch|fill_missing_fields","tier":"conservative|baseline|optimistic","strategy":"road_arterial|uniform","station_count":3..120,"dc_guns_avg":2..40,"ac_guns_avg":0..20,"explanation":"中文说明"}',
        "substations": '{"count":1..12,"explanation":"中文说明"}',
    }
    sys_prompt = (
        "你是 ChargeLink 模拟参数解析器。请将用户的中文要求转为严格合法的 JSON 参数，绝不捏造额外字段。"
        f"目标项：{item_key}，输出格式：{schema_hints[item_key]}"
    )
    user_prompt = f"研究区：{meta['name']}（{meta['city']} {meta['district']}）\n用户要求：{cleaned}"
    try:
        parsed = _call_ai_json_completion(sys_prompt, user_prompt)
    except RegionIntakeError:
        return {
            "method": "rule_parser",
            "params": fallback_params,
            "explanation": fallback_explanation,
        }

    # 布尔值与非有限数不能作为站数、枪数或点数截断取整。
    for key in ("count", "station_count", "dc_guns_avg", "ac_guns_avg"):
        value = parsed.get(key)
        if value is not None and (type(value) not in (int, float) or not math.isfinite(value)):
            raise RegionIntakeError(f"{key} 必须是有效数字", 422)
    # 按白名单收敛字段范围，防止异常值进入表单
    safe_params: dict[str, Any] = {"user_requirement": cleaned}
    if item_key == "region_meta":
        mode = parsed.get("mode") if parsed.get("mode") in ("city_ratio", "poi_rate") else fallback_params["mode"]
        safe_params["mode"] = mode
        for key, upper in (
            ("city_ev_total", 50_000_000), ("district_share_ratio", 1),
            ("estimated_population_wan", 5000), ("ev_per_1000_residents", 500),
            ("base_land_price_per_m2", 100_000), ("electricity_price_yuan_kwh", 3),
            ("service_fee_yuan_kwh", 3),
        ):
            value = fallback_params.get(key, parsed.get(key))
            number = validate_meta_number(key, value)
            if number is not None:
                if number > upper:
                    raise RegionIntakeError(f"{key} 超出可回填范围", 422)
                safe_params[key] = number
    elif item_key == "pois":
        prof = parsed.get("profile") if parsed.get("profile") in ("balanced", "urban_core", "campus", "industrial") else fallback_params["profile"]
        cnt = parsed.get("count")
        safe_params["profile"] = prof
        safe_params["count"] = max(20, min(1000, int(cnt))) if isinstance(cnt, (int, float)) else fallback_params["count"]
    elif item_key == "stations":
        safe_params["mode"] = parsed.get("mode") if parsed.get("mode") in ("generate_from_scratch", "fill_missing_fields") else fallback_params["mode"]
        safe_params["tier"] = parsed.get("tier") if parsed.get("tier") in ("conservative", "baseline", "optimistic") else fallback_params["tier"]
        safe_params["strategy"] = parsed.get("strategy") if parsed.get("strategy") in ("road_arterial", "uniform") else fallback_params["strategy"]
        if isinstance(parsed.get("station_count"), (int, float)):
            safe_params["station_count"] = max(3, min(120, int(parsed["station_count"])))
        if isinstance(parsed.get("dc_guns_avg"), (int, float)):
            safe_params["dc_guns_avg"] = max(2, min(40, int(parsed["dc_guns_avg"])))
        if isinstance(parsed.get("ac_guns_avg"), (int, float)):
            safe_params["ac_guns_avg"] = max(0, min(20, int(parsed["ac_guns_avg"])))
    elif item_key == "substations":
        cnt = parsed.get("count")
        safe_params["count"] = max(1, min(12, int(cnt))) if isinstance(cnt, (int, float)) else fallback_params["count"]

    return {
        "method": "ai_llm",
        "params": safe_params,
        "explanation": str(parsed.get("explanation") or fallback_explanation).strip()[:200],
    }


def list_managed_regions_with_provenance() -> list[dict[str, Any]]:
    """列出全部已注册研究区及其资料来源构成，支撑「渐进替换单个模拟文件并重算」。"""
    default_id, registry = load_regions_registry()
    rows: list[dict[str, Any]] = []
    for region_id, entry in registry.items():
        prov = entry.get("provenance_summary") if isinstance(entry.get("provenance_summary"), dict) else {}
        simulated_keys = [
            key for key, item in prov.items()
            if isinstance(item, dict) and item.get("source_type") == "simulated"
        ]
        rows.append({
            "id": region_id,
            "name": entry.get("name") or region_id,
            "city": entry.get("city") or "",
            "district": entry.get("district") or "",
            "is_default": region_id == default_id,
            "is_simulated": bool(entry.get("is_simulated", False)),
            "ev_total_vehicles": entry.get("ev_total_vehicles"),
            "provenance_summary": prov,
            "simulated_keys": simulated_keys,
            "replaceable": region_id != DEFAULT_REGION_ID,
        })
    return rows


def prepare_replace_draft_from_region(region_id: str) -> dict[str, Any]:
    """从已有注册研究区复制全部现存输入文件创建「渐进替换草稿」，支持单文件替换并重算 ETL。"""
    cleaned_id = str(region_id or "").strip()
    if not is_valid_region_id(cleaned_id):
        raise RegionIntakeError(f"非法的研究区 ID：{region_id}", 400)
    if cleaned_id == DEFAULT_REGION_ID:
        raise RegionIntakeError("基准研究区 weidu 属于受保护基线资产，不支持通过向导直接覆写", 422)

    _, registry = load_regions_registry()
    entry = registry.get(cleaned_id)
    if not entry:
        raise RegionIntakeError(f"未找到已注册研究区：{cleaned_id}", 404)

    stamp = uuid4().hex[:16]
    draft_id = f"{cleaned_id[:36]}_upd_{stamp}"
    d_dir = _draft_dir(draft_id)
    d_dir.mkdir(parents=True, exist_ok=True)

    # 尝试从已有成果目录读取旧的 provenance.json
    old_prov_items: dict[str, Any] = {}
    boundary_path, _, _ = resolve_region_asset_info(cleaned_id, "boundary")
    if boundary_path and boundary_path.parent.is_dir():
        old_prov_file = boundary_path.parent / "provenance.json"
        if old_prov_file.is_file():
            try:
                old_prov = json.loads(old_prov_file.read_text(encoding="utf-8"))
                if isinstance(old_prov.get("items"), dict):
                    old_prov_items = old_prov["items"]
            except (OSError, ValueError):
                old_prov_items = {}

    asset_copy_map: tuple[tuple[str, str, str], ...] = (
        ("boundary", "boundary", "boundary.geojson"),
        ("roads", "roadSpeeds", "roads.geojson"),
        ("pois", "pois", "pois.geojson"),
        ("stations", "stations", "stations.geojson"),
        ("buildings", "city3dBuildings", "buildings.geojson"),
        ("water", "city3dWater", "water.geojson"),
        ("substations", "substationsPoints", "substations_points.geojson"),
    )

    items_state: dict[str, dict[str, Any]] = {}
    for spec in INTAKE_ITEM_SPECS:
        k = spec["key"]
        prev = old_prov_items.get(k) if isinstance(old_prov_items.get(k), dict) else {}
        items_state[k] = {
            "key": k,
            "label": spec["label"],
            "required": spec["required"],
            "simulatable": spec["simulatable"],
            "status": "missing",
            "source_type": prev.get("source_type") or "none",
            "filename": None,
            "record_count": prev.get("record_count"),
            "summary": "尚未提供该项资料",
            "source_urls": prev.get("source_urls") or [],
            "evidence": prev.get("evidence") or [],
            "manual_values": prev.get("manual_values") or {},
            "simulation_spec": prev.get("simulation_spec"),
            "updated_at": prev.get("updated_at"),
        }

    # 还原 region_meta
    econ = entry.get("economics") if isinstance(entry.get("economics"), dict) else {}
    ev_total = entry.get("ev_total_vehicles")
    if isinstance(ev_total, (int, float)) and ev_total > 0:
        prev_meta_src = (old_prov_items.get("region_meta") or {}).get("source_type")
        is_meta_sim = prev_meta_src == "simulated"
        items_state["region_meta"].update({
            "status": "simulated" if is_meta_sim else "ready",
            "source_type": "simulated" if is_meta_sim else (prev_meta_src or "local_asset"),
            "filename": "region.json",
            "record_count": 1,
            "summary": f"已继承既有元信息（EV 保有量 {ev_total:g} 辆）",
            "updated_at": _utc_now_iso(),
        })

    # 复制现存空间文件进替换草稿目录
    for item_key, asset_key, dest_filename in asset_copy_map:
        src_path, _, _ = resolve_region_asset_info(cleaned_id, asset_key)
        if src_path and src_path.is_file():
            shutil.copy2(src_path, d_dir / dest_filename)
            prev_src = (old_prov_items.get(item_key) or {}).get("source_type")
            is_sim = prev_src == "simulated" or (item_key == "stations" and bool(entry.get("is_simulated")) and not prev_src)
            items_state[item_key].update({
                "status": "simulated" if is_sim else "ready",
                "source_type": "simulated" if is_sim else (prev_src or "local_asset"),
                "filename": dest_filename,
                "summary": (
                    f"已继承既有模拟文件（{dest_filename}，可上传真实文件直接替换）"
                    if is_sim
                    else f"已继承既有文件（{dest_filename}）"
                ),
                "updated_at": _utc_now_iso(),
            })

    now = _utc_now_iso()
    meta: dict[str, Any] = {
        "draft_id": draft_id,
        "region_id": cleaned_id,
        "name": str(entry.get("name") or cleaned_id),
        "city": str(entry.get("city") or ""),
        "district": str(entry.get("district") or ""),
        "status": "draft",
        "replace_of_region_id": cleaned_id,
        "created_at": now,
        "updated_at": now,
        "is_simulated": bool(entry.get("is_simulated", False)),
        "region_meta_values": {
            "ev_total_vehicles": ev_total,
            "base_land_price_per_m2": econ.get("base_land_price_per_m2"),
            "electricity_price_yuan_kwh": econ.get("electricity_price_yuan_kwh"),
            "service_fee_yuan_kwh": econ.get("service_fee_yuan_kwh"),
            "description": str(entry.get("description") or f"{entry.get('name') or cleaned_id} 渐进更新研究区"),
        },
        "items": items_state,
        "validation_report": None,
        "build_result": None,
    }
    _sync_region_json_file(d_dir, meta)
    _write_draft_meta_and_provenance(d_dir, meta)
    return _decorate_draft_response(meta)
