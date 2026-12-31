# ChargeLink

桌面端电动汽车充电站规划与运维协同 WebGIS 工作台（默认研究区：许昌市魏都区，支持多城市数据导入与切换）。

> 适用范围：默认面向桌面浏览器；学习与开发运行目录为 `D:\jstrae\项目学习\ChargeLink`（`main` 分支）。历史每日迭代记录已从 README 移除，可通过 `git log` 或 `docs/` 专题文档查阅。

---

## 一、核心功能清单

- **需求分析（`frontend/src/features/map/`）**
  - 六边形网格（500–800 m）充电需求建模，支持需求热度 / 供需缺口 / 快慢充错配三视角着色与 `2D` 双变量反差卷帘
  - 网格详情抽屉（需求指数、6h 供需天平、五类功能构成、格内充电站、格内 POI 高亮、24h 潮汐节律标签）
  - 独立隔离的 `What-If` 推演沙盘（EV 规模、公共桩系数、快充比例）与 D01 纯潜在需求 MCS 适配器（`demandMcsAdapter.js`）
- **服务分析（`frontend/src/features/service/`）**
  - 「单站服务区 / 网格保障」双主视图 + 可独立叠加的 `S06` 道路耗时图层
  - 单站详情抽屉：3/6/9 分钟分阶段排队时长与真实路网等时圈、交直流枪位分段圆环（含「物理占用约 XX%」轻注）、有效服务能力明细、N-1 应急替补站与入口导视
  - 底部 24h 时间轴与决策分析卡片：负荷率 / 排队时长 / 分时电价三态切换，统一复用 `90%` 调控线（`POLICY_THRESHOLDS.manageEnterPlanPct`），支持工作日/周末对比与全时段 4 柱视图
- **新增选址（`frontend/src/features/sites/`）**
  - 供需能力缺口（双通道 `E2SFCA`）与车程可靠度对照双模式
  - 候选站点国标硬约束检查清单、站型/功率/半径/预算/配变/排队约束配置、5 项 `CAPEX` 拆解与最近变电站接入估算
  - 贪心 / 约束贪心 / 分支定界精确解对比、方案库保存与导入导出（JSON / CSV）、8 情景校验、建后老站分流重算与 3D 局部踏勘弹窗
- **运维协同台（`frontend/src/features/inbox/`）**
  - 64px 左侧纯图标导航轨、38px 顶部极简 KPI 胶囊与悬停/固定详情浮层（点击外部自动关闭、异常站直达枪位矩阵）
  - 站点实况总览（卡片 / 列表 / 高德 2D / 离线 3D 魏都沙盘）、站内 7 列枪位矩阵、移动端事件处置与工单流转、模拟演练包与 SSE 实时联动
- **3D 城市沙盘与通用能力**
  - 基于 Three.js 与 MapLibre GL 的魏都区 3D 建筑、道路标线、树木、许昌学院校园与车桩近景模型（按需懒加载，仅作展示不改分析口径）
  - 顶栏「全时段综合」冻结开关（一次性预聚合 8 情景路径 B 真源 + 路径 A 琴生/VSS 敏感性对照）
  - AI 规划与查障助手（`frontend/src/features/ai/`）、登录与外业人员审核（`frontend/src/features/auth/`）、多城市数据导入向导（`RegionImportWizard.vue`）

---

## 二、核心执行流程

```text
① 用户打开工作台并登录 → App.vue 挂载 TopNavBar 与对应懒加载模块
   └─ 切换页签（demand / monitoring / sites / inbox）、研究区或时段情景
      ↓
② 前端并行拉取研究区静态资产与缓存共享的 10 分钟路网矩阵
   ├─ 静态资产：/api/boundary、/api/pois、/api/stations-dedup、/api/substations、/api/road-speeds
   └─ 路网矩阵：/api/site-selection/station-travel（或全时段 /api/site-selection/all-period-baseline）
      ↓
③ 单一真源计算模型驱动三页一致口径
   ├─ 需求分析：gridDemand.js + useDemandTwoStepAccess.js → 热度 / 缺口 / 快慢充错配与双变量卷帘
   ├─ 服务分析：serviceCapacity.js + twoStepAccess.js + serviceStationLoad.js + serviceQueueModel.js
   │            → 站级负荷、枪位圆环、排队时长、3/6/9 分钟等时圈与网格保障率
   └─ 新增选址：siteConstants.js → siteEconomics.js → siteSelection.js + /api/siting/optimize
                → 候选容量核算、约束求解、建后分流重算与方案存档
      ↓
④ 运维协同与实时事件（进入协同台或外业页签时按需建连）
   └─ SSE（/api/error-reports/events/stream）→ 更新封枪与可靠度 → 回写服务有效能力与 3D 枪位状态
```

---

## 三、目录结构

```text
ChargeLink/
├─ frontend/src/
│  ├─ App.vue                         # 根壳与模块懒加载组装
│  ├─ features/
│  │  ├─ ai/                          # AI 规划与查障助手
│  │  ├─ auth/                        # 登录、权限会话与外业人员审核
│  │  ├─ inbox/                       # 运维协同台（KPI 胶囊、总览、2D/3D、处置、回传表）
│  │  ├─ map/                         # 需求分析、六边形网格、底图与 3D 城市沙盘
│  │  ├─ service/                     # 服务分析（单站抽屉、网格保障、排队与负荷模型）
│  │  └─ sites/                       # 新增选址（siteConstants / siteEconomics / siteSelection 等）
│  └─ shared/                         # 通用组件、共享 composables、顶栏与工具函数（html/geoArc）
├─ backend/
│  ├─ main.py                         # FastAPI 入口、路由注册与静态资源回退（缺失 /assets/* 返回 404 JSON）
│  ├─ routers/                        # 接口路由层（auth / data / siting / plans / spatial / ai / ...）
│  ├─ planning/                       # 需求、覆盖、选址求解、路网评估、方案库
│  ├─ geodata/                        # 空间查询、3D 局部裁剪、实时路况
│  ├─ operations/                     # 报错单、移动协同、公开 H5、人员、二维码、建站建议
│  └─ regions/                        # 多城市数据采集、AI 提取与导入构建
├─ mobile/                            # 车主/外业移动端构建脚本与测试
├─ scripts/
│  ├─ checks/                         # check-structure.mjs、code-quality.mjs
│  ├─ cli/                            # 路网评估（eval-site-point.mjs）、DeepSeek 协作脚本
│  ├─ data/                           # 资产构建脚本（S04 站表、路速情景、泰森、3D 模型、MCS）
│  └─ lib/                            # 公共算法与路径映射（all-period-baseline / site-selection-router 等）
├─ tests/
│  ├─ frontend/                       # Node 内置 test runner 单测（443 项）
│  └─ backend/                        # pytest 后端测试
└─ docs/                              # 学习路线、多城市规范、专题设计（design/）与学习记录（learning/）
```

---

## 四、主要后端接口清单

| 模块路由 | 前缀 / 关键端点 | 用途 |
| --- | --- | --- |
| `auth.py` | `/api/login`、`/api/check-auth`、`/api/logout` | 桌面端会话鉴权 |
| `data.py` | `/api/health`、`/api/regions`、`/api/regions/compare`、`/api/boundary`、`/api/pois`、`/api/stations`、`/api/stations-dedup`、`/api/substations`、`/api/road-speeds`、`/api/station-service-annotations`、`/api/service-voronoi`、`/api/site-selection`、`/api/traffic/live`、`/api/demand-mcs*`、`/api/city3d/*` | 研究区资产、路网/泰森、实时路况、D01 纯需求与 3D 模型 |
| `siting.py` | `/api/coverage`、`/api/siting/greedy`、`/api/siting/optimize`、`/api/site-selection/station-travel`、`/api/site-selection/all-period-baseline`、`/api/site-selection/evaluate-point`、`/api/site-selection/buildable-overview`、`/api/service/station-rings` | 路网矩阵、全时段预聚合、选址求解与 3/6/9 分钟等时圈 |
| `plans.py` | `/api/plans`、`/api/plans/{plan_id}` | 选址方案 CRUD |
| `spatial.py` | `/api/stations/nearby` | PostGIS 邻近站查询 |
| `ai.py` | `/api/ai/chat` | AI 规划与查障对话 |
| `error_reports.py` | `/api/v1/staff/*`、`/api/collab/staff*`、`/api/mobile/error-reports`、`/api/error-reports*` | 外业账号、报错回传、可靠度历史与 SSE 推送 |
| `public_h5.py` | `/api/v1/public/*`、`/api/collab/stations/{id}/*`、`/api/collab/site-suggestions*` | 扫码 H5、入口导视、二维码包与市民建站建议 |
| `region_intake.py` | `/api/region-intake/*` | 多城市导入草稿、上传、体检与构建 |

> 外部数据资产统一存放在 `D:\jstrae\项目学习\Cl资产整理`，通过 `scripts/lib/source-paths.mjs` 与 `backend/paths.py` 映射读取。

---

## 五、关键口径与建模约定

- **`null ≠ 0`**：未知枪数、缺失需求、未吸附路网格（`G0`）与闭站时段一律保留 `null`，绝不当作 `0` 参与排名或覆盖分母。
- **规划负荷 vs 物理运行占用率**：
  - **规划负荷**含 `0.65` 利用率缓冲（留出 35% 余量），用于 `90%` 偏忙调控线、需求缺口与选址补站判断；
  - **物理运行占用率**剥离 `0.65` 缓冲（保留配变限容、同时系数、可靠度与封枪折减），用于枪位圆环与慢充满位风险估算，并在抽屉标题旁以「物理占用约 XX%」明确标注。
- **排队估算与封锁**：统一复用 `serviceQueueModel.js`；达到 `45` 分钟展示上限时显式标注 `≥ 45 分钟`；低负荷站部分封枪后若仍低于 `65%` 排队门槛，保持 `0 分钟 / smooth`，不强造虚假排队。
- **三页同源**：需求分析、服务分析、新增选址共用 `computeDualChannelTwoStepAccess()` 双通道 `E2SFCA`，快慢充独立守恒互不虚抵。
- **学习版边界**：10 分钟可达圈、默认最多新增站数与需求指数均为可调情景参数，不等同真实订单或建设许可。

---

## 六、常用命令与技术栈

### 快速启动（在 `D:\jstrae\项目学习\ChargeLink` 执行）

```powershell
# 启动后端（默认读取 backend/.env.local）
npm run dev:backend

# 启动前端开发服务器
npm run dev

# 生产构建与启动
npm run build
npm run start:prod

# 全量质量门禁（结构检查 + 生产构建 + 前端单测 + 后端 pytest）
npm run quality

# 单独检查结构引用 / 运行后端测试
npm run check:structure
npm run test:backend
```

### 技术栈
- **前端**：Vue `3.5.45`、Vite `8.3.8`、Tailwind CSS `4.3.5`、MapLibre GL `6.19.0`、Three.js `0.180.0`、AMap JS API Loader `1.0.1`、`coordtransform`
- **后端**：Python 3.12、FastAPI `0.141.1`、Uvicorn `0.54.0`、PostgreSQL / PostGIS（`psycopg2-binary 2.9.13`）、`pytest 8.4.2`

### 当前验证基线（2026-12-30）
- `npm run quality` **4/4 通过**：
  - 项目结构：PASS（787 处相对引用）
  - 生产构建：PASS（Vite 8.3.8）
  - 前端测试：`443/443` PASS
  - 后端测试：`261 passed, 10 skipped`（10 项跳过为本地未接 PostGIS 时的既有环境行为）

---

## 七、文档索引

- [项目学习路线](docs/项目学习路线.md)
- [多城市数据导入规范](docs/多城市数据导入规范.md)
- [ChargeLink 问题审计（2026-12-25）](docs/2026-12-25-ChargeLink问题审计.md)
- 专题设计方案：[docs/design/](docs/design/)
- 学习记录归档：[docs/learning/](docs/learning/)
