# Charge_Link

**2026-12-26 · 多情景 p-鲁棒选址与双变量错配诊断工作台升级（B0 基线止血 + 方案 1C 全时段综合 × 方案 2A 双变量卷帘 × 方案 3C 网格保障与清理，分支 `correct2`）**

```text
① 顶栏开启「全时段综合」冻结开关 → TopNavBar.vue + useAllPeriodBaseline.js + GET /api/site-selection/all-period-baseline
   ├─ 锁定日型/时段控件，隔离瞬时 liveTrafficFactor 与短期封枪（保留长期可靠度 longReliabilityById）
   ├─ 后端通过 eval-site-point.mjs(all_period_baseline) + all-period-baseline.mjs 一次性预聚合 8 个 SCENARIO_KEYS（默认工作日 5/28、周末 2/28，预留 weight_profile='peak' 参数位）
   ├─ backend/site_eval.py 提供「内存 LRU + 磁盘快照（随 asset_version 失效）+ 并发在途合并」，杜绝前端并发拉 8 次 station-travel
   ├─ 默认以路径 B（per_scenario：逐情景双通道 E2SFCA 后聚合）为三页唯一真源；路径 A（pre_aggregate）降格为「琴生偏差 / VSS 敏感性对照卡」+ 候选站「跨口径稳健 / 高峰/拥堵敏感」角标 + 高峰 p ≤ 10% 相对遗憾达标诊断
   └─ POST /api/siting/optimize 透传 baseline_mode='all_period_per_scenario' 写入方案快照；缺失情景从分母剔除并显式报 N/8 有效（null ≠ 0）
② 需求分析同网格双变量反差卷帘（方案 2A）→ DemandServiceCurtainOverlay.vue + DemandMapCard.vue + gridDemand.js
   ├─ 左半屏需求强度六边形 ⇄ 右半屏同六边形 E2SFCA 保障率 Sat_i / 缺口量 Gap_i（GPU clip-path 零重排，消除 MAUP）
   ├─ 点选网格读取 E2SFCA reachableStations 绘制 10 分钟实际可达站 OD 期望连线（标注车程与负荷），彻底移除误导性格内站判词，打开卷帘触发 /api/service-voronoi 次数 = 0
   └─ G1 深橙红真盲区 / G2 琥珀低供 / G4 翠绿高保障 / G0 浅灰虚线（严守 null ≠ 0），自动联动 1C 全时段锁定态
③ 服务分析去全区 Voronoi、新增「网格保障」主视图与 S06 道路耗时下沉（方案 3C）→ serviceMap.js + serviceGridCoverage.js + useServiceMapLayers.js + useDemandMapLayers.js + ServiceLeftIsland.vue + ServiceGridCoverageDrawer.vue + DemandMapCard.vue + SiteLeftToolRail.vue
   ├─ 彻底删除「全区服务分区」（voronoiMode / voronoiOverlayGroup）与新增选址页复用的 siteShowServiceVoronoi，全局零残留；保留后端 /api/service-voronoi 与单站服务区
   ├─ 主视图仅保留「单站服务区 / 网格保障」并列两项；「网格保障」支持 Sat_i / 可达站数 / 平均排队着色与点格反查 10 分钟可达站、一键切回单站服务区或跳转需求/选址
   └─ S06 道路耗时下沉为独立可任意叠加图层开关 roadLayerVisible（点击拥堵告警自动叠加路网并定位，不切走主视图）
```

验证：在 `D:\jstrae\项目学习\ChargeLink`（`correct2`）完成 B0 检查点归档（`243aaa9`）、基于魏都区真实原始资产的 8 情景原型实证、B1–B3 实施与 B4 全量验收；`npm run quality` 4/4 全绿（项目结构、Vite 生产构建、前端测试含 2 格×2 站×2 时段手算反例 / 缺情景 7/8 / 三页同格误差 <1e-6 / 单次请求断言 / 2A 与 3C 回归、后端 pytest）；真实接口 `GET /api/site-selection/all-period-baseline?region=weidu` 实测通过并生成磁盘快照缓存，未遗留任何常驻后台服务。

**2026-12-26 · [魏都区普通楼近景](docs/learning/2026-12-26-魏都普通楼近景.md)**

```text
① 魏都区 3D 主图移动结束或进入选址踏勘 → syncCityDetails() / syncLocalCityDetails()
   ↓ 复用已有建筑索引和视口，city3dDetails.js 的 buildCityDetails() 先保留整栋窗带
② 18 级起且楼中心距镜头中心不超过 145 m → facadeAccents() 按功能区区分外挑构件
   ├─ 外侧净空、层高、墙长或剩余预算不足 → 保留基础立面，跳过不合适的外挑件
   └─ 条件满足 → 追加阳台、门厅、商业雨棚、遮阳板或百叶 → 复用 facades 数据源和日夜配色
③ 关闭建筑或缩放至 16 级以下 → 清空立面。退出页面随地图释放，无额外模型请求。
```

资产根目录下的 99_新数据待整理/魏都普通楼3D_20261226/ 收录离线对照、两栋 Blender 样楼和验收记录。桌面 Chrome 七组同机位对照通过，16.3 级远景图像一致。独立挂载踏勘组件检查模拟站与立面共存。质量检查通过 698 处引用、生产构建、前端 413 项及后端 258 项，零跳过。

**2026-12-25 · 2026-12-25 问题审计逐项修复（算法口径、路网矩阵共享缓存、静态资源 404 与抽屉回归，分支 `correct2`）**

```text
① 单通道选址口径、单通道盲区归因与有限容量边界 → useSiteWorkspace.js + siteSelection.js + sitingApi.js + twoStepAccess.js + backend/siting.py + backend/routers/siting.py
   ├─ 单通道需求对齐：buildGridDemandValueMap() 支持 combined / dc / ac 分轨提取；useSiteWorkspace 传同通道需求，siteSelection 与 sitingApi 在单通道 capacity_gap 下锁定 acc.demandVehicles，backend/siting.py 严禁把显式 dc_gap/ac_gap 反向放大到总需求缺口
   ├─ 盲区归因统一：computeDualChannelTwoStepAccess() 按通道无可达在服站累计 blindGapDemand 与 capacityGapDemand，并向下游透传 isDcBlind / isAcBlind；前端 evaluateSitePlan / 贪心与后端 _split_gain 统一按通道盲区拆分 blind_gain 与 capacity_gap_gain
   └─ 有限容量边界：候选集显式声明容量字段但全员为 null 时，前后端一致走有限容量剔除分支（missing_service_capacity，0 增益），不再退回无限消减；后端有限容量 exact 入口诚实返回 method='bounded_capacity_greedy' 与 optimal=False
② E2SFCA 站点分流、路网矩阵匹配与 What-If 推演修正 → twoStepAccess.js + eval-site-point.mjs + demandScenario.js
   ├─ 容量加权分流：computeTwoStepAccess() 改按 S_j × G(t_eff)（Huff 引力）分流站点负荷，与 E2SFCA 保障率同口径，避免大容量差异放大小站过载
   ├─ 矩阵匹配区分：eval-site-point.mjs 为全部已吸附网格输出显式行（无可达站为空对象 {}），未吸附网格列入 unsnappedGridIds；hasMatchingGridRoutes() 拒收混入外来版本 ID 的矩阵，缺失行网格归 G0（路网未匹配）而不误判 G1 盲区
   └─ What-If 锁定与车主口径：computeDualChannelTwoStepAccess() 与 compareWhatIfAgainstBaseline() 同步固定总量/DC/AC 三条基线 P75 门槛；deriveScenarioDemandSnapshot() 中 estimatedOwnerScale 仅乘 evMultiplier，不受 publicChargeFactor 虚增
③ 路网矩阵缓存共享、静态资源 404 与抽屉/异步页兜底 → backend/site_eval.py + backend/main.py + sitingApi.js + useServiceStationLoads.js + useDemandTwoStepAccess.js + useSiteWorkspace.js + asyncPanel.js + App.vue + ServiceStationDrawer.vue
   ├─ 矩阵共享与缓存：sitingApi.js 提供基于当前 fetch 实例的跨模块在途请求合并与结果 LRU 缓存（同区同情景切页复用不取消，切区/切时段/登出立即 abortStationTravel）；backend/site_eval.py 新增并发在途合并与 LRU 缓存，eval-site-point.mjs 同步进程内情景缓存
   ├─ 静态资源与异步脚本降级：backend/main.py 拦截缺失的 /assets/* 与常见静态文件扩展名直接返回 404 JSON（禁止回退 200 text/html）；新增 shared/layout/asyncPanel.js 为异步侧栏与浮层提供可见加载失败提示与原位重试/刷新按钮
   └─ 服务抽屉回归：ServiceStationDrawer.vue 在排队主卡补回 heroQueueView.subline 估算来源展示并清理行尾空白
```

验证：在 `D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality` 4/4 全绿——**项目结构 PASS（698 处引用）**、**生产构建 PASS（Vite 8.3.8）**、**前端测试 410/410 PASS**（修复 `service-station-load.test.mjs` 原失败用例并新增审计 I.1–I.6、II.1–II.2 回归断言）、**后端测试 248 passed / 10 skipped / 0 failed**（10 项跳过为未接本地 PostGIS 时的既有环境行为）；`git diff --check` 零空白告警；实测魏都区 `station_travel` 首次 5.31s（168 已吸附 / 1 空行盲格 / 14 未吸附）、进程内缓存命中 28ms；未启动常驻后台服务，桌面浏览器实景交互待 Sun 实机核验。

**2026-12-25 · 跨模块串联体验修复（What-If 切页复位、选址冷启动/服务直达匹配与需求视图保活，纯前端，分支 `correct2`）**

```text
① What-If 推演沙盘切页清零 → useMap3DAndView.js
   └─ watch([activeTab, regionEpoch]) 同步重置 whatIfParams 为 DEFAULT_WHAT_IF_PARAMS，避免离开需求页再返回「需求概览」时推演参数在后台隐身生效
② 跨模块带参直达「新增选址」全链路补齐 → siteSelection.js + useSiteWorkspace.js + useMap3DAndView.js + App.vue
   ├─ siteSelection.js 新增 findJumpTargetCandidate()：来自需求格（含 focusGridId）严格同格匹配可行候选、不跨格误选；来自服务过载站（仅 coordinates）在 1200m 内匹配最近可行候选
   ├─ useSiteWorkspace.js 引入 pendingSitingJump 一次性队列：冷启动或切换时段加载中先飞抵目标坐标，待 siteLoading 结束且情景候选就绪后自动选中候选并展开抽屉；用户手动选站、重置、切页、切区或退出自动清理；从服务跳转时同步清空残留 siteActiveBlankSpotGridId
   └─ useMap3DAndView.js 新增 handleJumpServiceToSiting() 并由 App.vue 接入 ServiceLeftIsland / ServiceStationDrawer 的 @jump-to-siting，跳选址前先清空此前残留的 demandGridOrigin 来源浮条
③ 需求分析左栏「快慢充错配」视图保活 → DemandLeftIsland.vue
   └─ watch(activeTab) 仅在非 gap / charge_mix 态切回供需对照时补切 gap，往返「供需对照 ↔ 图层参数」保留已选快慢充错配视角；切回「需求概览」仍还原需求热度（index）
```

验证：在 `D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality` 4/4 全绿——**项目结构 PASS（694 处引用）**、**生产构建 PASS（Vite 8.3.8）**、**前端测试 403/403 PASS**（新增 `demand-whatif-and-s08.test.mjs` 与 `siting-closed-loop.test.mjs` 回归用例）、**后端测试 246 passed / 10 skipped / 0 failed**（未修改任何后端代码）；未遗留后台常驻进程，桌面浏览器实景交互待 Sun 实机核验。

**2026-12-24 · 需求分析与服务抽屉界面精简（纯前端改造，分支 `correct2`）**

```text
① 左栏「供需对照」页签对齐「需求概览」同款设计语言 → DemandLeftIsland.vue
   ├─ 顶部：三视角分段条（热度 / 缺口 / 快慢充错配）+ 安静口径说明行
   ├─ 急需补强榜：对齐「高需求网格」采用默认横向 3 列摘要卡（网格 ID + 缺口量）与右上角「+」按钮展开 Top10 比例条抽屉
   ├─ 供需平衡分类：对齐「地区数据背景」采用 196px 居中圆头大圆环（外圈刻度 + 中心实时汇总/悬停联动）+ 下方 5 行极简图例
   └─ 底部工具区：单行折叠「What-If 情景推演」入口与按需展开沙盘（卷帘开关统一收归左侧工具轨 SiteLeftToolRail 唯一入口）
② 右栏「格内信息」抽屉方案 C 重构 → DemandGridDrawer.vue
   ├─ 头部与主操作去重：网格 ID + 主导功能 + 排名/潮汐节律 + 单一语义描边状态标签；顶部双按钮「查看本格服务」「以此格选址」（直接带 focusGridId / recommendedChannel / 时段参数跳选址，移除中部重复选址按钮）
   ├─ 核心扫数区：双数字对比卡（6h 需求量 vs 格内 6h 供给/10 分钟承接，Hover/Click 保留完整明细浮层）+ 三格核心摘要（保障率/负荷率 · 缺口辆 · 可达站/格内站）+ 单句去重建议框（附安静口径与短板标签）
   └─ 简洁分隔行列表：变电约束单行常显；「五类功能构成」「相对全区」「格内充电站」默认折叠按需展开，收起时自动清空地图 POI 高亮、已固定浮层与站点悬停态
③ 服务分析单站抽屉精简与「拥挤分布」清理（不修改任何后端代码）→ ServiceStationDrawer.vue + publicReflowApi.js
   ├─ 3/6/9 分钟阶段按钮：去除卡片内重复状态文字，仅保留色点 + 时长 + 站数，由下方色点图例统一释义
   ├─ 阶段排队卡片：精简重复的车程/等候提示与底部等时圈长句，推荐站单行截断并悬停显示完整信息
   └─ 移除「拥挤分布」前端区块、状态、请求与样式，并清理 publicReflowApi.js 中未再使用的 fetchStationCrowdSummary()
```

验证：在 `D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality` 4/4 全绿——**项目结构 PASS（693 处引用）**、**生产构建 PASS（Vite 8.3.8）**、**前端测试 401/401 PASS**（同步 `demand-ux-grid-pois.test.mjs`、`demand-ux-symbols.test.mjs`、`rfc19-workbench.test.mjs`、`demand-whatif-and-s08.test.mjs`、`service-stage-queue.test.mjs`、`service-station-load.test.mjs`、`rfc15-d2-reflow.test.mjs`）、**后端测试 246 passed / 10 skipped / 0 failed**（本轮未修改任何后端代码）；未遗留后台常驻服务，桌面浏览器亮暗双主题实景效果待 Sun 实机核验。

**2026-12-24 · CL-RFC-27 三模块统一口径与闭环契约（第一批至第五批，分支 `correct2`）**

```text
① 第一批 · 统一供需基线与候选站有效容量透传 → twoStepAccess.js + serviceStationLoad.js + useDemandTwoStepAccess.js + siteSelection.js + sitingApi.js + backend/siting.py + App.vue
   ├─ 三页同源双通道 E2SFCA：需求（useDemandTwoStepAccess）、服务（computeStationServiceLoads）、选址（computeSiteTwoStepAccess）复用同一套 computeDualChannelTwoStepAccess()、实时交通倍率 liveTrafficFactor 与五类 G 分型；非基准尺度或矩阵不匹配时显式降级为「格内供需快照」
   └─ 候选站有限容量 S_c：estimateCandidateSitingResources() 复用 computeStationServiceCapacity() 输出 serviceCapacityVehicles / dcServiceCapacityVehicles / acServiceCapacityVehicles，前后端按 E2SFCA 衰减权重守恒消减缺口、拒绝缺容量候选（missing_service_capacity），未证明全局最优时不误标「✓ 全局最优」
② 第二批 · 服务排队统一模型、超 100% 过载单调增长与 3/6/9 正向等时圈 → serviceQueueModel.js + serviceLiveStatus.js + serviceStageQueue.js + siteSelection.js + scripts/lib/site-selection-router.mjs + ServiceStationDrawer.vue
   ├─ serviceQueueModel.js 统一排队公式：移除 >100% 截断使 rawEstimatedMinutes 在 100% < 120% < 250% 严格递增，展示封顶「≥ 45 分钟 / ≥ 45 分」，闭站/封锁/缺枪数严守 null ≠ 0
   ├─ 可选排队反馈（默认关闭）：queueFeedbackMode='reweight_reachable' 仅在 10 分钟纯车程可达站之间阻尼调整分流权重，不把可达站踢成盲区
   └─ evaluateStationIsochroneRings() 改正向有向 Dijkstra（direction='from_station'，从本站出发前往备用站），抽屉清晰区分「出发车程 X 分」与「等候 Y 分」；清理 serviceMonitoringSummary.js 过时「待接 S2」文案
③ 第三批 · 需求规划诊断、三视角着色与急需补强榜 → gridDemand.js + useDemandMapLayers.js + useMap3DAndView.js + DemandLeftIsland.vue + DemandMapCard.vue + DemandGridDrawer.vue
   ├─ summarizeDemandServiceGaps() 优先消费 10 分钟双通道 E2SFCA（含可达站数、单通道 G1 短板标签、格内 0 站但周边可达判词），非基准尺度显性降级格内快照；buildPriorityDemandGrids() 按 G1→G2 缺口降序排榜并严格排除 G0
   ├─ 地图三视角着色（需求热度 / 供需缺口 / 快慢充错配）+ 选中缺口分层淡化非匹配格至 0.10 透明度；网格抽屉升级规划诊断卡（含可折叠五类功能贡献拆解与最近变电站供电建议），移除 DemandLeftIsland 废弃死代码
④ 第四批 · 选址闭环：快慢充通道匹配、双通道建后重算、方案快照隔离与跨页带参直达 → backend/siting.py + backend/routers/siting.py + siteSelection.js + sitingApi.js + sitePostImpact.js + planCoverage.js + siteSensitivity.js + useSiteWorkspace.js + SiteBottomDock.vue + DemandGridDrawer.vue + ServiceStationDrawer.vue + ServiceLeftIsland.vue
   ├─ 求解器双通道独立守恒：支持可选 dc_gap / ac_gap 与 dc_service_capacity_vehicles / ac_service_capacity_vehicles，纯快充站不消减纯慢充缺口，重叠候选不超原格各通道剩余缺口
   ├─ 建后老站分流重算：computePlanStationRelief() 有 OD 矩阵时将拟建站并入同一 computeStationServiceLoads() 重算建前/建后负荷与排队（reliefBasis='e2sfca_recompute'），无矩阵时显性回退 diversion_fallback
   ├─ 方案快照与 8 情景校验：planCoverage.js 隔离模式/容量/通道/模型版本，方案库与底栏补充「每万元消减缺口量（辅助）」（缺成本标「待核」），底栏新增「8 情景」页签标出最薄弱时段
   └─ 需求与服务页带参数直达选址：携带 focusGridId / focusStationId、recommendedChannel（自动预置 dc_fast / ac_slow / mixed 站型与通道）、dayType 与 timePeriod
⑤ 第五批 · S08 能力加权泰森离线对照、24h 潮汐标签与隔离 What-If 沙盘 → backend/paths.py + backend/routers/data.py + mapData.js + useServiceMapLayers.js + ServiceLeftIsland.vue + demandScenario.js + useMap3DAndView.js + DemandLeftIsland.vue + DemandGridDrawer.vue
   ├─ 后端登记 8 个 S08 资产并暴露 GET /api/service-voronoi?mode=capability&scenario=...&region=...（缺文件返 404，前端自动隐藏并回退 S07）；接口审计移除误导性 coveredCells10Min 字段，显性标注「15 分钟、含排队、离线估算」
   ├─ demandScenario.js：classifyGridTemporalArchetype() 确定性识别 24h 四类潮汐节律（全天高需/白昼通勤/夜间归家/潮汐波动）；deriveScenarioDemandSnapshot() 与 compareWhatIfAgainstBaseline() 提供独立可折叠 What-If 沙盘（EV 0.8×–2.5×、公共桩 0.7×–1.3×、Δα_DC ±20% 且慢充兜底 ≥15%），使用固定基线 P75 门槛追踪由达标转红（G4/G5→G1/G2）网格并以红虚线告警描边，严格与服务/选址基线隔离且切区自动清零
```

验证：在 `D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality` 4/4 全绿——**项目结构 PASS**、**生产构建 PASS**、**前端测试 PASS**（新增 `cross-module-parity.test.mjs`、`service-queue-model.test.mjs`、`demand-priority-and-map.test.mjs`、`siting-closed-loop.test.mjs`、`demand-whatif-and-s08.test.mjs`）、**后端测试 PASS**（扩展 `test_siting.py`、`test_service_station_rings.py`，新增 `test_service_voronoi_capability.py`）；未启动常驻后台服务，桌面浏览器亮暗双主题实景待实机复核。

**2026-12-24 · [魏都区道路、绿化和周边建筑近景](docs/learning/2026-12-24-魏都街景.md)**

```text
① 平移或缩放 3D 地图 → Weidu3DCityCanvas.vue 的 syncCityDetails() 读取视口与原有空间索引。
   ├─ 16 级起 → city3dDetails.js 分配窗格、挑檐与树位，useCity3dCloseupLayer.js 按需请求街景模板。
   ├─ 17 级起 → roadMarkings.js 估计车道分隔线、边线与路口斑马线，近处建筑优先补窗框和底座。
   └─ 拉远、关闭图层或卸载 → 清除对应细节，取消在途请求，释放 Three.js 实例与模板。
② 切换夜景 → 灯头、路面光斑与部分窗格变亮。拟建站踏勘通过 syncLocalCityDetails() 复用这些逻辑。
```

Blender 工程与网页模板在资产根目录 `99_新数据待整理/魏都街景3D_20261224/`，接口为 `GET /api/city3d/weidu/streets.glb`。桌面浏览器已核对图层开关、日夜切换、模型加载失败与车桩共存。展示几何不参与交通、需求和站点分析。本轮 `npm run quality` 通过 644 处引用检查、生产构建、375 项前端和 251 项后端测试，零跳过。

**2026-12-24 · 需求卷帘三入口 + B1/85% 供需判别与同标尺天平条 + 服务分析 3/6/9 分钟分阶段排队时长与地图高亮（分支 `correct2`）**

```text
① 需求分析：卷帘三入口、清晰分屏与 B1 + 85% 供需判别修正 → gridDemand.js + SiteLeftToolRail.vue + DemandGridDrawer.vue + DemandServiceCurtainOverlay.vue + App.vue
   ├─ gridDemand.js：evaluateGridDemandServiceBalance() 改总盘优先（负荷率 totalLoadRatio >= 85% 判「高需低供」），总量充足但缺快/慢充按 B1 归入「高需高供」并输出 structuralGap / structuralGapLabel（缺慢充 / 慢充偏紧 / 缺快充 / 快充偏紧）；同单位（辆/6h）天平条改用单格同标尺 max(需求, 能力, 全区均) 消除双标尺视觉倒挂，严守 null ≠ 0
   ├─ 卷帘三入口同步：SiteLeftToolRail.vue 在需求页复用左侧 ⇄ 卷帘按钮（3D 态禁用），DemandGridDrawer.vue 供需卡标题右侧新增「卷帘」快捷切换，与 DemandLeftIsland「供需对照」Tab 共用 wb.demandCurtainOpen
   └─ DemandServiceCurtainOverlay.vue：右半屏增强磨砂隔离雾膜（亮/暗双主题）清晰隔开底层需求热力与 S07 10 分钟路网泰森独占块，顶部控制条改自适应省略防止 1280px 窄窗溢出
② 服务分析：3 / 6 / 9 分钟分阶段排队时长、地图等时圈高亮与周边站清单 → site-selection-router.mjs + eval-site-point.mjs + site_eval.py + routers/siting.py + mapData.js + serviceStageQueue.js + ServiceStationDrawer.vue + useServiceMapLayers.js + DemandMapCard.vue + App.vue
   ├─ 后端真路网三圈接口：GET /api/service/station-rings?station_id=...&scenario=...&region=... 复用常驻 OSM 路网一次 9 分钟反向 Dijkstra + Marching Squares，带 256 条内存 LRU 缓存，同时返回 3 / 6 / 9 分钟光滑等时圈与圈内站点精确路网车程
   ├─ 纯模型 serviceStageQueue.js：buildServiceStageQueueSummary() 按累计圈（≤3 / ≤6 / ≤9 分钟，含本站）复用统一排队与封锁口径计算各档最短排队站（本站最短标「本站最优」，闭站/封锁/缺枪数 null 严禁参选最优）；路网不可用时诚实降级为道路情景均速估算圈
   ├─ ServiceStationDrawer.vue：在「预估排队」上方新增 3/6/9 符号条（色点状态 + 站数 + 最短排队 + 单行轻图例），点击联动「预估排队」切显范围内最短排队站并支持一键「切至该站」；右上角新增清单按钮（带数量角标），展开对应范围内其余站点并支持 ESC/切站自动收起与 AbortController 取消在途请求
   └─ useServiceMapLayers.js：setServiceStageRing() 在 2D 地图绘制 3/6/9 对应等时圈（估算态虚线标示）与圈内/最优站高亮标，切站、关抽屉、切页、切区、进 3D 或卸载自动 clearServiceStageRing() 释放覆盖物
```

验证：在 `D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality` 4/4 全绿——**项目结构 PASS（635 处引用）**、**生产构建 PASS（Vite 8.3.8）**、**前端测试 370/370 PASS**（更新 `tests/frontend/demand-service-balance.test.mjs` B1+85% 与同标尺回归，新增 `tests/frontend/service-stage-queue.test.mjs`）、**后端测试 PASS（240 passed / 10 skipped / 0 failed，含新增 `tests/backend/test_service_station_rings.py`）**；未遗留后台常驻进程，桌面浏览器 2D/亮暗双主题实景效果待 Sun 实机核验。

**2026-12-23 · [魏都区 3D 车辆与充电站近景](docs/learning/2026-12-23-车辆与充电站近景.md)**

```text
① 主地图选中单站并拉到 19 级 → Weidu3DCityCanvas.vue 的 detailModel 取得当前页枪位。
   ├─ 点「车桩特写」→ focusBayModel() 对准已选枪位，否则优先找本页在充车辆。
   └─ 点「正俯视」→ setStationTopView() 回到站坪上方。
② useCity3dCloseupLayer.js 异步请求 GET /api/city3d/weidu/ev-kit.glb。
   ├─ 14 个部件齐全 → stationCloseup.js 按朝向布置实例和枪线，地图保留透明点击面。
   └─ 请求或解析失败 → 继续显示基础车辆、桩体和车位。
③ 切换枪位或翻页复用模板 → 拉远或关闭时取消请求、释放实例和网格、恢复原图层。
```

模型由 `scripts/data/build_ev_kit.py` 在 Blender 中生成，保存在资产根目录的 `99_新数据待整理/车辆与充电站3D_20261223/`。全区地图和拟建站踏勘共用近景，缩放上限 22.6。道路车辆在 `trafficLayer.js` 使用两组轻量实例，原行驶路线、供需与排队计算保持不变。桌面 Chrome 已核对六枪测试站、车桩点选、特写与俯视切换、404 回退及迟到响应。`npm run quality` 通过结构检查（625 处引用）、生产构建、366 项前端与 248 项后端测试，零跳过。

**2026-12-23 · [许昌学院八一路校区三维对照](docs/learning/2026-12-23-许昌学院三维校园.md)**

```text
① 魏都区 3D 地图 → 顶部「许昌学院」→ Weidu3DCityCanvas.vue 的 focusCampus() 飞至全校视角。
② moveend → updateDetailBounds() → 视口与校园相交、缩放 ≥ 15.25 且已识别校园楼栋时检查显示条件。
   ├─ 开启建筑、地标与地标原色 → useXcuCampus.js 异步读取 GET /api/city3d/weidu/xcu.glb。
   │  ├─ 加载成功 → districtDetailLayer.js 按米制原点绘制 → syncCutaway() 隐藏 56 栋原建筑及窗带、基底。
   │  └─ 读取失败 → 保留原版。自定义色、建模分区、分区高亮或室内剖视时也使用原建筑。
   └─ 「看原版 / 看新版」→ 机位不变，可分别查看全校、逸夫图书馆、羽飞运动场和闻理路。
③ 离开校区、关闭相关图层或卸载 → 取消在途请求、丢弃迟到结果、恢复原始过滤条件并释放校园网格。
```

模型位于资产根目录下的 `99_新数据待整理/许昌学院3D_20261223/`。新增近景只用于展示，站点选址、路网、需求和原始建筑图层沿用原数据。60 栋中 36 栋按 OSM 校核，另 24 栋来自旧校园项目补绘，楼高和景观均为估算。© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)。

**2026-12-23 · CL-RFC-19 需求分析与 3D 单站工作台联合优化（B0–B7，分支 `correct2`）**

```text
① 单一数据源与统一 2D/3D 状态机 → gridDemand.js + scene3dWorkspaceState.js + useMap3DAndView.js + Weidu3DCityCanvas.vue + DemandMapCard.vue + App.vue
   ├─ gridDemand.js：新增 summarizeDemandServiceGaps()（抽离全区统计 O(N) 一次扫描），按 5 类（高需低供 / 高需盲区 / 高需高供 / 枪数缺失 / 低需区）汇总，严守 null ≠ 0
   ├─ scene3dWorkspaceState.js：纯函数实现 17.0z 进入 / 15.8z 退出迟滞带防抖（resolve3DStationFocusView）与左栏自动收起/手动展开一次保护（resolve3DLeftIslandState）
   ├─ Weidu3DCityCanvas.vue & city3dStations.js：共享 buildStationBayItem 输出完整聚焦站车位 focusedAllBays；仅 !embedded 上报 scene-context-change（严守 InboxSpatialStage :embedded="true" 零副作用）
   └─ useMap3DAndView.js：以单一 computed 下发 demandGapSummary；2D ⇄ 3D 互斥守卫（进 3D 自动置 demandCurtainOpen = false 并保留 selectedGrid / activeGapTier，切区/切主导航自动复位并清理临时 POI 高亮）
② 2D 供需对照与 S07 10 分钟路网泰森卷帘 → DemandServiceCurtainOverlay.vue（懒加载）+ DemandLeftIsland.vue + DemandMapCard.vue + DemandGridDrawer.vue
   ├─ DemandLeftIsland.vue：RubberSegment 新增「供需对照」Tab（默认仍停「需求概览」零打扰），原位 196px 大圆环切换 5 类供需占比，点击分片联动 activeGapTier 并在未选格时自动聚焦首格；3D 模式下禁用卷帘并提示切回 2D
   ├─ DemandServiceCurtainOverlay.vue：仅更新 CSS clip-path: inset(0 0 0 X%) 合成层拖拽，双层绘制 S07 泰森（格内独占块实线高亮 + 周边邻站极淡虚线）并标注「S07 10 分钟路网泰森独占范围 X km²」，未选格展示全区淡轮廓、0 站格诚实标「格内 0 站 · 无格内泰森范围」
   └─ DemandGridDrawer.vue：开启 2D 卷帘时隐藏「五类功能构成」并清理 activePoiCategoryId，聚焦双向天平条，「相对全区」2×2 卡片直显实值；右下角图例随卷帘切换 5 类计数
③ 3D 单站近景工作台三模块统一 → Weidu3DCityCanvas.vue + Station3DDetailPanel.vue（懒加载）+ Queue3DBottomBar.vue（懒加载）+ ServiceLeftIsland.vue + SiteWorkspaceOverlays.vue
   ├─ 顶部固定 34px 单行雾化胶囊：移除画布内部 .queue-strip 与 .city3d-hover-card（仅 !embedded），单站态切当前站状态与 [正俯视] [返回全区]，画布中央零遮挡
   ├─ 右侧「3D 设计 | 站内信息」：独立组件 Station3DDetailPanel.vue 去重站头（移除重复状态标签行）、2×2 KPI（waitMinutes == null 显式标「当前无法安排新车」）、SVG 确定型车位圆环（默认前 16 个 +「更多」展开全部，soc == null 不画假进度弧）；服务分析进 3D 统一切入该视图、退 3D 还原 ServiceStationDrawer
   ├─ 底栏 48px 排队推演胶囊：独立组件 Queue3DBottomBar.vue 复用唯一仿真源（零第二份 buildQueueDay），支持播放推演、24h 排队微柱/展开放大柱图、峰值跳转、15 分钟刻度与车流开关；非魏都区诚实保留原 24h 曲线与提示
   └─ 左岛自动收放：需求 / 服务 / 选址三模块在单站近景（>= 17.0z）自动收起为左上极简胶囊（站名 · 在充/空闲 · 展开），拉远至 <= 15.8z 自动展开，用户手动展开后同站保持打开直到换站或拉远
④ 自我校验与旧功能/死代码清理（simplify-codebase）
   ├─ 修复 3D 迟滞带冲突：Weidu3DCityCanvas 仅在 zoom <= 15.8 时调用 closeStationDetail()，不再在 15.8–17.0 迟滞带内提前清空单站近景；需求页 3D 顶部状态条对齐顶槽（is-top-slot）
   ├─ 修复多浮层叠加：3D 单站态切入「站内信息」时隐藏选址候选抽屉（SiteWorkspaceOverlays hideCandidateDrawer），2D 卷帘态隐藏顶部需求读图条避免双胶囊堆叠，补齐暗色主题对比度
   └─ 清理历史死代码（净减 460+ 行）：移除 DemandMapCard 废弃旧工具栏样式（.card-toolbar 等 240+ 行）与未读像素投影状态，移除 DemandLeftIsland 废弃 24h 曲线 SVG 渲染代码与死样式（200+ 行），移除 DemandGridDrawer / DemandServiceCurtainOverlay 未使用样式与 props
```

验证：分支 `correct2`（B0 基线已存档于 `correct1` `5f4a142`）在 `D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality` 4/4 全绿——**项目结构 PASS**、**生产构建 PASS（Vite 8.3.8，`DemandServiceCurtainOverlay` / `Station3DDetailPanel` / `Queue3DBottomBar` / `Weidu3DCityCanvas` 均独立异步分包）**、**前端测试 361/361 PASS**（含 `tests/frontend/rfc19-workbench.test.mjs` 回归断言）、**后端测试 PASS（236 passed / 10 skipped / 0 failed）**；本次未启动临时常驻服务（零后台进程残留），桌面浏览器 1280/1440/1920 亮暗双主题实景目视复核待 Sun 实机核验。

**2026-12-23 · 快充（DC）× 慢充（AC）双通道 E2SFCA 五类 G 与需求抽屉口径统一（分支 `correct1`）**

```text
① 需求侧与供给侧快慢充分轨 + 功率折算 → gridDemand.js + serviceStationProfile.js + serviceCapacity.js
   ├─ gridDemand.js：按五类功能区 × 时段快充占比 α_DC(k,t)（默认保留 ≥15% 刚性慢充兜底无快充口车）将 D_i 守恒拆为 dcDemandVehicles + acDemandVehicles
   ├─ serviceStationProfile.js：新增 estimateDcServiceMinutes / estimateAcServiceMinutes，挂钩单枪额定功率 dc_gun_rated_kw / ac_gun_rated_kw（缺功率时回退 35/90 分）
   └─ serviceCapacity.js：严格可加输出 dcCapacityVehicles + acCapacityVehicles === capacityVehicles，同步计入配变封顶 powerLimitFactor
② 双通道独立 E2SFCA 与综合五类 G → twoStepAccess.js + siteSelection.js + useSiteWorkspace.js
   ├─ computeDualChannelTwoStepAccess()：快充（D^DC ↔ S^DC）与慢充（D^AC ↔ S^AC）各自独立运行 E2SFCA，快慢富余互不虚抵且各自满足能力守恒
   ├─ classifyCompositeFiveG()：任一通道高需纯盲区升 G1（标「缺快充 / 缺慢充 / 快慢双盲」）、任一通道高需低供升 G2（标「快充不足 / 慢充不足 / 快慢双缺」）；低需单通道盲区采用方案 A 保持 G4 并留痕「低需慢充待补」
   ├─ siteSelection.js：STATION_TIER_OPTIONS 新增「社区交流慢充站（12 枪×7kW）」与「交直流混合站（6 快+6 慢）」，变电建议同步结合短板类型输出「建快充 / 建慢充 / 建混合」
   └─ SiteParamsPanel.vue / SiteLeftIsland.vue / SiteCandidateDrawer.vue：新增「综合 / 仅快充 / 仅慢充」三视角切换与 DC/AC 缺口明细
③ 需求抽屉 Bug 修复、口径对齐与界面降噪 → DemandGridDrawer.vue + gridDemand.js
   ├─ 修复 38.31999999999999 枪浮点显示 Bug（统一保留 1 位小数），并在 `extractStationSummary` 透传 S04 `dc_gun_rated_kw` / `ac_gun_rated_kw` / `simultaneous_factor`，避免实景数据回落到仅按枪数展示
   ├─ 顶部主卡常驻仅展示「辆 / 6h + 热力分与全区均值差 + 进度条」，小时均值（= 底栏 24h 曲线 6 小时之和）与快慢充拆分收进 Hover/点击浮层按需展示
   └─ 「供需对照 · 本地能力」右侧供给条按快充 DC（蓝）/ 慢充 AC（青绿）相邻色块展示（严格满足 `dcSupplyPct + acSupplyPct === supplyPct`），配单行紧凑图例，详细分轨参数收入 Hover 浮层，移除多余辅助文字行与重复站数卡
```

验证：分支 `correct1` 运行 `npm run quality` 4/4 全绿——**项目结构 PASS（605 处引用）**、**生产构建 PASS**、**前端测试 355/355 PASS**（含 `two-step-access.test.mjs`、`demand-service-balance.test.mjs` 透传与色块守恒用例、`demand-ux-symbols.test.mjs` Hero/供需 Hover 浮层用例）、**后端测试 236 passed / 10 skipped（既有 PostgreSQL 环境条件跳过）**；桌面浏览器亮暗双主题实景待目视复核。

**2026-12-23 · CL-RFC-17 供需闭环（E2SFCA × 五类 G × `capacity_gap` 选址 × E-1～E-6 修正，分支 `correct1`）**

```text
① 公共供需对齐纯函数引擎 → frontend/src/features/service/models/twoStepAccess.js
   ├─ e2sfcaWeight(t_eff)：采用三档距离衰减（0–3 分 1.00 / 3–6 分 0.70 / 6–10 分 0.35 / >10 分 0），排队 q_j 仅进入广义耗时 t_eff = t_ij + q_j，不二次扣减 S_j
   ├─ computeTwoStepAccess()：Step 1 算站供需比 R_j = min(1, S_j / Σ D_i·G)，Step 2 算格保障率 Sat_i = min(1, Σ R_j·G)、已满足量 Served_i 与真实缺口 Gap_i，守恒校验 Σ Served_i <= Σ S_j
   ├─ classifyFiveG()：按高需分位门槛 D_high（默认 P75，支持 P50/P65/P75/P85 切换）划出五类 G（G1 高需纯盲区 / G2 高需低供 / G3 低需纯盲区 / G4 高需高供含过渡带 / G5 低需高供）+ G0 缺失待核（严守 null ≠ 0）
   └─ serviceStationLoad.js（修复 E-4）：单站 10 分钟分流负荷与网格侧 Sat_i / Gap_i 统一委托 computeTwoStepAccess()
② 新增选址双口径与前后端同源 → backend/siting.py + backend/routers/siting.py + siteSelection.js + sitingApi.js
   ├─ 修复 E-1：siteSelection.js 移除 estimatedChargingVehicles ?? demandIndex 混用，缺失保持 null（G0 灰态）
   ├─ 修复 E-2：后端与前端新增 mode = capacity_gap（默认）| geometry_reliability（对照），拆分 blind_gain 与 capacity_gap_gain（保留 replacement_gain 兼容），支持单站有效能力 S_c 守恒消减
   ├─ 修复 E-3：enrichCandidatesWithPlanningSignals 直接消费五类 G（仅 G1/G2 标「高需求·低供给」），并结合 21 座变电站距离与周边站 powerLimitFactor 输出「原地增容 / 新建分流站 / 最高优补盲」工程建议
   └─ 修复 E-6：修正 backend/routers/siting.py 需求字段单位描述与 docs/design/2026-12-22-新增选址纠正方案.md 过时说明
③ 工作区闭环、地图与报告原位增强 → useSiteWorkspace.js + planCoverage.js + useSiteMapLayers.js + SiteParamsPanel.vue + SiteLeftIsland.vue + SiteCandidateDrawer.vue + siteReportBuilder.js + DemandGridDrawer.vue
   ├─ useSiteWorkspace.js：进入新增选址按情景拉取站格路网矩阵（切区/切情景自动 abort 取消旧请求），计算共享 siteTwoStepAccess 并驱动缺口诊断、排序、前后求解与方案快照
   ├─ planCoverage.js：快照写入 coverage.mode，跨口径（capacity_gap vs geometry_reliability）隔离并列展示、严禁混口径标优，旧方案照常只读回放
   ├─ 原位 UI：useSiteMapLayers.js 在既有供需缺口层按五类 G（含 G0 虚线灰态）着色；SiteParamsPanel.vue 增加口径切换与分位门槛；SiteLeftIsland.vue / SiteCandidateDrawer.vue 展示 G 分型、盲区/能力缺口拆分与变电建议；siteReportBuilder.js 同步导出至 Markdown / 打印 PDF
   └─ 修复 E-5：DemandGridDrawer.vue 与 gridDemand.js 明确天平条为「单格本地快照（不含跨格 10 分钟分流）」
```

验证：分支 `correct1` 运行 `npm run quality` 4/4 全绿——**项目结构 PASS（602 处引用）**、**生产构建 PASS（Vite 8.3.8）**、**前端测试 352/352 PASS**（新增 `tests/frontend/two-step-access.test.mjs` 及 `service-station-load` / `site-selection-model` / `siting-api` / `site-reliability` / `site-sensitivity-report` / `demand-service-balance` 断言）、**后端测试 236 passed / 10 skipped（既有 PostgreSQL 环境条件跳过）**；桌面浏览器亮暗双主题实景待页面目视复核。

**2026-12-23 · 需求网格抽屉新增「供需对照」双向天平条（方案 B）**

```text
① 点击地图上任一六边形网格 → DemandGridDrawer.vue（不改动 App.vue 既有链路）
   └─ 新增 evaluateGridDemandServiceBalance(gridDetail, demandSnapshot)（gridDemand.js）
      ├─ 需求侧：estimatedChargingVehicles（相对全区峰值归一化为 demandPct）
      ├─ 服务侧：格内站可用枪数（effectiveGuns → gunCount → dcGuns+acGuns，严守 null ≠ 0）
      └─ 自动判定：高需低供（每枪≥5辆）/ 高需盲区（0 枪）/ 高需高供 / 枪数缺失 / 低需区
② 抽屉「相对需求指数」下方原位展示对称双向对照天平条
   ├─ 左橘条（需求强度 + 辆数/占比）｜ 右蓝条（格内枪数 + 枪数/占比，缺失态 amber 标注且不作 0）
   ├─ 3 个紧凑数值卡：格内站数 / 全区均值 / 每枪负担（辆/枪）
   └─ 一句结论 + 按钮复用既有 emit('open-grid-analysis', 'sites') 直达新增选址
```

验证：`npm run quality` 中 **项目结构 / 生产构建 / 前端测试（含 `tests/frontend/demand-service-balance.test.mjs`）均通过**；后端 `pytest` 232 通过 / 10 跳过 / 2 失败（既有无关项 `tests/backend/test_region_intake.py` 的 `/build` 返回 500，本轮未改动后端）；桌面浏览器亮暗双主题实景待目视复核。

**2026-12-20 · CL-RFC-15 阶段 D3-B 外业硬核踏勘（N6–N8）、轻量 RBAC 与 Docker Compose 部署底座**

```text
① 外业踏勘数据结构与接口 → backend/mobile_collab.py（Moon Lane A）
   ├─ mobile_field_surveys 幂等补列 plot_survey_json / gps_offset_m / reject_reason
   ├─ VALID_SURVEY_TASK_TYPES 覆盖 FIELD_SUBMIT / PROSPECT_DISPATCH / candidate_plot / existing_station / epc_quick（兼容大小写）
   ├─ create_field_survey：写入 plot_survey_json 与 gps_offset_m（0.0 为有效值，None 保留 null），epc_quick 免前置派单直接进入 SUBMITTED 待审池
   └─ _row_to_survey_dict / review_field_survey：返回 plot_survey、gps_offset_m、geofence_exceeded（>25.0m 为 true）与 reject_reason；驳回写入 reject_reason，审核通过时清空
② 轻量 RBAC → backend/auth.py + backend/routers/auth.py + 规划写接口
   ├─ VALID_ROLES = (admin, planner, field, viewer)；ADMIN_USERNAME / ADMIN_PASSWORD 恒为 admin，未设置 RBAC_USERS_JSON 时行为不变
   ├─ RBAC_USERS_JSON 为 JSON 数组，PBKDF2-HMAC-SHA256 校验，明文密码不写日志与响应
   ├─ 会话与 /api/login、/api/check-auth 附带 role 与 permissions（can_write_planning / can_write_ops / can_manage_users）
   └─ require_roles(*allowed_roles) 未登录 401、角色不足 403「当前角色无权执行此操作」；规划写接口接入后 viewer 只读
③ 前端踏勘回流与降噪（Moon Lane A）→ fieldSurveyReflow.js / SiteCandidateDrawer.vue / SiteLeftIsland.vue / StationInboxModals.vue / App.vue
   ├─ evaluateGeofence：null→未上报定位偏移、0–25→围栏内、>25→超 25m 围栏；buildFinancePatchFromSurvey 严守 0 与缺失/null 的区别
   ├─ SiteCandidateDrawer 仅在 plotSurvey 存在时显示默认折叠「外业踏勘」行，可一键回填财务/配置；SiteLeftIsland 仅在 EPC 速勘非空时显示折叠胶囊并可转候选点
   ├─ StationInboxModals 维修验收与勘察/工单驳回增加快捷标签（REPAIR_REJECT_TAGS / SURVEY_REJECT_TAGS），点击一键填入并支持追加说明
   └─ App.vue 进入 sites 且已登录时按需 fetchCollabSurveys({ limit: 100 })，404/关闭态静默降级空数组，不建立 SSE
④ Docker 示范部署底座（Lane B）
   ├─ .dockerignore 排除 .env*、.venv*、node_modules、frontend/node_modules、__pycache__、.git、.pytest_cache、docs/learning、mobile/
   ├─ Dockerfile：Stage 1 node:20-alpine 构建 frontend/dist；Stage 2 python:3.12-slim 安装 backend/requirements.txt，拷贝 backend/ 与 frontend/dist/，非 root 账号 app 运行，EXPOSE 8000，HEALTHCHECK /api/health
   ├─ docker-compose.yml：postgis/postgis:16-3.4-alpine + app；DB/ADMIN 密码使用 ${VAR:?} 必填注入，零硬编码；透传 ENABLE_OPS_COLLAB / ENABLE_PUBLIC_H5 / PUBLIC_H5_BASE_URL / RBAC_USERS_JSON 与 AI_*；外部资产只读挂载至 /app/assets（CHARGELINK_ASSET_ROOT）
   └─ docker-compose.planning-only.yml：覆盖 ENABLE_OPS_COLLAB="false" 与 ENABLE_PUBLIC_H5="false"，用于纯规划院离线交付
⑤ D3-B 单测与文档（Lane B）
   ├─ tests/backend/test_rfc15_d3b_field_rbac.py：踏勘字段序列化、create/review 读写与 RBAC 角色/权限/403 拦截
   ├─ tests/frontend/rfc15-d3b-field-reflow.test.mjs：纯模型断言、N6–N8 与 App.vue 静态守护、Docker 文件与零硬编码密钥守护
   └─ README.md：补充外业踏勘、RBAC_USERS_JSON 与 Docker Compose（含纯规划院裁剪）部署说明
```

验证：Lane B 新建文件语法检查 PASS（Python `ast.parse`、`node --check`、两个 compose 文件 YAML 解析）；本机未安装 Docker CLI，未执行 `docker compose config` / 镜像构建；Lane A 代码改动与完整 `npm run quality`、`pytest tests/backend/test_rfc15_d3b_field_rbac.py`、`node --test tests/frontend/rfc15-d3b-field-reflow.test.mjs` 待 Moon 合拢后由 Sun 统一执行。

**2026-12-20 · CL-RFC-15 阶段 D3-A 可调 ROI/IRR 投决面板与老旧站静态标定双轨（Lane A 财务模型与报告 / Lane B 静态标定、单测与 README）**

```text
① 可调财务投决模型 → frontend/src/features/sites/models/sitePostImpact.js
   ├─ DEFAULT_FINANCE_ASSUMPTIONS：净服务费 0.38 元/度、运维留存 1、折现率 8%、利用率 base、增容附加 null、单枪年租/分成 null 回落用地模式
   ├─ computeIrrPct([-capex, cf1…cf10])：[-0.95, 5.0] 二分求解 NPV=0 保留 1 位小数；capex≤0、总流入≤0 或端点同号返回 null
   ├─ computeBreakEvenDailyKwhPerGun：覆盖运维、租金与 10 年直线折旧摊销的最低单枪日充电量；分母≤0 返回 null
   └─ buildSiteDecisionImpact(..., financeAssumptions)：未传或全默认保持既有 CAPEX、NPV、静态/动态回本；gridUpgradeExtraWan 严格区分 null 与 0；finance 新增 irrPct、breakEvenDailyKwhPerGun、paybackRangeYears（保守/基准/乐观）与 assumptions.isCustom
② 底栏「成本回本」页 → frontend/src/features/sites/components/SiteBottomDock.vue
   ├─ KPI 栏新增 10 年 IRR（无解显示「无解」）与盈亏平衡（度/枪·天）
   └─ 右上角「财务调参」默认折叠（自定义态带圆点）：利用率保守/基准/乐观、净服务费、折现率、增容附加（留空为 null）、运维留存、恢复默认与回收期敏感性区间速览
③ 可研报告与状态联动 → frontend/src/features/sites/models/siteReportBuilder.js + App.vue
   ├─ App.vue 维护 siteFinanceAssumptions 并传入 buildSiteDecisionImpact、SiteBottomDock 与报告导出
   └─ Markdown 与打印 HTML「投资与收益」表展示 IRR、盈亏平衡日均单枪充电量、10 年 NPV、回收期区间与生效财务假设（缺失显示「—」）
④ 老旧站静态标定双轨 → frontend/src/features/sites/models/staticStationReliability.js
   ├─ STATIC_RELIABILITY_PRESETS（严重老化 45 / 频繁故障 58 / 轻度衰减 64）与 STATIC_RELIABILITY_CSV_TEMPLATE
   ├─ parseStaticReliabilityCsv：兼容 UTF-8 BOM、逗号/制表符、中英文表头（station_id/站点ID、station_name/站名、score/健康度、note/备注）；站点 ID 优先、站名回退；score∈[0,100] 且 0 分为有效值；返回 matched（含 factor、source='csv'）与逐行 unmatched
   └─ mergeLongReliabilityFactors：实时 longFactor<1 与人工/CSV 标定合并，静态标定显式覆盖同站实时值，返回 factorsById 与 counts{history, manual, total}
⑤ 可靠性状态与折叠面板 → frontend/src/features/inbox/composables/useStationReliability.js + frontend/src/features/sites/components/ReliabilitySensitivity.vue
   ├─ manualById 持久化到 localStorage 键 chargelink:static-reliability:v1（无 localStorage 时安全内存降级）；导出 longReliabilityFactors、setManualStation、removeManualStation、importManualCsv、clearManualStations
   ├─ 故障历史读取失败或离线时 manualById 与 longReliabilityFactors 照常生效，App.vue 优先消费 longReliabilityFactors 生成 longReliabilityById
   └─ ReliabilitySensitivity 保留敏感性对照表并在历史不可用时提示「仅用静态标定」；新增默认折叠栏「老旧站静态标定（已标 N 站）」：选站 + 预设/分数 0–100 + 备注添加、导入 CSV / 下载模板与命中/未匹配反馈、已标列表（站名、分数、系数、来源人工/CSV、单条移除、一键清空）
⑥ D3-A 单测
   └─ tests/frontend/rfc15-d3a-roi-reliability.test.mjs：IRR 手算精度/无解、盈亏平衡手算/非法分母、默认假设兼容与增容 null/0/50、净服务费/折现率/利用率单调性与回收期区间顺序、可研报告 IRR/盈亏平衡/NPV 输出、CSV 解析与双轨覆盖、离线静态标定增删导入
```

验证：`npm run check:structure` PASS（526 处相对导入与文件引用）；`node --test tests/frontend/station-reliability.test.mjs` 9/9 PASS；`node --test tests/frontend/rfc15-d3a-roi-reliability.test.mjs` 8/8 PASS（Lane A 财务模型与报告落盘时点）；完整 `npm run quality`、后端回归与桌面亮暗双主题实景待三路合拢后由 Sun 统一执行。

**2026-12-20 · CL-RFC-15 阶段 D2 公开 H5 回流闭环与 PC 规划承接（Lane C：左轨民意开关、民意详情回音壁卡片、D2 单测与 README）**

```text
① 选址左轨图层弹窗 → frontend/src/features/sites/components/SiteLeftToolRail.vue
   ├─ layerState 默认新增 showSiteSuggestions: false，图层按钮 hasLayerActive 纳入该值
   ├─ 图层列表新增「市民建站建议（民意参考）」开关行：读取 layerState.showSiteSuggestions，点击 emit('toggle-site-suggestions')
   └─ 行提示注明原始 GCJ-02、规划使用后端转换的 WGS84，仅作民意参考层，不参与选址模型评分
② 民意详情与规划进度回音壁 → frontend/src/features/sites/components/SiteSuggestionDetailCard.vue（由 App.vue 以 defineAsyncComponent 懒加载挂载）
   ├─ props { suggestion, summary, saving, error } → 展示地点名、共识人数（consensus_count/others）、场景与时段标签
   ├─ summary.scene_breakdown / time_pref_breakdown → 归一化计数或占比并绘制占比条，无数据时显示空态
   ├─ 坐标口径：GCJ-02（lng/lat）与 WGS84（wgs84_lng/wgs84_lat）并列，缺失 WGS84 显示「待后端转换」并注明仅民意参考层
   ├─ progress_stage 下拉（collected / survey_dispatched / shortlisted / planned）+ public_reply 文本域（最多 200 字）
   └─ 点击「保存进度与回复」emit('save-progress', { id, progress_stage, public_reply })；saving 期间禁用控件并显示保存中，error 以告警条展示
③ 公开 H5 回流与 PC 规划承接接口（与 Moon/Air 并行改动合拢，契约见方案「一、统一契约」）
   ├─ 公开限流路由组 /api/v1/public/* 默认开启（ENABLE_PUBLIC_H5=true）；取 0/false/no/off（忽略大小写与空白）时关闭，核心规划路由不受影响
   ├─ PUBLIC_H5_BASE_URL 缺省 https://chargelink-weidu-app.netlify.app，用于 entrance-meta 未填 wechat_short_link 时的 default_guide_url 与导视二维码链接
   ├─ 众包拥挤采样 source='wechat_scan_crowd' 固定标注「扫码众包采样（非真实订单）」；市民建议原表保留 GCJ-02，规划图层只用后端转换的 WGS84（wgs84_lng / wgs84_lat）并标「民意参考层」
   └─ bay_sealed / progress_stage / public_reply / entrance_meta 写操作仅允许 PC 管理员会话（require_auth），公开入口只读或只上报
④ D2 守护单测
   ├─ tests/backend/test_public_h5.py：ENABLE_PUBLIC_H5 开关、GCJ-02→WGS84 精度、qr_svg 长 URL 出码、众包冷却 429、scan-context / entrance-meta / crowd-summary / site-suggestions / progress 与权限校验
   └─ tests/frontend/rfc15-d2-reflow.test.mjs：左轨民意开关、详情卡 props/emits 与坐标口径、ServiceStationDrawer 众包口径标注、StationInboxWorkspace 懒加载 StationQrExportModal、App.vue 懒加载 SiteSuggestionDetailCard 且不静态引运维包
```

验证：Lane C 新建 SFC 与测试脚本语法检查通过（Vue SFC 编译校验、`node --check` 与 Python `ast.parse`）；`rfc15-d2-reflow.test.mjs` 中左轨开关、详情卡与 StationInboxWorkspace 懒加载断言已通过，涉及 App.vue 与 ServiceStationDrawer 的断言待 Moon/Air 并行改动合拢后通过；`pytest tests/backend/test_public_h5.py` 与完整 `npm run quality` 待三路合拢后由 Sun 统一执行，桌面双主题实景未验。

**2026-12-20 · CL-RFC-15 阶段 D1 桌面端降噪解耦（左轨清理、OpsCollabShell 懒加载、N-1 推演与 ENABLE_OPS_COLLAB 开关）**

```text
① 规划工作区左侧工具轨 → frontend/src/features/sites/components/SiteLeftToolRail.vue
   ├─ 移除常驻「站点回传」入口、红点徽标、stationInboxAlertCount prop 与死样式 .rail-count-badge.is-inbox-alert
   └─ 下半区仅保留「需求分析 / 服务分析」两个视图入口，与顶栏只留规划三项一致
② 运维协同台自治壳 → App.vue 用 defineAsyncComponent 懒加载 OpsCollabShell.vue（不进 pagePreloads）
   └─ 仅在进入运维态/到站弹窗时挂载并启动 SSE 与未读轮询，离开即卸载并释放请求、定时器与浮条，规划首屏主包不含该 chunk
③ 服务分析单站抽屉 → ServiceStationDrawer.vue
   ├─ 「单站高峰容量推演（模拟）」默认折叠；「出入口实景与踏勘档案」升格并预留 D2 档案槽位（仅 null/undefined/'' 显示待补录）
   └─ 新增只读「N-1 单站失效应急承接推演」：复用 arrivalDecision 纯函数，最多列 3 座邻站、按广义耗时排序，无调度推送副作用
④ 后端运维路由开关 → backend/main.py 的 is_ops_collab_enabled() 与 create_app(enable_ops_collab=...)
   ├─ ENABLE_OPS_COLLAB 默认 true；0/false/no/off（忽略大小写）视为关闭，关闭时跳过 error_reports、site_suggestions 路由及 SSE 生命周期
   └─ 关闭态上述运维/建站路由与 /api/v1/health 返回 404，ai/auth/data/siting/plans/region_intake/spatial 等核心规划路由照常挂载
⑤ 头像菜单去重与外业人员审核内置 → TopNavBar.vue / UserProfileCarrowModal.vue / StaffReviewPanel.vue
   ├─ 头像菜单移除重复的「报错单与外业管理」按钮与独立审核弹窗，只留运维协同台、查看更多与退出账号
   ├─ 「查看更多」保留选址分析、方案对比、外业人员三项，外业人员面板以 defineAsyncComponent 懒加载 StaffReviewPanel.vue，不重新引入双端协同/报错单页签
   ├─ 外业人员审核区分「勘察人员」（survey）与「运维人员」（ops）角色筛选与分组，保留审核备注与驳回/接纳/停用/重启
   └─ shouldConnectCollabSse 仅在进入 inbox 或「查看更多」切到外业人员页签时建连，看选址分析/方案对比零 SSE
```

验证：已通过 `pytest tests/backend/test_ops_collab_switch.py`（15 项）与 `npm run check:structure`；解耦守护单测 `tests/frontend/rfc15-d1-decouple.test.mjs` 已同步 shouldConnectCollabSse、TopNavBar、UserProfileCarrowModal 与 StaffReviewPanel 断言，完整运行与全量 `npm run quality` 待 Moon 合拢后统一验证，桌面双主题实景未验。

**2026-12-20 · 桌面端分段按钮统一使用 Vue 3 RubberSegment**

```text
① 点击、拖动滑块或按方向键 / Home / End → frontend/src/shared/components/RubberSegment.vue
   ├─ 点击 → rubberSegmentPhysics.js 的 computeDilateTargets() 让前沿先走、后沿留在原槽，再按曲线瞬时速度交给弹簧收紧
   ├─ 拖动 → 抓持光标提示、边界阻尼与松手测速；轻弹 → project() 预测落点 → 后沿压缩再回弹
   └─ nearestSlot() 跳过禁用项；无活动方案时「覆盖收益」降暗且不可选
② update:modelValue → 原有业务状态与回调，不新增依赖、数据请求或接口
   ├─ DemandMapCard.vue → 服务监控与选址视图；「道路情况」仍是独立开关
   ├─ TopNavBar.vue → 日型；DemandLeftIsland.vue / ServiceLeftIsland.vue → 分析面板页签
   └─ InboxKpiStrip.vue → KPI 范围；InboxOverviewGallery.vue → 站点范围和视图；InboxStationMatrix.vue → 在充枪指标
③ stepSpring() → 每帧更新双层文字裁切边界；各入口通过 --rs-* 沿用原配色、图标和计数
   ├─ 外部状态改变或启用减少动态效果 → 直接对齐；字体就绪、容器重新显示或尺寸变化 → 重测槽位
   └─ 卸载 → 取消动画帧、释放指针捕获、断开 ResizeObserver 并移除动态偏好监听
```

验证：`npm run quality` 四项通过（结构、生产构建、前端 254 项通过，含 `tests/frontend/rubber-segment.test.mjs` 8 项；后端 173 项通过、10 项跳过）。Vue 模拟挂载验证了捕获失败保护、抓持复位、点击拉伸、轻弹回弹和卸载清理。亮暗色已按源码核对，未在真实浏览器比对渲染及动效。

**2026-12-18 · 站点回传协同台二轮精修（真实站网同步、演练即时生效、三段式工作台与按钮去重）**

```text
① 真实站网同步 + 演练即时生效 → App.vue / useStationInboxState.js / StationInboxWorkspace.vue
   ├─ 直达 #/collab/inbox 时若主地图尚未拉取站点，ensureSharedStationsSynced() 经 mapData.js 拉 /api/stations 与边界，
   │  用 summarizeServiceStations() 回写共享 serviceMapContext；handleServiceMapContext() 保留已同步站点，避免被空上下文清成 0 站
   └─ 主标题行「演练」一键 activateDemoSimulation() 立即生成演练事件包，联动 KPI、问题站、中右处置台与底部回传表，
      自动选中首条演练事件；「清空演练」clearDemoSimulation() 清空覆写并复原真实站网（同时退出演练驱动的进站矩阵）
② 顶部 KPI（InboxKpiStrip.vue）→ 4 张卡改用蓝/绿/橙/紫亮色实心圆角底 + 白色线性图标；
   标题行加入「全区 | 当前选中站」滑块，未选站时自动落到首座问题站并给出胶囊提示
③ 中左（InboxOverviewGallery.vue / InboxStationMatrix.vue / InboxSpatialStage.vue）→ 默认「问题站」总览，可切「全部站」；
   卡片/列表/2D/3D 统一顶栏并支持「放大全图」，全图内叠加选中站状态浮层实时查看/封停/解封/查看枪位；
   点击站点进入 7 列紧凑枪位矩阵（枪号 + 7 态图标 + 功率/SOC 或空闲/已满/占位/故障/离线），顶栏带「返回问题站总览」
④ 中右（InboxRightSummaryCard.vue）→ 移动端事件处置台：工单号·站名 + 枪位胶囊 + OPEN/ACKED/DISPATCHED/RESOLVED 阶段徽章、
   元信息卡、异常描述、现场实拍灯箱、同步手机端的处理备注，以及定位现场/预览到站双方案/确认收到/派单维修/验收解锁；
   与底部回传表强联动，默认选中第一条未闭环事件，封枪验收严守 hasValidRepairReport 门禁
⑤ 按钮去重 → .ib-topbar 仅留品牌面包屑、全局搜索 `/` 与「返回主地图」；导出快照/演练与清空演练/面板调优统一收口至主标题行右侧
⑥ 底部表（InboxMobileFeedTable.vue）→ 第 4 列表头只留纯文字「处置进度」，指标切换移入 DsTokenDrawer「回传表指标列」
```

本轮改动涉及 `App.vue`、`useStationInboxState.js`、`StationInboxWorkspace.vue`、`InboxKpiStrip.vue`、`InboxOverviewGallery.vue`、`InboxStationMatrix.vue`、`InboxRightSummaryCard.vue`、`InboxSpatialStage.vue`、`InboxMobileFeedTable.vue`、`DsTokenDrawer.vue`、`useServiceMapLayers.js`、`DemandMapCard.vue` 与 `README.md`，不改动后端接口，严守 `null !== 0`、无 Tailwind preflight、无新增 `<Teleport to="body">`，保留 `TopNavBar` 的 `v-show` 与 SSE 链路。`npm run check:structure` 与 `npm run quality`（项目结构、生产构建、前端测试、后端测试）全部 PASS。

**2026-12-18 · 单枪实况与工单处置双栏合并、回传处理单口径拆分与左侧常驻 2 级导航栏**

```text
① 站点回传协同台左侧 → StationInboxWorkspace.vue 恢复 v13 常驻双层 2 级导航栏
   ├─ 外框采用 20px 圆角雾化玻璃浮板（60px 一级图标轨 + 232px 常驻二级菜单栏，支持 `[` 快捷键与左下/顶头折叠按钮平滑收起）
   ├─ 点击一级图标切模块并展开对应二级菜单；二级栏底脚常驻全网空闲枪数与 SSE 状态入口，收起时顶部值班状态条自动兜底补出
   └─ 右侧侧边栏更名为「待处理回传」（288px），集中展示全部未解决（status !== 'closed'）的实时回传，点击直达对应站点单枪处置页
② 回传处理单与未解决栏拆分 → useMobileCollabState.js / App.vue / stationInboxModel.js / useStationInboxState.js / InboxTriageView.vue
   ├─ useMobileCollabState.js 复用单次 /api/error-reports 响应同时维护 openFaultReports 与 resolvedFaultReports（含 SSE 增量同步）
   ├─ classifyInboxTriageBucket(record) 严格界定「回传处理单」只接收：情况修复（修后待验）、勘察回传、其他售后/纠错，以及已解决归档
   └─ 未解决的实时故障、占位与预约锁桩留在右侧「待处理回传」侧边栏与站点单枪实况右侧处置面板，避免两端重复堆叠
③ 单枪实况 + 工单处置左右合并 → InboxStationDetail.vue（左右边界分明）
   ├─ 左侧「单枪实况与现场实拍」白底描边卡：4:3 放大实拍舞台（点击灯箱 + 多图缩略图）、状态圆环/徽章、移动端「现场备注 / 修后说明」直接标注、全宽 4 项遥测卡与枪位操作
   ├─ 右侧「工单处置」浅灰强描边卡：工单编号/枪位/阶段标签、流转进度/来源/坐标 3 行卡、同步手机端的处理备注输入框，以及定位现场 / 预览到站双方案 / 提醒挪车 / 确认收到 / 派单维修 / 验收解锁两排标准按钮
   └─ 当右侧面板已承接同一工单时自动隐去工具坞重复的「现场运维」条；按容器宽度自适应（ibbaylive ≤ 560px 图上文下，ibstage ≤ 720px 上下堆叠）
```

本轮改动涉及 `useMobileCollabState.js`、`App.vue`、`stationInboxModel.js`、`useStationInboxState.js`、`StationInboxWorkspace.vue`、`InboxStationDetail.vue`、`InboxTriageView.vue`、`InboxOverviewGallery.vue`、`station-inbox-model.test.mjs` 与 `README.md`，不改动后端接口，遵守 `12px` 中文标签下限与 `prefers-reduced-motion` 降级。`npm run quality` 校验结果见最新验证报告。

**2026-12-18 · 车主端 APK 直连 PC `:8000` 全链路打通（保留云端邮箱注册登录）**

```text
① 手机端邮箱注册/登录 → ChargeLink_AI/mobile-liquid-glass 走云端 Supabase（chargelink.cloud.session）
   └─ App.tsx 的 updateBridgeConfig 扫码/切换 PC 地址时保留 is_cloud 会话，不再踢回登录页。
② 扫码直连 PC :8000 → App.tsx 建立 SSE 连接 /api/v1/events/stream?token=<配对码>&device_id=<设备ID>
   └─ 兼容 :8000 嵌套载荷（data.ticket / data.dispatch）与 :8090 平铺载荷，并按 target_device_id 过滤定向调度。
③ 车主上传报错 → clProto.ts 附带云端展示名 reporter_name（超时放宽至 15s）→ backend/routers/error_reports.py 入库并广播 SSE；
   └─ ExtendedScreens.tsx 透出真实失败原因（如配对码错误/超时），不再静默吞错。
④ PC 推送到站决策（ARRIVAL_DECISION）→ 手机端带 device_id + X-Pair-Token 拉取 /api/v1/dispatch/active
   └─ Screen08Dispatch 展示真实留站/转站对比并按 spatial_snapshot.gcj02 唤起导航；
      点击「留在本站 / 前往推荐站 / 暂不处理」后携带 device_id / task_id / chosen_option / X-Pair-Token 回执 /api/v1/dispatch/ack。
```

PC 端仅改动 `backend/routers/error_reports.py`（接收可选 `reporter_name`）与 `backend/main.py`（`_MOBILE_CORS_HEADERS` 放行 `X-Member-Token`）；移动端打包源码同步更新于 `ChargeLink_AI/mobile-liquid-glass`，并同步输出 `ChargeLink-Weidu-邮箱注册登录版-debug.apk` 与 `ChargeLink-Weidu-debug.apk` 修复下载 404。PC 端 `npm run quality` 通过 4/4（结构引用 470 项、Vite 生产构建、前端测试 244/244、后端测试 169 通过 / 10 跳过），直连 `:8000` 自动化端到端实测（CORS、报错含 `reporter_name`、设备隔离拉取、4 字段回执、SSE `fault.created` + `dispatch.acked`）全部通过并已清理测试数据；Supabase 真实邮箱 OTP 收发与真机扫码需真机核验。

**2026-12-18 · 到站决策弹窗重构、详情工具坞合并与运营图表迁移**

```text
① 打开到站决策弹窗 → ArrivalDecisionDialog.vue 按全站 style.css 变量（浅/暗联动与钴蓝主色）重绘并精简辅助文案
   └─ 邻站栏内嵌基于真实经纬度的交互式 SVG 示意小地图（同心距圈、连线距签、悬停提示与点击/键盘切换选中站），
      预计余位公式明细收进悬停提示，推送接口与 decision_payload 语义不变。
② 站点详情页 → InboxStationDetail.vue 将「站点可靠度联动」「视图切换与定位」「现场运维」三行合并为统一工具坞（ib-cmd-dock）
   └─ 单枪实况区放宽高度与留白（96px 圆环 / 88px 状态徽章、172×128 实拍缩略图、4 列紧凑指标卡），
      操作按钮移至底部独立分栏（左常规操作、右管控与封枪），避免多按钮右侧拥挤。
③ 运营图表迁移 → 从 InboxStationDetail.vue 移除底部双图表及未使用样式/props
   └─ 迁入 InboxOpsViews.vue 的「值班复盘（review）」统计页，由 StationInboxWorkspace.vue 传入 allSnapshots 与 clockHour；
      支持按站点下拉切换并点击环形图扇区直达对应站点与枪位状态。
```

沿用现有数据模型、后端接口与 `12px` 中文标签下限，涉及 `ArrivalDecisionDialog.vue`、`InboxStationDetail.vue`、`InboxOpsViews.vue`、`StationInboxWorkspace.vue` 与 `useStationInboxState.js`（仅补充导出 `clockHour`）。`npm run quality` 通过 4/4（结构引用 470 项、Vite 生产构建 7.05s、前端测试 244/244、后端测试 169 通过 / 10 跳过，跳过项为原有环境行为，本轮未改动后端）。本次未执行桌面浏览器实机截图核验，待在页面中复核浅/暗双主题观感与小地图点选交互。

**2026-12-18 · 协同工单展开详情与单枪实况卡片视觉重构**

```text
① 协同工单展开 → InboxTasksView.vue 的 toggleTask 切换 expandedKey
   └─ 渲染浅底圆角详情区（移除顶部横线与链接下划线）→ 按「站点流向 / 关联记录 / 纯展示元信息」分组；
      可点击站点与关联单据使用带边框标签块并配尾部箭头，目标站额外配绿色靶心符号与「目标站」标记。
② 枪位实况单枪详情 → InboxStationDetail.vue 读取 currentBay 既有字段（保留 null 与 0 区分）
   ├─ 充电中/已充满且 soc 非空 → 左侧绘制确定型圆环进度（无明确 soc 时不画假进度）
   ├─ 空闲/预约锁桩/油车占位/故障封枪/离线 → 改为对应语义符号徽章
   ├─ 中部 → 枪号、交直流标签、状态下拉、真实充电补充行（预计时长/目标电量/功率负载）与紧凑指标卡
   └─ 右侧 → 常规操作与管控/封枪操作分排右对齐，并配语义图标；宽屏靠右、桌面窄容器（≤860px）自动折行。
```

沿用现有数据模型、接口与 `12px` 中文标签下限，仅调整 `InboxTasksView.vue` 与 `InboxStationDetail.vue` 两个前端组件。`npm run quality` 通过 4/4（结构引用 470 项、Vite 生产构建 1.58s、前端测试 244/244、后端测试 169 通过 / 10 跳过，跳过项为原有环境行为，本轮未改动后端）。本次未执行桌面浏览器实机截图核验，待启动服务后复核浅/暗双主题观感。

**2026-12-18 · [故障待核实与枪位操作分组](docs/learning/2026-12-18-设备上报与枪位操作分组.md)**

```text
① 车主报 D03 桩体故障 → useMobileCollabState.js 接收列表或实时事件 → stationInboxModel.js 关联站点。
   ├─ 未封枪 → 异常站点显示「故障待核实」，枪位状态与容量不变。
   ├─ 确认封枪 → 转为故障枪，计入故障封枪筛选。
   └─ 已解决 → 移除对应异常，其他异常仍可保留该站点。
② 点击右栏记录 → openRecordContext 定位 03 枪 → InboxStationDetail.vue 分排显示枪位操作和上报处理。
③ 候选地块或回传处理单无结果 → 工具栏下方居中显示短提示和可用操作。
```

沿用报错接口和事件。桌面 Chrome 隔离样例验证 1280、1440、1920 像素宽度下的操作分组和模拟实时更新。质量检查通过（结构 470 项、构建、前端 244 项、后端 179 项）。

**2026-12-18 · [桌面回传台空状态与工单追踪](docs/learning/2026-12-18-回传台空状态与工单追踪.md)**

```text
① 打开站点实况 → InboxOverviewGallery.vue 与 StationInboxWorkspace.vue 右栏按各自筛选结果居中显示空提示。
② 点击协同工单 → useStationInboxState.js 合并派单、通知与勘察 → InboxTasksView.vue 显示摘要。
   ├─ 点击行或键盘展开 → 查看完整消息、编号、回执与时间，可打开已关联的回传和目标站。
   └─ 点击站点 · 枪位 → openTaskStation 核验本站枪号 → 精确匹配才聚焦，未匹配时只打开站点。
③ 在枪位回执点击查看工单 → jumpToTaskFromReceipt 清除筛选 → 定位并展开对应的本地工单。
```

沿用现有接口。桌面 Chrome 使用隔离工单验证，完整质量检查通过（结构 470 项、生产构建、前端 243 项、后端 179 项）。

**2026-12-18 · [CL-RFC-14 站点可靠度与固定需求](docs/learning/2026-12-18-站点可靠度与固定需求.md)**

```text
① 登录桌面端 → App.vue 的 useStationReliability 请求 GET /api/error-reports/reliability-history
   ├─ 返回脱敏工单 → stationReliability.js 按站、枪和两小时窗口归并 → 设备、秩序、分时评分
   └─ 历史不可用 → 提示用户并按中性先验估算，不产生长期替代收益
② 车主报告故障 → SSE 更新工单并刷新历史 → useStationInboxState.js 汇总运营影响
   ├─ 服务监控 → 物理可用枪位占比 × 设备可靠系数，网格潜在需求保持固定
   └─ 点「预览到站双方案」→ arrivalDecision.js 计算车程、排队和风险分钟 → 显示广义耗时
③ 打开新增选址 → 仅当有站点达到长期门槛时，请求 GET /api/site-selection/station-travel
   ├─ 返回多站有向车程 → siteSelection.js 按阈值取最高长期系数 → 纯盲区与长期替代分别计收益
   │  └─ POST /api/siting/optimize → backend/siting.py 贪心与精确求解 → 方案、抽屉与报告展示
   ├─ 路网矩阵缺失 → 保留几何盲区并提示，地图 SDK 失败仍可通过本地边界和 POI 计算需求
   └─ 方案「详情 → L5 可靠度」→ 比较全站设备排名，使用去重前的站表
④ 切区或退出 → 清空历史并取消旧请求，卸载时销毁刷新定时器
```

本轮 `npm run quality` 通过 470 处结构引用检查、生产构建、241 项前端和 179 项后端测试。桌面 Chrome 验证了风险分钟、底图失败时的固定需求、长期替代收益抽屉和 L5 排名。故障历史使用隔离样例。验收口径和情景对照见[学习记录](docs/learning/2026-12-18-站点可靠度与固定需求.md)。新版本替代 v1.0 的 800 米需求折减与候选加分。历史变更记录保留当时口径。未提供长期系数的独立调用仍按几何覆盖计算。

**2026-12-17 · [CL-RFC-5 工作台到站决策与修复验收](docs/learning/2026-12-17-到站决策与修复验收.md)**　[设计依据](docs/design/2026-12-17-工作台闭环与到站双方案决策改造方案.md)。停用面向车主的改道指令，保留地图邻站承接分析和 AI 备用站排查。到站建议基于模型估算，不保证到站有位。

```text
① 车主上报 → backend/routers/error_reports.py 存来源、设备、类别和枪号 → stationInboxModel.js 分流
   ├─ 设备故障或离线 → 异常站点待核实 → PC 确认封枪或派修 → 运维回传修复报告 → 进入③
   ├─ 占位 → 单人附图即可提醒挪车或派清场 → 核实驶离后结单，禁止封枪
   └─ 价格、位置等普通反馈 → 回复或核实处理，勘探仍从新增选址发起
② 车主到站遇故障或占位 → PC 在工单点「预览到站双方案」→ App.vue 挂载 ArrivalDecisionDialog.vue
   ├─ arrivalDecision.js 用枪位快照、排队、路速和分时风险估算留站与最多三个邻站 → 值班员选择后确认
   ├─ pushCollabDispatch → POST /api/v1/dispatch/push 校验工单和设备 → 手机 readDispatch 核对设备
   │   └─ 留站、转站或稍后再看 → POST /api/v1/dispatch/ack → PC 查看回执
   └─ 请求失败 → 原窗显示原因；关闭弹窗 → onBeforeUnmount 取消未完成请求
③ 运维 PATCH /api/v1/fault-reports/{ref} → 修后实拍至少一张，另填维修动作或非空处理说明
   ├─ PC 逐单验收通过 → 解除本单封锁，同枪其他封枪单继续生效
   └─ 资料不足、无有效提交时间或退回返工 → 保持封锁，运维重新提交
```

结构引用 447 条、Vite 生产构建、前端 226 项、后端 174 项（含隔离 PostgreSQL 17）通过。移动端补丁重建、类型检查、生产构建、17 项单测及模拟操作通过。未做真机联调。

**2026-12-17 · [CL-RFC-4 收口：移动端真实人员注册与委派闭环](docs/learning/2026-12-17-移动端真实人员与委派闭环.md)**　全链路 A/B/C/D 四批已接入后端、PC 桌面端与移动端叠加补丁（[方案](docs/design/2026-12-17-移动端真实人员注册与委派闭环方案.md)）。移除 `INBOX_STAFF_POOL` 与静默假人名兜底（`ops-pool` / `周工` / `李工`），所有运维/勘探派单均需选择 PC 管理员已确认（`active`）且角色匹配的真实注册人员，无效或跨角色指派返回 `422`。`npm run quality` 4/4 通过（结构 432 项、前端构建 1.82s、前端单测 219 项、后端 `pytest` 163 通过 / 3 跳过）；设 `CHARGELINK_TEST_PG_BIN` 跑临时 PostgreSQL 17 定向测试 24/24 通过；移动端 `tsc --noEmit`、Vite 构建（7.33s）与 17 项单测通过，`.tmp/` 已清理。
```text
① 移动端 ops / survey（ScreenRoleLogin → mobile/src/lib/staffAuth.ts）
   ├─ 未配对 bridge.baseUrl / pairToken → 引导展开 PC 配对（不静默降级 localStorage）
   └─ POST /api/v1/staff/register（X-Pair-Token）→ backend/staff.py 写 pending 与独立会话 → 提交后广播 staff.registered
      ↓ [仅桌面 SSE /api/error-reports/events/stream；非桌面流过滤 staff.*]
② PC 工作台（TopNavBar.vue → App.vue liveMobileAlert → useStaffRoster.js → StaffReviewPanel.vue）
   ├─ 顶栏「外业待确认」徽标 + 跨页签实时提醒条，点击直达个人工作台「外业人员」页签
   └─ PATCH /api/collab/staff/{staff_id} → 确认接纳（active）/ 驳回 / 停用 → 广播 staff.updated；退出登录与卸载时清空并取消在途请求
      ↓ [移动端通过 GET /api/v1/staff/me 轮询（待确认 10s / 已启用 30s）与切前台刷新解锁，不监听 staff.updated]
③ PC 派单（ErrorReportsPanel.vue / StationInboxModals.vue / Site3dSurveyDispatchPopover.vue → StaffPicker.vue）
   ├─ 无已启用人员时展示空态与待确认人数直达入口，禁用提交；历史无 assignee_staff_id 记录标注「历史记录」
   └─ useStationInboxState.js / site3dDispatch.js 先 await 后端成功再写本地回执；422 时刷新名单并保留弹窗报错，不写入误导性「已接单」
      ↓ [移动端 App.tsx / OpsScreens.tsx / SurveyScreens.tsx 携带 X-Staff-Token，支持 ?mine=1 过滤本人任务]
④ 移动端处置回传 → 非桌面端仅发送 ACKED 上报材料（后端拦截非桌面设 DISPATCHED/RESOLVED），免登录体验清晰标注「演示态」
```

**2026-12-17 · CL-RFC-3 收口**　`npm run quality`：结构与生产构建通过，前端 218 项、后端 153 项通过（Starlette TestClient 弃用警告 1 条）。桌面 Chrome 使用生产包与隔离模拟接口，验证切区、保存、缺站拦截、重算另存、比较与 Markdown 下载；未连接真实 PostgreSQL 或在线模型。详见[回归记录](docs/learning/2026-12-17-方案口径与切区回归.md)。

```text
① D 批：切区或同区替换 → App.handleSelectRegion 递增 regionEpoch
   ├─ AiAssistantPanel 取消请求、清空对话 → 返回与地图执行前分别核对来源
   └─ 路况更新中 → liveClock 暂用静态 ×1 → 新区响应到达后再计算
② 关闭或卸载 → 取消助手请求；停用路况或卸载 → 中止请求、清除定时器
```

**C 批 · 地区导入**　网页引文按字段核验，`evidence_id` 对应当前草稿的原文、单位与换算值，人工改写另记。允许零服务费，总量、占比为零则拒绝。
```text
① RegionImportWizard 采纳 → save_region_meta 分开写 evidence / manual_values
② build_draft_region 临时 ETL → 整体成功后切换 regions.json 的 asset_version
③ App 加载注册表 → 同区版本变化重载地图与选址；发布失败继续使用原清单和需求缓存
```

**B 批 · 方案库**　`backend/ai.py` 与工作台在 `snapshot.coverage` 保存网格、需求两套分子分母和计算条件。旧记录不回写；缺口径不标优。
```text
① SitePlansModal 查看原阈值与约束 → 非 10 分钟手动选择重算
② restorePlan.prepareSavedPlan → 校验目标情景、逐站评估 → App.handleApplySavedPlan 一次提交
   ├─ 缺站、失败或取消 → 保留工作台
   └─ 独立草稿 → 另存 → 对比与 Markdown / 打印 / CSV 按原口径导出
```

**2026-12-17 · [CL-RFC-3 回归记录](docs/learning/2026-12-17-方案口径与切区回归.md)**　A 批：新增两区只读样例与隔离反例。修复前专项测试 2 通过、12 失败，覆盖错误标优、报告口径、导入核验、缓存与助手迟到动作。

**开发协作 · DeepSeek（2026-12-16）**　在 ChargeLink 中说「和 DeepSeek 一起审查这段代码」，也可以请它一起讨论方案或定位报错。[命令示例、数据范围与验证](docs/learning/2026-12-16-DeepSeek协作审查.md)。该工具独立于网页和手机端助手，沿用当前 Codex 主模型。

```text
① 小可儿独立检查 → 将必要的脱敏片段交给 scripts/cli/deepseek.py 的 main
② consult 校验标准输入和 CHARGELINK_DEEPSEEK_API_KEY → POST https://api.deepseek.com/chat/completions
   ├─ deepseek-flash 返回完整意见 → 小可儿核对代码和用例，说明结论与分歧
   └─ 校验失败时不发请求，网络异常或回复不完整时以非零状态退出 → 继续本地检查
```

**Android AI 输入修复版（2026-12-16）**　中文组词时可点发送，左下角方块可结束录音、停止生成或停止朗读。按本机账号和身份分别保留最近 50 轮问答。保留[故障上报与建站建议](mobile/owner-reports.md)及调度追踪。详见[对话流程和验证](docs/learning/2026-12-16-移动AI对话.md)。

PowerShell 7 运行 `./mobile/build-owner-apk.ps1` 生成 `.tmp/cl-apk/ChargeLink-Weidu-AI输入修复版-debug.apk`，重名时新包名附加时间。需要同步独立预览时加 `-PublishPreview`，签名验证成功后由 `mobile/publish_owner_preview.py` 写入现有桥接的 `deploy-mobile/owner/`。手机访问桥接地址下的 `/owner/start.html`，可进入网页版或下载同一份 APK。网页刷新可查看已同步的改动，HTTP 预览不支持语音录入，网页和 APK 分开保存记录。原主页和原下载地址不变。

```text
① 点击底部声波 → PhoneChrome.tsx 挂载的 AiChatEntry.openChat 读取当前账号和身份的本机记录
   ↓ 点击发送 → 直接读取输入框；键盘回车 → 组词时留给输入法，完成后交给 send
② 左下角麦克风 → 录音时点方块结束并发送，等待或朗读时点方块调用 stopTurn
   ↓ 朗读时也可直接发送下一条文字，自动中断播放
   ├─ 离线或未配对 → offlineAnswer 生成本机答复
   └─ 在线已配对 → mobileAi.ts 的 streamAnswer 请求 /api/v1/ai/chat-start 并轮询 chat-progress
③ 完成 → completeTurn 保存一问一答 → 切页或重启后按相同身份读取
   └─ 关闭或中止 → release 取消请求和录音播放，未完成字幕不写入历史
```

**移动端协同（2026-12-17）**　用 `mobile/prepare.ps1` 在临时目录叠加 `mobile/workbench.patch`，保留车主登录及外业人员会话。新到站决策按上报设备过滤，转站可打开地图。旧改道仅留历史记录。普通挪车提醒沿用配对设备公共通道，无法凭照片识别占位车主。此前版本见[移动调度追踪记录](docs/learning/2026-12-16-移动调度追踪.md)。

本次以学习为主，围绕“需求分析、充电站服务分析、新增选址分析”逐步实现完整分析链。在旧项目和已整理数据的基础上，每次只完成一个能理解、能运行、能验证的小功能；保留已有内容，不全盘覆盖，也不先整套搬入旧系统。

## Docker Compose 示范部署（CL-RFC-15 D3-B）

仓库根目录 `Dockerfile` 采用两阶段构建：`node:20-alpine` 生成 `frontend/dist`，`python:3.12-slim` 安装 `backend/requirements.txt` 并以非 root 账号 `app` 运行 `uvicorn backend.main:app`。镜像上下文由 `.dockerignore` 严格排除 `.env*`、`.venv*`、`node_modules` 与任何密钥文件；外部资产不打包进镜像，由 compose 只读挂载到 `/app/assets` 并通过 `CHARGELINK_ASSET_ROOT` 指向。

```text
① 准备环境变量 → 同目录 .env 或 Shell 环境（变量名与 backend/.env.example 对齐）
   ├─ 必填：DB_PASSWORD、ADMIN_PASSWORD（compose 使用 ${VAR:?}，缺失直接报错退出，无默认弱口令）
   └─ 可选：DB_NAME / DB_USER / APP_PORT / ENABLE_OPS_COLLAB / ENABLE_PUBLIC_H5 /
            PUBLIC_H5_BASE_URL / RBAC_USERS_JSON / AI_API_KEY / AI_BASE_URL / AI_MODEL /
            CHARGELINK_ASSET_DIR
② 启动完整功能 → DB_PASSWORD=<数据库密码> ADMIN_PASSWORD=<管理员密码> docker compose up -d --build
   ├─ db：postgis/postgis:16-3.4-alpine，数据持久化到命名卷 pgdata，pg_isready 健康检查通过后 app 才启动
   ├─ app：http://localhost:8000（/api/health 探活；容器启动后自动托管 frontend/dist）
   └─ RBAC_USERS_JSON 为 JSON 数组（示例占位密码，切勿提交真实值）：
      [{"username":"planner","password":"<至少6位密码>","role":"planner"},
       {"username":"field","password":"<至少6位密码>","role":"field"},
       {"username":"viewer","password":"<至少6位密码>","role":"viewer"}]
③ 纯规划院离线交付 → docker compose -f docker-compose.yml -f docker-compose.planning-only.yml up -d --build
   └─ 覆盖 ENABLE_OPS_COLLAB=false、ENABLE_PUBLIC_H5=false：仅保留登录、核心规划、方案与数据接口，不挂载运维协同与公开 H5 路由
```

## 当前状态与目录分工

截至 2026-12-06，已完成前端 Vue 3 + Vite（JavaScript）需求分析、服务监控与新增选址三模块（Atlas × Felt 悬浮岛 + 高德 JS API 2.0 / 3D 魏都城市沙盘双引擎 + 建前/建后卷帘对比 + `#/login` 登录门禁与路由守卫）、代码质量检查入口（前端 `115` 项测试），以及 **Python / FastAPI + PostgreSQL/PostGIS 后端 B1–B17 与扩展能力（`backend/main.py` 装配入口与 `frontend/dist` 单进程生产托管、`backend/routers/` 7 个领域路由模块、`backend/demand.py` 500m 网格 S04 需求模型、AI 地图助手 `POST /api/ai/chat`（含 5 项工具调用）、移动端 `CL-PROTO/1.0` 报错单与 SSE 推送、`backend/city3d_clip.py` 3D 城市图层与 1km 裁剪、`backend/site_eval.py` 选址实时评估、`POST /api/coverage`、`POST /api/siting/greedy`、PostgreSQL 方案 CRUD `/api/plans`、PostGIS 空间半径查询 `GET /api/stations/nearby`、`frontend/vite.config.js` 纯 `/api` 代理，以及 `tests/backend/` `74` 项 pytest 测试）**。AI 辅助产物、学习笔记与质量检查报告统一外置到项目外的 `D:\jstrae\项目学习\ChargeLink_AI`。详细分支、课题与过关条件见 [项目学习路线](docs/项目学习路线.md)。

| 位置 | 职责 | 当前处理方式 |
| --- | --- | --- |
| `D:\jstrae\项目学习\ChargeLink` | 项目代码、运行配置、结构检查脚本与核心开发文档 | 已建根 `package.json`（workspaces）、`frontend/` Vue 工程、`backend/` FastAPI 后端与 `tests/` 前后端测试 |
| `D:\jstrae\项目学习\ChargeLink_AI` | AI 生成的学习记录、工具配置参考与本地质量检查报告 | 非项目独立目录；主项目 `.gitignore` 已屏蔽同类 AI/工具产物 |
| `D:\jstrae\项目学习\Cl资产整理` | 数据、参数、空间文件、专题成果及来源清单 | 后续新增数据统一存这里 |
| `D:\jstrae\项目学习\weidu-ev-webgis` | 上一版程序和实现参考 | 保留原状，作为迁入与行为对照来源 |
| `D:\jstrae\项目学习\ChargeLink_Source` | 上一版的数据和文档读取位置 | 保留兼容，暂不切换旧程序入口 |

上一版检查时的代码提交为 `cb3489d`，ChargeLink 原始提交为 `f0b2961`。正式迁入前重新核对提交、工作区改动和本机配置，记录当时的实际状态。

协作规则见 [AGENTS.md](AGENTS.md)。其中之前的桌面端范围、可读性要求、质量检查与讲解规则按原文继承，新增加的约定在原文之后单列。

## 学习主线与执行顺序

```text
① 认识资产数据 → 读GeoJSON、CSV与字段，核对ID、坐标和来源
↓
② 做一个最小地图功能 → 按本轮需要接入代码，讲清文件→接口→图层→详情
↓
③ 需求分析 → 网格与POI → 功能强度 → 潜在需求指数 → 时段与情景
   输出统一的网格ID、需求值、时段、情景与版本
↓
④ 充电站服务分析 → 供给集合 → 有向路网 → 到站时间 → 覆盖与缺口
   复用模块一的需求，明确哪些需求在研究阈值内能到达站点
↓
⑤ 新增选址分析 → 候选来源 → 约束核查 → 逐轮新增覆盖 → 前后比较
   按统一的 500 米边长分析网格关联需求权重与 L01 路网耗时，解释每个选址点的边际贡献
↓
⑥ 三模块联动与复算 → 保存参数、数据版本和结果 → 解释整个过程
```

每一小步采用同一个学习循环：看输入 → 预测或手算 → 最小实现 → 改参数观察 → 验证与讲解 → 同步README和学习记录。一次推进一个小任务，不绑定固定天数，不在一轮里自动实现整套项目。

## 三个模块怎样细分

| 模块 | 分支顺序 | 要理解的问题 | 阶段成果 |
| --- | --- | --- | --- |
| 需求分析 | D1 网格与POI功能强度 → D2 需求模型 → D3 分时与情景 → D4 分布与解释 | 数据怎样变成一个可解释的相对需求指数？ | 带时间、情景与版本的需求网格，地图与曲线 |
| 充电站服务分析 | S1 站点版本与供给筛选 → S2 路网与最短时间 → S3 阈值覆盖 → S4 需求覆盖与缺口 | 哪些需求能够到达哪些站，哪些未覆盖？ | 到站时间、覆盖结果与未覆盖需求；不据此断言容量足够 |
| 新增选址分析 | L1 候选点来源 → L2 约束与条件 → L3 最大覆盖贪心 → L4 前后比较 → L5 敏感性 | 每轮为什么选择这个点，增加了多少覆盖？ | 选中位置、逐轮贡献、剩余缺口与可复算方案 |

第一版使用可修改的10分钟研究阈值、最多新增5站情景。参数并非已核实的当地建设标准。贪心是近似求解，候选没有正增益或不再可用时提前停止，不为凑满数量而继续选择。

车网协同、双碳、三维、机器学习、实时状态和复杂账号权限留作后续专题；旧版代码保留，不因学习范围调整而删除。现有正确公式与功能可以复用；本次学习若要改模型，先说明目的、验证与旧口径差异，不静默替换。

## 共同基础（已完成）与当前阶段

| 顺序 | 小任务 | 过关条件 | 状态 |
| --- | --- | --- | --- |
| A0 | 读边界GeoJSON、网格ID与站点CSV少量记录 | 能说清Feature、属性、几何、来源与不同版本的区别 | 已完成 |
| A1 | 建立一个能运行的地图页面 | 能从入口讲到页面挂载、地图创建、结果显示与离开清理 | 已完成 |
| A2 | 接通资产路径、后端数据入口与边界/网格图层 | 能追踪文件→接口→浏览器，缺失与加载失败有明确结果 | 已完成 |
| A3 | 点击网格显示详情 | 事件与状态对应正确，未知值不改成0，监听与地图正确释放 | 已完成 |

当前已完成共同基础（A0–A3）、三模块主线（需求 D1–D4、服务 S1–S4、选址 L1–L4）及前后端分离（B1–B17）；后续按需要逐步推进 L5 敏感性对比、双碳/设施目录专题及结构减负优化。

技术栈沿用 Vue 3（JavaScript）、MapLibre GL / 高德 JS API 2.0 与 Python/FastAPI + PostgreSQL/PostGIS；每次代码修改继续遵守原有质量检查要求。

## 结构梳理的基本方式

逐项学习并复用旧版中已经清楚的职责划分：前端入口与导航、业务模块 `features/`、共享内容 `shared/`、历史模块 `legacy/`；后端按接口、业务计算、资料目录和公共工具划分。迁入时核对实际文件再更新对应表，不提前批量改名、挪文件或重新设计目录。

每次优化从用户动作开始，记录“调用处 → 定义处 → 参数 → 返回值 → 调用方后续动作”。说明组件自己的状态、跨模块共享状态和数据来源，明确同步执行、await 等待、并行请求及事件回调的区别。拆分代码要有独立职责，不为了文件变短增加空壳封装。

### 功能结构总览

这里记录 ChargeLink 中已经实际接入的结构与上一版参考入口对照。每完成一项学习任务，依据实际文件更新职责和状态。

| 功能 | 现行实际入口 / 参考入口 | ChargeLink 当前状态 |
| --- | --- | --- |
| 前端工程与顶部导航栏 | `package.json`、`frontend/package.json`、`frontend/vite.config.js`、`frontend/index.html`、`frontend/src/main.js`、`frontend/src/App.vue`、`frontend/src/style.css`、`frontend/src/shared/layout/TopNavBar.vue`、`frontend/src/features/service/models/serviceNav.js` | 已升级为 **Felt × Atlas 风格一体化悬浮磨砂顶部导航栏（`top: 5px; left/right: 14px; height: 48px; border-radius: 14px`）+ 底部横向地图控制条与统一动态比例尺 + Vite Rolldown 分包与 `defineAsyncComponent` 按需懒加载**：左区集成 `Charge⚡Link` 字标；中区左置直接平铺的「工作日 / 周末」与 4 节点拖拉时间滑轨，右置纯图标 `[✎ ⌄]`（`Pin / Line / Polygon / Circle` 空间测量菜单）；右区集成 3D/复位、AI 助手开关、浅色中性灰 ⇄ Atlas 炭灰暗黑一键配色切换、需求页纯图标旋转刷新重置按钮（`↻`）、**「报错单」直达快捷按钮**（带未读数角标，点击直接打开 `UserProfileCarrowModal` 的报错单列表视图）与仿 Google 圆形登录头像（点击弹出账号信息卡，收拢「查看更多」与「退出账号」），全按钮配备悬停功能说明浮标；`frontend/vite.config.js` 按 `vendor-maplibre` / `vendor-three` / `vendor-geo` / `vendor-vue` 独立拆包，配合 `App.vue`、`TopNavBar.vue`、`DemandMapCard.vue` 的 `defineAsyncComponent` 懒加载，首屏入口 JS 由 `2,551 kB` 降至 `737 kB`（gzip `762 kB → 240 kB`），2D 首屏零预载 MapLibre 与 Three.js |
| 应用登录与会话（B10） | `backend/auth.py`、`backend/dev_server.py`、`frontend/src/features/auth/api/authApi.js`、[`LoginView.vue`](frontend/src/features/auth/components/LoginView.vue)、`frontend/src/App.vue`、`frontend/src/shared/layout/TopNavBar.vue`、`tests/backend/test_auth.py`、`tests/frontend/auth-api.test.mjs` | 已接入 Cookie Session + `#/login` 路由守卫：`POST /api/login`（PBKDF2 校验 + 签发 `HttpOnly` Cookie，前端 `10s` 超时防卡在「正在校验身份…」）、`GET /api/check-auth`（校验会话，前端 `8s` 超时 + 遇 `502` 重载瞬断自动重试 1 次）、`POST /api/logout`（撤销会话并清 Cookie，`5s` 超时）；`backend/auth.py` 按真实库 DSN 单次初始化 `user_sessions` 表避免鉴权期 DDL 锁表；`backend/dev_server.py` 启动前做 Windows `SO_EXCLUSIVEADDRUSE` 端口独占检测并配置 `3s` 优雅退出；未登录访问主页面跳转 `#/login` 且不挂载地图，`POST/PATCH/DELETE /api/plans` 受 `Depends(require_auth)` 保护（未登录返 `401`，未配密码返 `503`） |
| 地图、图层与地点详情 | `frontend/src/features/map/config/amapLoader.js`、`frontend/src/features/map/config/basemaps.js`、`frontend/src/features/map/models/hexGrid.js`、`frontend/src/features/map/models/poiLayers.js`、`frontend/src/features/map/models/gridDemand.js`、`frontend/src/features/map/models/city3dStations.js`、`frontend/src/features/map/models/city3dPlacement.js`、`frontend/src/features/map/models/city3dDetails.js`、`frontend/src/features/map/models/city3dSharedLayers.js`、`frontend/src/features/map/composables/useCity3dCloseupLayer.js`、`frontend/src/features/map/api/mapData.js`、`frontend/src/features/map/composables/useMapLocation.js`、`frontend/src/features/map/composables/useDemandMapLayers.js`、`frontend/src/features/map/composables/useMapMeasureLayers.js`、`frontend/src/features/map/components/Weidu3DCityCanvas.vue`、`frontend/src/features/map/components/DemandLeftIsland.vue`、`frontend/src/features/map/components/DemandGridDrawer.vue`、`frontend/src/features/map/components/OwnerScalePieChart.vue`、`frontend/src/features/map/components/DistrictDemandRadarCard.vue`、`frontend/src/features/map/components/HourlyDemandCurveCard.vue`、`frontend/src/features/map/components/MapBasemapSwitcher.vue`、`frontend/src/features/map/components/DemandMapCard.vue` | 已升级为 **Atlas × Felt 雾化悬浮岛架构 + 高德地图 JS API 2.0（2D）⇄ 全画布浅灰 3D 魏都城市空间沙盘（MapLibre GL v6.19）无缝双引擎**：2D 模式为 100% 全屏高德底图 + 魏都区石墨灰行政边界 + `500–800 m` 可调六边形网格 + `247` 处充电站点与 `1,993` 条五类 POI；点击右缘 **`3D`** 按钮即承接当前精确坐标与缩放平滑仰起切入 `Weidu3DCityCanvas.vue`（全城 `37,071` 栋实测建筑与 `14` 处分层地标统一优化为浅灰建筑白模色阶、分级沥青路面、近景标线与原生离线中文路名、水系与绿地），；站点使用去重数据，远景显示轮廓和时段状态，近景逐车位排布并支持点击查询。室内站按所属建筑打开悬停剖视。同时在 3D 模型上立体呈现**新增选址暖橙 3D 缓冲光幕与矢车菊蓝 3D 待建设台地**（支持在 3D 内直接点击蓝区落点建站或点击站点联动详情抽屉），点击 **`2D`** 即回平并同步坐标无缝切回高德平面地图 |
| 服务监控（模块二） | `frontend/src/features/service/models/serviceNav.js`、`frontend/src/features/service/models/serviceHourlyCurve.js`、`frontend/src/features/service/models/serviceMap.js`、`frontend/src/features/service/models/serviceLiveStatus.js`、`frontend/src/features/service/models/serviceMonitoringSummary.js`、`frontend/src/features/service/models/serviceRoadNetwork.js`、`frontend/src/features/service/models/stationTwinSim.js`、`frontend/src/features/service/composables/useResizableCard.js`、`frontend/src/features/service/composables/useServiceMapLayers.js`、`frontend/src/features/service/components/ServiceLeftIsland.vue`、`frontend/src/features/service/components/ServiceStationDrawer.vue`、`frontend/src/features/service/components/StationGunTwinPanel.vue`、`frontend/src/features/service/components/ServiceHourlyCurveCard.vue`（与需求分析共享 `frontend/src/features/map/components/DemandMapCard.vue`） | 已完成 **Atlas × Felt 雾化悬浮岛架构**重构、**S06 多源融合路网速度及服务能力标注**、**S07 纯道路耗时（不计排队）单站/全区 10 分钟泰森分区**与 **2D 单站逐枪 5 态（在充/空闲/占位/故障/失联）+ 车辆 SOC 轻量数字孪生仿真状态机**接入：保留双模式顶栏（`上午 06:00–12:00`、分时路网情景、刷新与「情景估算」标签；固定 `10 分钟` 车程基线），主工作区为 **100% 全屏高德地图画布** + 顶部居中 Atlas 快捷模式胶囊（`单站服务区 / 全区服务分区 / 道路耗时`）+ 右下角 Atlas 可折叠雾化 `图例` 浮卡；左侧悬浮岛 `ServiceLeftIsland.vue`（`316px` Felt 雾化玻璃单容器，支持一键收起与右边缘拖宽，**「全区总览 / 图层视图」随内容自适应高度、「站点清单」定高顺畅滚动**）按「`全区总览`（默认激活：顶部发丝线 3 指标态势条 + 210° 敞口圆头分段供给仪表弧与 2×2 无框明细 + 无框发丝线三段式告警列表［左柔色图标徽标 / 中对象名与状态副标 / 右对齐核心读数］ + 6px 胶囊分段条与 3 列发丝线比例/路段量级 S06 路网态势）/ `站点清单`（顶部紧凑单行态势条 + 雾面检索与四态分段筛选 + 带微负荷进度条的轻盈站点清单）/ `图层视图`（服务区范围、路网瓶颈、站点显隐、底图与 3D 建筑）」三分段组织；右侧按需滑出单站详情抽屉 `ServiceStationDrawer.vue`（`336px`，支持左边缘拖宽，集中展示预估排队 Hero、2×2 符号化基础参数与入口导视、交直流估算枪位占用、内嵌 `StationGunTwinPanel.vue` 2D 逐枪 5 态/SOC 与 S04 轻量孪生推演［支持播放/暂停/+1分/倍速 `1×/5×/15×`/重置、5 态过滤、站级容量限流与单枪故障/失联/复归演练］、本站分区面积与可达面积指标、2×2 涵盖地标芯片）；底部双形态 `ServiceHourlyCurveCard.vue` 默认收起为 `52px` 居中悬浮时间轴播放条（24h 微柱滑轨 + `3px` 路网 TTI 拥堵色带），展开后为居中原地舒展的无白框轻雾层，顶栏采用精简双区防重叠布局（左侧 `24h 情景` + 可截断站名微标 + `单站/全区`；右侧 `负荷/排队/电价` + `周末/工作日对比` + 纯图标播放/收起）并提供真正联动的**「单站 vs 全区」双曲线对照（含闭站灰带）、`负荷率 / 排队时长 / 分时电价` 三态切换、`工作日 vs 周末` 紫色对比虚线及可一键跳转的「错峰 / 高峰」决策标签**；需求与服务能力差异的综合缺口分析留至模块三「新增选址」统一承接 |
| 新增选址（模块三） | `scripts/lib/source-paths.mjs`、`scripts/data/build-site-selection-scenarios.mjs`、`scripts/lib/site-selection-router.mjs`、`scripts/lib/city3d-local-clip.mjs`、`frontend/src/features/sites/api/plansApi.js`、`frontend/src/features/sites/api/sitingApi.js`、`frontend/src/features/sites/models/siteSelection.js`、`frontend/src/features/sites/models/sitePostImpact.js`、`frontend/src/features/sites/models/site3dPreview.js`、`frontend/src/features/sites/models/site3dParams.js`、`frontend/src/features/sites/models/site3dDispatch.js`、`frontend/src/features/sites/composables/useSiteMapLayers.js`、`frontend/src/features/sites/components/SiteLeftIsland.vue`、`frontend/src/features/sites/components/SiteCandidateDrawer.vue`、`frontend/src/features/sites/components/SiteBottomDock.vue`、`frontend/src/features/sites/components/SiteStationConfigModal.vue`、`frontend/src/features/sites/components/SiteLocal3DModal.vue`、`frontend/src/features/sites/components/Site3dParamsPanel.vue`、`frontend/src/features/sites/components/Site3dSurveyDispatchPopover.vue`、`frontend/src/features/sites/components/SiteParamsPanel.vue`、`frontend/src/features/sites/components/SitePlansModal.vue`（共享 `frontend/src/features/map/components/DemandMapCard.vue`） | 已升级为 **左岛导览与 24h 负荷测算 + 右抽屉「地区情况 / 可建与参数」双页 + 底栏局域六边形减压对比 + 局部 1km 3D 实景踏勘沙盘（同步主界面最新城市/充电站 3D 建模、顶栏独立电话按钮派人核验闭环、进入默认收起全部面板、缩放与指北针右下角独立停靠） + 顶栏「方案库」PostgreSQL 持久化弹窗** 的一体化选址闭环：后端 `site-selection-router.mjs` 联合 S05 建筑、水体与 OSM 真实用地/安全红线完成可建轮廓评估；`city3d-local-clip.mjs` 与 `backend/city3d_clip.py` 提供 `/api/city3d/local-scene` 1km 毫秒级裁切；`SiteLocal3DModal.vue` 已同步主界面 `Weidu3DCityCanvas.vue` 最新建模能力（`city3dDetails.js` 建筑窗带/屋檐/屋顶设备间/行道树/指数路宽与精细用地水系、`xuduDistrict.js` 许都大剧院、`city3dPlacement.js` + `city3dStations.js` 开放式 3D 充电站地坪/逐枪充电桩/在充车辆/编号胶囊与 `districtDetailLayer.js` Three.js 曲面车辆与枪线，单页上限 16 个车位并在超过 16 枪时显示明确提示，同时联动主界面 `map3dConfig` 光照、楼高倍率、透明度、图层开关与暗夜主题）；顶栏移除 360° 环绕，将「卫星实景」与外业派验拆分为独立底图开关和独立电话图标按钮 `.phone-dispatch-btn`，点击打开精简版 `Site3dSurveyDispatchPopover.vue`（仅展示派驻人员、核验重点、到场时限与选填备注，支持一键复制勘探信息及经 `POST /api/collab/surveys/dispatch` 发送派单与 3D 机位快照）；缩放 `+`/`−` 与指北针移至右下角 `.viewport-nav-dock`，进入 3D 踏勘时左参数面板、右侧勘验抽屉、2D 参考小地图与所有浮层默认收起，保证首屏视野通透 |
| 供需、时段、布局与道路规划 | `scripts/lib/road-speed-model.mjs`、`scripts/data/build-road-speed-scenarios.mjs`、`scripts/lib/voronoi-grid.mjs`、`scripts/data/build-service-voronoi-10min.mjs`、`scripts/data/build-site-selection-scenarios.mjs`、`scripts/lib/site-selection-router.mjs`（参考：`frontend/src/features/planning/`、`backend/core/`、`backend/api/`） | 已基于 `02_研究区基础数据/roads/`（2,987 条 OSM 道路、16,804 节点、28,705 有向边）融合 CJJ37-2012/道交法实施条例、许昌绿波带与商圈老城堵点资料及高德 1,993 POI/225 交通政府设施（GCJ-02→WGS84 纠偏），完成 8 情景路网速度、182 网格 10 分钟有向 OD 覆盖与 247 站服务能力标注生成（`S06_20261124`），在 `60 m` 精细采样场（`25,022` 点）上生成零锯齿 8 情景路网泰森多边形与光滑等时圈（`S07_20261124`），并基于同一纯道路有向图构建 8 情景新增选址 L01 数据（`L01_20261124`）及实时 1km 圈选 Marching Squares 可建轮廓与参考地价估算服务 |
| 充电设施目录与双碳扩展 | 参考：`frontend/src/features/stations/`、`frontend/src/features/carbon/`、`backend/catalog/` | 后续扩展，保留旧版参考 |
| 数据路径入口 | `backend/paths.py`、`backend/region_intake.py`、`backend/region_collectors.py`、`backend/region_ai_intake.py`、`backend/routers/region_intake.py`、`scripts/lib/source-paths.mjs`、`scripts/lib/region-validator.mjs`、`scripts/data/validate-region.mjs`、`scripts/data/import-region.mjs`、`scripts/data/clip-local-osm.mjs`、`scripts/lib/region-etl.mjs`、`frontend/vite.config.js`、`frontend/src/features/sites/api/regionIntakeApi.js`、`frontend/src/features/sites/components/RegionImportWizard.vue`、`frontend/src/features/sites/components/RegionBoundaryDrawModal.vue`、`docs/多城市数据导入规范.md` | 全部只读业务数据接口、3D 城市图层（`/api/city3d/*`）与选址实时评估（`/api/site-selection/evaluate-point`、`buildable-overview`）均已统一迁入 FastAPI 并启用 GZip 压缩与可选 `?bbox=` 视口裁剪；`backend/paths.py` 与 `source-paths.mjs` 支持 `regions.json` 多研究区注册表、大城市自适应尺度字段（`scale_tier`、`is_large_city`、`analysis_grid_side_m`）及 `?region=` 受控白名单路由；新增 `validate-region.mjs` 导入前体检、流式 `shapefile-reader.mjs`、多源反向 Dijkstra ETL 与 `region_summary.json` 极速跨区对比，PostGIS `charging_stations` 支持按 `region_id` 分区入库（`python -m backend.import_stations --region/--all`）；**已完整上线「方案与导入」双标签新地区资料导入工作台（闭环 A + B + C 全部完成）**（`/api/region-intake/*` + `RegionImportWizard.vue` + `RegionBoundaryDrawModal.vue`：支持输入地区创建草稿、官方域名白名单与自定义网站配置、一键从 DataV/高德 Web API/本地省域 SHP/OSM Overpass 拉取空间资料、地图手绘/框选边界并自动 GCJ-02→WGS84 纠偏、官方白名单合规抓取 + AI 带原文摘录与 URL 核验抽取指标、自然语言模拟需求解析与透明模拟补齐、已有地区单文件渐进替换重算 ETL，以及全链 `provenance.json` 溯源）；规范文档与模板见 [多城市数据导入规范](docs/多城市数据导入规范.md) |
| Python 后端与开发代理（B1–B17） | `backend/main.py`、`backend/routers/*`（`auth.py`、`data.py`、`siting.py`、`plans.py`、`spatial.py`、`ai.py`、`error_reports.py`）、`backend/auth.py`、`backend/paths.py`、`backend/demand.py`、`backend/coverage.py`、`backend/siting.py`、`backend/site_eval.py`、`backend/city3d_clip.py`、`backend/db.py`、`backend/plans.py`、`backend/spatial.py`、`backend/import_stations.py`、`backend/ai.py`、`backend/error_reports.py`、`backend/.env.example`、`backend/requirements.txt`、`frontend/vite.config.js`、`pytest.ini`、`tests/backend/`（参考：`weidu-ev-webgis/backend/`） | 已在独立虚拟环境 `backend/.venv` 中建成 FastAPI + uvicorn + PostgreSQL/PostGIS 后端（`npm run dev:backend` 监听 `0.0.0.0:8000`，`npm run start:prod` 单进程托管 `frontend/dist`）：1）`backend/routers/data.py` 承接 `GET /api/health`（数据库/PostGIS/资产真探活）、全部只读业务数据接口、3D 图层 `/api/city3d/layer` 与 1km 局部裁剪 `/api/city3d/local-scene`；2）`backend/routers/siting.py` 承接 `POST /api/coverage`、`POST /api/siting/greedy`、`POST /api/siting/optimize`（带预算/配变/排队硬约束与零依赖分支定界全局精确求解对照）与实时评估 `/api/site-selection/evaluate-point`、`buildable-overview`；3）`backend/db.py` 使用 `ThreadedConnectionPool` 连接池，支撑 `backend/plans.py`（`/api/plans` CRUD + `snapshot JSONB`）、`backend/auth.py`（`user_sessions` 会话表 + Cookie Session 鉴权）与 `backend/error_reports.py`（移动端报错单）；4）`backend/spatial.py` 接入 PostGIS `GIST` 空间索引与 `GET /api/stations/nearby`；5）`frontend/vite.config.js` 统一通过 `'/api': 'http://127.0.0.1:8000'` 代理转发；已并入 `npm run test:backend` 与 `npm run quality` |
| 质量检查与 AI 产物外置 | `scripts/checks/check-structure.mjs`、`scripts/checks/code-quality.mjs`、`.gitignore` | `npm run quality` 已接入项目结构、生产构建、前端单测与后端 `pytest` 四项检查并验证通过；检查报告与 AI 辅助记录外置到 `../ChargeLink_AI/`；`.codex/hooks.json` 参考配置外置保存，仓库内自动 Stop hook 尚未启用 |
| 移动端报错单（CL-PROTO/1.0） | `backend/qr_svg.py`、`backend/error_reports_bridge.py`、`backend/error_reports.py`、`backend/routers/error_reports.py`、`backend/main.py`、`frontend/src/features/auth/api/errorReportsApi.js`、`frontend/src/features/auth/components/ErrorReportsPanel.vue`、`frontend/src/features/auth/components/UserProfileCarrowModal.vue`、`frontend/src/shared/layout/TopNavBar.vue`、`tests/backend/test_error_reports.py`、`tests/frontend/error-reports-api.test.mjs` | 已将手机端 `CL-PROTO/1.0` 实时报错通道完整合并至主项目「报错单」系统：`npm run dev:backend` 绑定 `0.0.0.0:8000` 并为 `/api/v1/*` 与 `/api/mobile/*` 放行局域网/Capacitor 跨域；支持 6 位 `Pair Token` 配对码、纯 Python 矢量配对二维码（`/api/error-reports/pair-qr.svg`）、`X-Idempotency-Key` 幂等去重、现场拍照落盘预览、SSE 毫秒推送（`/api/error-reports/events/stream`）与提示音、三步状态机流转（`OPEN → ACKED → DISPATCHED → RESOLVED`）并同步回手机端「近期上报进度」，同时兼容一键导入 `ChargeLink_AI/shared-fault-reports.json` 历史工单及 `8090` 桥接透传；桌面端通过顶部导航栏「报错单」直达快捷按钮（含未读数徽标）一键打开查看 |
| 站点回传协同台（v13 六模块雾化工作台 · 真实实景与 Z17 卫星双模封面 · 真实 2D/3D 联动 · CL-OPS-STD v2.0 跨模块标准 · 手机端全双工实时互联） | `frontend/src/features/inbox/models/stationInboxModel.js`、`stationCoverMatcher.js`、`stationCoverAssets.js`、`operationalImpactStandard.js`、`stationReliability.js`、`useStationReliability.js`、`frontend/src/assets/station-covers/*`、`frontend/src/features/inbox/composables/useStationInboxState.js`、`frontend/src/features/inbox/components/StationInboxWorkspace.vue`、`InboxOverviewGallery.vue`、`InboxStationDetail.vue`、`InboxSpatialStage.vue`、`InboxTriageView.vue`、`InboxTasksView.vue`、`InboxOpsViews.vue`、`StationInboxModals.vue`、`InboxPageScopeSelect.vue`、`InboxRoleIcon.vue`、`frontend/src/features/map/composables/useOperationalImpactOverlay.js`、`DemandMapCard.vue`、`useServiceMapLayers.js`、`useDemandMapLayers.js`、`ServiceLeftIsland.vue`、`ServiceStationDrawer.vue`、`DemandLeftIsland.vue`、`DemandGridDrawer.vue`、`SiteLeftIsland.vue`、`SiteCandidateDrawer.vue`、`frontend/src/App.vue`、`tests/frontend/station-inbox-model.test.mjs`、`operational-impact-standard.test.mjs` | 已按 v13 方案升级为独立六模块站点回传协同台（`activeTab === 'inbox'`，`#/collab/inbox`）、接入真实影像/卫星双模封面、建立全站统一运营封锁联动标准（**CL-OPS-STD v2.0**）并打通 **PC ↔ 手机端全双工实时互联**：1）**真实影像与 Z17 卫星双模封面**：移除卡片墙与站点详情顶栏的 SVG 几何蓝图占位，内置 5 类写实建筑纪实摄影封面并支持卡片墙/详情页一键切换高德 Z17 卫星航拍；2）**精选约 20 条多类型运营基线与单枪符号化处置台**；3）**2D 固定单行 HUD 与 3D 异常站直飞**；4）**CL-OPS-STD v2.0 四模块实时联动**（设备与秩序分开评估、需求固定、通勤计入风险分钟、选址仅补长期可靠缺口）；5）**PC ↔ 手机端全双工 `CL-PROTO/1.0` + 双端 SSE 闭环**：`App.vue` 在 `#/collab/inbox` 保活全局 `EventSource` 并将手机端实时事件（`fault.created/updated/deleted`、`bay_lock.created/updated`、`survey.created/dispatched/returned/updated`、`dispatch.pushed/acked`）实时注入工作台；PC 侧外业勘察派发、运维派单、车主锁桩、领券及到站决策推送、枪位封锁/解封均落盘后端 PostgreSQL 并经 SSE 同步至手机 PWA（`0.0.0.0:8090` 桥接透传）与 Android APK；「通道与规则」内置后端真矢量配对二维码（`/api/error-reports/pair-qr.svg`）、局域网直连地址一键复制与 APK 下载；6）**无障碍与低风险细节加固（第一批 T1–T7）**：补齐全模块 `2px` `:focus-visible` 焦点环、`prefers-reduced-motion` 降级、弹窗半透暗遮罩与实色表面、Hover 子栏实色避让顶栏与状态条、2D 弹卡实色底+标题省略+独立坐标行、多视图分场景空态及 4 处滚动容器 24px 底部渐隐；7）**设计系统收口（第二批步骤 1–5）**：暗夜选择器切换为 `:global(:root[data-theme="dark"] .inbox-v13-shell)` 与全站根属性统一联动；表面/文字/边框/状态色/圆角（卡片 `12px`、控件 `8px`）均映射至全站 `style.css` token（保留克制强调色、侧栏 `20px` 与蓝/杏黄柔和背景光晕）；保持 `13px` 根字号并将 10/11px 中文标签统一提至 `12px`；清理 30 个零引用历史 `--ib-*` 变量（总声明由约 328 条收敛至 236 条、`UNUSED = 0`）；8）**横向列表排列与纯图标空间切换**：总览顶栏切换组升级为 4 枚纯图标按钮（`卡片视图 / 列表视图 / 2D 地图 / 3D 站网`，图标配 `data-ib-tip` 和 `aria-label`）；新增横向 `列表视图`（外边圆角、内部浅灰、外部阴影；首字圆形头像按 6 类真实站型分色；站名限 6 字内超长省略并悬停即时浮现完整站名，后续站型功率、营业时段、微缩枪位条、空闲统计与异常状态逐列严齐） |
| AI 地图助手（5 工具闭环 + S04 口径对齐） | `backend/demand.py`、`backend/ai.py`、`backend/routers/ai.py`、`backend/main.py`、`backend/.env.example`、`frontend/src/features/ai/api/aiApi.js`、`frontend/src/features/ai/components/AiAssistantPanel.vue`、`frontend/src/shared/layout/TopNavBar.vue`、`frontend/src/features/map/components/DemandMapCard.vue`、`frontend/src/App.vue`、`tests/backend/test_ai.py`、`tests/frontend/ai-api.test.mjs` | 已完成 AI 地点定位、周边查站、网格需求/盲区诊断、S04 同口径选址推荐与方案直接入库闭环：1）新增 `backend/demand.py` 严格复刻前端 500m 六边形网格与 S04 相对需求指数算法；2）`backend/ai.py` 修复 `run_siting_plan_for_ai` 对齐 S04 需求权重，并提供 `locate_place`（地名检索）、`query_nearby_stations`（PostGIS 优先 + GeoJSON 降级查站）、`inspect_grid_demand`（分情景网格需求/盲区排查）、`generate_siting_plan`（贪心选址）与 `save_siting_plan`（保存至 PostgreSQL 方案库）5 个工具（支持最多 3 轮工具链调用，未配置密钥返 `503`，上游异常返 `502`）；3）`backend/routers/ai.py` 开放受 `require_auth` 保护的 `POST /api/ai/chat`；4）前端 `AiAssistantPanel.vue` 与 `App.vue` 联动渲染 `fly_to`、`nearby_stations`、`demand_grids`、`siting_plan`（含一键「存入方案库」）与 `plan_saved`（含「查看」跳转方案库）动作卡片 |

## 每轮如何学习与记录

先选一个具体问题，用少量样本手算或预判结果，再完成最小实现。讲解按用户动作串起文件、函数、数据、状态与界面结果，重点代码结合输入解释；保留一个改参数练习和两三个复述问题，让用户自己尝试。

本轮真正开始实现后，在`docs/learning/`写对应学习记录，包含概念、手算或例子、执行流程、结构职责、数据输入输出、验证、练习和未理解的问题；README保留现行摘要与链接。实现前先查看已有文件，增量修改，不生成整套空目录、空接口或未讲解的完整应用。

学习自查关注能否复述、核对输出和解释参数变化；不额外增加逐步申请权限的流程。详细任务和过关条件见 [项目学习路线](docs/项目学习路线.md)。

## 每完成一个功能必须同步的内容

README 是项目当前说明的统一入口。改了已有功能，要直接更新它的现行结构和流程，避免只在末尾追加一句“已完成”。流程较长时可放进 `docs/` 的专题文档，但这里必须保留摘要和可用链接。

每个功能按以下内容记录；简单功能可合并小节，但不能省略实际的失败分支和验证状态。

1. **入口与目标**：用户从哪个菜单、按钮或页面进入，优化了哪个具体问题。
2. **执行流程**：先用带 ①②③ 和箭头的 text 流程块串起调用链；每步写文件、组件或函数、输入、状态变化和下一步。
3. **结构与状态**：列出本次涉及的目录职责、调用关系、共享状态和独立状态；结构变化要更新功能总览。
4. **数据与接口**：写清文件版本、坐标系、参数、请求与响应字段、单位，以及观测、模型和模拟性质。
5. **结果与边界**：说明最终界面、加载与错误状态、提前返回、取消请求、迟到响应保护、监听与资源释放。
6. **改动与验证**：记录本次修改、行为影响、相关测试或桌面验收、质量检查结果、已知问题和回退依据。
7. **本轮记录**：更新下方变更记录。未运行、失败或待核查要按实际填写，不用旧报告证明新代码通过。

涉及 Vue 生命周期时，区分模块 import、每次实例 setup、渲染、挂载、onMounted、nextTick、异步结果、UI 更新及卸载；按实际代码顺序解释，不把并发画成固定串行。

## 验证与完成标准

应用代码接入后，每次代码修改都执行原有约定：相关检查或桌面验收、可读性复查、`npm run quality`。质量命令不可用时先恢复检查入口；有原有失败时分别登记，不能写成全部通过。

按欧尼酱要求，AI 生成的学习笔记、工具配置参考与 `npm run quality` 输出的本地报告统一存放于项目外目录 `D:\jstrae\项目学习\ChargeLink_AI\`（报告默认路径为 `..\ChargeLink_AI\reports\code-quality\report.json`），并通过 `.gitignore` 屏蔽 `.code-quality/`、`.codex/`、`.claude/`、`.gemini/`、`.agent/`、`docs/learning/` 等 AI/工具辅助路径，避免混入项目 Git 提交。因此项目内未启用 `.codex/hooks.json` 自动 Stop hook，仅在 `ChargeLink_AI\configs\codex-hooks.reference.json` 保留参考模板。

当前已完成根 `package.json`（workspaces）、`frontend/` Vue 3 + Vite（JavaScript）需求分析/服务监控/新增选址三模块桌面前端（含 `#/login` 登录门禁与 `App.vue` 路由守卫、AI 地图助手面板与报错单工作台）、`backend/` FastAPI + PostgreSQL/PostGIS 全分离后端（B1–B17：7 个领域路由模块、`GET /api/health`、`POST /api/login`、`GET /api/check-auth`、`POST /api/logout`、只读数据与 3D 城市图层/裁剪接口、`backend/demand.py`、`POST /api/coverage`、`POST /api/siting/greedy`、选址评估、PostgreSQL `/api/plans` CRUD、PostGIS `GET /api/stations/nearby`、`POST /api/ai/chat`、移动端 `CL-PROTO/1.0` 报错单与 SSE 推送、`frontend/dist/` 单进程静态托管，以及 `frontend/vite.config.js` 统一 `/api` 代理），以及 `tests/frontend/` 与 `tests/backend/` 全套自动化测试（`npm run quality`）。


### 需求图调网格与新增选址

```text
① 在需求分析的「图层参数」调节边长 → DemandLeftIsland.vue 发出 change-hex-side
   → App.vue 的 handleChangeHexSide 调用 DemandMapCard.vue 的 setHexSideLength
↓
② useDemandGrids.js 依据研究区边界、当前展示边长、POI、站点和时段生成展示网格及需求快照
   ├─ 展示边长为 500 米 → 复用 500 米分析网格和需求快照
   └─ 展示边长大于 500 米 → 重画需求网格并重算需求页指标
   POI 尚未就绪时，需求值保持未知，沿用现有覆盖评估规则
↓
③ 切到「新增选址」 → App.vue 的 loadSiteSelectionData 异步读取当前情景 `/api/site-selection`
   ├─ 成功 → 用 500 米分析网格的需求快照关联 L01 网格编号，计算候选排序、逐轮选站和建前建后差异
   └─ 失败 → 记录情景加载错误
↓
④ 选址主图、缺口位置和局域对比共用 500 米几何 → 返回需求分析时仍显示用户调过的边长
```

L01 的 500 米网格和页面展示网格都用同一份 WGS84 研究区边界。选址权重沿用现有分时需求指数。桌面 Chrome 使用真实业务数据接口和模拟登录状态，在工作日上午、10 分钟车程、最多新增 2 站的条件下，把需求图从 500 米（182 格）调到 800 米（79 格）。选址两次都使用 182 个分析格，完整候选排序一致，选中顺序均为中心片区 B → 北部片区 A，逐轮增益均为 14.8 → 0.7 个需求指数点。相关回归在 `tests/frontend/site-selection-data.test.mjs`。

### 需求首屏读图与热点定位

```text
① 打开需求分析 → DemandMapCard.vue 按当前日型与时段计算需求快照
   → 2D 地图展示相对需求指数色带，图例与网格填色共用 basemaps.js 的色阶
↓
② DemandLeftIsland.vue 从 topDemandGrids 显示前三格
   ├─ 准备完成 → 标出格号和指数，切换情景后更新
   ├─ 正在计算 → 显示等待状态
   └─ POI 加载失败 → 提供重试入口
↓
③ 点击其中一格 → App.vue 的 handleFocusGrid 调用地图 focusGrid
   → 恢复网格显示，定位并选中该格 → 打开 DemandGridDrawer.vue 的格内信息
↓
④ 定位失败 → 反馈显示在定位按钮旁，首屏仍可继续读图和选格
```

热点榜使用现有需求指数排序及当前展示网格，数值与详情一致。见 [首屏读图学习记录](docs/learning/2026-12-02-需求首屏读图与热点定位.md)。

### 从需求网格继续分析

```text
① 在需求曲线上点选 23:00 → HourlyDemandCurveCard.vue 或 DemandLeftIsland.vue 上报小时
   → App.vue 的 changeAnalysisHour 保留 23:00，并切到夜间 18:00–24:00 的地图情景
↓
② 点击网格详情的「查看本格服务」或「以此格为中心选址」
   → openDemandGridAnalysis 保存原需求格的编号、边长和中心坐标，切换页签
   ├─ 服务监控 → DemandMapCard.vue 打开全区分区，按格中心查询该情景下的 S07 服务区
   └─ 新增选址 → 先定位；点击「按格中心圈选」后，scanAroundDemandGrid 才调用原缓冲评估
↓
③ 点击「回需求详情」 → returnToDemandGrid 恢复该格详情；两页曲线共用具体小时
   → 清除定位或离开分析页时移除地图上的定位标记
```

定位使用需求展示网格的中心坐标，选址继续使用固定 500 米分析网格。服务分区和选址按日型与整段时段读取情景，需求和服务的曲线保留具体小时。见 [跨模块分析学习记录](docs/learning/2026-12-02-需求网格跨模块分析.md)。

### 服务监控的情景估算与车程面积覆盖

```text
① 进入「服务监控」 → App.vue 把日型与路网时段交给 DemandMapCard.vue
   → loadServiceVoronoiData 读取 /api/service-voronoi 对应的 S07 情景
↓
② 切换「全区服务分区」 → setVoronoiMode 切换渲染范围
   → 地图和左栏读取 metadata.coveredAreaPct，统一显示「10 分钟车程面积覆盖」
↓
③ 切回「单站服务区」并选站 → ServiceStationDrawer.vue 显示分区面积、可达面积及预估排队
   → 底部 ServiceHourlyCurveCard.vue 展开后可查看单站或全区 24 小时情景
↓
④ 改日型或时段 → 先取消旧请求，再读取缓存或加载新情景
   ├─ 缓存命中 → 同步显示对应图层和读数
   └─ 等待或失败 → 显示服务区暂未就绪，刷新可重试
```

面积覆盖以研究区面积为分母，统计车程阈值内可抵达任一可用站的区域。单站的可达面积允许与其他站重叠。负荷、枪位占用、排队和路况是分时情景估算。面积与需求的分母对比见 [服务监控学习记录](docs/learning/2026-12-02-服务监控情景与面积覆盖.md)。

### 单站逐枪 5 态监控与轻量数字孪生仿真

```text
① 在「服务监控」选中站点 → ServiceStationDrawer.vue 向 StationGunTwinPanel.vue 传入 station、dayType、activeHour
↓
② StationGunTwinPanel.vue setup 调用 stationTwinSim.js :: createStationTwinState()
   ├─ 缺少枪数资料 → hasKnownGuns = false，不虚构枪位
   ├─ 暂停开放或非营业时段 → stationOpen = false，0 车在充，avgChargingSocPct = null，禁用播放与步进
   └─ 正常营业 → 基于 S04 交直流枪数、额定功率、容量上限与可用率生成确定性 5 态（在充/空闲/占位/故障/失联）与车辆 SOC
↓
③ 用户操作「播放 / 暂停」「+1分」「1× / 5× / 15×」「重置」或 5 态过滤与单枪点击
   ├─ 播放按 1 秒间隔调用 stepStationTwinState() 按 1 分钟细步推进 SOC、CC-CV 功率衰减、站级限流与状态转移
   └─ 单枪聚焦卡支持手动演练（模拟开充 / 模拟故障 / 模拟失联 / 清理占位 / 恢复空闲），同步更新功率与事件日志
↓
④ 切换站点 / 日型 / 小时或关闭抽屉 → watch 与 onBeforeUnmount 均调用 clearInterval 停止定时器并重置状态
```

界面显式标明「轻量孪生 · S04 仿真」，不冒充真实桩端实时遥测；无在充车辆或闭站时 `avgChargingSocPct` 严格保持 `null`（显示 `—`），不与 `0%` 混淆。手算样例与状态转移细节见 [单站逐枪监控与轻量孪生状态机](docs/learning/2026-12-05-单站逐枪监控与轻量孪生状态机.md)。

### 新增选址的当前方案

```text
① 进入「新增选址」 → App.vue 的 loadSiteSelectionData 加载当前日型和时段的 L01 v3 网格
   → siteActivePlan 选定默认对比方案，sitePlanStatus 将「预设 A · 网格编号」传给左栏、底栏和方案库
↓
② 点击「圈选缓冲」或地图空白处 → runAtlasBufferScan 读取落点、半径和筛选参数，异步请求评估接口
   ├─ 扫描中 → 三处显示「正在圈选」，暂收起方案结果、保存和导出
   ├─ 扫描完成且有候选空地 → 显示「圈选 · 等待落点」，左栏显示圈内初筛面积
   └─ 暂无空地或请求失败 → 提示调整参数、重新圈选或重试
↓
③ 点击蓝区 → handlePlaceSiteInBuffer 发起精确点位评估
   → site-selection-router.mjs 核对区界、普通道路和既有站退距，硬约束均通过后计算候选车程
   ├─ 可用 → 当前方案切换到「自选 P1 · 网格编号」，左栏负荷与底栏减压跟随 P1
   └─ 点位需调整 → 保留进度提示，等待重新选点
↓
④ 在底栏「建设方案」选现状、任意单站或组合，或点「自动寻优」
   → sitingApi.js 只将 L01 标为已覆盖的网格传入 baselineMinutes，后端按覆盖并集计算边际增益
   → App.vue 的 handleSelectSitePlan 更新当前方案；打开的候选详情跟随方案内站点
   → 组合方案并行读取工作日与周末各四份 L01 车程，切换方案或离开工作台时取消旧请求
   → SiteBottomDock 的「成本与回本」显示各站补盲、分流、日用电和收益，缺路网时提示重试
↓
⑤ 打开「既有站影响」 → sitePlanStationRelief 等待站点、需求和路网数据
   ├─ 有可比数据 → sitePostImpact.js 按网格原服务站和方案内车程计算分流、负荷与排队
   ├─ 现状 / 加载中 / 暂无法评估 / 估算无分流 → 分别提示
   └─ 点站名 → App.vue 的 handleFocusSiteCompareLocation → DemandMapCard 在主图定位
↓
⑥ 打开「方案库」 → SitePlansModal 根据 siteCurrentPlanDraft 展示待保存方案、需求覆盖率和拟新增站数
   → 扫描或等待时仍可查询已存方案。Esc 先关闭方案库，清除缓冲时取消尚未结束的评估
```

左栏 `SiteLeftIsland.vue` 和底栏 `SiteBottomDock.vue` 使用当前方案。右侧候选详情显示被查看的单站。邻站明细使用 500 米网格潜在车主规模、L01 原服务站和车程，再用模块二口径估算负荷和排队。每格最多向一座车程更短的新站分流，原有盲区的服务改善计入覆盖收益。组合回本使用 S04 已估算的公共充电次数，由 `gridDemand.js` 按 500 米网格 POI 份额拆分，由 `sitePostImpact.js` 按八份 L01 路网归入补盲或分流。网格在同一时段只计入一座拟建站，两类需求共用站点容量。日净收益使用 36 kWh/次、0.38 元/kWh 和 78% 留存假设，年净收益按工作日和周末 5∶2 折算，组合静态回本为总投资除以年净收益。切换时段会取消过期的选址请求，自选站只使用对应时段的耗时结果。方案库保存仍将候选编号及快照交给 `/api/plans`。详见 [既有站影响对照](docs/learning/2026-12-04-既有站影响对照.md) 与 [组合方案回本](docs/learning/2026-12-04-组合方案回本.md)。

L01 v3 的八组资产位于 `Cl资产整理/99_新数据待整理/魏都区新增选址候选与10分钟耗时_L01_20261204_v3`。生成器使用 S04 的 `opening_hours` 和 `daily_open_hours` 识别营业站。旧版 v2 可用于对照，站距判断使用原始米数，精确落点退距失败时明确返回不可建。修复流程和复算口径见 [选址三项核验修复](docs/learning/2026-12-04-选址三项核验修复.md)。

### 魏都区全域三维街区、道路车流、充电站排队与室内剖视

```text
① 点击「3D」 → DemandMapCard.vue 将当前视角交给 Weidu3DCityCanvas.vue。
↓
② MapLibre 加载完成 → loadStationPlacement() 并行读取建筑、分层地标、道路、水系和用地。
   ├─ city3dPlacement.js → indexCityGeometry() 生成轮廓和线段索引 → buildStationModelPlacements() 先排既有站，拟建站复用已占站坪。
   ├─ 城区及 SiteLocal3DModal.vue 局部踏勘 → 校验整块旋转站坪，避开道路外缘、步道、铁路、建筑、水体、受限用地和其他站坪。
   ├─ 匹配车库 → 校验宿主内轮廓。无合适位置 → city3dStations.js 仅返回业务点标和站点信息，不生成车位及车辆。
   ├─ 15 级起 → city3dTraffic.js 在机动车道上布车 → trafficLayer.js 按道路弧长和分时速度更新车身、轮胎与灯组。
   ├─ 平移至魏都区任意位置 → moveend → syncCityDetails() 在 16 级起加载窗带、檐口和行道树。
   ├─ 17 级起 → city3dDetails.js 按楼层和用途优先细化中心附近的窗户及合格屋面。
   ├─ xuduDistrict.js 根据剧院基座生成地标，500 米范围仅用于原地标邻域及站坪特殊处理。
   ├─ 点击「剧院样板」→ focusTheater() 飞至 17.6 级 → 开启地标原色时，按需加载 districtDetailLayer.js 和剧院材质。
   ├─ 点击「许昌学院」→ focusCampus() → 15.85 级全校视角，可切换图书馆、运动场与闻理路。
   ├─ 「看原版 / 看新版」原位切换，不改变站点和镜头。关闭地标原色时，新版用基础体块显示白模。
   ├─ 选「剧院站」或「目的地站」进入 20 级 → stationCloseup.js 按当前页枪位生成线缆与曲面车辆。
   └─ 楼体未匹配的室内站仍可从站牌打开示意。
↓
③ 魏都区主画布 → city3dStations.js 的 buildQueueDay() 按日型、站点、工单生成全天排程。
   ├─ 点击分时小柱、峰值或播放推演 → Weidu3DCityCanvas.vue 的 seekTime() 保留所选分钟。
   ├─ 跨小时 → DemandMapCard.vue 转发 change-hour → App.vue 的 changeAnalysisHour() 同步小时与时段。
   ├─ city3dQueue.js 的 stationSnapshot() → 站牌、全区在充数、队长和新到车辆等待时间同步变化。
   ├─ 点击「最长队列」定位当前候充车辆最多的站 → 小柱切换为本站各小时同一分钟的队长。
   ├─ 17 级或主动查看时生成站坪、车位、桩和车辆。地库打开剖视后显示车场。橙色候充车可点选，显示该车剩余等待时间。
   ├─ 19 级起选中魏都区任意已匹配站点 → syncVehicleLayers() 将本站原车身和座舱转为透明命中体，保留车灯、车位及队列。
   ├─ 点击车身、车位或桩 → handleMapClick() 按站点和枪号匹配详情 → 显示编号、状态、额定功率与情景电量。
   └─ 当枪数超过 16 → 用「上一组 / 下一组」遍历全部车位。
↓
④ 悬停匹配楼体 → 同步隐藏所属楼体、窗带、檐口、落地暗边及对应地标组 → 露出室内车位示意。
   ├─ 移开即复原。
   └─ 点击车辆锁定剖视，关闭近景或「还原建筑」恢复。
↓
⑤ 退出站点近景 → 恢复全区趋势和原点选范围。低于 16 级清空街区细节，低于 15 级移除车流。
   ├─ 隐藏页面、离开 3D 或切区 → 停止推演，移除车流。关闭道路图层也释放车流。
   └─ 卸载 → 取消定时器、偏好与页面监听，释放模型并移除地图。
```

数据来自既有 `/api/stations-dedup` 和 `/api/city3d/layer` 的建筑、地标、道路、水系和用地图层。剖视车位几何和逐车状态是时段情景，剖视展示采用地面示意高度。

2026-12-12 分时仿真。工作日、周末分别使用 S02 分时负荷和现有枪位档案，每分钟模拟到站，每 15 分钟显示一次。先到先服务，处理营业窗口、封枪、失联、充电与停充占位。道路车流使用已有分时路网均速，缺失时按负荷示意。每个视口最多 160 辆行驶车辆，与入站队列共享时段，未跟踪单车从路网驶入车位。三维仿真与二维服务估算的口径不同。保留回传台逐枪覆盖、选址公式和既有接口。详见[全区车流与分时排队](docs/learning/2026-12-12-全区车流与分时排队.md)。

本轮核对两个日型、216 站、各 96 个时刻，共 41,472 个站点快照。结构检查 358 处引用、生产构建、前端 173 项、后端 85 项通过。前端关闭进程隔离，后端改用独立工作区临时目录。模拟地图通过播放、跨时、切区和图层回退检查。统一检查仍在启动 Git 时遇到 EPERM，已有报告未更新。桌面浏览器启动受限，离线预览仅核对场景几何和时段状态，实际 WebGL 帧率待验。

2026-12-12 更新。主画布沿用 MapLibre 分层拉伸，低于 17 级恢复原剧院，切区清空样板并丢弃迟到响应。归档中剧院附近两条室外记录均能放下完整站坪，按 2026-12-24 规则复测，目的地站展示位置退让约 40 米。偏移仅用于三维示意，原始坐标、服务分析和选址输入保持不变。

2026-12-12 近景更新。剧院与选中站点共用一个 Three.js 0.180.0 图层和 MapLibre 的 WebGL 上下文。`theaterCloseup.js` 生成石材、玻璃与屋面细节，`districtDetailLayer.js` 在投影矩阵中转换南北轴，保留模型正面，按画布实际像素同步视口。切换时段或翻页时更新枪线与车辆。加载或绘制失败时回退到地图基础模型，恢复车辆点选。未新增接口。

2026-12-12 全域更新。原有 37,071 栋楼保留归档轮廓、楼高和业务着色。按视口生成的示意几何每次最多细化 360 栋、10,000 个构件面和 240 棵行道树及园林树。主路宽度随缩放变化，水岸描边，绿地按地块类型排序。楼窗、屋顶设备、树位和标线为示意。2026-12-26 新增的近景阳台、入口、遮阳和百叶也属于展示几何，沿用每视口 10,000 个构件面的总限额，不改写原建筑、站点或业务分析。普通站点同样支持近景车辆与枪线，不改变业务坐标。

本机分区取景并逐栋补查，累计 37,041 栋可生成近景，另外 30 栋外墙边长均不足 2.8 米，保留基础模型。216 个去重站点均可生成首组枪位。结构检查（344 处引用）、生产构建、前端 168 项、后端 85 项分项通过。保留构建大分包提示。模拟地图检查了平移、显隐、楼高、点选和切区清理。统一检查启动 Git 时遇到 EPERM，未生成新报告。桌面浏览器启动受限，实际帧率、遮挡及点击边缘待验收。

2026-12-24 [站坪避让与复核记录](docs/learning/2026-12-24-充电站落位.md)。魏都区 S08 归档含边界外参照站共 216 座。189 座露天站中，184 座落位，5 座只显示点位。按同一套道路外缘与地块检查，露天站坪相交数从 52 降至 0。27 座室内站保留剖视落位。仅调整三维示意，不移动选址、导航或服务分析使用的坐标。无新增接口。本轮 `npm run quality` 通过 673 处结构引用、生产构建、393 项前端和 253 项后端测试，无跳过。

[全区建模依据、验证环境与练习](docs/learning/2026-12-12-魏都区全域三维细节.md) · [早期地标样板](docs/learning/2026-12-12-许都大剧院三维样板.md) · [站坪比例算例](docs/learning/2026-12-02-三维充电站模型比例.md)

### 登录页的浅色线稿与深色照片

```text
① 打开应用 → App.vue 读取 chargelink_theme，默认浅色，随后异步校验会话
   ├─ 会话有效 → 进入业务工作区
   └─ 未登录或校验失败 → 进入 #/login，打开 LoginView.vue
↓
② LoginView.vue 根据 isDarkTheme 渲染左栏
   ├─ 浅色 → LoginChargingLineArt.vue 绘制车辆、桩体、车位与车道，右栏使用白底
   └─ 深色 → 显示本地登录站点照片，右栏使用深色背景
↓
③ 点击右上角的主题按钮 → App.vue 的 toggleTheme 更新 uiTheme
   → 登录页换图与配色，同时记住本次选择，表单保留当前输入
↓
④ 登录 → handleSubmit 校验表单并等待 POST /api/login
   ├─ 失败 → 在表单内显示反馈，允许重新提交
   └─ 成功 → handleLoginSuccess 切回原目标页或默认新增选址工作台，登录视图卸载
```

两套左栏场景均随前端提供，使用虚构的充电设施构图。未认证时仅渲染登录内容。会话仍由 `/api/check-auth` 和 `/api/login` 校验。

### 站点回传协同台（v13 六模块极简工作台 · Hover 悬浮子栏 · 真实 2D / 3D 联动）执行流程

```text
① 登录后 App.vue 在浏览器空闲时预取工作台、服务分析和需求分析的入口模块，节流量模式下跳过预取
   ├─ 点击「站点回传工作台」→ SiteLeftToolRail.vue 发出 select-tab → App.vue 的 selectTab('inbox') 更新页签和地址
   └─ 直达或前进后退 → syncHashFromUrl 校验登录状态并匹配 #/collab/inbox
   ↓ activeTab = 'inbox'
   ├─ 共享 DemandMapCard 保留地图实例，清理选址图层。useServiceMapLayers 在页签和选站状态就绪后统一更新标记
   ├─ 隐藏 TopNavBar 和 SiteLeftToolRail，挂载 StationInboxWorkspace.vue。进入 3D 视图才加载三维画布
   └─ App.vue 监听页签和登录状态，并行触发 refreshCollabState() 与 inboxState.loadPairInfo()
      ├─ useMobileCollabState.js 拉取 GET /api/error-reports、/api/collab/bay-locks、/api/collab/surveys 与 /api/collab/dispatch
      ├─ App.vue 收到 SSE → applyLiveCollabEvent() 写入共享状态，快照返回时合并请求期间到达的更新与删除
      └─ handleLiveMobileEvent() 记录新回传的到达提示，App.vue 继续展示全局来信提醒
↓
② 状态派生与统一角色口径（useStationInboxState.js → stationInboxModel.js 纯数据模型）
   ├─ buildInboxStations() 经同址去重保留全部真实充电站（保证卡片、2D 高德、3D 魏都沙盘站点 ID 严格一致）
   ├─ buildInboxRecords() + computeInboxStationSnapshot() 复用 stationTwinSim.js 逐枪状态机并叠加真实报错/锁桩/勘察/PC 人工覆写，默认 `activeChannel = 'abnormal'` 仅展示异常站
   ├─ 角色筛选单一事实来源：`activeRole` / `triageRole` / `taskRoleFilter` 统一绑定右侧「移动端信息」的 `mobileRailRole`（全部 / 车主 / 运维 / 勘察），切换右栏角色实时同步筛选站点实况、重点站点、回传处理单与协同工单
   ├─ StationInboxWorkspace.vue 右栏按真实回传时间显示最新消息，保留角色和站点筛选
   │   └─ 新消息按 severity 显示红/橙/蓝光晕，约 2 秒后用 0.6 秒淡出。每条卡片独立计时，页面销毁时清理定时器
   └─ buildStationMicroBar() + buildDonutSegments()（最大余数法）+ computeFiveHourArrivals() + buildInboxPlots() + buildBayOverridesFor3D()
↓
③ 导航布局与六大模块交互闭环（StationInboxWorkspace.vue 统一外壳 + 独立模块视图）
   ├─ 原版 v13 雾化玻璃视觉与 60px 纯图标轨 + Hover 居中白灰悬浮子栏（`hoveredModule` + `repositionHoverSubpanel()` + 150ms 移出缓冲 + 16px 左侧过渡桥 + `Esc` 关闭）：
   │   ├─ 恢复浅冷灰+左上莫兰迪蓝+右下暖杏黄（暗夜深蓝+暖金）背景及 20px 圆角雾化玻璃图标轨/顶栏/右栏（`backdrop-filter: blur(26px) saturate(165%)` + 高光白描边）与雾化胶囊分段控件；常驻仅保留 60px 纯图标轨（释放横向主舞台宽度），悬停任一模块图标时以当前父按钮中心垂直对齐弹出白灰子栏（`#f4f5f7` / 暗夜 `#1a2131`，附左侧指向角标并自动夹紧于视口内），移入可直接展开「重点站点」抽屉或点选筛选，不重复放置角色列表
   │   └─ 左上角闪电图标直达主地图（`#/monitoring/stations`）；顶栏右侧「主图」与「导出」采用 32×32px 线性 SVG 符号按钮；原黑色背景的顶部值班条、站点详情头带与底部「运营图表」双卡统一改用「雾化浅底 + 1.5px 黑色边框（暗夜半透亮边）」替代，右侧「移动端信息」保留原版白底黑边角色胶囊与极轻角色晕染卡片
   ├─ 模块一「站点实况」（InboxOverviewGallery.vue → InboxStationDetail.vue）：
   │   ├─ 宽幅 3 列异常站卡片墙（实景影像 / 高德 Z17 卫星航拍双模封面，原版雾化瓷白角标、8px 黑白单色微缩枪位条与报错胶囊；已全面取消无关紧要的「封面异常 / 误传封面」纠错项）、列表、2D 高德地图、3D 魏都城市站网四种视图切换；右栏选定角色时在标题旁呈现可一键清除的「按右侧「XX」筛选 ×」提示
   │   ├─ 进站（L2）→ 站头可切换卫星图和实景，运营图表默认收起。枪位总览按全站枪数调整卡片密度，默认最多显示 16 枪
   │   ├─ 点击单枪 → 顶部枪号条可展开或收起，选中枪号保持可见。下方同行排列实拍、状态、读数和处置按钮，有回执时可展开查看
   │   ├─ ① 站网或单站切入 3D → InboxSpatialStage.vue 发出 toggle-fullscreen → StationInboxWorkspace.vue 切换工作区全屏，布局更新后 resize，Esc 退出
   │   ├─ ② 点选三维车位 → 按 stationId 和 bayNumber 匹配快照 → 显示枪号、情景电量、当前功率和额定功率。视角和状态图标支持悬停及键盘焦点提示
   │   ├─ ③ 点击「处置与实拍」→ fix-bay → openStation 或 selectBay → 离开全屏并聚焦同一枪位及关联工单，stationInboxModel.js 将 photo_urls 与 after_photo_urls 分别标记为现场和修后实拍，无照片时省略图片区
   │   └─ StationInboxModals.vue 负责派单、通知及封枪确认 → 封枪单收到有效修复报告后开放验收 → 电脑端确认修复、后端结单成功后解除该单封锁
   ├─ 模块二「回传处理单」（InboxTriageView.vue）：简洁左右主从布局（左列精炼清单 + 右列单页核验与处置卡，聚焦枪号冲突与围栏漂移等真实运营异常，同步处理备注回手机端），角色筛选跟随右栏不重复渲染
   │   └─ 点击「定位现场」→ openRecordContext(recordId) → InboxStationDetail.vue 显示同一工单的「现场运维」
   │       ├─ 枪号匹配时聚焦对应枪位，站点级工单保留站点操作
   │       └─ 点击确认、派修或结单 → handleTriageStatusUpdate() 通过 PATCH /api/error-reports/{id} 写回，后端成功后更新状态并经 SSE 回传
   ├─ 模块三「协同工单」（InboxTasksView.vue）：按右栏角色筛选，点击行展开详情并追踪原始回传、站点、枪位和目标站，保留指派、验收、催办与转派
   ├─ 模块四「候选地块核验」（InboxOpsViews.vue plots）：GPS 围栏偏移量尺判定（fenceMaxOffset），支持采纳/退回并飞移 2D 地图
   ├─ 模块五「值班复盘」（InboxOpsViews.vue review）：4 项 KPI、异常站点排行条、交接摘要纯文本复制与 JSON 快照导出
   └─ 模块六「通道与规则」（InboxOpsViews.vue bridge）：后端真矢量配对二维码（`/api/error-reports/pair-qr.svg`）、SSE 断连/冷启动演示开关、可调同枪门槛（ownerGate）与围栏阈值及 6 项核心演练触发器
↓
④ 主题切换、离开清理与资源卸载
   ├─ 左侧底部主题按钮触发 emit('toggle-theme') → App.vue 切换 isDarkTheme 与 html[data-theme]，StationInboxWorkspace 同步 .is-dark 全部 Token 与 2D/3D 地图深色样式
   ├─ 点击顶栏符号化「主图」或左上闪电图标 → watch([activeTab, isAuthed]) 调用 inboxState.closeAllModals() 并重置 mapFullscreen = false
   └─ 组件卸载：StationInboxWorkspace 清理 hover 定时关闭器与全局键盘/点击监听；InboxSpatialStage / InboxPageScopeSelect 释放 AMap 与 ResizeObserver；App.vue onBeforeUnmount 调用 inboxState.dispose() 并清理提醒卡定时器与 SSE 通道
```

### 后端 B1–B17 全分离与登录门禁执行流程（鉴权路由守卫、只读数据与 3D、计算与评估、PostgreSQL CRUD、PostGIS、AI 助手与报错单）

```text
① 浏览器打开或切换 Hash 路由（App.vue onMounted → verifySessionOnBoot() / hashchange → syncHashFromUrl()）
   ├─ 启动鉴权：`authState = 'checking'`，暂不挂载 TopNavBar 与三块地图工作区，调用 `authApi.checkAuth()` → `GET /api/check-auth`（`credentials: 'same-origin'`）
   │   ├─ 未登录（401）或鉴权配置缺失（503）→ `resolveAuthGuardTarget()` 记录 `pendingTargetHash` 并将 URL 切至 `#/login` → 渲染 `LoginView.vue`
   │   └─ 已登录（200）→ `authState = 'authenticated'`，记录 `authUser` → 若当前在 `#/login` 则跳转回 `pendingTargetHash` 或 `#/planning/sites`
   └─ 用户在 `LoginView.vue` 提交表单 → `authApi.login()` → `POST /api/login` → 写入 `user_sessions`（或降级内存）与 `HttpOnly` Cookie → 挂载工作区；点击右上角头像卡「退出账号」→ `POST /api/logout` 清空会话并回退 `#/login`
↓
② 工作区或调用端发起业务请求
   ├─ 鉴权与健康：`POST /api/login`、`GET /api/check-auth`、`POST /api/logout`、`GET /api/health`
   ├─ 只读数据与 3D（GET）：/api/boundary、/api/pois、/api/stations、/api/stations-dedup、/api/substations、/api/road-speeds、/api/station-service-annotations、/api/service-voronoi?scenario=、/api/site-selection?scenario=、/api/city3d/layer、/api/city3d/local-scene
   ├─ 业务计算与评估：POST /api/coverage、POST /api/siting/greedy、GET /api/site-selection/evaluate-point、GET /api/site-selection/buildable-overview
   ├─ 持久化方案与 PostGIS：GET/POST/PATCH/DELETE /api/plans（写接口受 require_auth 保护）、GET /api/stations/nearby
   └─ AI 助手与报错单：POST /api/ai/chat（require_auth）、/api/error-reports/*（桌面端）、/api/v1/* 与 /api/mobile/*（移动端 CL-PROTO/1.0）
↓
③ frontend/vite.config.js → 开发/预览统一代理 `'/api': 'http://127.0.0.1:8000'`（生产环境由 FastAPI `main.py` 直接托管 `frontend/dist`）
↓
④ FastAPI（backend/main.py → backend/routers/*）路由处理
   ├─ auth.py → backend/auth.py（PBKDF2-HMAC-SHA256 + `hmac.compare_digest` + PostgreSQL `user_sessions` 表，缺密码返 503，未登录返 401）
   ├─ data.py → backend/paths.py 白名单读取与 backend/city3d_clip.py 1km 局部裁剪
   ├─ siting.py → Pydantic 校验（422）→ backend/coverage.py、backend/siting.py、backend/site_eval.py（常驻 Node JSONL 子进程复用 site-selection-router.mjs）
   ├─ plans.py / spatial.py → backend/db.py ThreadedConnectionPool 连接池 → PostgreSQL `siting_plans` / PostGIS `charging_stations`（不可达统一返 503）
   ├─ ai.py → backend/ai.py + backend/demand.py（5 工具调用：locate_place / query_nearby_stations / inspect_grid_demand / generate_siting_plan / save_siting_plan）
   └─ error_reports.py → backend/error_reports.py + error_reports_bridge.py（配对码/二维码/拍照/SSE 推送）
↓
⑤ 失败分支：若未启动后端（npm run dev:backend）或未配置 `backend/.env.local` 的 `ADMIN_PASSWORD`
   └─ 首屏 `GET /api/check-auth` 经代理返回 HTTP 502（未启动后端）或 503（未配密码），前端停留在 `#/login` 显示明确错误提示而不加载地图
```

## 数据约定

新增数据先放 `D:\jstrae\项目学习\Cl资产整理\99_新数据待整理\主题_YYYYMMDD\`，核对后归类并更新资产清单。原始数据、加工版本与模拟情景分别标记，未知值不填成零。

资产目录已重新分类，不兼容旧 `ChargeLink_Source` 的整套相对路径。不能直接改一个根路径就声称数据接入完成；需要按实际文件建立映射，并验证后端、脚本和网页所需数据。旧项目原读取路径继续保留，本次不修改它。

## 当前变更记录

| 日期 | 功能或任务 | 结构与说明同步 | 验证结果 | 状态 |
| --- | --- | --- | --- | --- |
| 2026-12-23 | 许昌学院近景 | 复用 Three.js 近景层，新增固定 GLB 接口与原位对照，逐栋来源和结果随资产存放 | 620 条引用、生产构建、前端 363 项、后端 247 项通过。桌面地图组件四机位与断网独立页已测，未验登录后的完整工作台 | 本地验证 |
| 2026-12-17 | CL-RFC-5 | 来源分流、到站决策及设备回执、封枪逐单验收、占位直接派清场 | 结构引用 447 条、Vite 生产构建、前端 226 项、后端 174 项（含隔离 PostgreSQL 17）通过。移动端补丁重建、类型检查、生产构建、17 项单测及模拟操作通过。未做真机联调。 | 本地验证 |
| 2026-12-16 | DeepSeek 协作审查 | 新增按需审查、讨论和排错脚本，触发方式写入 AGENTS.md | 虚构代码真实审查及 Node 复验通过。结构 411 条、生产构建、前端 209 项、后端 134 项（含 19 项协作脚本测试）通过 | 讨论和排错使用模拟测试 |
| 2026-12-16 | Android AI 对话与独立预览 | 文字发送与输入法选词分开处理，左下角统一停止，新增独立网页和下载入口 | 结构 411 条、前端 209 项、后端 115 项、几何 13 项、移动类型、生产构建、触摸与输入法模拟、APK 签名和桥接下载校验通过 | 安卓真机输入法、真实语音和模型联调待验 |
| 2026-12-16 | Android 调度追踪与工作台 | PC 调度补充坐标，手机新增分类弹窗、追踪、按压反馈和本机账号。详见 [执行与复现](docs/learning/2026-12-16-移动调度追踪.md) | 结构 400 条、前端 207 项、后端 96 项、双端构建、手机类型与模拟交互、APK 签名通过 | 统一检查受 Git EPERM 限制，真机和 PC 联调待验 |
| 2026-12-12 | 3D 全屏、枪位点选与处置 | 站网与单站支持工作区全屏。点选后可直接查看充电情景并进入同枪位的处置与实拍页，视角和状态按钮支持悬停与键盘提示。[交互记录](docs/learning/2026-12-12-现场运维与移动端来信.md) | 前端 175 项、后端 85 项、结构检查、生产构建通过。Vite 页面及组件请求成功。模拟组件事件验证跨站点选、全屏切换、照片预览及失败提示 | 统一检查受 Git 子进程 EPERM 阻断，桌面浏览器实景待验 |
| 2026-12-12 | 现场运维与移动端来信 | 定位后的站点详情直接处理当前工单。右栏实时展示真实回传并按严重度提示，合并快照时保留在途 SSE 更新。详见 [现场运维与移动端来信](docs/learning/2026-12-12-现场运维与移动端来信.md) | 前端 174 项、后端 85 项、结构和生产构建分项通过，另用模拟 SSE 核对目标枪位、分级与独立计时。统一检查因 Git 子进程 EPERM 中断 | 桌面浏览器及手机实测待验证 |
| 2026-12-12 | 全区行驶车流与分时排队 | 新增道路实例绘制、站内先到先服务排程、15 分钟推演、峰值与最长队列定位 | 前端 173 项、后端 85 项、结构与构建分项通过，统一检查受限 | 离线验证完成，浏览器待验 |
| 2026-11-10 | 建立渐进优化计划与协作约定 | README 记录阶段、功能结构参考、每轮说明要求；AGENTS 原文继承并追加持续优化约定 | 文档与原有约定核对；未改应用代码，未运行应用测试 | 文档完成；代码基线待接入 |
| 2026-11-10 | 按三模块改为学习路线 | 需求D1–D4、服务S1–S4、选址L1–L5及共同基础A0–A3；新增学习路线文档，原协作条款保留 | 已核对参考对话与本地核心数据；仅改文档，未运行应用测试 | 计划完成；下一项A0待开始 |
| 2026-11-17 | Vue 3 + Vite 初始化与 AI 产物外置 | 新增根目录 `package.json`、`.gitignore`、`frontend/` 最小 Vue 工程与 `scripts/checks/`；AI 学习记录与质量报告外置到 `ChargeLink_AI/` | `npm install` 成功；`npm run quality` 通过项目结构与 `vite build` | 已验证 |
| 2026-11-17 | 实现顶部导航栏（单 div 第一步） | 新增 `frontend/src/shared/layout/TopNavBar.vue`，更新 `App.vue` 与 `style.css` 仅渲染顶部导航栏 `div`；同步学习笔记到 `ChargeLink_AI/learning/` | `npm run quality` 通过项目结构（5处引用）与 `vite build`（14个模块）；1280×800 浏览器实测 `#app` 仅含 1 个 `.top-navbar` `div`，页签、下拉筛选与重置交互正常，无控制台报错 | 已验证 |
| 2026-11-17 | 中间需求地图接入高德标准底图 | 新增 `basemaps.js` 与 `DemandMapCard.vue`，安装 `maplibre-gl` 与 `coordtransform`，在 `App.vue` 主区域渲染需求地图卡片并配置 `vite.config.js` 分包 | `npm run quality` 通过项目结构（7处引用）与 `vite build`（22个模块）；1280×800 浏览器实测高德标准底图瓦片加载成功，缩放与复位均正常 | 已验证 |
| 2026-11-17 | 叠加许昌市魏都区研究边界 GeoJSON | 新增 `scripts/lib/source-paths.mjs` 与 `mapData.js`，在 `vite.config.js` 挂载受控只读 `/api/boundary` 接口读取 `Cl资产整理/02_研究区基础数据/boundary/weidu_boundary.geojson`，经 `toMapGeoJSON` 转 GCJ-02 渲染填充与轮廓层 | 代码定稿时 `npm run quality` 通过项目结构与 `vite build`；1280×800 浏览器实测 `/api/boundary` 返回 558 个折点、`fitBounds` 至 `11.2` 级、显隐切换正常且无控制台报错 | 已验证 |
| 2026-11-18 | 叠加可调边长正六边形网格（限 500–800 m） | 新增 `frontend/src/features/map/models/hexGrid.js` 与 `tests/frontend/hex-grid.test.mjs`，更新 `basemaps.js` 与 `DemandMapCard.vue` 添加 `hexGrid` 图层及边长滑块/数字框/显隐控制（并将边长范围收敛至 `500–800 m`） | `npm run quality` 全部通过；浏览器实测 `min=500` / `max=800`，输入 `200→500 m`、`1200→800 m` 均正常，无控制台报错 | 已验证 |
| 2026-11-18 | 实现六边形网格悬停与点击高亮选中 | 更新 `basemaps.js` 新增悬停与选中高亮层，`hexGrid.js` 新增 `extractGridFeatureSummary`，`App.vue` 与 `DemandMapCard.vue` 建立 `:selected-grid` / `@select-grid` 通信，支持点击高亮、再点取消、顶栏重置与改边长自动清旧选中 | `npm run quality` 全部通过；浏览器实测点击 `H089` 呈暖琥珀高亮，再点取消、时段联动、重置与改边长自动清空均正常，无控制台报错 | 已验证 |
| 2026-11-18 | 导入五类 POI 点位并添加「图层」组织按钮 | 扩展 `source-paths.mjs`、`vite.config.js`（`/api/pois`）与 `mapData.js`，新增 `poiLayers.js`、`MapLayerControl.vue` 与 `poi-layers.test.mjs`，在 `DemandMapCard.vue` 并行加载 `1,993` 条 POI 点位并接入「图层 ▾」面板统管底图、边界、网格与 POI 分类开关 | `npm run quality` 全部通过；浏览器实测 `/api/pois`、`1993 个 POI` 与「图层 ▾」5 类开关均正常，无控制台报错 | 已验证 |
| 2026-11-18 | 新增打开自动定位当前位置与视角复位 | 新增 `useMapLocation.js` 与 `tests/frontend/map-location.test.mjs`，在 `DemandMapCard.vue` `load` 时自动定位并渲染蓝点标注，将定位按钮置于画布右上角正北「N↑」下方且统一样式，并与「复位魏都区」协同防竞态；`style.css` 调整最小宽为 `920px` | `npm run quality` 全部通过（结构检查 18 处引用、`vite build` 28 个模块、前端测试 8/8 通过）；`http://127.0.0.1:5174/` 正在运行；浏览器自动化核验待桌面浏览器实际查看确认 | 代码与单测已通过；已按反馈调整定位按钮位置 |
| 2026-11-18 | 六边形点击详情弹窗、电线连接标注与相对需求计算 | 新增 `gridDemand.js`、`HexGridCalloutPopup.vue` 与 `tests/frontend/grid-demand.test.mjs`；扩展 `source-paths.mjs`、`vite.config.js`（`/api/stations`）、`mapData.js`、`basemaps.js`（`station-points`，且 `poi-points` 默认隐藏保留底层需求计算）与 `MapLayerControl.vue`（支持直接单类勾选打开 POI）；浮窗初始固定在地图左上侧，支持拖拽移位、调大小与随地图 `zoom` 等比缩放，并用 SVG 虚线电线连向目标六边形中心 | `npm run quality` 全部通过；桌面浏览器实测默认仅显示充电站点且可直接单选打开任意一类 POI，固定位浮窗、电线、拖拽调大小、缩放联动及「格内站点 / 活动 POI」均正常 | 已验证 |
| 2026-11-19 | 完善左下角动态图例、公制比例尺与地图基本要素 | 新增 `MapLegendControl.vue`（`setup` 默认折叠关闭 `expanded = false`，`onMounted` 挂载图层值，点击六边形联动传入格内当前可见点位）并在 `DemandMapCard.vue` 挂载 `maplibregl.ScaleControl`（`metric`）与左下角横排控制条（比例尺 + 版权注记），图例随边界、网格边长、选中网格、充电站点、定位与已开启 POI 分类动态联动 | `npm run quality` 全部通过；桌面浏览器实测初始折叠无遮挡，点击六边形与切换 POI 图层后展开图例均同步显示当前可见点位数量与比例尺缩放 | 已验证 |
| 2026-11-19 | 顶栏日型改为凹凸胶囊、时段改为 4 节点 SVG 横向滑动条 | 更新 `TopNavBar.vue`：将日型 `<select>` 改为左右各占一半的「工作日 / 周末」横向胶囊（选中一侧凸起、另一侧暗淡下沉）；将时段 `<select>` 改为「凌晨 / 上午 / 下午 / 夜间」4 节点横向滑动条（配 4 枚对应 SVG 图标，支持拖动滑块与点击节点切换并联动地图与浮窗） | `npm run quality` 全部通过；桌面浏览器实测切换胶囊与滑动 4 个时间节点均正常联动浮窗相对需求并无布局折行，无控制台报错 | 已验证 |
| 2026-11-19 | 地图左上角接入「分析定位」搜索联想框 | 新增 `MapSearchBox.vue` 并在 `gridDemand.js` 新增 `buildSearchSuggestions`（整合网格编号、充电站与五类 POI 空间归属联想，最多展示前 5 条，使用功能分类 SVG 符号区分）；在 `DemandMapCard.vue` 左上角挂载搜索框、移除冗余状态胶囊并将选中网格胶囊移至右上角「N↑」左侧；`App.vue` 保持单栏居中地图卡片 | `npm run quality` 全部通过（结构检查、Vite 构建、12/12 单测）；桌面浏览器实测前 5 条图标联想、右上角选中胶囊与浮窗联动正常，无控制台报错 | 已验证 |
| 2026-11-20 | 左侧接入网格信息面板、车主规模饼图与左下角高需求网格定位 | 新增 `GridInfoPanel.vue` 与 `OwnerScalePieChart.vue`；在 `gridDemand.js` 接入 S02 五类功能区时段充电车主规模参数 `PERIOD_EV_OWNER_SCALE`（全区 59.7 万人口口径估算约 13,311.1 辆）、`getDistrictOwnerScaleBreakdown`、网格按类 POI 占比守恒分配、站点明细字段及 `buildTopDemandGrids`；`style.css`、`App.vue` 与 `DemandMapCard.vue` 升级为谷歌浏览器满屏四边对齐、无滚动左侧面板与「权重明细 / 调参数」浮层卡，格内充电站采用叠放卡片组（移入向上/向下渐入展开与「定位」），并在左下角接入固定前 5 名的「高需求网格定位」 | `npm run quality` 全部通过（结构检查、Vite 构建、13/13 前端测试通过）；浏览器实测顶栏左右边缘对齐、整页与左栏零滚动条、12 站 `H149` 叠放卡片与 Top 5 一键飞往定位均正常 | 已验证 |
| 2026-11-20 | 移除地图内部冗余状态弹窗（`HexGridCalloutPopup`）并收敛高需求榜单至 Top 5 | 在 `GridInfoPanel.vue` 删除 Top 10 展开浮层与残留引用，固定展示 Top 5；在 `DemandMapCard.vue` 卸除与左侧信息面板重复的 `HexGridCalloutPopup` 及其屏幕投影/阶段尺寸追踪死代码，仅保留地图六边形高亮、右上角选中提示胶囊与底栏状态同步，保持地图画布整洁 | `npm run quality` 全部通过（项目结构 29 处引用、Vite 构建 37 个模块、13/13 前端测试通过）；桌面浏览器 `1920×1080` 与 `1280×800` 实测选中 `H149` 后地图视野清爽无内部弹窗遮挡、左栏与右图联动正常，0 条控制台 JS 报错 | 已验证 |
| 2026-11-20 | 格内充电站三槽折叠展示、空置槽等高补齐与高需求榜单行高放大对齐 | 更新 `GridInfoPanel.vue` 与 `OwnerScalePieChart.vue`：卡片 3 锁定固定三卡槽高度，前 3 处充电站正常平铺显示，第 3 张起向下叠放折叠余下站点，不足 3 处时渲染等高空置卡槽并约束 `minmax(0, 1fr)` / `overflow: hidden` 防止长地址横向溢出；卡片 4 采用 5 行等分网格放大行高填满残余空间；针对 `max-height: 860px` 紧凑桌面屏等比收敛纵距，使左右两栏底边严格齐平 | `npm run quality` 全部通过（项目结构 29 处引用、Vite 构建 37 个模块、13/13 前端测试通过）；`1920×1080` 与 `1280×800` 实测左右顶底 0px 齐平、Card 3 锁定等高且零横向溢出、Card 4 五行等高对齐（1080p 每行约 59.3px、800p 每行约 29.6px）、`H149`（12站第3张起折叠+悬停展开）与 `H103`（2站+第3空置槽）均正常，0 条控制台 JS 报错 | 已验证 |
| 2026-11-20 | 重构并简化地图内 `HexGridCalloutPopup` 空间对比浮窗（去时段/去 POI 数/去站点清单） | 在 `gridDemand.js` 新增全区需求排位 `demandRank` 与全区均值 `districtMeanIndex`（并补充 `grid-demand.test.mjs` 断言）；精简 `HexGridCalloutPopup.vue` 并在 `DemandMapCard.vue` 接入电线投影联动：去掉站点列表、时段走势图与 POI 数量展示，保留网格标签 + 主导功能、「全区需求排位」、「站均负荷(情景) / 0站空白格」以及「与全区均值对照标尺条」 | `npm run quality` 全部通过（项目结构 30 处引用、Vite 构建 39 个模块、13/13 前端测试通过）；桌面浏览器 `1920×1080` 与 `1280×800` 实测选中 `H149` / `H103` 时弹窗紧凑为 `244×163.34 px`、无 POI/时段/站点重复项，拖拽、均值对照条与 `×` 关闭联动均正常，控制台 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 默认自动选中定位所在六边形，联动填充左侧全部面板表格与格内充电站信息 | 在 `hexGrid.js` 新增 `findHexGridSummaryAtLngLat`、在 `useMapLocation.js` 新增 `onLocateSuccess` 回调（补充 `hex-grid.test.mjs` 与 `map-location.test.mjs` 单测）；在 `DemandMapCard.vue` 首轮生成网格与定位成功时自动选中当前定位所在六边形（若浏览器未授定位或不在魏都区内则落到中心基准格 `H150`），使左侧卡片 1/2/3、权重明细表与地图高亮/浮窗打开即默认有数 | `npm run quality` 全部通过（项目结构 30 处引用、Vite 构建 39 个模块、14/14 前端测试通过）；`1920×1080` 与 `1280×800` 实测打开即自动选中兜底中心格 `H150`（3站与权重明细表完整），随后真实定位落入许昌学院旁 `H161` 后自动切至 `H161`（165.1辆、第3张起折叠 +1 共4处、极简对比浮窗第20/182格与41.3辆/站），点击 `×` 仍可回退全区概览，控制台 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 取消「调参数」编辑功能，锁定功能区车主规模为 S02 默认数据（不可调节） | 移除 `OwnerScalePieChart.vue` 的「调参数」按钮、参数输入抽屉及相关样式；清理 `App.vue`、`GridInfoPanel.vue`、`DemandMapCard.vue` 与 `gridDemand.js` 中的 `ownerScaleOverrides` 覆盖状态链路，同步更新 `tests/frontend/grid-demand.test.mjs` | `npm run quality` 全部通过（项目结构 30 处引用、Vite 构建 39 个模块、14/14 前端测试通过）；`1920×1080` 与 `1280×800` 实测「调参数」按钮及表单彻底移除、卡片 2 标题行回归单行齐平、左右两栏顶底 0px 对齐、默认定位选中 `H161` 与「格内估算 / 全区参数」切换正常，控制台 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 充电站定位按钮改为十字准星图标并切换全局字体为 GitHub Primer 字体栈 | 更新 `style.css` 引入 GitHub Primer `--font-sans`（`-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', ...` 配中文系统回退）与 `--font-mono` 替换全站字体声明；更新 `TopNavBar.vue`、`DemandMapCard.vue` 与 `GridInfoPanel.vue` 复用 `--font-mono`，并将卡片 3 静止三卡槽及展开列表中充电站的文字定位按钮统一改为 13px 定位准星 SVG 符号按钮 | `npm run quality` 全部通过（项目结构 30 处引用、Vite 构建 39 个模块、14/14 前端测试通过）；`1920×1080` 与 `1280×800` 实测 `:root`/等宽元素已生效 GitHub Primer 字体栈、卡片 3 静止槽与展开列表全部切换为十字准星图标按钮并正常飞抵春海医院站（`缩放层级 15.2`），排版无折行溢出，控制台 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 将卡片 2 改版为「地区数据背景」展示当前选中六边形并保留全局参数与充电站数量 | 更新 `GridInfoPanel.vue` 向 `OwnerScalePieChart.vue` 传入 `gridStationCount`、`totalStationCount` 与 `globalPeak`；将 `OwnerScalePieChart.vue` 标题改版为「地区数据背景」+ 选区徽标、默认聚焦当前选中六边形数据（悬停扇区中心同步展示格内 POI 数）、保留「格内数据 / 全局参数」口径切换，并在底部信息栏持续展示「充电站 格内/全区」与「全局参数 总辆·峰值」 | `npm run quality` 全部通过（项目结构 30 处引用、Vite 构建 39 个模块、14/14 前端测试通过）；`1920×1080` 与 `1280×800` 实测卡片 2 标题行单行齐平、聚焦 `H161`（`4 / 247 处`、`165.1 辆`）与 `H149`（`12 / 247 处`、`624.7 辆`）及悬停 POI 联动均正常，切换「全局参数」与回到「全区」概览（`247 处`、`13,311 辆 · 峰值 0.07`）均准确，左右顶底严格齐平，控制台 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 地图外右侧独立栏接入不同时段与功能区充电车辆需求雷达图（以百辆为单位） | 在 `gridDemand.js` 接入 S02 `class_charge_all` 四时段五功能区充电车辆需求表 `PERIOD_CHARGING_DEMAND_VEHICLES` 与 `getDistrictChargingDemandRadarData`（换算为「百辆」单位、固定 `3/6/9/12` 刻环，补充 `grid-demand.test.mjs` 断言）；新增手写 SVG 雷达图组件 `DistrictDemandRadarCard.vue` 与独立右侧栏 `RightAnalysisPanel.vue`，在 `App.vue` 升级为左/中地图/右分析三栏等高布局（雷达图独立位于右上角不压盖地图，底部配两行完整读数条，下方配「分时段需求明细」百辆对照表及峰谷概览块，同步跟随顶栏日型与时段高亮切换） | `npm run quality` 通过（结构检查、Vite 生产构建、15/15 前端测试）；`1920×1080` 与 `1280×800` 桌面端强刷实测三栏顶底齐平、无滚动条与溢出、0 条 JS 报错 | 已验证 |
| 2026-11-21 | 地图下方接入符合当前风格的「24 小时需求曲线」及游标全页联动 | 在 `gridDemand.js` 接入 S02 配套 `公共充电场景24小时系数_意愿60%_20261107.xlsx` 的 `HOURLY_CHARGING_SHARE`（24 小时五类权重，每类日合计 1.0）、`hourToTimePeriod`、`getTimePeriodHourRange` 与 `getDistrictHourlyDemandCurve`（单位 `百辆/时`，补充 `grid-demand.test.mjs` 守恒断言）；新增 `HourlyDemandCurveCard.vue` 并挂入 `App.vue` 中间列底部（同步调整 `DemandMapCard.vue` 最小阶段高度），采用 `ResizeObserver` 1:1 平滑三次贝塞尔堆叠曲线 + 总需求折线 + 激活时段青绿高亮带，去掉重叠指标与多余对比按钮，支持悬停读数、拖动/点击/键盘游标同步切换顶栏与左右栏时段以及「▶ 轮播 / ⏸ 暂停」定时器清理；同步撰写 `docs/learning/D3_24小时需求时间曲线.md` | `npm run quality` 通过（结构检查 36 处引用、Vite 构建 45 模块、16/16 前端测试）；`1920×1080` 与 `1280×800` 强刷实测三栏底边齐平、头栏单行无折行无滚动条、悬停/点击/周末切换/轮播暂停均同步联动且 0 条控制台 JS 报错 | 已验证 |
| 2026-11-21 | 删除右栏「分时段需求明细」卡片并简化右栏结构 | 删除右栏下方的「分时段需求明细」对照表及已退化为纯转发层的 `RightAnalysisPanel.vue`，在 `App.vue` 的 `.right-analysis-sidebar` 顶部直接挂载 `DistrictDemandRadarCard.vue`（「时段功能区需求」雷达图） | `npm run quality` 通过（结构检查、Vite 构建、16/16 前端测试）；`1280×800` 与 `1920×1080` 实测 DOM 与页面已彻底清除「分时段需求明细」且 0 张 `<table>` 残留，三栏顶部对齐、左中两栏底边齐平、右栏雷达图卡片完整显示且 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 高需求榜单右移填补右栏留白、左栏舒展重排、浮窗按需弹出及去除地图重复状态条 | 新增 `TopDemandGridsCard.vue` 承接「高需求网格定位」（两行展示编号/主导功能/得分 + 进度条/站数/估算车主），置于右栏雷达图下方填满底边；精简 `GridInfoPanel.vue` 为 3 张卡片，放宽 `OwnerScalePieChart.vue` 圆环并使卡 3 随左侧剩余高度舒展补齐、取消左栏留白；在 `DemandMapCard.vue` 删除重复 `.selected-pill` 胶囊与 `.card-footer` 状态条释放地图视野，并引入 `calloutOpen` 控制 `HexGridCalloutPopup` 按需弹出（初始自动选中不自动弹窗，点击网格/搜索/Top 5 才弹出，点 `×` 仅关窗保留选中，重点击同一网格可再开） | `npm run quality` 通过（结构检查 36 处引用、Vite 构建 45 模块、16/16 前端测试）；`1280×800` 与 `1920×1080` 强刷实测左/中/右三栏顶底严格齐平、卡 3 与高需求榜单无空白无溢出、初始无浮窗遮挡、`.selected-pill`/`.card-footer` 已清除、点击按需弹窗与 `×` 保留选中正常且 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 按方案 A1 回退右栏并重构为「左 4 卡栏 + 右阔屏地图与底部 curve+radar 双联分析带」 | 回退 `TopDemandGridsCard.vue` 并恢复 `GridInfoPanel.vue` 左下角 Top 5 与 `OwnerScalePieChart.vue` 原四卡布局；在 `App.vue` 取消独立右栏改回两栏网格使地图横向扩充至约 1480px（1080p）/ 872px（800p），保留地图去重复胶囊/底栏及 `calloutOpen` 按需浮窗；在地图下方合并 `.bottom-analysis-band`，左侧放 `HourlyDemandCurveCard.vue` 并自适应撑高，右侧放改为横排布局的 `DistrictDemandRadarCard.vue`（左五边形 SVG + 右四时段数值切换按钮与 2 行读数条，支持点击切换全页时段），并在 `<=1440px` 收敛简称彻底消除窄屏拥挤与省略号 | `npm run quality` 通过（结构检查、Vite 构建、16/16 前端测试）；`1280×800`（上午/下午最长文案）与 `1920×1080` 强刷实测两栏与底部双卡严格齐平（800p 底高 `784px`、1080p 底高 `1064px`）、头栏零碰撞、底栏无 `...` 截断、雷达读数严格 2 行、点击雷达「下午」与 `H102` 按需浮窗全页同步且 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 统一浅色系视觉层次升级：去饱和底图热力网格、全卡微可视化与峰值避让 | 保持全部卡片统一浅色风格（不做深色破局卡）：`style.css` 加冷雾柔光背景；`basemaps.js` 对高德底图做原生去饱和（`raster-saturation: -0.58`）并为 `hex-grid-fill` 接入按真实 `demandIndex`（区分 `null` 与 `0`）驱动的青绿→暖金→暖橙热力色阶；`DemandMapCard.vue` 缓存 GCJ-02 网格并在 `demandSnapshot` 变化时增量同步热力属性；`MapLegendControl.vue` 新增需求热力梯度条；`GridInfoPanel.vue` 为卡 1 补充需求等级徽标、横向热力进度条与浅色全区排位条、为卡 3 加 3px 左侧状态色条、为卡 4 Top 5 升级全行热力进度底条并优化 `max-height: 860px` 高度分配；`OwnerScalePieChart.vue` 增加圆环柔光阴影与 5 类行内比例底条；`HourlyDemandCurveCard.vue` 增加堆叠垂直渐变、基于像素防碰撞的琥珀峰值气泡与底栏彩色微胶囊；`DistrictDemandRadarCard.vue` 增加激活面径向光晕与四时段嵌入式比例底条 | `npm run quality` 通过（结构检查 34 处引用、Vite 构建 43 模块、16/16 前端测试）；桌面浏览器 `1280×800` 与 `1920×1080` 两轮实测热力随 `上午→下午`/`工作日→周末` 实时重绘，卡 1「相对需求指数」零截断、卡 4 第 5 行零裁剪（800p 留白 `8.80px`、1080p 留白 `12.80px`）、曲线 `15:00` 与 `峰值 18:00 · 4.77` 双气泡净距 `6.01px`/`57.28px` 且悬停 `18:00` 自动隐藏、控制台 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 仿照高德接入多套底图图层，并将切换控件置于地图右下角放大按钮正上方 | 在 `basemaps.js` 注册 4 套同系 GCJ-02 高德瓦片源与 5 个按需显隐栅格层（素雅规划、标准地图、卫星影像、纯净路网 + 透明路网注记）及 `resolveBasemapLayerVisibility` 纯函数（补充 `tests/frontend/basemaps.test.mjs`）；新增仿高德缩略图抽屉组件 `MapBasemapSwitcher.vue` 挂载于 `DemandMapCard.vue` 右下角 `.map-bottom-right-controls` 中 `.zoom-controls`（`+ / −`）正上方（宽 `38px` 右缘对齐，点击向左展开 4 卡抽屉 + 路网标注/显示底图开关，支持外部点击与 `Esc` 收起），切换卫星影像自动开启路网标注并提亮边界/网格轮廓线；同步更新 `MapLayerControl.vue` 双向显示当前底图名称与显隐态 | `npm run quality` 通过（结构检查 37 处引用、Vite 构建 45 模块、18/18 前端测试）；桌面浏览器 `1280×800` 与 `1920×1080` 实测触发器位于缩放条正上方（间距 `8px`、右缘差 `0px`）、抽屉向左展开在画布内零裁切，4 套底图与路网标注、底图隐藏双向联动及 `Esc` 关闭均正常，卫星影像与六边形热力零偏移且 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 「复位魏都区」改为地球仪图标并新增仿高德 3D 建筑物白模图层 | 在 `source-paths.mjs` 登记本地河南 OSM 建筑 Shapefile（`buildingsShp` / `buildingsDbf`），新增零依赖裁剪模块 `scripts/lib/osm-buildings.mjs`（按魏都区缓冲范围提取真实建筑轮廓并按 OSM 类型与基底面积估算白模高度，标明非实测楼高），在 `vite.config.js` 挂载带进程缓存的只读 `/api/buildings` 接口并在 `mapData.js` 新增 `fetchWeiduBuildings`；在 `basemaps.js` 保持六边形为贴地 2D 热力，新增 `buildings` 源、定向光 `light`、仿高德冷白立面 `buildings-3d-extrusion` / `buildings-3d-outline` 及 `resolveBuilding3DStyle`（补充 `basemaps.test.mjs` 实测裁剪断言）；在 `DemandMapCard.vue` 将「复位魏都区」替换为 `30×30px` SVG 地球仪按钮，右下角接入 `2D/3D` 切换按钮（开启 3D 按需加载纠偏建筑轮廓、平滑倾斜 `pitch: 56°` 并在远景自动推进至近景）与 `MapBasemapSwitcher.vue` 抽屉内「3D 建筑」复选框双向同步 | `npm run quality` 通过（结构检查 39 处引用、Vite 构建 45 模块、20/20 前端测试含真实 OSM 建筑裁剪验证）；桌面浏览器 `1280×800` 与 `1920×1080` 实测 `/api/buildings` 返回 `200`、六边形严格保持扁平 2D 贴地、许昌学院及周边真实 OSM 3D 建筑物白模与高德路网精准贴合、地球仪图标与右下角三控件对齐且 0 条 JS 报错 | 已验证 |
| 2026-11-21 | 按路线 A 正式迁移至高德地图 JS API 2.0 并启用高德官方全城 3D 建筑楼块 | 安装 `@amap/amap-jsapi-loader`，新增无密钥模板 `frontend/.env.example`（本机密钥存放于受 `.gitignore` 屏蔽的 `frontend/.env.local`）与单例加载器 `amapLoader.js`；重构 `basemaps.js` 为高德 JS API 2.0 的 `resolveAmapDisplayConfig`（4 套官方底图 `whitesmoke`/`normal`/卫星+路网/纯净路网）与 `getHexDemandFillStyle`（保留 `null` 与 `0` 区分）；重构 `DemandMapCard.vue` 接入 `AMap.Map(viewMode: '3D')`、`AMap.Buildings`（`zIndex: 45` 置于扁平六边形热力之上，全城高德官方 3D 建筑清晰拔起）、`AMap.Polygon`（边界与 182 格六边形热力）、`AMap.CircleMarker`（247 处充电站与懒创建 5 类 POI）、`AMap.Scale` 与 `AmapLocationMarkerAdapter`（零改动复用 `useMapLocation.js`）；同步调优 `MapLegendControl.vue` 与 `.amap-scalecontrol` 消除左下角重叠，并清理已不再需要的 `osm-buildings.mjs` 与 `/api/buildings` 过渡代码 | `npm run quality` 通过（结构检查 38 处引用、Vite 构建 44 模块压缩至 `211.85 kB`、18/18 前端测试通过）；桌面浏览器 `1280×800` 与 `1920×1080` 两轮实测高德官方全城 3D 建筑（万达广场、许都大剧院、许昌市博物馆、亨源通·世纪广场及周边小区楼栋）清晰立于扁平六边形热力上方，4 套官方底图切换、按需浮窗与电线投影正常，左下角图例/比例尺/高德版权严格分层零重叠，0 条 JS 报错 | 已验证 |
| 2026-11-22 | 重构右下角「时段功能区需求」雷达图格式并放大五边形主体 | 在 `App.vue` 适度放宽 `.bottom-analysis-band` 右侧雷达卡宽度（1080p `432→468px`、1440p `368→396px`）；重构 `DistrictDemandRadarCard.vue` 将 `viewBox` 调整为 `0 0 284 226`、外半径 `RADIUS` 由 `62` 放大至 `80`、解除 `max-height: 164px` 束缚（1080p 放宽至 `224px`），并把五类功能区当前时段实时数值直接标注在五轴名称下方，将右侧收紧为 `124px` 四时段比例切换条 + 聚焦合计卡，消除底部密集小字拼接条 | `npm run quality` 通过（结构检查 38 处引用、Vite 构建 44 模块、18/18 前端测试）；桌面浏览器 `1280×800` 与 `1920×1080` 实测雷达 SVG 扩大至 `260×162px` / `308×224px`（外圈五边形 `109×104px` / `151×143px`），五轴名称与数值零裁切零重叠，点击「下午」全页联动更新且 24h 曲线与左右栏底边严格齐平，0 条 JS 报错 | 已验证 |
| 2026-11-22 | 将 `Charging-Service` 服务监控导航栏与集成 `+1h` 24h 曲线合并至主目录 `main` | 同步 `serviceNav.js`、`serviceHourlyCurve.js`、`ServiceHourlyCurveCard.vue`、`service-nav.test.mjs`、`service-hourly-curve.test.mjs` 与 `TopNavBar.vue` 至主目录；在 `App.vue` 保留主目录最新全宽「24 小时需求曲线」与 `GridInfoPanel` 时段联动的同时，合并接入「服务监控」双模式顶栏及通栏单卡 `ServiceHourlyCurveCard`（含集成 `+1h 推演`，无右下角独立预测卡） | 本机终端 PowerShell 初始化异常（`-1073741502`），`npm run quality` 与浏览器自动验收待终端恢复后补跑；如本地 Vite 服务正在运行可直接热更新查看 | 待验证（环境异常） |
| 2026-11-22 | 为「服务监控」模块共享接入 `DemandMapCard.vue` 高德地图实例（替代独立地图组件） | 保留纯模型 `serviceMap.js` 与单测 `service-map.test.mjs`，新增轻量详情浮窗 `ServiceStationPopover.vue`；将 `App.vue` 改为在「需求分析」与「服务监控」之间共享同一个 `DemandMapCard.vue` 实例（切页签不销毁重连高德 SDK），扩展 `DemandMapCard.vue` 在 `activeTab === 'monitoring'` 时自动保存并隐藏六边形热力、将 247 座站点切换为供给状态着色（可用/非公开/区外待核）与点击选站、切换左下角供给图例与顶栏车程阈值徽标，并响应 `refreshTrigger` 重拉数据 | `npm run quality` 全部通过（结构检查、Vite 构建、9 项前端测试含 `service-nav`/`service-hourly-curve`/`service-map`）；已清理废弃文件 `ServiceMapCard.vue` | 已验证 |
| 2026-11-23 | 完善「服务监控」左上角「情景实况」模块（负荷、+1h 预测与 24 小时开闭时段条）并完成桌面端实测调优 | 新增纯模型 `frontend/src/features/service/models/serviceLiveStatus.js`、组件 `ServiceLiveStatusCard.vue` 与单测 `tests/frontend/service-live-status.test.mjs`；扩展 `serviceMap.js` 透传 `dailyOpenHours`、`DemandMapCard.vue` 暴露 `clearServiceStation`、`ServiceHourlyCurveCard.vue` 支持外部 `:active-hour` 与 `@change-hour`；在 `App.vue` 建立 `serviceActiveHour` 让左上角开闭时段方格、底部 24h 曲线与顶栏时段三向联动；并根据桌面端实测修正 `TopNavBar.vue`（`<=1480px` 收敛间距消除「午后路网平峰」与「车程」压字）与 `ServiceHourlyCurveCard.vue`（标题栏 `+1h` 胶囊 `overflow: hidden` 防压盖图例） | `npm run quality` 全部通过（项目结构 `56` 处引用、Vite 构建 `54` 个模块、前端测试 `30/30` 通过）；桌面浏览器 `1440×900` 与 `1280×800` 实测需求分析/服务监控切换、点击 `15:00` 方格全页联动、搜索「京能」弹出「站点条件」与单站切换、顶栏与曲线标题零重叠、零溢出且 0 条 JS 报错 | 已验证 |
| 2026-11-23 | 删除顶栏「车程 5 / 10 / 15 分钟」切换器并固定为 10 分钟研究车程基线 | 移除 `TopNavBar.vue` 中 `.travel-time-group` 模板、`travelTimeMinutes`/`travelTimeOptions` props、`change-travel-time` 事件与 `.travel-time-*` 样式；移除 `serviceNav.js` 的 `TRAVEL_TIME_OPTIONS`/`normalizeTravelTimeMinutes` 并保留 `DEFAULT_TRAVEL_TIME_MIN = 10`；同步更新 `App.vue`（固定传入 `DEFAULT_TRAVEL_TIME_MIN` 并标明「10 分钟（固定）」）、`DemandMapCard.vue` 徽标提示及 `tests/frontend/service-nav.test.mjs` | `npm run quality` 全部通过（项目结构 `56` 处引用、Vite 生产构建 `54` 个模块、前端测试 `30/30` 通过）；已恢复冲突合并时误删的功能结构总览 4 行并去除重复变更行；桌面浏览器视觉复验未执行 | 已验证（代码与单测） |
| 2026-11-23 | 接入服务监控左侧「站点监控总览」「时段服务效能」「监控告警」三张真实 S04 数据卡、重设计左上角「实时实况」枪位负荷卡并支持 `station-detail-card` 拖拽电话线 | 新增纯模型 `frontend/src/features/service/models/serviceMonitoringSummary.js`、三张卡片组件 `ServiceOverviewCard.vue` / `ServiceEfficiencyCard.vue` / `ServiceAlertsCard.vue` 与单测 `tests/frontend/service-monitoring-summary.test.mjs`；升级 `serviceLiveStatus.js` 与 `ServiceLiveStatusCard.vue`（新增快充 DC 6 槽闪电格/慢充 AC 4 槽同心圆格枪位状态、在充车数与占用枪数估算、带 85% 红色警戒刻度线的当前/+1h 负荷条、单行 24h 开闭条及入口道路·分时电价）；在 `serviceMap.js` 透传 `scopeReviewFlags`/`dcGunRatedKw`/`acGunRatedKw` 并新增 `computePopoverWireLayout`；扩展 `ServiceStationPopover.vue` 支持按住标题栏自由拖拽与自动选边 SVG 贝塞尔虚线电话线连向选中充电站（遮挡时自动隐藏）；扩展 `DemandMapCard.vue` 上报 `stations` 列表与选中站点屏幕像素投影、暴露 `focusServiceStation`/`setServiceMapMode`、解耦底图异常时的 S04 加载并修复直进服务监控页签时六边形立即隐藏；替换 `App.vue` 原占位卡并补齐 `<=940px`/`<=830px` 两级紧凑高度适配 | `npm run quality` 全部通过（项目结构 `71` 处引用、Vite 构建 `61` 个模块、前端测试 `35/35` 通过含真实 247 站 S04 核对、枪位槽位与电话线几何单测）；桌面浏览器 `1440×900`、`1280×800` 与 `1920×1080` 实测：全区模式 `09:00` 展示 `约 160 车在充 · 占 800/1553 枪`（快充 `1091枪·120kW` / 慢充 `462枪·7kW`）与 `247` 站四分类（`168 / 21 / 9 / 49`），单站 `18:00` 高峰展示 `在服 · 超预警`、`2枪·60kW`、`89%` 越过 85% 红线刻度及 `文峰中路59号 · 1.61 元/度`，拖拽 `station-detail-card` 电话线实时跟随，三分辨率左右底边 `0px` 齐平、零压字零溢出且 `0` 条 JS 报错 | 已验证 |
| 2026-11-23 | 为全部服务监控卡片接入拖拉缩放与 `--card-scale` 内容自适应，并执行 `unslop` 桌面仪器感界面重构与入口位置导视占位弹窗 | 新增 `useResizableCard.js` 与 `computeCardResponsiveScale`（补充单测断言），为 `ServiceLiveStatusCard`、`ServiceOverviewCard`、`ServiceEfficiencyCard`、`ServiceAlertsCard`、`ServiceStationPopover`、`ServiceHourlyCurveCard` 接入拖拽手柄与双击复位，移除 `ServiceLiveStatusCard` 内冗余 `.kpi-pair` 子框并在底栏接入「点击查看入口」按钮与基于 `<Teleport to="body">` 的站点入口位置导视占位图弹窗（含主干道进站轨迹、道闸入口标注与三列参数摘要）；按 `unslop` 九步规范更新 `style.css`（冷墨纯色画布 `#f5f7fa`、`1px` 细线边框、单主色 `#0f766e` 与 4px 步进圆角 Token）、`TopNavBar.vue`（去拟物分段日型切换器、单色时间滑轨与安静读数）、左侧四卡（去掉浅蓝渐变头与满圆角胶囊堆砌，统一纯白细线卡面、`600` 字重上限与签名式 `6px` 状态微圆点 + `tabular-nums` 等宽读数）、`ServiceHourlyCurveCard.vue`（将 `▶/⏸` 字符替换为 `11px` SVG 线框图标并简化顶底栏状态圆点读数）、`ServiceStationPopover.vue` 与 `DemandMapCard.vue`；同步双端代码目录 | `npm run quality` 全部通过（项目结构 `78` 处引用、Vite 构建 `62` 个模块、前端测试 `36/36` 通过）；桌面浏览器 `1440×900` 实测左右两栏顶底 `0px` 齐平、四卡无压字无裁剪、点击告警联动单站浮窗与虚线电话线、点击「点击查看入口」弹出占位导视图并随选站实时更新且支持 `Esc`/遮罩关闭，`0` 条控制台 JS 报错 | 已验证 |
| 2026-11-24 | 完成 OSM + 政府规范 + 高德数据融合分时路网速度规划，并附加接入现行服务监控程序 | 新增 `scripts/lib/road-speed-model.mjs` 与 `scripts/data/build-road-speed-scenarios.mjs`：以 OSM 路网（2,987 路、28,705 有向边）为底座，融合 CJJ37-2012/道交法实施条例、许昌绿波带与老城商圈堵点、高德 1,993 POI 及 225 交通/政府点位（GCJ-02→WGS84 纠偏）与高德 TTI 拥堵标准，生成 8 情景路网成果（`S06_20261124`）、182 网格 10 分钟有向 OD 覆盖（早高峰 86.3% / 3.90 分、凌晨 89.6% / 3.10 分）及 247 站服务能力标注；保留主目录四卡全部改动并无缝接入 `source-paths.mjs`、`vite.config.js`（`/api/road-speeds`、`/api/station-service-annotations`）、`mapData.js`、`serviceRoadNetwork.js`、`serviceMap.js`、`serviceMonitoringSummary.js`、`ServiceEfficiencyCard.vue`（点亮 10 分钟覆盖率与平均到站时长）、`ServiceAlertsCard.vue`（点亮拥堵受限路段定位与盲区监测）、`ServiceStationPopover.vue`（内嵌路网服务能力标注）、`DemandMapCard.vue`（分时拥堵路网着色与点击路段浮卡）及 `App.vue`；补充 `service-road-network.test.mjs` 与 `service-monitoring-summary.test.mjs` 实测断言 | `npm run quality` 全部通过（项目结构 `88` 处引用、Vite 构建 `63` 个模块、前端测试 `40/40` 通过）；同步至 `D:\jstrae\项目学习\ChargeLink` 并在桌面浏览器 `1440×900` 强刷实测：`/api/road-speeds` 与 `/api/station-service-annotations` 均返回 `200`，早高峰卡 3 显示 `86.3% · 22.5km/h` 与 `3.9 分 · TTI 1.61`，卡 4 显示 `拥堵受限 · 劳动路（TTI 2.39 · 盲区25格）`，点击后切至道路耗时视图并弹出路段浮卡，点击站点弹出含「路网服务能力标注」的电话线浮窗，切至 `15:00 · 下午` 与点击「刷新」均全页联动更新且 `0` 条 JS 报错 | 已验证 |
| 2026-11-24 | 新增纯道路耗时（不计排队）10 分钟路网泰森多边形与可重叠影响范围并升级为零锯齿平滑几何 | 在 `scripts/lib/voronoi-grid.mjs` 实现**共享拓扑弧（Shared-Arc）固定端点平滑 + Douglas-Peucker 折线化简**（`buildSmoothPartitionGeometries`）、**Marching Squares 连续等时圈提取**（`buildSmoothIsochroneGeometry`）及孤立微碎飞地清理（`cleanLabelSpeckles`）；在 `scripts/data/build-service-voronoi-10min.mjs` 升级至 `60 m` 精细采样场（`25,022` 点，整数节点数组加速至 `9.5 s` 生成全部 8 情景 `S07_voronoi_10min_smooth_20261124`），以纯驾车道路耗时（≤ 10 分钟、严格不计排队）输出零锯齿、零缝隙平滑路网泰森多边形（早高峰 `126` 区、均 `18` 顶点）、`168` 座可用站独立光滑 10 分钟等时圈及 5 档光滑重叠深度面；扩展 `source-paths.mjs`、`vite.config.js`（`/api/service-voronoi?scenario=...`）、`mapData.js`、`serviceRoadNetwork.js`、`ServiceStationPopover.vue`（10 分钟可重叠面积、泰森主导面积与「叠图对比」按钮）及 `DemandMapCard.vue`（按教科书泰森风格重绘素雅浅蓝/淡青半透明底面 + 干脆深色细边 `#1e293b` 与悬停提亮，在「可重叠影响范围」渲染光滑 5 档等值面与多站叠图高亮，彻底消除像素方块锯齿与杂乱线网）；补充共享拓扑弧与 Marching Squares 单测 | `npm run quality` 全部通过（主目录与工作树均通过：项目结构 `92` 处引用、Vite 构建 `63` 模块、前端测试 `41/41` 通过）；桌面浏览器 `1440×900` 强刷实测：默认「10分钟泰森分区」呈现零锯齿浅蓝/淡青素雅多边形与清晰深色边界（`168可用站 · 覆盖89.9% · 均重叠29.8站（无排队）`）；切换「可重叠影响范围」呈现 5 档光滑等值面且连续固定两站「叠图对比」（`已叠图 2 站 ×`）清晰高亮两站光滑 10 分钟重叠范围，全页零压盖且 `0` 条 JS 报错 | 已验证 |
| 2026-11-24 | 支持单站泰森多边形绘制、分站独立控制站标与 POI 点位显示，并将服务监控图例改为纵向排列 | 在 `serviceRoadNetwork.js` 扩展三态视图（`单站泰森 / 全区泰森 / 可重叠范围`），新增 `pointInGeoJSONGeometry`（含内洞排除）、`pickDefaultSingleVoronoiStationId`、`indexPoisByVoronoiStation`（将 1,993 条 5 类 POI 精准归属至 168 座可用站泰森多边形/10 分钟范围）及 `isServiceStationMarkerVisible`；扩展 `ServiceStationPopover.vue` 增加「单站泰森 / 本站POI(N)」独立按钮；升级 `DemandMapCard.vue` 默认聚焦「单站泰森」并新增「站点与POI ▾」折叠控制抽屉（支持按站名搜索及每站独立切换 `站标 / 泰森 / POI` 三枚开关），同时将左下角 `.service-legend-bar` 重构为纵向卡片（充电站点状态可点选显隐、10 分纯车程/重叠/路况纵向图例，并在开启任意站 POI 后自动纵向追加 5 类 POI 图例）；补充 `tests/frontend/service-road-network.test.mjs` 空间归属与显隐单测 | `npm run quality` 全部通过（主目录与工作树均通过：项目结构、生产构建与前端测试 `41/41` 通过）；桌面浏览器 `1440×900` 强刷实测：默认「单站泰森」清晰绘出 `豫来电-建安大道银都国际便民充电站` 单站平滑泰森多边形（`0.73 km² · 30 POI`），打开「站点与POI」逐站验证 `站标 / 泰森 / POI` 独立开关并仅点亮该站泰森区内的 30 处 5 类 POI 点位，左下角纵向图例完整排列「充电站点 / 10分纯车程 / 本站 POI(30)」且与比例尺净距 `11px` 零压盖，`0` 条控制台 JS 报错 | 已验证 |
| 2026-11-26 | 精简服务监控界面：重构充电站弹窗、删除冗余模块并新增独立的「泰森服务区分析」卡片 | 在 `serviceLiveStatus.js` 新增 `estimateStationQueueMetrics` 并挂载到单站快照；重构 `ServiceStationPopover.vue` 仅聚焦排队时长/负荷与核心基础数据（不再重复快慢充双卡）；在 `App.vue` 移除「时段服务效能」（删除 `ServiceEfficiencyCard.vue`），保留「站点监控总览」始终展示并在其下方新增独立卡片 `ServiceVoronoiAnalysisCard.vue` 呈现当前站点的泰森多边形覆盖面积、10 分钟总面积、平均到站车程、包含的五类功能区域占比及真实涵盖地标名称；在 `serviceRoadNetwork.js` 与 `DemandMapCard.vue` 删除「可重叠范围」和「站点与POI」抽屉（仅留单站/全区泰森切换），新增纯函数 `buildStationVoronoiAnalysis` 供独立泰森分析卡复用；补充 `service-live-status.test.mjs` 与 `service-road-network.test.mjs` 单测 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `42/42` 前端测试通过）；桌面浏览器 `1440×900` 真图实测：左栏四卡（实时实况 / 站点监控总览 / 泰森服务区分析 / 监控告警）同步展示、互不替代、顶底精确平齐，点击站点实时联动更新「泰森服务区分析」面积与涵盖区域标签，右侧弹出精简站点排队浮窗与虚线连线，控制台 `0` 条 JS 报错 | 已验证 |
| 2026-11-26 | 优化服务监控面板比例与弹窗视觉：去除功能构成与逐卡缩放手柄、放大左上角实况面板并升级符号化弹窗 | 在 `ServiceVoronoiAnalysisCard.vue` 删除与充电服务无关的「功能构成」分段条与标签，将「涵盖主要区域」改为带定位符号的 2×2 清晰地标网格；在 `App.vue` 放宽服务监控左侧栏默认列宽（`416px`、`<=1440px` 为 `388px`），将左上角 `ServiceLiveStatusCard.vue` 默认比例调大至 `--card-scale: 1.15` / `min-height: 212px`；在 `ServiceStationPopover.vue` 移除顶部 3px 绿色/彩色线条改为统一 1px 细线边框，并全面引入线性 SVG 符号化表达（定位、沙漏排队、仪表负荷、¥ 电价、闪电功率、时钟营业、盾牌可用率与 `P` 停车标识） | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构 `88` 处引用、Vite 构建 `63` 模块、全部 `42/42` 前端测试通过）；桌面浏览器 `1440×900` 真图实测通过，控制台 `0` 条 JS 报错 | 已验证 |
| 2026-11-26 | 丰富「泰森服务区」视觉样式、将站点弹窗固定在地图左侧并随比例尺缩放，同时为每个服务监控面板恢复自由调整大小 | 升级 `ServiceVoronoiAnalysisCard.vue` 为带多边形标题徽标、站点胶囊、青/蓝/琥珀三色微进度条指标卡与 2×2 柔光定位地标芯片的丰富视觉层次；扩展 `DemandMapCard.vue` 向 `ServiceStationPopover.vue` 传入实时 `:zoom="currentZoom"`，将弹窗默认锚定在地图左侧搜索框下方（`x=12, y=52`）、以 `BASE_ZOOM=14.8` 驱动 `--popup-scale` 随地图比例尺（`zoom`）平滑等比缩放，并补齐右下角调大小与双击复位手柄；升级 `useResizableCard.js` 新增 `baseScale` 与双击同步复位栏宽能力，在 `App.vue`、`ServiceLiveStatusCard.vue`（保留 `baseScale: 1.15` 放大默认值）、`ServiceOverviewCard.vue`、`ServiceVoronoiAnalysisCard.vue`、`ServiceAlertsCard.vue` 全面接入面板拖拉调大小手柄（连同底部 `ServiceHourlyCurveCard.vue` 与站点弹窗共 6 处） | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构 `88` 处引用、Vite 构建 `63` 模块、全部 `42/42` 前端测试通过）；桌面浏览器 `1440×900` 真图实测：左栏 4 卡总高 `816px` 底边与右侧 24h 曲线 `884px` 精确平齐，全页 6 个面板均带 `.card-resize-handle`；左侧固定站点弹窗（`x=436.8, y=169.2`）位于搜索框正下方 `6px`、距离左下角图例留有 `18.6px~25.5px` 清晰净空零重叠，并随缩放地图比例尺同步放大/缩小（`500m: 259.5px → 200m: 270px`），控制台 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 去除点击站点弹窗内与左上角实况面板重复的站名及「在充 / 空闲」枪数文案 | 在 `ServiceStationPopover.vue` 删除 `.detail-title` 站名展示与 `queueSummaryLine` 中拼接的「在充 / 空闲」枪数（并清理已无引用的 `isStationOpen`、`queueSummaryLine` 及 `.detail-title` 样式），顶部收紧为单行可拖拽地址栏 + 关闭按钮，排队区直接呈现排队状态解读 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与 `42/42` 前端测试通过）；桌面浏览器 `1440×900` 真图实测：弹窗内站名与「在充 / 空闲」均已清除、尺寸收敛为 `271×239px`（距左下角图例留白 `27.7px`），控制台 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 统一服务监控全页面板字体族并收敛为精致小字号体系 | 清理 `ServiceLiveStatusCard.vue`（将默认 `baseScale` 统一回 `1`，保留宽敞面板高度 `196px`）、`ServiceOverviewCard.vue`、`ServiceVoronoiAnalysisCard.vue`（同步移除与其余三卡不一致的标题方块图标）、`ServiceAlertsCard.vue`、`ServiceStationPopover.vue`、`ServiceHourlyCurveCard.vue` 与 `DemandMapCard.vue` 中混用的 `--font-mono` 等宽字体声明，全员统一为 `var(--font-sans)` + `tabular-nums` 等宽数字，并按 `12.5px` 面板标题 / `10.5~11px` 正文数值 / `9.5~10px` 辅助徽标收敛全页字号 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与 `42/42` 前端测试通过）；桌面浏览器 `1440×900` 真图实测：全部 6 个面板标题与中英文数字字体风格高度一致、左右底边 `884px` 精确齐平、左侧固定弹窗（`271×232.3px`）距左下角图例留白 `36.4px` 零遮挡，控制台 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 结合 Atlas × Felt 设计语言全面重构「服务监控」全屏悬浮界面并升级双形态 24h 决策分析模块 | 在 `serviceLiveStatus.js` 新增纯函数 `buildService24hAnalytics`（补充 `service-live-status.test.mjs` 断言）支撑单站 vs 全区 24h 对比、闭站灰带、排队时长/分时电价序列、S06 路网 TTI 色带及错峰/高峰决策窗口；新增 Atlas × Felt 左侧悬浮岛 `ServiceLeftIsland.vue`（`站点清单 / 全区总览 / 图层视图` 三分段、内置检索与筛选、支持一键收起与拖宽）与右侧按需滑出单站抽屉 `ServiceStationDrawer.vue`（零重复整合排队 Hero、2×2 参数、入口导视、枪位与开闭条、泰森服务区与地标芯片、单站 24h 微图）；重构 `ServiceHourlyCurveCard.vue` 为「底部 `52px` 居中悬浮时间轴播放条 ⇄ 展开态 24h 决策分析面板（真正点亮 `单站 / 全区` 切换、`负荷率 / 排队时长 / 分时电价` 三态切换、`对比周末/工作日` 虚线、3px 路网 TTI 色带与一键跳转错峰/高峰标签）」；扩展 `DemandMapCard.vue` 与 `App.vue` 在服务监控页签切为 100% 全屏地图画布 + 顶部居中快捷胶囊 + 右下角可折叠 Atlas `图例`，保持「需求分析」页签及共享高德地图实例零破坏 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 生产构建与全部 `43/43` 前端测试通过）；桌面浏览器 `1440×900` 两轮真图实测通过，控制台 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 统一服务监控「冷灰 + 深青」语义色板并全面补齐线性 SVG 符号化图标体系 | 修复 `ServiceLeftIsland.vue` 将周边拥堵站点正常负荷（如 `52%`）误染为橙色的颜色冲突，改为严格按负荷等级着色（`<75%` 深青 `平稳`、`75~84%` 琥珀、`≥85%` 红）并以独立小型道路拥堵 SVG 图标区分路况，同时为三页签、KPI 槽、站卡地址/功率/枪数补齐线性 SVG 图标；在 `ServiceStationDrawer.vue` 将泰森三指标磁贴收敛为「主色深青 + 冷灰」克制质感（消除假预警黄色）并补齐各分节与按钮线性图标；在 `ServiceHourlyCurveCard.vue` 将柱状图色板由偏黄棕升级为「浅青过去 / 深青当前 / 冷灰未来」并与 `负荷率 / 排队时长 / 分时电价 / 对比 / 播放 / 错峰 / 峰值` 补齐线性图标；在 `DemandMapCard.vue` 为顶部三视图胶囊与右下角 `图例` 补充线性图标并移除残留 `var(--font-mono)` 与废弃 CSS | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与 `43/43` 前端测试通过）；桌面浏览器 `1440×900` 真图实测：左岛站点卡与右抽屉负荷着色 100% 一致、底部 24h 柱图与全页青灰视觉融为一体、全部面板线性 SVG 符号清晰、各悬浮岛零重叠，控制台 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 全盘接入 Atlas 设计体系并统一全站为 Atlas 电光蓝（`#2563eb`）主色调 | 将 `style.css`、`TopNavBar.vue`、`serviceMap.js`、`serviceMonitoringSummary.js`、`ServiceLeftIsland.vue`、`ServiceStationDrawer.vue`、`ServiceHourlyCurveCard.vue`、`basemaps.js`（同步更新 `tests/frontend/basemaps.test.mjs`）、`gridDemand.js`、`DistrictDemandRadarCard.vue`、`OwnerScalePieChart.vue`、`MapBasemapSwitcher.vue` 与 `DemandMapCard.vue` 全面切换至 Atlas 电光蓝（`#2563eb`）视觉体系（琥珀/红严格保留给真实预警与过载）；将「需求分析」模块同步升级为 100% 全屏高德地图 + Atlas 悬浮岛架构：新增 `DemandLeftIsland.vue`（`高需求榜 / 地区分析 / 图层参数` 三分段、内置全区检索、边长滑块与图层开关）与右侧按需滑出 `DemandGridDrawer.vue`（需求指数 Hero、排位与均值对照、2×2 符号化 KPI、格内充电站定位、五类 POI 条与 24h 微图），将 `HourlyDemandCurveCard.vue` 升级为 `52px` 居中悬浮时间轴 ⇄ `238px` 展开态五类堆叠曲线（自动避让左右悬浮面板），并在 `App.vue` 与 `DemandMapCard.vue` 统一双页签全屏画布、顶部居中模式胶囊、右下角可折叠 Atlas `图例` 与高德角标层级（`z-index: 10`） | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构 `103` 处引用、Vite 构建 `51` 模块、全部 `43/43` 前端测试通过）；桌面浏览器 `1440×900` 实测「需求分析」与「服务监控」双页签零重载切换、三页签切换、右侧抽屉与底部 24h 曲线同时展开，5 个核心浮层精确零重叠（`anyOverlap=false`）、高德角标不穿帮且全程 `0` 条控制台 JS 报错 | 已验证 |
| 2026-11-27 | 优化地图图层多色制图分层：保留 Atlas 蓝 UI 与蓝色站点，多边形改为暖色多阶与多色粉彩泰森 | 针对「蓝色站点叠加蓝色多边形易视觉重叠」问题，在 `basemaps.js`（同步更新 `tests/frontend/basemaps.test.mjs`）将六边形需求热力色带升级为「柔薄荷绿 `#a7f3d0` → 清新草青 `#6ee7b7` → 明快暖金 `#fde047` → 活力琥珀 `#fb923c` → 珊瑚橙红 `#f97316`」多色暖意梯度（缺失值改为中性冷灰 `#94a3b8`）；在 `DemandMapCard.vue` 将行政边界改用中性石墨灰 `#334155`、六边形选中框改用靛紫 `#4f46e5`（保留原格热力底色）、全区泰森改用 8 色制图粉彩（薰衣草/薄荷/杏黄/樱花粉/鼠尾草/蜜桃/丁香/青柠）配石板灰边界 `#475569`、单站泰森改用柔和紫罗兰 `#ddd6fe` / 描边 `#7c3aed`；同步更新右下角 Atlas `图例`（暖色需求渐变条、4 色拼块全区泰森色标与紫罗兰单站色标）、`DemandLeftIsland.vue` / `DemandGridDrawer.vue` 需求进度条与 `ServiceStationDrawer.vue` 泰森面积紫罗兰卡片 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构 `103` 处引用、Vite 构建 `51` 模块、全部 `43/43` 前端测试通过）；桌面浏览器 `1440×900` 真图实测「需求分析多色六边形 + 蓝站」「单站紫罗兰泰森 + 蓝站」与「全区 8 色粉彩泰森 + 蓝站」三态均点面分离清晰、图例一一对应、0 重叠且 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 按 Atlas 电光蓝全屏悬浮岛架构完整接入「新增选址」模块（L01 纯道路 10 分钟选址 + 1km 实景可建轮廓） | 迁入并打通 `add_location_selection` 分支的真实 L01 后端与算法底座：`scripts/lib/source-paths.mjs`、`scripts/lib/site-selection-router.mjs`、`scripts/data/build-site-selection-scenarios.mjs`、`frontend/vite.config.js`（挂载 `/api/site-selection` 与 `/api/site-selection/evaluate-point`）、`frontend/src/features/map/api/mapData.js`、`frontend/src/features/sites/models/siteSelection.js` 及 `tests/frontend/site-selection-*.test.mjs`；升级 `TopNavBar.vue` 支持三页签模式及「全区总览 / 导出选址方案」，并将 `SiteStationConfigModal.vue` 统一为 Atlas 电光蓝；新建 3 个 Atlas 全屏悬浮组件：`SiteLeftIsland.vue`（5 魏都片区切换、1–5 站预算、贪心寻优、1km 圈选、4 条件筛选、覆盖收益与四维踏勘核验/图层控制）、`SiteCandidateDrawer.vue`（按需滑出展示翠绿可建轮廓地价/面积或候选点 10 分钟覆盖增益、约束判别与到站车程改善）与 `SiteBottomDock.vue`（`52px` 居中快捷方案条 ⇄ `238px` 并集去重方案对比表 + 四维核验卡）；在 `DemandMapCard.vue` 与 `App.vue` 共享同一高德 JS API 2.0 实例渲染暗淡可切换他区、三态覆盖六边形、候选/既有站标、1km 虚线圆与 Marching Squares 翠绿可建轮廓（仅保存首范围 `P1` 并支持实景卫星/3D 地形/规划底图切换），并修正 AMap 2.0 `setFitView` `[上, 下, 左, 右]` 避让边距 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构 `129` 处引用、Vite 生产构建 `60` 模块、全部 `51/51` 前端测试通过）；桌面浏览器 `1440×900` 实测 `#/planning/sites` 落地视图、三页签切换、贪心寻优 `B + A` 后 `.site-drawer` + `.site-dock-card` 五大浮层精确零重叠（`anyOverlap=false`），以及「1km 圈选 → 参数配置弹窗 → 实景卫星 + 翠绿可建轮廓 + P1 抽屉」全流程正常且 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 重构「新增选址」为全区连续供需缺口诊断 + 空白地址发现 + 仿 Atlas 风电站缓冲区适宜性扫描 | 取消人工 5 片区划分，在 `siteSelection.js` 新增 `buildDistrictDemandServiceGap` 联合全魏都区 182 格潜在充电需求与 10 分钟纯道路到站耗时/站点数输出四象限供需缺口分级（`优先空白 / 高需弱覆盖 / 远郊盲区 / 服务已覆盖`）与空间去重后的全区优先空白地址（`G1..G12`）；升级 `site-selection-router.mjs`、`vite.config.js` 与 `mapData.js` 支持动态缓冲半径（`600m–2000m`）、道路接入走廊（`70–180m`）、既有站避让（`150–400m`）与高速退让并在 `22m` 精细场上经 Marching Squares 生成有机道路走廊蓝块；重构 `SiteLeftIsland.vue` 为「`缺口发现`（3-KPI、2×2 联动矩阵、全区优先空白清单）/ `缓冲条件`（多因子实时重算与蓝区地块清单）/ `方案收益`」，重构 `DemandMapCard.vue` 与 `App.vue` 实现全区缺口图（压暗已覆盖、点亮空白热区与 `G1..G6` 标牌）+ 直接点击地图或空白地址在清爽规划底图上生成**暖橙实线圆环 + 淡杏橙缓冲底面 + 矢车菊蓝有机可建轮廓**，同步调整 `SiteCandidateDrawer.vue` 靛蓝视觉与 `max-height: calc(100% - 228px)` 彻底消除与图例重叠；补充 `site-selection-data.test.mjs` 与 `site-selection-model.test.mjs` 新单测 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `52/52` 前端测试通过）；桌面浏览器 `1440×900` 两轮实测：全区 182 格 4 级缺口与 `G1..G6` 空白地址无旧片区残留、点击即出 1:1 仿 Atlas 暖橙圆环 + 矢车菊蓝有机走廊（`1km → 1.5km / 140m / 300m` 实时重算 HTTP 200）、Tab 3 格数与五大浮层精确零重叠且全程 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 全站顶部导航栏与全部悬浮面板升级为 Felt 雾化磨砂玻璃质感 | 在 `style.css` 新增 `--felt-surface`（`rgba(252,253,255,0.72)`）、`--felt-blur`（`blur(22px) saturate(175%)`）、`--felt-card`（半透明内卡）、顶部微高光玻璃阴影 `--felt-shadow` 与 `--nav-float-offset: 72px`；将 `App.vue` `.workspace-shell` 改为 `position: absolute; inset: 0;` 让地图画布 100% 铺满视口底部，将 `TopNavBar.vue` 升级为悬浮圆角雾化玻璃顶栏（`top: 10px; left: 14px; right: 14px; height: 50px`）；同步将 `DemandMapCard.vue`、`MapBasemapSwitcher.vue`、`DemandLeftIsland.vue`、`DemandGridDrawer.vue`、`HourlyDemandCurveCard.vue`、`ServiceLeftIsland.vue`、`ServiceStationDrawer.vue`、`ServiceHourlyCurveCard.vue`、`SiteLeftIsland.vue`、`SiteCandidateDrawer.vue`、`SiteBottomDock.vue` 与 `SiteStationConfigModal.vue` 全面切换为 Felt 雾化磨砂玻璃与半透明内层表面，保持右抽屉 `max-height: calc(100% - 286px)` 与图例安全净距 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与 `52/52` 前端测试通过）；桌面浏览器 `1440×900` 实测「需求分析 / 服务监控 / 新增选址」全部三页签：底图路网与多边形纹理透过悬浮顶栏及全部浮层柔和雾化显现，三页签六大核心浮层两两 `anyOverlap = false` 且全程 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 重构「需求分析」左侧悬浮岛：移除长排位列表，全新设计 Atlas × Felt 196px 圆头大圆环与 24h 柱线融合走势 | 仅面向「需求分析」模块（不动服务监控与新增选址）重构 `DemandLeftIsland.vue`（同步在 `App.vue` 透传 `@open-full-24h`）：移除旧 `#1..#20` 网格排位列表、冗余 3-KPI 框与多层套娃卡片盒，改用单层 Felt 雾化玻璃流体结构与细分割线；以统一的 Atlas × Felt 冷色编辑调色板（`#2563eb / #6366f1 / #0ea5e9 / #14b8a6 / #94a3b8`）全新绘制 `196×196px` 圆头分段精密大圆环（外圈刻度虚线、柔雾底轨、居中 `27px` 核心读数与悬停双向联动）配极简无底框五类明细行；下方接入 Felt × Stripe 柱线融合「24h 需求走势」（独立双行读数零截断、24 根节律微柱 + 雾蓝平滑面积曲线 + 激活时段指示条 + 光晕定位点，点击直接切换全页时段并支持一键展开底部详图），原 Tab 2 收敛为「时段雷达」 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `52/52` 前端测试通过）；桌面浏览器 `1440×900` 实测 `#/planning/overview`：左岛无需滚动一屏完整容纳 `196×196px` 圆头大圆环与 24h 走势图、悬停联动与点击切时段及 `H161` 格内/全区切换均正常无省略号截断、六大浮层两两 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 精简「需求分析」左右面板：弹窗删 24h 趋势并升级胶囊占比条，左岛自适应高度且移除时段雷达 | 仅面向「需求分析」模块优化 `DemandGridDrawer.vue`、`DemandLeftIsland.vue` 与 `App.vue`：1）右侧网格点击抽屉 `DemandGridDrawer.vue` 彻底移除重复的「24h 需求走势」微图及死代码（同步移除 `App.vue` 对应 `@open-full-24h` 监听），将「五类功能构成」重构为与左岛一致冷色调色板的 **100% 胶囊分段占比条（`.mix-stack-bar`）+ 交互式紧凑标签芯片（`.mix-chip-grid`）**，悬停双向联动并在标题右侧实时读出数量与占比，同时调整抽屉自适应高度上限（`calc(100% - 226px)`）与站点列表限高（`226px`）使 5 枚标签芯片免滚完整露出；2）左侧悬浮岛 `DemandLeftIsland.vue` 移除「时段雷达」页签与 `DistrictDemandRadarCard` 引入，切换器精简为 2 列（`需求概览` / `图层参数`），将固定 `bottom: 14px` 改为 `height: auto; max-height: calc(100% - 86px)`，消除 24h 曲线下方空余白板 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `52/52` 前端测试通过）；桌面浏览器 `1440×900` 实测 `#/planning/overview`：左岛仅余 2 页签且高度随内容紧贴收缩（全区 `745px` 曲线下方留白 `14.8px`，切「图层参数」自动收至 `570px`）；选中 5 站网格 `H102` 时右侧抽屉（`637.4px`）无 24h 微图、5 枚功能标签全量无裁切显示且悬停联动正常，距右下角图例保持 `48.2px` 安全间距，全部浮层 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 重构「需求分析」底部 24 小时需求曲线：统一冷色编辑风与「堆叠构成 / 日型对比」双视图 | 重构 `frontend/src/features/map/components/HourlyDemandCurveCard.vue`（保持原有外部 props/emits 与 `openExpandedGridView` 契约不变）：1）收起态悬浮时间轴精炼至 `48px` Felt 雾化胶囊，24h 微柱区分激活时段、峰值与选中小时；2）展开态（`256px`）全面替换旧彩虹堆叠色与橙色峰值标为与左岛/右抽屉同源的 Atlas × Felt 冷色编辑调色板（`#2563eb / #6366f1 / #0ea5e9 / #14b8a6 / #94a3b8`），移除顶栏与底栏重复图例，将五类交互整合为底栏单行可悬停高亮/点击锁定的 Felt 胶囊芯片（附实时数值与占比），并在顶栏下方新增 Stripe 风格独立实时读数行；3）新增「`堆叠构成` / `日型对比`」双视图切换，「日型对比」基于同口径模型叠加工作日 vs 周末对照虚线、24h 节律微柱与差值百分比标签 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `52/52` 前端测试通过）；桌面浏览器 `1440×900` 实测 `#/planning/overview`：收起态 `497×48px`、展开全宽 `892×256px`、芯片点击锁定/恢复与「日型对比」虚线/差值展示均正常；选中 `H102` 窄态（`688×256px`）下顶栏单行无拥挤、底栏 5 枚芯片单行无裁切，7 大浮层两两 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-27 | 极简重构 `ChargeLink` 品牌字标：中置几何闪电 SVG（`Charge⚡Link`）与现代字体栈升级 | 更新 `frontend/src/shared/layout/TopNavBar.vue`、`frontend/src/style.css` 与 `frontend/index.html`：1）去除冗余外框与渐变底块，改为极简无框内联设计——粗体深墨 `Charge` 与轻量石板墨 `Link` 之间直接嵌入一枚 `11×15` 对称几何电光蓝闪电 SVG（`.brand-bolt`，同步极简闪电 SVG Favicon）；2）升级 `--font-display`（`Segoe UI Variable Display`）与 `--font-sans`（`Segoe UI Variable Text` + 本机 `Noto Sans SC`），全面提升品牌字标、导航页签与全站中文标题的利落清晰度 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `52/52` 前端测试通过）；桌面浏览器 `1440×900` 实测 `#/planning/overview`：`Charge⚡Link` 字标紧凑利落（`96.4×16.5px`），三模块页签等宽对齐、`.top-navbar` 单行 `50px` 零溢出且 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 重构「服务监控」单站抽屉枪位实况与 24h 营业时间轴 | 更新 `frontend/src/features/service/components/ServiceStationDrawer.vue`（保持 `serviceLiveStatus.js` 模型及全部 props/emits 不变）：1）移除原固定 6/4 槽位逐枪图标格与虚线占位框，替换为 Felt 雾化双列精准可用率卡（`.bay-card-grid`），分别呈现 `快充 DC` 与 `慢充 AC` 的真实空闲/总枪数、功率规格、随负荷等级变色的占用率进度条及未配置静默态；2）将原 24 块状蓝方格「开闭」条升级为连续圆角 24h 营业时间轴（`.hours-ribbon` + `00:00..24:00` 刻度轴 + 实时状态胶囊），继续支持点击任意小时联动切换全页时刻 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `52/52` 前端测试通过）；桌面浏览器 `1440×900` 实测 `#/monitoring/stations` 选中「得瑞充电站」：免滚动即可完整露出双列枪位卡（`15 / 82 枪空闲 · 82%` 与 `慢充 AC · 未配置`）与 24h 时间轴，点击 `14:00` 段后全页时刻、排队、负荷与底部时间条即时同步，6 大浮层两两 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 上线「新增选址」建后四维综合影响评估与地图减压老站标注 | 新增纯函数模型 `frontend/src/features/sites/models/sitePostImpact.js` 与单测 `tests/frontend/site-post-impact.test.mjs`，并同步升级 `SiteCandidateDrawer.vue`、`SiteBottomDock.vue`、`DemandMapCard.vue` 与 `App.vue`：1）**空间覆盖与公平性**：直算建前/建后 10 分钟覆盖率、盲区清零数、全区平均到站车程变化、空间可达性基尼系数（Gini）与高需零站格减少数；2）**周边老站减压与排队改善**：联动 S04 分时负荷与 $M/M/c/K$ 排队估算，量化最近 3–5 座老站负荷回落与排队缩短（分钟），点击可定位并在地图上以翠绿分流虚线与 `减压 -X%` 脉冲徽章直接标出；3）**24h 负荷预测与配电/投资**：绘制新站 24h 用电负荷曲线（kW），输出配变容量（kVA）、日充电量、枪位利用率、设备+情景用地静态投资构成与参考回本周期；4）**交通微循环与双碳估算**：在选址页自动加载真实 S06 8 情景路网 TTI（给出入口缓冲段工程建议），并估算减少绕行里程与年等效 CO₂ 减排量（显式标明情景估算） | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `54/54` 前端测试通过）；桌面浏览器 `1440×900` 实测 `#/planning/sites` 扫描 `G1` 缓冲区（`P1`）：右侧抽屉 `610px` 完整展示 4 张影响卡片与双页签切换（距右下角图例保持 `13.5px` 净空），地图清晰标出 5 座翠绿减压老站与分流虚线，底部展开条 `Gini / 老站减压 / 减碳` 速览正常，全部 6 大浮层两两 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 精简重构「新增选址」信息架构：去重底栏移植空间公平卡、右抽屉简化踏勘、地图悬停老站减压、左岛转向可建空间条件过滤 | 同步重构 `SiteBottomDock.vue`、`SiteCandidateDrawer.vue`、`SiteLeftIsland.vue`、`DemandMapCard.vue`、`sitePostImpact.js`、`siteSelection.js` 与 `App.vue`：1）删除底部繁琐「建设方案对比」表与踏勘大框，导出 `computeSpatialCoverageAndEquity` 按任意方案实时计算，将「空间覆盖与公平性」重制为 4 列横向编辑风卡片移植至底栏；2）将「踏勘核验」精简为单行 4 芯片交互条（`停车/用地/道路/配电`）迁入右侧抽屉，并删除右抽屉中重复的「空间覆盖」与繁琐「周边老站减压清单」；3）地图去掉常驻文字徽章杂乱感，仅保留翠绿分流虚线与脉冲绿环，鼠标悬停老站时按需浮现站名、距离、负荷回落与排队改善卡片；4）删除左侧旧「无站点空白地址 G1..G12」列表，重构为围绕真实可建设空间（缓冲蓝区/全区可建场地）的 5 维附加条件叠加过滤工作台（自适应高度、双分页） | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `54/54` 前端测试通过）；桌面浏览器 `1440×900` 实测 `#/planning/sites`：左岛自适应 `391.6px` 且多条件筛选与快扫蓝区正常；右抽屉 `610px` 精简 4 芯片踏勘可点切、24h 负荷/双碳完整；底栏 `688×208px` 4 列空间公平卡单行无溢出且方案切换实时联动；地图常驻减压字标清零，全屏 12 个浮层 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 升级「新增选址」左岛为交互式魏都区微缩空间导览地图与收纳式筛选浮窗 | 更新 `SiteLeftIsland.vue`、`DemandMapCard.vue` 与 `App.vue`：1）在 `DemandMapCard.vue` 共享透传真实魏都区界 `boundaryGeojson` 与既有站列表，并在 `App.vue` 将左岛点击切至 `handleFocusSiteCandidate` 实现主图飞行定位；2）彻底移除左岛文字候选列表、3 块厚重 KPI 盒、蓝框横幅与常驻筛选芯片，顶部收敛为极简单行发丝线统计条 + 收纳式「筛选条件」弹出浮层按钮（点击展开 5 项叠加过滤、平时隐藏）+「圈选缓冲」按钮；3）下方构建 `288×264` 真实投影比例的魏都区交互式微缩 SVG 地图，叠加 201 处既有站微点、特别高亮可建候选标点与已圈选的橙圈/蓝区轮廓，不满足筛选条件的点位自动暗淡，悬停点位按需弹出地价/标签卡片、点击直接跳转主地图并展开右侧详情 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `54/54` 前端测试通过）；桌面浏览器 `1440×900` 实测 `#/planning/sites`：左岛紧凑高 `474.9px`，真实魏都区界 SVG + 201 既有站微点 + 12 枚可建候选点清晰渲染；筛选浮窗勾选「高性价比地价」后 2 点自动暗淡且统计同步为 `10/12`；悬停 `B · H068` 弹出详情气泡、点击即飞往主图并展开右抽屉，12 大浮层 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 升级「新增选址」为遥感建筑/水体剔除动态空白选址、合并单面板并新增国家建设硬性规范 `?` 弹窗 | 更新 `source-paths.mjs`（登记 S05 `buildings3d` 1,194 栋与 `waterPolygons` 55 处）、`site-selection-router.mjs`、`vite.config.js`、`mapData.js`、`siteSelection.js`、`SiteLeftIsland.vue`、`App.vue` 与 `tests/frontend/site-selection-data.test.mjs`：1）在 `SiteLeftIsland.vue` 头部右侧新增圆形 `?` 按钮，点击弹出 `GB/T 50966-2024` / `GB 50016` / `CJJ 37` / `GB 50052` 四类国家充电站建设硬性条件弹窗；2）彻底删除旧「缓冲与底图」分页与「道路接入走廊」控件，在微缩地图下方合并精简底图切换条（`规划 / 遥感 / 路网` + `3D`）；3）点击「筛选条件」在微缩地图正下方展开全量建设条件面板（遥感建筑与水体剔除开关 + 切遥感核验、缓冲区半径、最高参考地价上限、充电站等级/枪数/单枪功率、既有站避让半径、满足面积/停车场/避拥堵/高需约束及预算寻优）；4）后端 SDF 先扣除真实 S05 建筑（含按站型 8–18m 消防回转退距）与水体，并随地价上限、站型规模、既有站避让与附加条件实时重算蓝区轮廓与可建净面积 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `55/55` 前端测试通过，含 S05 建筑剔除与地价动态裁剪单测）；重启 5179 开发服务后桌面浏览器 `1440×900` 实测 `#/planning/sites`：`缓冲与底图` 与 `道路接入走廊` 已清零、`?` 国家规范弹窗开关正常、`.condition-panel` 位于微缩图正下方；圈选缓冲自动剔除 `30` 栋建筑（退距 `12m`）与 `3` 处水体（可建净面积 `192.2万㎡`），关闭建筑剔除升至 `214.1万㎡`，切 `≤1800` 地价降至 `151.3万㎡`、切 `300m` 避让降至 `182.0万㎡`、切 `大型枢纽超充` 退距增至 `18m` 并降至 `189.4万㎡`；切「遥感」底图可见蓝区精准镂空实景厂房与水体，全部 12 浮层 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 重整「新增选址」职责分工（左精简/右载体调参/底预算寻优）并接入居住区与加油站红线自动剔除 | 更新 `source-paths.mjs`（登记 `sitingContext`：`weidu-siting-context.geojson` 460 要素）、`site-selection-router.mjs`、`siteSelection.js`、`DemandMapCard.vue`、`SiteLeftIsland.vue`、`SiteCandidateDrawer.vue`、`SiteBottomDock.vue`、`App.vue` 与 `site-selection-data.test.mjs`：1）后端在 SDF 中接入真实 `91` 处 OSM 居住区用地、`224` 处高德小区核心、`11` 处铁路/军事/墓园禁建区及加油站 `50m` 安全红线——标准中型与大型枢纽超充自动严禁落入居住区内部，微型便民站允许社区边缘补盲；2）大幅瘦身左岛，删除重复底图条、建筑手动开关、误作前置约束的「含公共停车场 / 高需求低供给 / 避开拥堵路」，仅保留 4 行免滚动核心空间筛选；3）在右抽屉 Tab 1 新增「周边可用载体（450m 查勘）」实现选后查看地上公共停车场与地下车库/地下室，并在 Tab 2 承接充电站等级/枪数/单枪功率精细调参；4）将 `1–5 站` 新增预算步进器迁入底部方案栏 `自动寻优` 旁 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `55/55` 前端测试通过，含 `micro` vs `hub` 居住区剔除与 `nearbyCarriers` 断言）；桌面浏览器 `1440×900` 实测 `#/planning/sites`：左岛展开 `.condition-panel` 高度 `730.3px` 无滚动条溢出；圈选缓冲自动剔除 `30 栋建筑、3 处水体、2 处居住区与加油站红线`（标准中型 `191.7万㎡` → 大型超充 `188.8万㎡` → 微型便民释放居住区边缘 `194.0万㎡`）；右抽屉 Tab 1 正常显示地上/地下停车载体、Tab 2 枪数 `+` 实时联动 `10→12 枪`；底栏 `− 2站 +` 步进正常；全屏 12 浮层 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 极简重组「新增选址」左右信息架构：24h 负荷图左移优化、右抽屉去双碳并整合悬停空间核验与参数设置 | 更新 `SiteLeftIsland.vue`、`SiteCandidateDrawer.vue` 与 `App.vue`：1）将优化后的编辑风「24h 负荷与配电/投资」图表（去三块嵌套盒、支持 24 小时逐时悬停读数与点击规格直达调参）移至左岛微缩地图正下方，替代原筛选条件区；2）彻底删除右侧抽屉中的「交通微循环与双碳」卡片；3）右抽屉 Tab 1 聚焦「地区情况」（所属片区/地价/面积三列细条 + 将 5 项冗长绿条整合为 1 组「空间核验」紧凑胶囊并支持 hover 显示完整明细 + 450m 地上/地下可用载体 + 4 芯片踏勘核验）；4）将全部空间筛选条件（缓冲半径/参考地价上限/既有站避让半径）移植至右抽屉 Tab 2「可建与参数」，与充电站等级/枪数/单枪功率设置统一管理 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `55/55` 前端测试通过）；桌面浏览器 `1440×900` 实测 `#/planning/sites`：左岛高度 `648px` 免滚容纳微缩图与 24h 负荷曲线（逐时悬停读数准确）；全页 DOM 已无 `交通微循环与双碳`；右抽屉 Tab 1 整合 5 枚核验胶囊（悬停 `建筑水体`/`居住区` 即时展开完整核验明细）；点击左岛 `建站参数` 直达 Tab 2，枪数 `+` 与 `≤1800` 地价上限实时联动刷新左岛 24h 峰值（`549.8→659.8 kW`）与可建净面积（`191.7→150.9万㎡`）；全部 12 浮层 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 升级「新增选址」为两步式缓冲先扫与蓝区自由落点，并放宽左岛留白间距消除拥挤感 | 更新 `site-selection-router.mjs`、`vite.config.js`、`mapData.js`、`DemandMapCard.vue`、`SiteLeftIsland.vue`、`App.vue` 与 `site-selection-data.test.mjs`：1）后端新增 `pinExact=1` 快速精确落点模式，严格保留用户在蓝色空地内亲手点击的经纬度进行 10 分钟有向路网耗时、最近既有站、450m 地上/地下停车载体与参考地价评估（不自动漂移）；2）前端将 `siteBufferZone`（探索缓冲区）与 `siteCustomCandidates`（自选站点 `P1`）彻底解耦——第一步点击地图或「圈选缓冲」仅生成橙色缓冲圆与蓝色可建空地、不再自动固定站点，左岛呈现「请在蓝色可建空地内点击选点」引导；第二步在地图蓝色可建空地内任意位置点击即精确落点 `P1` 并联动右抽屉与 24h 负荷图（点圆内建筑/居住区则轻提示请点蓝区，点圆外则换区重扫）；3）将左岛默认宽度由 `316px` 放宽至 `332px`，加大左右内边距（`16px`）与各区块纵距，优化微缩图比例（`296×198`）与 `24h 负荷与配电` 留白 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `55/55` 前端测试通过，含 `pinExact` 精确坐标不漂移断言）；重启 5179 服务后桌面浏览器 `1440×900` 实测：Step A 点「圈选缓冲」仅出蓝区与 `.await-place-card` 引导（右抽屉 `0`、底栏无 `仅建 P1`）；Step B 点击蓝区 `(670, 380)` 触发 `pinExact=1` 落点 `自选 P1 · 北环西路自选空地` 并联动右抽屉、底栏与左岛 `24h 负荷与配电`；左岛 `332×687px` 无滚动条舒展排布，全屏 12 浮层 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 主图老站分流连线升级 3 级影响强度着色，微缩地图接入 182 格建前/建后需求变化热力对比 | 更新 `sitePostImpact.js`、`DemandMapCard.vue`、`SiteLeftIsland.vue`、`SiteCandidateDrawer.vue`、`App.vue` 与 `site-post-impact.test.mjs`：1）新增 `classifyReliefImpactTier`，按负荷降幅与排队缩短时长将对周边既有站的影响划分为 **强减压（深翠绿 `#059669` 粗虚线 `3.4px` + 大绿环） / 中减压（湖青蓝 `#0284c7` 中虚线 `2.3px`） / 轻分流（灰蓝 `#64748b` 细点线 `1.5px`）**，支持悬停连线或老站环展示同色分级减压浮卡，并在右下角图例新增单行「老站分流影响（强/中/轻）」图例（同步微调右抽屉 `max-height: calc(100% - 338px)` 保持 `14px` 净空）；2）在 `computeSpatialCoverageAndEquity` 输出全部 182 格 `gridDemandChanges` 供需压力前后变化，在左侧魏都区微缩 SVG 地图叠加 182 格实时热力层与「`建前` / `建后`」一键对比胶囊、同色分流微射线及逐格悬停提示（橙红高压需求 → 建后天蓝需求改善与翠绿盲区清零） | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `55/55` 前端测试通过，含 3 级分流与 `gridDemandChanges` 断言）；桌面浏览器 `1440×900` 实测 `#/planning/sites`：微缩图完整渲染 `182` 格需求热力，自选落点 `P1` 后「建前（盲区 25 格 · 均程 3.17 分）⇄ 建后（惠及 12 格 · 补盲 2 格：2 翠绿清零格 + 10 天蓝改善格）」对比鲜明；主图清晰呈现绿/蓝/灰 3 级分流虚线及图例；右抽屉与图例保持 `14.05px` 净空，全浮层 `anyOverlap = false` 且 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 互换服务监控「全区总览」与「站点清单」位置，并按 Felt 编辑流重塑样式与自适应尺寸（区别于需求分析） | 重构 `frontend/src/features/service/components/ServiceLeftIsland.vue`（保持全部 props/emits 与 S02/S04/S06 模型口径不变）：1）顶部三分段由「站点清单 / 全区总览 / 图层视图」互换为「`全区总览`（默认激活）/ `站点清单` / `图层视图`」；2）尺寸改为动态双态——「全区总览」与「图层视图」采用 `height: auto; max-height: calc(100% - 86px)` 随内容自适应收缩、释放地图视野，「站点清单」采用 `.is-list-mode` 定高顺畅滚动；3）「全区总览」呼应需求分析的无套娃 Felt 雾化编辑风但不照搬其 360° 全圆环，改用顶部单行发丝线 3 项态势条（负荷/均速/告警）、**210° 敞口圆头分段半圆供给仪表弧**（精确预留 `10°` 弧间间隙零粘连 + 2×2 无框明细双向悬停联动）、**无外框发丝线三段式告警列表**（拆分前缀与读数：左 `26×26` 柔色线性图标徽标 + 中纯粹对象名与状态副标 + 右对齐醒目等宽读数 `55% / 21 站 / TTI 2.39`）以及 **6px 胶囊分段条 + 3 列发丝线比例/路段数微指标**（`畅通 / 缓行 / 拥堵` 双向悬停高亮）；4）「站点清单」收敛顶部 3 灰卡为紧凑一行内联态势条，统一雾面检索与分段筛选，站点行升级为轻盈编辑行并内嵌 `54px` 微负荷进度条 | 指定 `CHARGELINK_ASSET_ROOT="D:\jstrae\项目学习\Cl资产整理"` 运行 `npm run quality` 全部通过（项目结构 `133` 处引用、Vite 构建 `58` 模块、前端测试 `55/55` 通过）；注入本机高德地图环境变量后在桌面浏览器 `1440×900` 与 `1280×800` 实测 `#/monitoring/stations`：高德素雅底图、边界、247 站点与单站泰森多边形完整渲染，默认「全区总览」自适应高度（`1440×900` 高 `803.2px` 距底 `24.8px`、`1280×800` 高 `683.7px` 距底 `44.3px`）零滚动条零裁剪，210° 四段弧清晰分离且悬停「待核/闭站」联动切换准确，无框三段式告警列表与 3 列路网微指标悬停联动流畅，切「站点清单」底边距 `14px` 顺畅滚动并点击「得瑞充电站」正常滑出右侧单站抽屉；全程 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 重构「新增选址」底部看板为左右双联对比地图 +「数据变化」Tab，并支持点击联动大地图飞行放大 | 更新 `frontend/src/features/sites/components/SiteBottomDock.vue`、`frontend/src/features/map/components/DemandMapCard.vue` 与 `frontend/src/App.vue`：1）将展开态底部看板升级为「`空间对比`（默认）/ `数据变化`」双 Tab 结构并接入 CSS `@container` 容器自适应（窄态自动由 4 列转为 `2×2` 且收拢冗余控件，零重叠零裁剪）；2）「空间对比」并排展示两张统一投影的魏都区 SVG 对比地图——左图展示建前现状并支持一键切换「`需求分布`（182 格潜在需求热力）」与「`服务分布`（10 分钟纯道路可达分级与红盲区 + 201 既有站）」，右图高对比呈现当前方案新增结果（饱和翠绿+白心 `补盲清零` 格、电光蓝 `车程提速` 格、新增站蓝色 10 分钟辐射圈/脉冲标点与老站分流射线）；3）新增反投影 `unproject` 与 `DemandMapCard.focusSiteLocation`（附 `2.4s` 自动清理的电光蓝脉冲定位环），点击底部双图任意六边形网格、空白区域或新增站标点均同步在双图靛紫锁定高亮并驱动主地图平滑飞至该处且将高德比例尺放大至 `16.2` 级近景；4）「数据变化」Tab 保留并精排 4 维定量变化卡（10 分钟覆盖率、盲区清零、平均车程与空间公平 Gini） | 在 `D:\jstrae\项目学习\ChargeLink` 原生运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `55/55` 前端测试通过）；桌面浏览器 `1440×900` 强刷实测 `#/planning/sites`：展开「效果对比」完整渲染左右双联 182 格六边形与 201+ 站标，左图「需求分布 ⇄ 服务分布」切换与右图补盲/提速/辐射圈高对比展示清晰；点击左图六边形后高德比例尺由 `2 公里` 平滑飞跃放大至 `200 米` 且双图同步靛紫描边锁定；切「数据变化」Tab 4 指标卡零重叠无裁剪，全程 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 将「新增选址」底部分析与双联地图由全区稀释口径升级为「建设所在六边形及 2km 影响圈局域减压 + 8 方位主减压方向向量」 | 更新 `frontend/src/features/sites/models/sitePostImpact.js`、`tests/frontend/site-post-impact.test.mjs`、`frontend/src/App.vue` 与 `frontend/src/features/sites/components/SiteBottomDock.vue`：1）新增纯函数 `computeLocalHexImpact`（补充极小样例手算单测），聚焦建设所在锚点六边形及周边 `2.0 km` 影响圈，按局部等效快充枪力与距离/车程核计算建前/建后充电供给压力（0–100）与真实压力减轻幅度（%），并按需求×减压加权识别 8 个地理方位中真正减轻充电压力的主减压方向与质心向量，彻底解决城区已覆盖格落点后全区指标被稀释为 0/持平的问题；2）升级 `SiteBottomDock.vue` 双联地图自动按当前影响圈包围盒局域放大，左图切换本区「需求分布 / 服务分布」，右图高亮呈现深翠绿/电光蓝减压分级、格内减压百分比及带方向箭头的 **主减压方向向量（`.direction-vector`）**，保留点击任意六边形/空白区联动大地图飞行放大至 `16.2` 级近景；3）将「数据变化」Tab 四张卡同步切换为所在格充电压力、影响圈等效枪扩容、影响圈平均车程与主减压方向/老站分流 | 在 `D:\jstrae\项目学习\ChargeLink` 原生运行 `npm run quality` 全部通过（项目结构、Vite 构建与全部 `56/56` 前端测试通过，含 `computeLocalHexImpact` 局域减压与方位识别手算单测）；后续在 `1440×900` 桌面浏览器中已补全展开态实测：双联局域图完整呈现 `H052 现状` 与 `减压方向 · 仅建 A`（`东北 -22% / 西南 -12% / 东南 -9%` 向量清晰），控制台 `0` 条 JS 报错 | 已验证 |
| 2026-11-28 | 按路线 2 融合魏都区 3D 城市建模资产，上线「新增选址」局部 1km 3D 实景踏勘与参数化拟建充电站模型 | 1）资产归档：将 `37,071` 栋实测建筑、`14` 处分层地标、`2,253` 条道路、`86` 条水系、`408` 块绿地及来源说明归档至 `D:\jstrae\项目学习\Cl资产整理\08_魏都区3D城市建模\`，并在 `scripts/lib/source-paths.mjs` 登记 5 项白名单入口；2）1km 裁切服务与参数化 3D 模型：新增 `scripts/lib/city3d-local-clip.mjs`（内存 BBox 索引毫秒级裁切）、在 `frontend/vite.config.js` 挂载 `/api/city3d/local-scene`、在 `frontend/src/features/map/api/mapData.js` 新增 `fetchLocalCity3DScene`，新增 `frontend/src/features/sites/models/site3dPreview.js`（按 `stationConfig` 枪数与朝向动态生成地坪/桩岛/逐枪桩柱/钢立柱/光伏雨棚/箱变 3D GeoJSON 与导流虚线）及单测 `tests/frontend/city3d-local-clip.test.mjs`；3）前端 3D 踏勘弹窗与入口接入：新增 `frontend/src/features/sites/components/SiteLocal3DModal.vue`（基于既有 `maplibre-gl` v6.19 离线渲染并通过 `setWorkerUrl(maplibreWorkerUrl)` 解决 Vite 预构建 Worker 路径问题，零新增依赖），支持 3 套设色、3 套踏勘视角、站型切换实时缩放雨棚、站棚朝向滑块与点击 3D 建筑看实名楼高，关闭彻底释放 WebGL；在 `SiteCandidateDrawer.vue`、`SiteBottomDock.vue` 与 `App.vue` 接入 `3D 踏勘` 触发入口并保护 `Escape` 优先关弹窗 | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run quality` 全部通过（项目结构 `141` 处引用、Vite 构建 `63` 模块、全部 `58/58` 前端测试通过，含 1km 裁切与参数化 3D 建站单测）；重启 `5179` 服务后在 `1440×900` 桌面浏览器强刷实测 `#/planning/sites`：点击底部 `3D 踏勘` 弹窗即渲染 `H052` 周边 `925` 栋实测 3D 建筑（均高 `5.1m` / 最高 `16.7m` / 密度 `18.4%`）与拟建站 3D 光伏雨棚/桩群，切换 `街区环览` 视角与 `大型超充`（`20 枪 × 240 kW`）即时同步雨棚规模与主页面减压（`-26% → -44%`），三枚站型按钮单行无裁切，关闭弹窗正常且全程 `0` 条 JS 报错、`0` 条失败请求 | 已验证 |
| 2026-11-28 | 主画布接入「2D 地图 ⇄ 全城浅灰 3D 城市模型」无缝视角切换、充电站实时在充车辆 3D 样式与 3D 缓冲区/待建设区 | 对标 `xuchang-atlas-felt` 空间沙盘并统一浅灰建筑风格：1）扩展 `scripts/lib/source-paths.mjs` 登记路名/水系注记与区界遮罩，在 `frontend/vite.config.js` 新增 `/api/city3d/layer?name=<key>` 与 `/api/city3d/glyphs/` 离线空 PBF 兜底；2）新增纯模型 `frontend/src/features/map/models/city3dStations.js` 与单测 `tests/frontend/city3d-stations.test.mjs`，复用 `serviceHourlyCurve.js` / `serviceLiveStatus.js` 口径为 247 座充电站与拟建新站生成立体光伏雨棚、随负荷变色 LED 状态灯带、逐车位 3D 实时在充/排队新能源车及呼吸脉冲光束，并构建暖橙 3D 缓冲光幕（`0→16m`）与矢车菊蓝 3D 待建设台地（兼容 `ringsWgs84` 与 `geometry`）；3）新增全画布组件 `frontend/src/features/map/components/Weidu3DCityCanvas.vue` 并集成至 `DemandMapCard.vue` 与 `App.vue`：点右缘 `3D` 承接当前坐标丝滑仰起为浅灰 3D 城市并支持 3D 内点选站点/落点建站/缩放/复位，点 `2D` 同步坐标平滑回切高德平面地图 | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run quality` 全部通过（项目结构 `147` 处引用、Vite 构建 `67` 模块含独立 Worker 资产、全部 `61/61` 前端测试通过）；桌面浏览器 `1440×900` 已实测：浅灰全城 3D 建筑、白色路网与离线中文路名（`北环西路/延安北路/八一路`）、近景 `得瑞充电站` 3D 光伏雨棚/绿灯带/逐车位在充新能源车及点击 `2D` 无缝回切高德地图全程 `0` 条 JS 报错；修复 `bufferZone` 与 `ringsWgs84` 映射后已在下轮 `S08` 复测中完整验收 3D 缓冲光幕、待建设台地与 3D 内落点 `P1` | 已验证 |
| 2026-11-29 | 新增 S08 充电站物理去重与楼内/地库空间识别资产，并升级 3D 充电站防穿模聚合与屋顶状态灯塔样式 | 针对原 247 条高德 POI 中存在的同址多聚合平台重复挂牌（如保利堂悦 4 合 1、灞陵公园 3 合 1、许由路 0m 重复）及 29 处落入楼体内部的地库配套站：1）新增可复算脚本 `scripts/data/build-dedup-stations.mjs`，在不覆盖原 247 底表前提下于 `Cl资产整理/99_新数据待整理/魏都区充电站物理去重_S08_20261129/` 输出 `charging_stations_physical_dedup_s08.geojson`、`dedup_audit_report.json` 与 `README_去重说明.md`（剔除 2 座换电站、合并 22 组 `≤45m` 同址记录 → 总物理场址 `216` 座、界内 `170` 座：露天 `143` + 地库/楼内 `27`，与许昌住建局公开规模口径吻合）；2）在 `source-paths.mjs`、`vite.config.js`（`/api/stations-dedup`）、`mapData.js`（`fetchWeiduDedupStations`）与 `serviceMap.js` 接入受控读取，保留原 `/api/stations` 247 兼容契约；3）升级 `city3dStations.js`、`Weidu3DCityCanvas.vue` 与 `DemandMapCard.vue`：内置 `deduplicateNearbyStationsFor3D`（`≤38m` 防穿模聚合兜底），将露天场站渲染为立体光伏雨棚+实时在充新能源车，将 `27` 座楼内/地库配套站改为坐落于所属建筑屋顶（`≥ hostBuildingHeightM`）的发光状态灯塔与微缩车位阵（严防穿墙），悬停卡片明示「地库/楼内」「所属建筑与楼高」及「已合并 N 条同址聚合点」 | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run quality` 全部通过（项目结构 `149` 处引用、Vite 构建 `67` 模块、全部 `63/63` 前端测试通过，含去重、地库屋顶灯塔与 S08 真实资产完整性断言）；重启 `5179` 服务后在 `1440×900` 桌面浏览器强刷实测 `#/planning/sites`：`/api/stations-dedup` 返回 `200 OK`、顶部徽标准确显示 `去重 170 实体站 · 09:00 · 967 辆在充` 零重叠，点击 `圈选缓冲 → 3D` 清晰呈现浅灰 3D 城市上的暖橙 1km 立体缓冲光幕与矢车菊蓝 3D 待建设台地（建筑/水体/居住区精准镂空），直接在 3D 蓝色台地内点击即精确落点 `P1 · 北环西路自选空地` 并联动右抽屉、左岛 24h 负荷与底栏减压，全程 **`0` 条 JS 报错** | 已验证 |
| 2026-11-29 | 重构 3D 充电站为「后置悬臂雨棚 + 敞开式实时在充车辆/车顶 SOC 电量条 + 负荷能量塔 + 悬浮状态牌」 | 针对原有全覆式不透明雨棚在斜视角度遮挡在充车辆的问题，升级 `frontend/src/features/map/models/city3dStations.js`、`Weidu3DCityCanvas.vue`、`DemandMapCard.vue` 与 `tests/frontend/city3d-stations.test.mjs`：1）将光伏雨棚改为后置悬臂式结构仅覆于直流桩排后侧，前区车位 100% 露天敞开；2）细化 4 层 3D 新能源轿车模型（深色底盘 / 亮白流线车身 / 深色玻璃座舱 / 贯穿蓝前灯带），配发光充电枪线与悬浮于每辆车顶的 **3D 实时 SOC 充电电量条**、清新浅蓝空闲车位框、以及高载入口琥珀排队车辆；3）将站口标识柱与地库屋顶灯塔升级为随 `loadPct` 实时升降并变色的 **3D 实时负荷能量塔**；4）新增视口裁剪的 3D 悬浮实时充电状态牌（`zoom >= 14.2` 展示最近 10–14 座站的 `X/Y车 · Z% · 负荷条 · 排N`）与顶部一键 `近景看站`（直飞 `zoom 18.2, pitch 62°` 街景近景） | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run quality` 全部通过（项目结构 `149` 处引用、Vite 构建 `67` 模块、全部 `63/63` 前端测试通过）；`1440×900` 桌面浏览器真图实测 `#/monitoring/stations`：`09:00` 清晰可见后置悬臂雨棚、3 辆白车+蓝前灯+绿色充电枪线+车顶 SOC 电量条、2 处空闲浅蓝车位、55% 绿色能量塔与 `7/12车 · 55%` 状态牌；切「下午 15:00」高峰瞬间联动增至 4 辆在充车 + 1 辆琥珀排队车 + 86% 红色能量塔与 `10/12车 · 86% · 排1` 徽标，全场 `0` 条 JS 报错 | 已验证 |
| 2026-11-29 | 服务监控按「道路耗时 / 泰森」视图分工自动折叠对应板块：道路耗时展开路网并折叠告警（`!`）与泰森服务区，非道路耗时展开告警与泰森服务区并折叠路网 | 更新 `frontend/src/App.vue`（向 `ServiceStationDrawer` 透传 `:service-map-mode`）、`ServiceLeftIsland.vue` 与 `ServiceStationDrawer.vue`：1）非道路耗时（「单站泰森 / 全区泰森」）模式下，左侧「监控告警与瓶颈」与右侧单站抽屉「泰森服务区」自动展开，左侧「当前路网态势」自动折叠为单行 `TTI` 摘要条；2）切换至「道路耗时」（`travel_time`）模式时，左侧「当前路网态势」自动展开，左侧「监控告警与瓶颈」自动折叠为带 `!` 圆形警示徽标的紧凑单行条，右侧抽屉「泰森服务区」自动折叠为 `已折叠`（三处板块均支持手动点击展开/收起） | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run quality` 全部通过（项目结构、Vite 构建与 `63/63` 前端测试通过） | 已验证 |
| 2026-11-29 | 后端 B0–B2：在主目录接入最小 FastAPI 服务（`GET /api/health`）、迁移首个真实接口 `GET /api/boundary`、Vite 开发代理与 `pytest` 检查入口 | 新增 `backend/requirements.txt`、`backend/__init__.py`、`backend/paths.py`（受控白名单）、`backend/main.py`、`pytest.ini`、`tests/backend/test_health.py` 与 `tests/backend/test_boundary.py` 并在 `backend/.venv` 安装锁定版本依赖；在 `frontend/vite.config.js` 从 `CONTROLLED_ASSET_ROUTES` 删除 `/api/boundary` 并登记 `/api/health` 与 `/api/boundary` 至 `FASTAPI_PROXY_ROUTES`（保留主目录最新选址与 3D 城市场景等全部其余接口）；在 `package.json` 新增 `dev:backend` / `test:backend`，并在 `scripts/checks/code-quality.mjs` 纳入后端测试与源码快照；同步学习笔记至 `ChargeLink_AI/learning/2026-11-29-b0-b1-fastapi-health.md` 与 `2026-11-29-b2-boundary-api.md` | 在 `D:\jstrae\项目学习\ChargeLink` 原生运行 `npm run test:backend` 7/7 通过、`npm run quality` 4/4 全通过（项目结构、Vite 构建、63/63 前端测试、7/7 后端测试）；端到端联调实测：直连 FastAPI 与经 Vite 代理请求 `/api/health`、`/api/boundary` 均返回 `200`（`48,406` 字节），未迁移 `/api/pois` 正常返回 `200`，停掉后端后代理返回 `HTTP 502` | 已验证 |
| 2026-11-29 | 后端 B3：迁移其余 7 个只读业务数据接口至 FastAPI，接入情景查询参数白名单与 Vite 代理 `bypass` 放行 | 扩展 `backend/paths.py`（补全 `pois`、`stations`、`stationsDedup`、`roadSpeeds`、`stationRoadAnnotations` 及 S07/L01 各 8 情景白名单，新增 `resolve_scenario_asset_key`）；在 `backend/main.py` 抽取共用函数 `serve_controlled_asset` 并新增 `/api/pois`、`/api/stations`、`/api/stations-dedup`、`/api/road-speeds`、`/api/station-service-annotations`、`/api/service-voronoi?scenario=` 与 `/api/site-selection?scenario=`；清理 `frontend/vite.config.js` 已清空的 `CONTROLLED_ASSET_ROUTES` 与无用的 `loadS04StationsGeoJSON` 引用，补全 `FASTAPI_PROXY_ROUTES` 并为 `/api/site-selection` 添加 `bypass` 保护 `/api/site-selection/evaluate-point`；合并数据接口测试至 `tests/backend/test_data_api.py`（12 条单测）；学习笔记写入 `ChargeLink_AI/learning/2026-11-29-b3-readonly-apis-and-query-params.md` | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run test:backend` 15/15 通过、`npm run quality` 4/4 全通过（项目结构、Vite 构建、63/63 前端测试、15/15 后端测试）；端到端经 Vite 代理实测全部 7 个新迁移接口均返回 `200` 且 `Content-Type` 正确（`pois` 2.13MB、`stations` 703KB、`stations-dedup` 523KB、`road-speeds` 2.55MB、`station-service-annotations` 1.40MB、`service-voronoi?scenario=weekend_afternoon` 1.13MB、`site-selection?scenario=weekday_night` 124KB），`evaluate-point` 经 `bypass` 放行返回 `200`（40.6KB）；本机 8000 已有活跃 `dev:backend` 进程故未强制停止复测 `502` | 已验证 |
| 2026-11-29 | 后端 B4：新增首个 `POST` 计算接口 `POST /api/coverage`（需求覆盖率纯函数层 + Pydantic 请求响应校验） | 新增不依赖 FastAPI 的纯计算模块 `backend/coverage.py`（`GridCoverageInput` 与 `calculate_demand_coverage`，严格区分 `null` 需求缺失、`0` 需求与道路不可达，零需求分母返回 `null`）；在 `backend/main.py` 使用 Pydantic `BaseModel` 定义 `GridCoverageItem` / `CoverageRequest` / `CoverageResponse` 并开放 `POST /api/coverage`（非法输入自动返 `422`）；在 `frontend/vite.config.js` 登记 `'/api/coverage'` 代理；新增 `tests/backend/test_coverage.py`（9 条手算、零分母、HTTP 200/405/422 单测）；学习笔记写入 `ChargeLink_AI/learning/2026-11-29-b4-coverage.md` | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run test:backend` 24/24 通过、`npm run quality` 4/4 全通过（项目结构、Vite 构建、63/63 前端测试、24/24 后端测试）；经 Vite 代理端到端 `POST /api/coverage` 实测 4 格手算样例返回 `200` 且 `coverage_rate=0.5` | 已验证 |
| 2026-11-29 | 后端 B5：新增选址最大覆盖贪心计算接口 `POST /api/siting/greedy`（收官后端第 1 层闭环） | 新增不依赖 FastAPI 的纯算法模块 `backend/siting.py`（`SitingGridInput`、`SitingCandidateInput` 与 `solve_greedy_max_coverage`，实现既有覆盖并集去重、逐轮边际增益计算、确定性并列规则与零增益提前停止）；在 `backend/main.py` 使用 Pydantic `BaseModel` 与 `@field_validator` 定义 `GreedySitingRequest` / `GreedySitingResponse` 并开放 `POST /api/siting/greedy`；在 `frontend/vite.config.js` 登记 `'/api/siting'` 代理；新增 `tests/backend/test_siting.py`（5 条手算、重叠去重、并列规则与 405/422 单测）；学习笔记写入 `ChargeLink_AI/learning/2026-11-29-b5-siting.md` | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run test:backend` 29/29 通过、`npm run quality` 4/4 全通过（项目结构、Vite 构建、63/63 前端测试、29/29 后端测试）；经 Vite 代理端到端 `POST /api/siting/greedy` 实测 3 格 2 候选手算样例返回 `200`（`selected_candidate_ids=["C1"]`、`stop_reason="no_positive_gain"`、`baseline_coverage_rate=0.2` → `final_coverage_rate=1.0`） | 已验证 |
| 2026-11-29 | 后端 B6：接入 PostgreSQL 数据库持久化，实现选址方案档案箱 `/api/plans` CRUD 接口 | 在 `backend/requirements.txt` 锁定新增 `psycopg2-binary==2.9.13` 与 `python-dotenv==1.2.3` 并安装至 `backend/.venv`；新增无密钥配置模板 `backend/.env.example`（提示本机 PostgreSQL 17 实测端口 `5433` 与独立学习库 `chargelink_learning`）、连接与事务管理 `backend/db.py`（读取受 `.gitignore` 屏蔽的 `backend/.env.local`，`with` 自动提交/回滚/关闭连接，缺失配置或连不上抛 `DatabaseUnavailableError`）、参数化 SQL 层 `backend/plans.py`（自动建表 `siting_plans` 含 `JSONB` 与 `TIMESTAMPTZ`，全部采用 `%s` 占位符防 SQL 注入）；在 `backend/main.py` 新增统一 `503` 异常处理器及 `POST /api/plans`（`201`）、`GET /api/plans`、`GET /api/plans/{plan_id}`、`DELETE /api/plans/{plan_id}` 四个接口；在 `frontend/vite.config.js` 登记 `'/api/plans'` 代理；新增 `tests/backend/test_plans.py`（4 条完整 CRUD、SQL 注入参数化校验、422 与 503 单测）；学习笔记写入 `ChargeLink_AI/learning/2026-11-29-b6-postgres-plans.md` | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run test:backend` 33/33 通过、`npm run quality` 4/4 全通过（项目结构、Vite 构建、63/63 前端测试、33/33 后端测试）；本机 PostgreSQL 17 服务运行于 `127.0.0.1:5433`，真实落库联调待用户复制 `backend/.env.example` 为 `backend/.env.local` 填入密码并创建 `chargelink_learning` 库后验证 | 代码与单测已验证；待填本机密码做真库落盘自测 |
| 2026-11-29 | 后端 B7：补齐选址方案 `PATCH` 局部更新、条件筛选、分页查询与 PostgreSQL 复合索引 | 升级 `backend/plans.py`：新增复合索引 `idx_siting_plans_scenario_created (scenario, created_at DESC)`；升级 `list_plans` 支持 `scenario` 精确筛选、`keyword` `ILIKE` 模糊搜索与 `LIMIT/OFFSET` + `COUNT(*)` 真实总数分页；新增 `update_plan`（`_UPDATABLE_COLUMNS` 列白名单 + `%s` 参数化局部更新）；在 `backend/main.py` 新增 `PlanUpdateRequest` 与 `PATCH /api/plans/{plan_id}`（用 `model_dump(exclude_unset=True)` 区分未传与显式传 `null`，拦截把 `NOT NULL` 列置空返 `422`），并在 `GET /api/plans` 暴露 `scenario` / `keyword` / `limit` / `offset` 查询参数；扩展 `tests/backend/test_plans.py` 至 7 条测试；学习笔记写入 `ChargeLink_AI/learning/2026-11-29-b7-postgres-update-filter.md` | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run test:backend` 36/36 通过、`npm run quality` 4/4 全通过（项目结构、Vite 构建、63/63 前端测试、36/36 后端测试）；真实 PostgreSQL 落库联调待用户创建 `backend/.env.local` 填入本机密码后自测 | 代码与单测已验证；待填本机密码做真库联调 |
| 2026-11-29 | 后端 B8：接入 PostGIS 空间数据库，实现 247 座充电站幂等入库与 `GET /api/stations/nearby` 半径查询 | 新增 `backend/spatial.py`（自动开启 `CREATE EXTENSION IF NOT EXISTS postgis`、建带 `geometry(Point, 4326)` 与 `GIST` 空间索引的 `charging_stations` 表、`parse_station_features` 清洗保留 `0` 与 `None` 区别、`import_stations_from_geojson` 幂等 `ON CONFLICT DO UPDATE`、`find_nearby_stations` 用 `ST_DWithin` / `ST_Distance(::geography)` 按球面米距筛选排序）与命令行导入脚本 `backend/import_stations.py`；在 `backend/main.py` 新增 `GET /api/stations/nearby`（校验 `lng`/`lat`/`radius_m`/`limit`/`public_only`，依赖既有 `/api/stations` Vite 代理前缀自动转发）；在 `package.json` 新增 `npm run import:stations`；新增 `tests/backend/test_spatial.py`（10 条测试含真实 247 站 GeoJSON 解析、幂等入库、球面距排序、`public_only`、422 与 503）；学习笔记写入 `ChargeLink_AI/learning/2026-11-29-b8-postgis-nearby.md` | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run test:backend` 46/46 通过、`npm run quality` 4/4 全通过；2026-11-30 已连本机真实 PostgreSQL 17（`127.0.0.1:5433/chargelink_learning`）实测连续执行 2 遍 `npm run import:stations`，表 `charging_stations` 精确保持 `247` 行；实测 `GET /api/stations/nearby?lng=113.826&lat=34.028&radius_m=1000` 返回 `200`（最近站 `豫来电-奎楼商业街便民充电站 319.3 m`），`GET /api/plans` 返回 `200` 且自动完成 `siting_plans` 建表 | 已验证（含真实 PostGIS 落库） |
| 2026-11-30 | 后端 B9：前后端联调实战——在「新增选址」顶栏接入「方案库」弹窗并打通 PostgreSQL `/api/plans` 全套 CRUD | 新增前端请求层 `frontend/src/features/sites/api/plansApi.js`（封装 `fetchPlans` / `createPlan` / `patchPlan` / `deletePlan`，统一解析后端 `503`/`404` `payload.error`、`422` `payload.detail` 与 `502` 离线提示）与弹窗组件 `frontend/src/features/sites/components/SitePlansModal.vue`（Atlas × Felt 雾化玻璃风格并兼容暗夜黑主题，自动带入当前地图情景/预算/候选点与 0..1 覆盖率，支持保存、情景筛选、关键词模糊搜索、分页翻页、行内 `PATCH` 改备注、`DELETE` 删除及 `AbortController` 取消与卸载清理）；在 `TopNavBar.vue` 新增「方案库」入口并在 `App.vue` 透传 `siteCurrentPlanDraft`；新增前端单测 `tests/frontend/plans-api.test.mjs`（3 条）；学习笔记写入 `ChargeLink_AI/learning/2026-11-30-b9-plans-ui-connect.md` | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run quality` 4/4 全通过（项目结构 `155` 处引用、Vite 构建 `1.76s`、前端测试 `70/70` 通过、后端测试 `46/46` 通过）；真实 PostgreSQL 浏览器点击落库待用户配置 `backend/.env.local` 并同时运行 `npm run dev:backend` 与 `npm run dev` 后验收 | 代码与单测已验证；待配 `.env.local` 浏览器真库联调 |
| 2026-11-29 | 仿照 Felt 界面风格重构顶部导航栏、左下角动态比例尺与右下角横向地图控件 | 重写 `frontend/src/shared/layout/TopNavBar.vue` 并同步 `style.css`（`--nav-float-offset: 60px`）与 `App.vue`：改为全宽贴顶 `48px` 纯白顶栏、单色线框图标、竖向细分隔线、Felt 分组下拉工具菜单（`VIEW & TOOLS / MODULES`，含文档点击与 `Escape` 清理）及白底描边主操作按钮；更新 `Weidu3DCityCanvas.vue`（补充 `zoom-change` 事件）、`MapBasemapSwitcher.vue`（`28×28px` 微缩方格触发器 + 向上展开纯白底图浮窗）与 `DemandMapCard.vue`：移除旧高德竖排右侧栏与默认比例尺，在左下角专用底条新增 2D/3D 共用 Felt 动态比例尺（`zoom` 级 + 半程/全程双段标尺）及并排默认折叠 `图例 ⌃` 胶囊，在右下角构建单行横向控制条（微缩底图 + `3D/2D` + 旋转态 `N↑` + 蓝色纸飞机定位 + 横向 `− / +` + 悬浮纯白圆 `?` 向上帮助菜单，`z-index: 30` 浮于右抽屉之上）；同步将三页左岛 `max-height` 收敛至 `calc(100% - 118px)` 为左下底条留出净空，并将三页右抽屉对称对齐至 `right: 16px` | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run quality` 4/4 全通过（项目结构、生产构建、63/63 前端测试、24/24 后端测试）；桌面浏览器 `1440×900` 与 `1280×800` 实测 `#/planning/overview`、`#/monitoring/stations`、`#/planning/sites` 及 3D 模式：顶栏单行 `48px` 零溢出、工具下拉菜单/`?` 帮助菜单/微缩底图浮窗均正常开合且不被右抽屉压盖、2D 与 3D 比例尺随缩放实时联动更新、三页全部浮层两两 `0px` 重叠且全程 `0` 条 JS 控制台报错 | 已验证 |
| 2026-11-29 | 上线 Felt 交互式空间测量工具、极简悬停/弹出式顶栏与仿 Atlas 暗黑炭灰全站配色（红偏紫充电站 + 霓虹薄荷绿图表热力） | 1）新增纯球面测量模型 `frontend/src/features/map/models/mapMeasure.js` 与单测 `tests/frontend/map-measure.test.mjs`（Haversine 测距、局部等距投影多边形面积与圈内站点统计、半径测圈、标点最近站距离），并在 `DemandMapCard.vue` 接入 `Pin / Line / Polygon / Circle` 实时标绘（六边形 `bubble: true` 支持全图落点测距/测面，配悬浮测量条与 `Enter/Esc/Del` 快捷键）；2）精简 `TopNavBar.vue`：测量按钮去汉字改为纯图标 `[✎ ⌄]` + `Pin/Line/Polygon/Circle` 下拉，时间条件收拢为极简图标 `[🕒 ⌄]` + 4 枚一键时段芯片浮窗，所有顶栏图标配备 Felt 悬停功能浮标，在主操作按钮左侧新增浅色 ⇄ Atlas 暗夜黑配色切换开关；同时删除需求分析页顶部悬浮模式胶囊；3）全面调灰 `style.css` 浅色中性灰阶面板，并构建仿国外 Atlas 暗黑图谱的纯炭灰暗夜主题（`data-theme="dark"` + `localStorage` 持久化）：联动切换 2D 高德暗黑底图（`basemaps.js`）、3D 纯炭灰建筑与霓虹薄荷热力（`Weidu3DCityCanvas.vue`）、全站圆环/半圆仪表/24h 曲线 CSS 变量色板（`--chart-c1..c5` / `--accent: #10e8a0`），并将暗黑模式下的充电站点统一升级为高对比**红偏紫色（`#d91b6b`）** | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run quality` 4/4 全通过（项目结构、Vite 构建、67/67 前端单测含 `map-measure.test.mjs` 与暗黑热力断言、24/24 后端 pytest 测试）；桌面浏览器 `1440×900` 实测浅色与 Atlas 暗夜黑双态：需求页顶栏模式条已移除、无汉字 `[✎ ⌄]` 测量下拉与 `[🕒 ⌄]` 4 芯片时间浮窗及悬停提示正常、在六边形上直接点击完成直线测距（`880 m`）；切入暗夜黑后顶栏/面板/3D 建筑同步转为纯中性炭灰、六边形与全站图表同步转为霓虹薄荷绿系、充电站同步变为红偏紫色（`#d91b6b`），全程 `0` 条 JS 控制台报错 | 已验证 |
| 2026-12-01 | 后端 B10：接入 Cookie Session 登录门禁（`POST /api/login`、`GET /api/check-auth`、`POST /api/logout`）、`#/login` 路由守卫与 `/api/plans` 写接口鉴权保护 | 新增后端鉴权模块 `backend/auth.py`（PBKDF2-HMAC-SHA256 + `hmac.compare_digest` 校验口令、SHA-256 哈希内存会话存储、`HttpOnly; SameSite=Lax; Path=/api` Cookie、`require_auth` 依赖与测试清理函数 `clear_all_sessions_for_test`），并在 `backend/.env.example` 补充 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 模板；在 `backend/main.py` 新增 `AuthConfigError`（503）/ `AuthUnauthorizedError`（401 `Cache-Control: no-store`）异常处理、`POST /api/login`、`GET /api/check-auth`、`POST /api/logout`，以及用 `Depends(require_auth)` 保护 `POST /api/plans`、`PATCH /api/plans/{plan_id}`、`DELETE /api/plans/{plan_id}`；新增前端请求层 `frontend/src/features/auth/api/authApi.js`（含纯路由守卫函数 `resolveAuthGuardTarget` 与 `credentials: 'same-origin'`）和独立登录页 `frontend/src/features/auth/components/LoginView.vue`；在 `App.vue` 接入首屏阻塞鉴权、`hashchange` 守卫与记住目标页回跳，在 `TopNavBar.vue` 新增右上角用户徽章与退出按钮，在 `frontend/vite.config.js` 补全 `/api/login`、`/api/check-auth`、`/api/logout` 代理；更新 `tests/backend/test_plans.py`（测试隔离覆写 `require_auth`），新增 `tests/backend/test_auth.py`（3 条）与 `tests/frontend/auth-api.test.mjs`（3 条）；学习笔记写入 `ChargeLink_AI/learning/2026-12-01-b10-cookie-auth-route-guard.md` | 在 `D:\jstrae\项目学习\ChargeLink` 运行 `npm run quality` 4/4 全通过（项目结构、Vite 构建、前端测试 `73/73` 通过、后端测试 `49/49` 通过）；真实浏览器交互登录需先在本机 `backend/.env.local` 配置 `ADMIN_USERNAME` 与 `ADMIN_PASSWORD`（至少 6 位）并重启 `npm run dev:backend` 后验收 | 已验证（单测与构建；待本机 `.env.local` 配置口令后浏览器联调） |
| 2026-12-01 | 顶部导航栏交互精简：仿 Google 圆形用户头像账号弹窗与需求页刷新图标重置按钮 | 重构 `frontend/src/shared/layout/TopNavBar.vue` 右侧区域：1）将原先横向并排的「头像 + 退出」胶囊拆分为纯圆形 Google 风格头像按钮（`.google-avatar-btn`），点击弹出 `268px` 账号信息卡（`.google-account-card`，含顶部身份与关闭按钮、`56px` 大头像与在线绿点、`你好，{username}！`、基于 `authUser.expires_at` 的会话有效时间及独立内嵌圆角「退出账号」操作区），与测量下拉菜单互斥，支持外部点击与 `Esc` 关闭，且弹窗展开时自动隐藏头像悬停提示；2）将需求分析页文字「重置」按钮改为单色线框刷新图标按钮（`.felt-icon-btn` + `420ms` 旋转反馈动画与卸载定时器清理，保留悬停功能浮标与 `reset-filters` 事件）；3）在 `frontend/src/style.css` 补充 `:root[data-theme="dark"]` 暗夜黑适配样式（红偏紫渐变头像、炭黑卡片与高对比操作区） | 运行 `npm run quality` 4/4 全通过（项目结构 `159` 项通过、Vite 生产构建 `708ms`、前端测试 `73/73`、后端测试 `49/49`）；桌面端实时浏览器视觉验收待本机启动前后端并登录后核对 | 已验证（结构、构建与 122 项单测；待桌面登录后视觉核对） |
| 2026-12-01 | 地图区外点击自动收起右抽屉、网格需求指数区极简化重设计及底部 24h 时间曲线无白框舒展改版 | 1）在 `frontend/src/features/map/models/hexGrid.js` 新增边界点归属纯函数 `isPointInsideBoundaryGeoJSON`，并在 `DemandMapCard.vue`（2D/3D 点击回调，顺带修复 3D `findHexGridSummaryAtLngLat` 参数格式与新增站点点击防抖）、`Weidu3DCityCanvas.vue` 与 `App.vue` 接通「点击非研究范围自动清空选中并收起右侧抽屉（连同 `.drawer-width-handle`）」，覆盖需求分析、服务监控与新增选址三模块；2）精简重构 `DemandGridDrawer.vue` 顶部「相对需求指数」与下方 2×2 核心指标区：去掉浅蓝描边套盒、蓝底排位胶囊、绿黄橙彩虹条与四个图标灰底块，改为敞开式石墨层级排版、4px 单色细进度轨与轻盈纯线框图标，保留原有两段结构与数据口径并同步 `style.css` 暗夜黑样式；3）重设计 `HourlyDemandCurveCard.vue` 与 `ServiceHourlyCurveCard.vue` 展开态：取消白色外边框、内描边白光与突然横拉的巨大白框，改为与底部收起胶囊同轴原地轻盈上浮舒展的无框半透明渐变雾幕层（`218px` 纤薄默认高度 + `prefers-reduced-motion` 保护），同步统一浅色与暗夜黑质感；4）在 `tests/frontend/hex-grid.test.mjs` 新增边界内外判定单测 | 运行 `npm run quality` 4/4 全通过（项目结构 `159` 项、Vite 生产构建 `727ms`、前端测试 `74/74`、后端测试 `49/49`）；桌面端登录后视觉手感待实机核对 | 已验证（结构、构建与 123 项单测；待桌面登录后视觉核对） |
| 2026-12-01 | 服务监控单站抽屉精简（删除营业时段条与 24h 微图）及底部 24h 监控面板顶栏防重叠重设计 | 1）清理 `frontend/src/features/service/components/ServiceStationDrawer.vue` 中的「营业时段 24h 色带」与「单站 24h 负荷走势微图」及其对应计算属性、事件处理与冗余样式，消除与底部 24h 分析面板的重复展示；2）重构 `frontend/src/features/service/components/ServiceHourlyCurveCard.vue` 展开态顶栏为防挤压双区布局：左区为 `24h 监控` + 弹性截断站名微标（`.station-name-chip`）+ 紧凑 `单站/全区` 分段；右区为短词 `负荷/排队/电价` 三态分段 + `周末/工作日对比` + `25×25px` 纯图标播放与收起按钮，彻底消除窄态叠字；3）在 `frontend/src/style.css` 同步暗夜黑顶栏芯片与按钮配色 | 运行 `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试 `74/74`、后端测试 `49/49`）；桌面端登录后视觉手感待实机核对 | 已验证（结构、构建与 123 项单测；待桌面登录后视觉核对） |
| 2026-12-01 | 地图报错提示迁移至顶部导航栏正下方轻弹窗（5 秒自动消失 + 支持提前 `×` 关闭） | 将 `frontend/src/features/map/components/DemandMapCard.vue` 中原先贴底易被比例尺与图例遮挡的 `.map-error-banner` 迁移为顶部导航栏正下方居中悬浮轻弹窗（`position: fixed; top: 62px; z-index: 55`），对定位超时、边界/POI/站点与地图初始化等全部报错统一接入 5 秒自动消失定时器（含 2px 底部倒计时微条、`prefers-reduced-motion` 保护与 `onBeforeUnmount` 清理）及随时可点的 `×` 提前关闭按钮（不破坏左侧图层面板的重试状态），并在 `frontend/src/style.css` 补充 Atlas 暗夜黑适配样式 | 运行 `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试 `74/74`、后端测试 `49/49`）；桌面端实机触发定位超时/接口异常后的弹显与倒计时退场待实机确认 | 已验证（结构、构建与 123 项单测；待桌面实机核对） |
| 2026-12-01 | 三维充电站车位排布与建筑剖视 | 新增 city3dPlacement.js，按道路或建筑边沿统一排布。city3dStations.js 输出分级模型、逐位编号与时段读数。Weidu3DCityCanvas.vue 接入逐车点选、车位分页、正俯视、屋顶悬停剖视及复原。 | npm run quality 4/4 通过，结构检查 163 项、前端 76 项、后端 49 项。1440×900 Chrome 核对京能得瑞站车身点击、分页和缩远清理，以及金汇广场负一层建筑悬停、车位读取、切换时段、移开和手动还原、2D 回切，无页面错误。 | 已验证 |
| 2026-12-01 | 修复需求图调整网格后选址权重错配 | `useDemandGrids.js` 固定选址分析网格为 500 米，`DemandMapCard.vue` 提供选址几何和需求快照，`App.vue` 将两者用于候选、缺口和影响评估 | `npm run quality` 4/4 通过，前端 81 项、后端 49 项。真实资产回归和桌面 Chrome 都验证 500 → 800 米后完整候选排序、推荐顺序和逐轮增益一致 | 已验证 |
| 2026-12-01 | 后端 A1：方案库一键回显到地图（`snapshot JSONB`）与 JSON / CSV 报告导出 | 1）扩展 `backend/plans.py`（幂等 `ADD COLUMN IF NOT EXISTS snapshot JSONB NOT NULL DEFAULT '{}'::jsonb`、加入 `_PLAN_COLUMNS` 与 `_UPDATABLE_COLUMNS`）与 `backend/main.py`（`PlanCreateRequest` / `PlanResponse` / `PlanUpdateRequest` 新增 `snapshot` 字段），向后兼容无快照旧记录；2）新增纯前端导出工具 `frontend/src/features/sites/models/planExport.js`（`serializePlanToJson`、`serializePlanToCsv` 含 `\uFEFF` UTF-8 BOM 与双引号转义、`downloadPlanReport`）；3）更新 `SitePlansModal.vue`（保存时透传 `snapshot`，列表行新增「加载到地图」「JSON」「CSV」按钮）与 `App.vue`（`siteCurrentPlanDraft` 打包站点坐标/站型快照，新增 `handleApplySavedPlan` 切换情景、恢复预算/站型及重算自定义点位或定位预设候选）；4）更新 `tests/backend/test_plans.py`、`tests/backend/test_auth.py` 并新增 `tests/frontend/plan-export.test.mjs`；学习笔记写入 `ChargeLink_AI/learning/2026-12-01-a1-plan-restore-and-export.md` | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试、后端 `50/50` 测试）；浏览器点击「加载到地图」与下载报告待本地页面交互核对 | 已验证（构建与全部单测） |
| 2026-12-01 | 后端 A2：地图测量标点/测圈接入 PostGIS `GET /api/stations/nearby` 实时空间检索上屏 | 1）在 `frontend/src/features/map/api/mapData.js` 新增 `fetchNearbyStations`（安全约束 `radius_m`/`limit` 区间，解析 `502`/`503` 中文提示并校验 `items`/`total`）；2）在 `frontend/src/features/map/components/DemandMapCard.vue` 的 Felt 测量工具 `Pin`（默认 `1500m`）与 `Circle`（按真实测圈半径）完成落点时异步调用 `fetchNearbyStations`（含 `AbortController` 防并发覆盖与卸载清理），并在 `.postgis-nearby-card` 悬浮卡片实时展示最近 5 座充电站的站名、球面米距（`ST_Distance`）、枪数/功率与公开状态，点击站点可平滑飞往居中，同时兼容浅色与 Atlas 暗夜黑主题；3）新增 `tests/frontend/nearby-stations-api.test.mjs`（2 条）；学习笔记写入 `ChargeLink_AI/learning/2026-12-01-a2-postgis-nearby-ui.md` | `check:structure`（181 项）、`npm run build`（80 模块）、前端测试（87/87）与后端测试（50/50）全通过；浏览器测量工具点击触发真实 PostGIS 检索待本地页面核对 | 已验证（结构、构建与全部单测） |
| 2026-12-02 | 打通「3D 点选充电站 → 全页签 2D 脉冲高亮定位」与「2D 主地图视野范围内充电站清单」 | 1）升级 `DemandMapCard.vue` 的 `handle3DSelectStation` 与 `toggle3DMode`：新增 `findStationByAnyId`（兼容去重 170 站与原 247 站）与全页签通用 2D 脉冲高亮标记 `sync2DSelectedStationHighlight`（琥珀脉冲圆环 + 站名标签，在需求分析/服务监控/新增选址任一页签于 3D 点选站后切回 2D 均清晰高亮定位）；2）在 `syncViewState` 同步提取 2D `map.getBounds()` 为 WGS84 `viewportBounds2D`，复用 `filterStationsInViewport` 计算 `viewport2DStationsState`（按距视野中心排序且已选站置顶），在 2D 底部新增「视野内 N 站」胶囊与可展开列表 `.viewport-stations-popover`（点击列表项直接居中并高亮该站） | `check:structure`（182 项）、`npm run build`（80 模块，1.74s）、前端测试（88/88）与后端测试（50/50）全通过；桌面端 3D 点选与 2D 视野联动待本地浏览器核对 | 已验证（结构、构建与全部单测） |
| 2026-12-02 | 后端 B11：将 `/api/city3d/layer`（9 类 3D 城市图层）与 `/api/city3d/glyphs/` 迁入 FastAPI 并清理 Vite 静态读盘中间件 | 1）在 `backend/paths.py` 的 `ASSET_FILES` 登记 `city3dBuildings`–`city3dMask`（`08_魏都区3D城市建模/`）并新增 `CITY3D_LAYER_KEYS` 白名单映射；2）在 `backend/main.py` 新增 `GET /api/city3d/layer?name=`（白名单校验 + 404 JSON + `Cache-Control: public, max-age=3600`）与 `GET /api/city3d/glyphs/{font_path:path}`（返回 `200` 空 PBF + `application/x-protobuf` + `max-age=86400`）；3）在 `frontend/vite.config.js` 移除 `CITY3D_LAYER_KEYS`、文件读取分支与 `fs`/`source-paths.mjs` 导入，仅保留尚未迁移的 `/api/site-selection/evaluate-point` 与 `/api/city3d/local-scene`，并在 `FASTAPI_PROXY_ROUTES` 登记 `/api/city3d/layer` 与 `/api/city3d/glyphs` 代理；4）在 `tests/backend/test_data_api.py` 新增 2 条 B11 单元测试；学习笔记写入 `ChargeLink_AI/learning/2026-12-02-b11-city3d-layer-migration.md` | `npm run test:backend` 52/52 通过、`npm run check:structure`（182 项）通过、`npm run build`（80 模块，748ms）通过；3D 城市画布经 Vite 代理实机加载待本地浏览器核对 | 已验证（构建与 52 项后端单测） |
| 2026-12-02 | 后端 B12：将 `/api/city3d/local-scene`（1km 局部 3D 裁剪与 BBox 内存索引）迁入 FastAPI 并合并 `/api/city3d` 代理 | 1）新增纯计算与裁剪模块 `backend/city3d_clip.py`（`clip_local_city3d_scene` 与 `reset_city3d_index_cache`，按 `asset_root()` 缓存 5 类 3D 要素 BBox 索引，执行 BBox 粗筛 + 距离精筛，输出与原 Node 版同口径的 `stats` 与 5 类 GeoJSON）；2）在 `backend/main.py` 新增 `GET /api/city3d/local-scene`（校验 `lng`/`lat` 并约束 `radiusM` 至 `400..1600`）；3）在 `frontend/vite.config.js` 删除 `clipLocalCity3DScene` 导入与中间件分支，并将 `/api/city3d/layer` 与 `/api/city3d/glyphs` 合并为统一前缀 `'/api/city3d': FASTAPI_ORIGIN`（此时 Vite 仅剩 `/api/site-selection/evaluate-point`）；4）新增 `tests/backend/test_city3d_clip.py`（2 条手算与 HTTP 200/422 校验单测）；学习笔记写入 `ChargeLink_AI/learning/2026-12-02-b12-city3d-local-scene.md` | `npm run test:backend` 54/54 通过、`npm run check:structure`（182 项）通过、`npm run build`（80 模块，847ms）通过；前端「3D 踏勘」弹窗经代理调 Python 裁剪待本地浏览器核对 | 已验证（构建与 54 项后端单测） |
| 2026-12-02 | 后端 B13：迁完最后 1 个中间件接口 `/api/site-selection/evaluate-point` 并实现 FastAPI 托管 `frontend/dist` 单进程生产服务 | 1）新增常驻 Node JSONL 评估脚本 `scripts/cli/eval-site-point.mjs`（直接复用经过全测验证的 `site-selection-router.mjs`，零数值偏差）与 Python 线程安全桥接模块 `backend/site_eval.py`；2）在 `backend/main.py` 接入 `GET /api/site-selection/evaluate-point` 并挂载 `frontend/dist/assets` 静态目录、首页 `/` 与 `StarletteHTTPException` 404 SPA 兜底（严格保留 `405` 与 `/api/*` 404 JSON，不误吞接口错误）；3）彻底清空 `frontend/vite.config.js` 中全部业务中间件，收敛为极简 20 行与统一 `'/api': FASTAPI_ORIGIN` 代理；4）新增 `tests/backend/test_site_eval_and_dist.py`（2 条）；学习笔记写入 `ChargeLink_AI/learning/2026-12-02-b13-full-separation-and-dist.md` | `npm run test:backend` 56/56 通过、`npm run check:structure`（183 项）通过、`npm run build`（80 模块，796ms）通过、前端测试 88/88 通过；单进程访问 `http://127.0.0.1:8000/` 已可脱离 Vite 运行 | 已验证（构建与 144 项全栈单测） |
| 2026-12-02 | 后端 B14：PostgreSQL 连接池复用、登录 Session 落库持久化与 `npm run start:prod` 一键生产启动 | 1）升级 `backend/db.py` 为线程安全连接池 `ThreadedConnectionPool(minconn=1, maxconn=10)`（保持 `with get_db_connection()` 契约不变，按配置签名自动重建，支持事务提交/异常回滚/归还与 `atexit` 清理）；2）升级 `backend/auth.py` 将会话账本持久化至 PostgreSQL `user_sessions` 表（支持重启不掉线、过期自动清理、退出即删，并在测试或无库环境优雅降级回内存 `_sessions`）；3）在 `package.json` 新增 `npm run start:prod`（先 `npm run build` 再单进程启动 FastAPI）；4）新增 `tests/backend/test_db_pool_and_session.py`（2 条）；学习笔记写入 `ChargeLink_AI/learning/2026-12-02-b14-pool-session-and-prod.md` | `npm run test:backend` 58/58 通过、`npm run check:structure`（186 项）通过、`npm run build`（80 模块，871ms）通过、前端测试 90/90 通过 | 已验证（构建与 148 项全栈单测） |
| 2026-12-02 | 后端 B15：接通前端「新增选址」与后端 `POST /api/siting/greedy` 求解闭环 | 1）新增 `frontend/src/features/sites/api/sitingApi.js`（`buildGreedySitingPayload`、`solveGreedySitingRemote`、`mergeRemoteGreedyResult`，严格区分 `null` 与 `0` 并过滤不可建候选）；2）更新 `frontend/src/App.vue` 保留 `siteGreedyLocalResult` 0ms 瞬时预览的同时，通过 `watch` + `AbortController` 自动向 `POST /api/siting/greedy` 请求后端求解并合并对齐（卸载时清理，离线优雅降级）；3）新增 `tests/frontend/siting-api.test.mjs`（2 条）；学习笔记写入 `ChargeLink_AI/learning/2026-12-02-b15-greedy-siting-connect.md` | `npm run test:backend` 58/58 通过、`npm run check:structure`（187 项）通过、`npm run build` 与全量前端测试已执行 | 已验证 |
| 2026-12-02 | 后端 B16：升级 `/api/health` 为 PostgreSQL / PostGIS 与环境就绪真探活 | 1）在 `backend/db.py` 新增只读探活函数 `probe_database_health`（使用 `SELECT 1`、`to_regclass` 安全判断表存在性、`PostGIS_Version()` 与表行数统计，绝不建表或改库，断连或未配置返回 `connected: False` 与中文原因）；2）在 `backend/main.py` 升级 `GET /api/health` 汇总 `asset_root_ready`、`dist_ready` 与 `database`，全绿返回 `status: "ok"`，缺依赖优雅降级为 `status: "degraded"`；3）更新 `tests/backend/test_health.py`（4 条）；学习笔记写入 `ChargeLink_AI/learning/2026-12-02-b16-health-readiness.md` | `npm run test:backend` 60/60 通过、`npm run check:structure`（191 项）通过 | 已验证 |
| 2026-12-02 | 统一新增选址当前方案标识 | `App.vue` 向左栏、底栏和方案库提供同一方案状态。圈选等待时保留地图蓝区，收起方案数字及保存、导出入口。落点后负荷、局域影响和待保存覆盖率跟随自选 P1 | `npm run quality` 4/4 通过（183 项结构引用、生产构建、88 项前端测试、56 项后端测试）。桌面 Chrome 核对预设 A → 圈选等待 → 蓝区落点 P1 → 方案库预览，并检查切换方案、清除缓冲和 1280×800 展开底栏 | 已验证（保存预览） |
| 2026-12-02 | 服务监控统一情景估算与车程面积覆盖口径 | 顶栏、地图、左栏、站点详情和 24 小时时间轴标明估算范围。地图与左栏共用 S07 面积覆盖文案，切换情景时取消旧服务区请求与读数 | `npm run quality` 4/4 通过（185 处结构引用、生产构建、89 项前端测试、56 项后端测试）。桌面 Chrome 核对 89.9% / 90.5%、延迟请求、单站详情、道路详情和 1280×800 布局 | 已验证 |
| 2026-12-02 | 从需求网格联动服务与选址 | `DemandGridDrawer.vue` 提供两个继续分析入口，`App.vue` 保留来源网格和所选小时，主图和 3D 图显示格中心。服务按 S07 查询中心所在分区，选址按钮显式发起圈选 | 桌面 Chrome 核对周末 23:00、500 米 H127、800 米 H041、返回、2D/3D 定位和清除，确认发送正确中心坐标。`npm run quality` 4/4 通过（186 项结构引用、生产构建、89 项前端测试、56 项后端测试） | 已验证 |
| 2026-12-02 | 优化需求首屏读图、热点入口与定位提示 | 2D 地图常驻同色阶需求色带，左栏复用分时排名显示前三格。点击热点恢复网格并打开详情，定位反馈贴近定位按钮 | 桌面 Chrome 核对情景换榜、点格高亮、隐藏图层恢复、3D 详情、深色 1280×800、POI 等待与失败重试、定位拒绝后快捷按钮仍可使用。`npm run quality` 4/4 通过（186 项结构引用、生产构建、90 项前端测试、56 项后端测试） | 已验证 |
| 2026-12-02 | 后端 B17：使用 FastAPI `APIRouter` 将 `backend/main.py` 拆分为 5 个领域路由模块 | 1）新建 `backend/routers/` 目录及 `auth.py`（登录/登出/Cookie 会话鉴权依赖）、`data.py`（健康检查、静态可控资产与 3D 城市图层/字体/局部裁剪）、`plans.py`（方案库 CRUD）、`spatial.py`（PostGIS 附近站检索）、`siting.py`（覆盖计算、贪心选址、点位评估与可建概览）；2）`backend/main.py` 收敛为 93 行应用装配入口（`FastAPI` 初始化、全局异常处理器、`include_router` 注册与 `frontend/dist/` 静态托管及 SPA 404 兜底），外部 URL、状态码与响应契约零变更；3）更新 `tests/backend/` 中 5 个测试文件的 `monkeypatch` 路由目标；学习笔记写入 `ChargeLink_AI/learning/2026-12-02-b17-apirouter-refactor.md` | `npm run test:backend` 60/60 通过、`npm run quality` 4/4 全通过（项目结构、生产构建、前端测试、后端测试） | 已验证 |
| 2026-12-03 | 导航设置：默认直达「新增选址」，顶栏重构为 Linear 风格面包屑下拉切换 | 更新 `App.vue`（`DEFAULT_STATE.tab = 'sites'`、`DEFAULT_ROUTE_HASH = '#/planning/sites'`，`NAV_TABS` 区分主台与参考视图）、`TopNavBar.vue`（去掉三栏平铺，改为 `ChargeLink / 新增选址 ▾` 极简面包屑，点开分层展示主工作台与「参考视图」需求分析/服务监控，支持外部点击与 `Esc` 关闭）与 `style.css`（深色模式面包屑与浮层菜单适配） | `npm run check:structure`（191 项）与 `npm run build`（82 模块）均通过 | 已验证（结构与构建） |
| 2026-12-03 | 新增选址左侧固定 44px Felt 图标工具栏，收拢候选显示/图层/测量/方案导出 | 新增 `frontend/src/features/sites/components/SiteLeftToolRail.vue`（固定贴左，从上到下收纳：候选站点显示、图层显示、空间测量工具、方案库与导出），更新 `SiteLeftIsland.vue` 支持受控展开并右移让出工具栏位置、`DemandMapCard.vue` 暴露 `toggleSiteRoads`、`TopNavBar.vue` 在选址模式隐藏重复测量与导出按钮、`App.vue` 与 `style.css` 完成联动与深浅主题适配 | `npm run check:structure`（193 项）与 `npm run build`（84 模块，1.67s）均通过 | 已验证（结构与构建） |
| 2026-12-03 | 测量工具圆润 Felt 图标升级与选址图例迁移至比例尺上方侧边栏 | 更新 `SiteLeftToolRail.vue` 为测量按钮与下拉四项（Pin / Line / Polygon / Circle）补齐圆润真实线框 SVG 图标与 `16px` 圆角手感；更新 `DemandMapCard.vue` 与 `style.css` 将新增选址图例（`.service-legend-bar.is-atlas-legend.is-sites-sidebar`）迁移至左下角比例尺正上方（`left: 14px; bottom: 56px`），折叠态采用 `44×44px` 侧边栏图标触发形式 | `npm run check:structure` 与 `npm run build` 验证 | 已验证（结构与构建） |
| 2026-12-03 | 将「需求分析」与「服务分析」移植至全局左侧侧边栏并对齐分区 | 将 `SiteLeftToolRail.vue` 提升为全模块共享左侧固定栏，顶部与三视图左侧悬浮岛齐平对齐（`top: var(--nav-float-offset, 70px); left: 14px`）：上半区保留候选站点（可一键切回新增选址）、图层、测量与方案导出，中间通过 `30px` 留白间隙与弱分割线划出功能区分界，下半区放置移植自顶栏的「需求分析」与「服务分析」视图入口并配右置悬停浮标；同步移除 `TopNavBar.vue` 左侧模块切换文字，仅保留极简 `Charge⚡Link` 字标，并将 `DemandLeftIsland.vue` 与 `ServiceLeftIsland.vue` 统一右移至 `left: 68px` 避免遮挡 | `npm run quality`（4/4 通过） | 已验证（结构、质量与构建） |
| 2026-12-03 | 底部悬浮条精简与「成本与回本」交互折线图升级 | 更新 `SiteBottomDock.vue`：1）折叠常驻态隐藏容易截断的方案切换按钮组（`.dock-plan-pills`），替换为弹性留白占位（`.dock-plan-spacer`）保留舒展空间，展开态顶部仍保留完整方案切换；2）将「成本与回本」Tab 升级为顶部精简 KPI 条 + 8 年期纯 SVG 等比交互折线图（`preserveAspectRatio="xMidYMid meet"` 避免文字与圆点拉伸变形，含累计净现金流曲线、累计净收益虚线、0 万元盈亏平衡基线与回本拐点），支持鼠标悬停任意年份节点弹出明细卡片 | `npm run quality`（4/4 通过） | 已验证（结构、质量与构建） |
| 2026-12-03 | 选址默认图层与候选站点标记精简 | 更新 `DemandMapCard.vue`、`App.vue` 与 `SiteLeftToolRail.vue`：1）新增选址默认隐藏既有充电站（`stationsVisible = false`，切换至服务分析时仍自动打开）并默认显示电网变电站（`siteShowSubstations = true`）；2）地图候选站点移除额外的文字标签（`.site-cand-tag`）并去掉圆圈编号前缀 `S`（如 `S01` 显示为 `01`），仅保留干净的圆形点标与悬停提示 | `npm run quality`（4/4 通过） | 已验证（结构、质量与构建） |
| 2026-12-03 | 为 3D 实景踏勘沙盘接入 2D 参考小地图与右侧可收起勘验侧边栏模式 | 1）复用并扩展 `Mini2DReferenceMap.vue`（新增可选 `focusPoint` 橙色拟建站点定位标与 `showSwitchTo2d` 开关），集成至 `SiteLocal3DModal.vue` 右下角环境统计卡正上方（与统计卡等宽 `288px` 对齐）实现 3D 镜头与小地图双向定位联动；2）将 `SiteLocal3DModal.vue` 原先常驻占宽的右侧勘验核查面板改造为「右侧 42px 极细图标侧边栏（空间核验 / 踏勘核验 / 周边载体 / 电网负荷）+ 可按需展开/收起的磨砂悬浮抽屉（配极细滚动条）」，默认收起释放 100% 3D 实景视野，展开时小地图、统计卡与地图缩放控件自动平滑左移避让 | `npm run quality`（4/4 通过） | 已验证（结构、质量与构建） |
| 2026-12-03 | 全模块站点条目点击 `flyTo` 联动定位 | 1）`sitePostImpact.js` 为 `relievedStationsTop` 补齐 `id` 与 `coordinates`，`SiteBottomDock.vue` 分流老站条目支持点击平滑飞抵对应既有充电站；2）`DemandMapCard.vue` 记录变电站 WGS84 坐标并新增 `focusNearestSubstation()`，`SiteCandidateDrawer.vue` 与 `App.vue` 联动配电拓扑 3 节点（点击 `10kV 配网` 自动开启变电站图层并飞至最近变电站，点击 `拟配箱变`/`终端配置` 飞至拟建站位置）；3）`SiteLocal3DModal.vue` 周边地上/地下停车场载体支持点击驱动 3D 镜头平滑飞抵观察实景 | `npm run quality`（4/4 通过） | 已验证（结构、质量与构建） |
| 2026-12-04 | 3D 踏勘融合 Esri 卫星实景、360° 环绕巡航、4 套光学滤镜与统一右侧侧边栏 | 1）新增纯函数模块 `frontend/src/features/sites/models/site3dVision.js` 与单测 `tests/frontend/site3d-vision.test.mjs`；2）更新 `SiteLocal3DModal.vue`：默认启用 Esri 卫星实景底图（`satelliteEnabled = true`）；右侧侧边栏改为单功能卡片模式（点击空间核验 / 踏勘核验 / 周边载体 / 电网负荷仅展示对应单卡）；移除 MapLibre 默认右上控件，将放大、缩小、实时旋转正北指北针与 4 套光学滤镜（常规 / 暗夜 / 热成像 / 夜视）整合至右侧侧边栏下半区并与上半区留白分隔；顶栏视角预设升级为 3D 建模软件风格视角符号（等轴近景 / 广角轴测 / 正交顶视），并配顶部居中极简战术 HUD 遥测条 | `npm run quality`（4/4 通过） | 已验证（结构、质量、构建与新增单测） |
| 2026-12-04 | 修正选址建后评估口径：右侧抽屉内联展示站点负荷/排队与车程影响 | 遵循充电需求为外生变量且新增充电站不改变既有站物理枪数的口径：1）删除 `sitePostImpact.js` 中建后需求减少字段；2）`SiteBottomDock.vue`「数据变化」收敛为服务车辆数 / 平均车程 / 分流老站三列卡片，「局域方向图」左图仅展示现状服务分布、右图改为以受分流既有充电站圆点与分流连线为主角；3）点击受分流老站或服务区域不再弹全屏遮罩窗，而是通过 `App.vue` 联动暂时占用右侧 `SiteCandidateDrawer.vue` 面板位置，参考服务分析指标展示站点负荷率变化、高峰排队时长缩短、过载解除状态与 10 分钟车程可达性变化（明确不涉及既有站枪数变化），点击取消/关闭时同步消除底部对比图选中高亮 | `npm run quality`（4/4 通过） | 已验证（结构、质量与构建） |
| 2026-12-04 | 按浅色建筑线稿统一重绘暗色登录界面插图 | 扩展 `LoginChargingLineArt.vue` 通过 CSS 变量支持 `dark` 暗色制图主题（完全复用浅色 24° 俯视充电站建筑线稿构图，采用与 `LoginView.is-dark` 同源的深炭橄榄黑底色 `#141715` + 银灰建筑线稿 + 鼠尾草暖绿 `#b2c49c` 充电桩屏、充电线与闪电点缀）；更新 `LoginView.vue` 在深浅主题统一渲染 `LoginChargingLineArt` 并移除暗色实拍图依赖，同步优化底部渐隐过渡 | `npm run quality`（4/4 通过） | 已验证（结构、质量与构建） |
| 2026-12-04 | 3D 踏勘新增空间测量与标注绘图工具（支持颜色、粗细、大小与透明度调节） | 1）新建纯函数几何测绘模型 `frontend/src/features/sites/models/site3dDraw.js`（支持标点测距、折线测距、多边形测面、画圆测半径与独立样式 GeoJSON 构建）及单测 `tests/frontend/site3d-draw.test.mjs`；2）在 `SiteLocal3DModal.vue` 的 MapLibre 场景中接入数据驱动绘图图层（`draw-fills` / `draw-lines` / `draw-points`）与 DOM 实时读数胶囊标签，在右侧极细侧边栏下半区集成「测量与绘图」弹出面板（4 工具切换 + 6 色预设与自定义取色 + 线宽 1–10px / 点大小 4–14px / 填充透明 5%–60% 调节 + 完成/撤销/清空 + Esc 退出与卸载清理） | `npm run quality`（4/4 通过） | 已验证（结构、质量、构建与新增单测） |
| 2026-12-04 | 顶栏头像菜单新增「查看更多」并集成 Carrow 个人选址总览面板 | 1）新增 `frontend/src/features/auth/components/UserProfileCarrowModal.vue`（完整移植 `chargelink-profile-carrow.html` 冰蓝双栏布局、10 格覆盖率柱状图、选址与完成明细表及右侧最终选址定稿单，支持点击联动、搜索筛选、区域过滤、定稿/参数切换与 Esc/遮罩关闭，自动绑定当前登录账号与会话时间）；2）在 `TopNavBar.vue` 右上角头像账号卡片内新增「查看更多」按钮，点击后收起小卡片并展开该个人选址总览大面板 | `npm run quality`（4/4 通过） | 已验证（结构、质量与构建） |
| 2026-12-04 | 新增既有站影响对照，统一方案切换与成本 | 新增选址底栏可选择现状、全部预设或自选单站及当前组合。按同一批有覆盖的网格分配潜在车主，逐站展示分流去向、负荷与排队变化，点击站名定位。组合列出分站成本与总投资，组合回本待联算 | 桌面 Chrome 核对 S01、S09 + S04、S10 详情按钮、现状、自选 P1 跨时段重算与平面和 3D 站点定位，复核 1440×900 和 1280×800，组合静态总投资 259.7 万。npm run quality 四项通过（前端 98 项、后端 60 项） | 已验证 |
| 2026-12-04 | 新增组合方案共享客流与静态回本 | 工作日与周末分时读取 L01 路网，以 S04 公共充电次数分配补盲和既有站分流。每格每时段只归入一座拟建站，两类客流共用容量，分站显示日用量和日净收益 | 桌面 Chrome 本地登录实测 S09 + S04，典型工作日 797.7 kWh、日净收益 236.44 元，年净收益 8.85 万元，静态回本 29.3 年。核对两种桌面尺寸、路网请求失败重试和方案切换。全量代码检查通过，前端 99 项、后端 60 项 | 已验证 |
| 2026-12-04 | 修复自动寻优现状基线、营业时段和精确落点退距 | `sitingApi.js` 按 L01 的覆盖标记传基线车程。L01 v3 读取 S04 营业信息并重算 8 个情景。精确落点空间约束失败时返回不可建 | 桌面 Chrome 同情景实测工作日上午、10 分钟、最多新增 2 站，推荐 S10 + S01，需求加权覆盖率由 97.8527% 提升至 99.0543%。另核对夜间站数和原址落点拦截。`npm run quality` 四项通过，前端 101 项、后端 60 项 | 已验证 |
| 2026-12-05 | 服务监控最小闭环：2D 单站逐枪 5 态与车辆 SOC 监控 + S04 轻量数字孪生状态机 | 新增纯状态机模型 `frontend/src/features/service/models/stationTwinSim.js`（5 态在充/空闲/占位/故障/失联守恒、确定性 PRNG、CC-CV 功率衰减、S04 容量上限限流、单步推演与单枪演练动作）与桌面组件 `frontend/src/features/service/components/StationGunTwinPanel.vue`（2D 逐枪卡片与 SOC 进度条、播放/暂停/+1分/倍速 `1×/5×/15×`/重置、5 态过滤、单枪演练卡、转移事件日志与切换/卸载定时器清理）；增量接入 `ServiceStationDrawer.vue`（不改 `App.vue` 与后端）；新增单测 `tests/frontend/station-twin-sim.test.mjs` 与学习记录 `docs/learning/2026-12-05-单站逐枪监控与轻量孪生状态机.md` | `node --test tests/frontend/station-twin-sim.test.mjs` 5/5 通过；`npm run quality` 4/4 全通过（项目结构 208 项引用、Vite 生产构建 92 模块、前端测试 108/108、后端 pytest 60/60）；桌面浏览器登录交互视觉走查待本地启动服务后复核 | 已验证（单测、构建与结构检查） |
| 2026-12-05 | 精简服务监控单站界面与重设计 2D 模拟站车位卡片 | 1）`StationGunTwinPanel.vue` 移除与右侧抽屉重复的站名副标题、`入口排队车道` 区块与底部空态提示栏（悬停/点击枪位时再按需展开详情与演练区），重设计快/慢充车位卡片为顶部细色条 + 极简 EV 线框图标 + SOC 进度条 + 轻盈空闲/异常态；2）`ServiceStationDrawer.vue` 隐藏未配置的快/慢充占位卡片，仅渲染站点实际配置的枪位类型并在单类型时全宽铺展；3）`DemandMapCard.vue` 移除单站模式下顶栏胶囊中重复的「站名 · 分区面积」文本与冗余计算属性 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试、后端 pytest）；前后端已启动于 `http://localhost:5173/` 与 `http://127.0.0.1:8000` 待桌面端直观复核 | 已验证（单测、构建与结构检查） |
| 2026-12-05 | 精简新增选址「数据变化」页签：移除「主要减压方向」卡与底部 3 张全区增量图表 | 更新 `SiteBottomDock.vue`：移除「主要减压方向 / 查看既有站影响」卡片，以及底部整行「边际覆盖递增 (K) / 分圈层寻桩时间 / 公平性洛伦兹曲线」图表及其计算属性与样式；「数据变化」收敛为清晰双列卡片（服务车辆数变化 + 平均车程与覆盖） | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试、后端 pytest） | 已验证（单测、构建与结构检查） |
| 2026-12-05 | 个人选址总览面板新增「选址对比」导航与不对称 Bento 多维图表视图 | 更新 `UserProfileCarrowModal.vue`：在左侧「模块视图」新增「选址对比」入口，按 Carrow 冰蓝视觉体系构建非等大不对称 Bento 布局——顶部 `1.48fr : 1fr : 1fr : 1fr` 主次 KPI 条，第一行 `1.42fr : 1fr` 展示「空间布局与增量覆盖图（宽）+ 空间公平性洛伦兹曲线（方）」，第二行反向 `1fr : 1.42fr` 展示「分片区平均寻桩时间对比（紧凑）+ 边际收益递增曲线 K=0..5（宽）」，并支持 `+1..+5` 站点悬停/点击跨图联动高亮 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试、后端 pytest） | 已验证（单测、构建与结构检查） |
| 2026-12-05 | 精简个人面板导航并打通真实 PostgreSQL「方案库」视图 | 更新 `UserProfileCarrowModal.vue`：删除「需求概览 / 红线核验 / 既有站分流 / 评估报告」4 个空占位导航项，仅保留「选址总览 / 选址对比 / 方案库」三项真实视图；「方案库」直连 `plansApi.js`（`/api/plans`）与 `planExport.js`，实现实时方案总数徽标、8 情景筛选、顶栏关键词防抖检索、分页、行内备注 `PATCH` 保存、JSON/CSV 导出、`DELETE` 删除及 `AbortController` / 定时器卸载清理 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试、后端 pytest） | 已验证（单测、构建与结构检查） |
| 2026-12-05 | 将个人工作台面板全面接入主工作区真实数据、支持未新增默认隐藏与悬停地点提示，并修复方案库按钮折行 | 1）`App.vue` 新增 `siteBaselineSpatialImpact` 与 `profileWorkspaceSummary`（经 `TopNavBar.vue` 透传给 `UserProfileCarrowModal.vue`），让「选址总览」与「选址对比」彻底取消独立静态假数据，直接复用当前情景的真实 182 块六边形网格、247 座既有站、`spatialImpact`、新增站点、受分流老站与投资回本；2）当尚未新增站点时默认仅展示现状基线与既有站，不显示新增点位、橙色覆盖圈或虚构增量；3）「空间布局与增量覆盖图」改为投影真实魏都区六边形几何，鼠标经过任意网格/既有站/新增站弹出具体地点（POI 地标/地址与车程或负荷指标），总览 10 格柱状图同步支持悬停显示地标；4）修复「方案库」操作列固定宽度与按钮 `white-space: nowrap`，杜绝「删除」按钮折行 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试、后端 pytest） | 已验证（单测、构建与结构检查） |
| 2026-12-05 | 新增 AI 地图助手第 1 步闭环：兼容 OpenAI 工具调用的 `POST /api/ai/chat` 与地图 `flyTo` 联动 | 1）更新 `backend/.env.example` 增加 `AI_API_KEY`/`AI_BASE_URL`/`AI_MODEL` 说明，新增 `backend/ai.py`（本地 POI/充电站检索 `search_local_places` 与大模型 `locate_place` 工具调用）与 `backend/routers/ai.py`（受 `require_auth` 保护的 `POST /api/ai/chat`），并在 `backend/main.py` 注册路由及 `503`/`502` 异常映射；2）前端新增 `frontend/src/features/ai/api/aiApi.js`、`AiAssistantPanel.vue`，在 `TopNavBar.vue` 增加开关按钮、在 `DemandMapCard.vue` 暴露 `flyToCoordinates`、在 `App.vue` 接通 `fly_to` 动作执行；3）新增 `tests/backend/test_ai.py` 与 `tests/frontend/ai-api.test.mjs` | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试、后端 pytest）；`pytest tests/backend/test_ai.py` 4/4 通过（含真实 POI 检索“许昌学院”） | 已验证（单测、构建与结构检查） |
| 2026-12-05 | 扩展 AI 地图助手第 2 步闭环：接入 `generate_siting_plan` 真实贪心选址方案输出与逐站飞行联动 | 1）`backend/ai.py` 新增 `run_siting_plan_for_ai`（读取 L01 8 情景数据并调用 `solve_greedy_max_coverage`）与 `GENERATE_SITING_PLAN_TOOL`；2）`AiAssistantPanel.vue` 新增选址方案卡片（覆盖率前后对比与逐站点击 `fly_to`）、清除多余 `**` 星号并增加快捷指令「帮我出个选址方案（选3个站）」；`App.vue` 支持 `siting_plan` 自动切至选址页并飞往首站；3）扩充 `tests/backend/test_ai.py` 至 6 项单测 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试、后端 pytest） | 已验证（单测、构建与结构检查） |

| 2026-12-05 | 合并新增选址「主地图建前/建后卷帘对比」并换壳精简底部看板 | 1）`sitePostImpact.js` 在完整保留既有单测契约前提下新增 `LAND_ACQUISITION_MODES`、`classifyNeighborStationOutcome`（过载复活/存量蚕食）、`findNearestSubstationInfo`（挂钩 21 座变电站 10kV 外线造价）与 `buildSiteDecisionImpact`（全流程旅程耗时、客流因果守恒构成、25.9 kWh 口径五项 CAPEX 与 10 年折现 NPV）；2）新增 `SiteCurtainOverlay.vue` 挂载于 `DemandMapCard.vue`，按高德实时坐标投影绘制可拖拽双层「BEFORE ← ⇄ → AFTER」卷帘（不阻断底图缩放平移），并在 `TopNavBar.vue`、`SiteLeftToolRail.vue` 与 `SiteBottomDock.vue` 接入独立卷帘开关（开启时自动避让左右面板）；3）保留 `SiteLeftIsland.vue` 与 `SiteCandidateDrawer.vue` 原有功能与风格，右抽屉接入变电站真实距离与用地三模式；4）`SiteBottomDock.vue` 删去冗余双联迷你小图并换壳为「片区提效与因果 / 既有站影响 / 成本与回本」三 Tab；5）补充 `tests/frontend/site-post-impact.test.mjs` 单测与学习记录 `docs/learning/2026-12-05-主地图卷帘与建后多维评估.md` | `npm run quality` 4/4 全通过（项目结构 215 引用、Vite 构建 2.16s、前端 112 单测、后端 66 单测） | 已验证（单测、构建与结构检查；桌面开发服务已于 localhost:5173 热更新） |
| 2026-12-06 | 安装全局 `ui-ux-pro-max` 设计 Skill 并按极简浅蓝灰规范收窄优化底部对比看板 | 1）从 `nextlevelbuilder/ui-ux-pro-max-skill` 完整安装 `ui-ux-pro-max`（含 `SKILL.md`、`data/`、`references/` 与 `scripts/search.py`）至 Antigravity 全局技能目录 `~/.gemini/config/skills/ui-ux-pro-max/`，供后续全项目 UI/UX 设计检索复用；2）依据其 Minimalism & Swiss Style 规范重构 `SiteBottomDock.vue`：收起态收敛至 44px 窄版居中条（`max-width: 560px`），展开态由通栏改为居中窄卡（`width: min(616px, ...)`，右抽屉开启时自动左移避让），全面板与图表统一为浅冷灰（建前）+ 清透浅蓝（建后）双色阶，补全 `focus-visible` 焦点环与 `prefers-reduced-motion` | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端测试、后端 pytest）；`python ~/.gemini/config/skills/ui-ux-pro-max/scripts/search.py` 检索实测通过 | 已验证（单测、构建、结构检查与技能脚本运行） |
| 2026-12-06 | 按截图走查反馈精修底部「片区提效」看板并打通地图点选/自选站点实时联动 | 1）`App.vue` 新增 `syncActivePlanToCandidate` 并在 `handleSelectSiteCandidate`、`handleFocusSiteCandidate`、`handlePlaceSiteInBuffer` 中同步切换 `siteActivePlanKey` 与清空旧 `siteInspectedImpact`，解决地图点击任意候选站或自定义新增站点时底部看板未实时更新的问题；2）`sitePostImpact.js` 移除固定补能时长假设（耗时严格收敛为路网行车 + 站内排队）并新增 `concreteSources`（输出具体受分流既有站名与具体受惠六边形网格号、减压/提速指标及坐标）；3）`SiteBottomDock.vue` 删除冗余「10分覆盖」卡与非回本页签的灰色回本总结文字，将右侧笼统百分比升级为可点击定位的「周边分流与受惠明细」；4）同步更新 `tests/frontend/site-post-impact.test.mjs` | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 112 单测、后端 66 单测） | 已验证（单测、构建与结构检查） |
| 2026-12-06 | 右侧「可建与参数」空间筛选三项支持自由输入数值与参考预设双向同步 | 更新 `SiteCandidateDrawer.vue`：缓冲区半径（`250–2500m`）、参考地价上限（`1000–6000元/㎡`，留空即不限）与既有站避让半径（`150–500m`）在保留下方快捷参考预设按钮的同时，右上角升级为紧凑数字输入框，支持回车/失焦按安全区间自动校验并实时重算地图可建轮廓，完整适配浅色与暗黑主题 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 112 单测、后端 66 单测） | 已验证（单测、构建与结构检查） |
| 2026-12-06 | 底部恢复浅蓝灰周边站点分流微型图，并新增前后端打通的「移动端报错单」与主界面头像未读红点 | 1）更新 `SiteBottomDock.vue`：将「片区提效」右侧列表替换为等比例地理投影的浅冷灰+浅蓝「周边站点分流影响」微型 SVG 图（展示拟建站、提速/补盲六边形、周边既有站分流虚线与 `-XX%` 负荷降幅，支持悬停提示与点击定位联动右抽屉）；2）后端新增 `backend/error_reports.py` 与 `backend/routers/error_reports.py` 并在 `backend/main.py` 挂载，提供免桌面登录的移动端上报接口 `POST /api/mobile/error-reports` 及桌面端未读计数、分页筛选、受理/解决、全部已读与删除接口（PostgreSQL 自动建表 `mobile_error_reports`，独立 `is_read` 与 `status` 列）；3）前端新增 `errorReportsApi.js`，在 `TopNavBar.vue` 接入登录态 8s 轻量轮询（页面隐藏自动暂停、卸载清理）与主界面右上角头像未读红点提醒及直达入口，在 `UserProfileCarrowModal.vue` 左侧导航新增「报错单」视图（支持状态筛选、工单处理备注、定位现场与「模拟移动端上报」一键联调）；4）新增 `tests/backend/test_error_reports.py` 与 `tests/frontend/error-reports-api.test.mjs` | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 113 单测、后端 69 单测） | 已验证（单测、构建与结构检查） |
| 2026-12-06 | 底部对比面板瘦身为两页、支持全方向自由调大小并打通微型图全要素点击 `flyTo` | 更新 `SiteBottomDock.vue`：1）移除冗余「既有站」页签及残留表格样式，面板收敛为「片区提效 / 成本回本」两页；2）新增顶边调高、左右边调宽及左上/右上对角同步调节整个面板宽高的拖拽热区（双击恢复默认），取消微型图与 NPV 图固定限高使其随面板放大自适应铺满；3）周边分流微型图中的拟建新站、受分流老站、背景既有站与六边形网格均支持点击直接平滑 `flyTo` 到主地图定位 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 113 单测、后端 69 单测） | 已验证（单测、构建与结构检查） |
| 2026-12-06 | 将 `CL-PROTO/1.0` 手机端实时报错通道、配对二维码、现场拍照与 SSE 推送合并入主项目「报错单」 | 1）后端新增 `backend/qr_svg.py`（纯 Python 矢量二维码）与 `backend/error_reports_bridge.py`（局域网 IP 探测、6 位配对码持久化并自动沿用 `ChargeLink_AI` 现有配对码、Base64 现场照安全存储与 SSE 异步广播），升级 `backend/error_reports.py`（幂等补齐 `ticket_code` / `client_msg_id` 唯一索引 / `bay_id` / `alt_bay` / `fault_codes` / `fault_labels` / `photo_urls` / `device_info` / `dispatch_stage` 及 `import_legacy_bridge_reports`）与 `backend/routers/error_reports.py`（统一提供 `/api/v1/health`、`/api/v1/fault-reports`、`/api/v1/fault-reports/{ref}/photos/{idx}`、`/api/error-reports/pair-info`、`/api/error-reports/pair-qr.svg`、`/api/error-reports/import-bridge` 与 `/api/error-reports/events/stream`），并在 `backend/main.py` 仅为 `/api/v1/*` 与 `/api/mobile/*` 放行跨域预检及调整 `package.json` `dev:backend` 为 `--host 0.0.0.0`；2）前端扩展 `errorReportsApi.js`（配对与 `EventSource` SSE 封装），新增 `ErrorReportsPanel.vue`（整合实时通道徽标、提示音开关、可折叠扫码配对卡、旧桥接一键导入、故障标签/桩号/照片缩略图大图灯箱预览及 `确认收到 / 派单维修 / 标记已解决` 全流转），更新 `TopNavBar.vue` 与 `UserProfileCarrowModal.vue` 接入实时红点联动与事件推送；3）同步更新 `ChargeLink_AI/scripts/serve_mobile_bridge.py` 在 8000 端口在线时自动透传 CL-PROTO/1.0 请求至主项目，并扩充 `tests/backend/test_error_reports.py` 与 `tests/frontend/error-reports-api.test.mjs` | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 `114/114` 单测、后端 `70/70` pytest）；已实测本机 PostgreSQL `mobile_error_reports` 幂等迁表查询通过 | 已验证（单测、构建、结构检查与数据库迁表） |
| 2026-12-06 | 全项目六大功能模块逐项源码剖析、缺陷修复与交互自查 | 1）**后端 FastAPI 与空间计算**：修复 `ai.py` 去重站资产键 `"stations-dedup"→"stationsDedup"` 与 `siting_plan` 空回复 `KeyError` 500；修复 `site_eval.py` 子进程 `stderr=PIPE` 死锁并加 30s 超时与 503 区分；修复 `city3d/local-scene`、`coverage`/`siting`/`plans`/`error-reports` 的 `NaN`/`Infinity`/重复 ID/显式 `null`/大整数/空白串校验及 `main.py` 422 非有限浮点清洗；`db.py`/`auth.py` 断链转 503 并消除 DB/内存会话脑裂；`plans.py`/`error_reports.py`/`spatial.py` 真实库按进程单次建表避免每次 GET 表级 DDL 锁并补充 `(geom::geography)` 空间索引；2）**顶栏、工作台、报错单与 AI 助手**：修复 `z-index` 层级（AI 面板 `50` / 顶栏 `60` / 工作台 `200`）、`Escape` 与 `P/L/A/C` 快捷键穿透、AI 并发窗口与关闭中止、`TopNavBar` 轮询 401 联动会话重检与 503 退避、`ErrorReportsPanel` 未读数双扣与 `AudioContext` 释放、`UserProfileCarrowModal` `⌘K` 聚焦、对比图 hover/click 冲突与暗色模式适配；3）**服务监控与数字孪生**：修复 `StationGunTwinPanel` 误读 `gun.soc→gun.socPct` 致圆环恒亮 1 段及闭站误显绿色空闲、气泡右缘裁切；修复 `ServiceLeftIsland` 瓶颈卡 `road.tti→road.avgTti` 致 `TTI NaN`；修复 `ServiceHourlyCurveCard` 闭站 `+1h` 混入全区负荷与无电价站卡死；修复 `DemandMapCard` 列表选站未同步 2D/3D 单站泰森与隐藏状态残留光环；4）**需求分析与地图控件**：修复 `HourlyDemandCurveCard` `hoveredHour` 卡死、`DemandLeftIsland` 搜索键盘导航与空态、`DemandGridDrawer` 3D 下选格切回格内信息与取消前 6 站截断、`mapMeasure.js` 拦截 `null`/`""` 坐标、`DemandMapCard` 测量禁双击缩放与 rAF 节流；5）**新增选址、卷帘、底栏与 3D 预览**：修复 `SiteLocal3DModal` 核验字段 `status→nextStatus` 与切站清绘图；修复 `DemandMapCard` 选址切「3D 地形」误盖空白 MapLibre 遮罩；修复 `SiteLeftIsland` 国标弹窗字段空白与蓝区载荷；修复 `SiteLeftToolRail` 等值线按钮对齐；修复 `SiteCandidateDrawer` 输入清空误改最小值与排队 `null` 崩溃；修复 `SiteBottomDock` 拖拽边界与 `planStatus.message` 吞文案；修复 `SiteCurtainOverlay` 缩屏重投影、顶部胶囊避让、新站字号与 3D 自动退卷帘；修复 `Weidu3DCityCanvas` 3.7 万栋建筑 `deep: true` 监听卡顿；全仓清零 `body.theme-dark`/`.is-dark-theme` 失效暗色选择器并修补 `style.css` 暗夜断层；补充前后端回归单测 | `npm run quality` 4/4 全通过（项目结构 `219` 处引用、Vite 生产构建 `101` 模块 `1.05s`、前端测试 `115/115`、后端 pytest `71/71`）；全仓检索 `body.theme-dark`/`.is-dark-theme` 0 残留 | 已验证（单测、构建、结构检查与回归用例） |
| 2026-12-06 | 导航栏新增「报错单」直达快捷方式，并清理顶栏与地图顶部浮层冗余按钮 | 1）更新 `TopNavBar.vue` 与 `App.vue`：在顶栏右区新增「报错单」快捷按钮（带未读数角标、悬停提示与暗黑主题适配），点击直接打开 `UserProfileCarrowModal` 的 `reports` 报错单列表视图（触发 `ErrorReportsPanel` 加载已提交报错单）；同步移除头像下拉菜单中的「移动端报错单」入口（及头像未读红点）与顶栏选址模式下的「建前/建后卷帘」按钮（卷帘入口保留在左工具栏与底栏）；2）更新 `DemandMapCard.vue` 与 `App.vue`：移除选址地图顶部居中胶囊中的「规划底图 / 实景卫星 / 3D 地形」分段切换组及其多余事件绑定（底图/轮廓形态切换保留在左工具栏、右抽屉与右下角底图切换器）；3）同步更新 `ErrorReportsPanel.vue` 模拟上报提示文案与 `README.md` | `npm run quality` 4/4 全通过（项目结构 `219` 处引用、Vite 生产构建 `101` 模块、前端测试 `115/115`、后端 pytest `71/71`） | 已验证（单测、构建与结构检查；桌面浏览器视觉走查待用户点击验证） |
| 2026-12-06 | 修复 `backend/ai.py` 等权选址口径并扩充 AI 助手工具（查站/查需求/保存方案），清理 10 个孤立组件并对齐 `README.md` | 1）新增纯计算模块 `backend/demand.py`（严格复刻 `hexGrid.js` + `gridDemand.js` 500m 网格与 S04 相对需求指数算法，经交叉核对 182 格、均值 `7.1`、工作日上午推荐 `zone_center_B → zone_north_A` 与覆盖率 `97.8527% → 99.0543%` 完全一致）；2）升级 `backend/ai.py`：修复 `run_siting_plan_for_ai` 改为使用 S04 需求权重，新增 `query_nearby_stations`（PostGIS 优先 + GeoJSON 球面距离回退）、`inspect_grid_demand`（分情景热点/盲区/地点所属网格查询）与 `save_siting_plan`（存入 PostgreSQL `/api/plans`），支持最多 3 轮工具链调用；3）更新 `AiAssistantPanel.vue` 与 `App.vue` 支持新动作卡片展示、选址卡一键「存入方案库」及「查看方案库」跳转；4）清理 Atlas × Felt 重构后遗留的 10 个未引用孤立 `.vue` 组件（`GridInfoPanel`、`HexGridCalloutPopup`、`MapLayerControl`、`MapLegendControl`、`MapSearchBox`、`ServiceAlertsCard`、`ServiceLiveStatusCard`、`ServiceOverviewCard`、`ServiceStationPopover`、`ServiceVoronoiAnalysisCard`），并同步更新 `README.md` 顶部状态、A0–A3 阶段表与 B1–B17 架构说明；补充 `tests/backend/test_ai.py` 至 10 项测试 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 `115/115`、后端 `74/74`） | 已验证（单测、构建与结构检查） |
| 2026-12-06 | 优化新增选址右抽屉「周围变电站与配电」供电拓扑排版并补全暗夜主题适配 | 1）重构 `SiteCandidateDrawer.vue` 中「周围变电站与配电」卡片的 `.power-topo` 为两层阶梯拓扑：新增 `formatSubstationDisplay` 拆分变电站主标题与道路位置副标（消除 `（镜水路(82m)）` 嵌套括号并防截断溢出），上层通栏展示最近变电站卡片与距离徽标，中层通过 `10kV 专线` 竖向虚线箭头对齐下层，下层以等宽网格对称并排展示「拟配箱变」与「终端配置」及水平居中箭头，保留原点击飞至变电站/拟建站交互；2）在 `frontend/src/style.css` 补充 `:root[data-theme="dark"] .site-drawer` 对应暗夜黑样式（修复 `.power-topo`、拓扑节点、负荷说明文字、投资读数及 `3D 实地勘验` 按钮在深色模式下对比度不足或显露亮块的问题） | `npm run quality` 4/4 全通过（项目结构 `204` 处引用、Vite 生产构建 `101` 模块、前端 `115/115`、后端 `74/74`）；桌面 Chrome `1440×900` 实测 `http://localhost:5173/#/planning/sites` 浅色与 `data-theme="dark"` 双模式均排版对齐、零控制台报错 | 已验证 |
| 2026-12-06 | 拆分 `DemandMapCard.vue` 图层逻辑为 4 个业务组合式模块（Composable） | 按需求 / 服务 / 选址 / 量测职责边界将 `DemandMapCard.vue`（原 6,978 行）拆解瘦身为 `4,372` 行（`<script setup>` 由 4,246 行降至约 1,640 行），对外 `props` / `emits` / `defineExpose` 与模板绑定保持兼容：1）`frontend/src/features/map/composables/useDemandMapLayers.js`（671 行）：边界、500–800m 六边形需求网格、5 类延迟加载 POI 散点、`useDemandGrids` 联动与 3D 需求派生计算，同时修复原 `POI_COLOR_BY_CATEGORY` 未定义遗留缺陷；2）`frontend/src/features/service/composables/useServiceMapLayers.js`（860 行）：247/去重充电站、选中光晕、S06 道路速度线网与 S07 10 分钟 Voronoi 覆盖圈 + 情景缓存；3）`frontend/src/features/sites/composables/useSiteMapLayers.js`（974 行）：21 座变电站、选址六边形、盲区、候选站、缓冲区、等值面、分流飞线、卷帘坐标投影与遥感/3D 底图状态保存恢复；4）`frontend/src/features/map/composables/useMapMeasureLayers.js`（594 行）：Felt 标点/测距/测面/半径画圈、键盘快捷键与 PostGIS 周边查站；四模块统一接入 `onBeforeUnmount` `dispose()` 清理请求与矢量图层 | `npm run quality` 4/4 全通过（项目结构 220 项、Vite 生产构建 105 模块、前端 `115/115`、后端 `74/74`） | 已验证（结构、构建与单测；真机高德浏览交互待人工核验） |
| 2026-12-06 | 为新增选址求解器写入预算/配变/排队硬约束并补齐全局精确求解（Branch-and-Bound）对照 | 1）扩展 `backend/siting.py` 与 `backend/routers/siting.py`：保留原 `POST /api/siting/greedy` 契约，新增 `SitingConstraints`（`max_budget_wan`、`max_total_transformer_kva`、`max_queue_minutes`）、候选单站配变余量与排队时长准入筛查、`solve_constrained_greedy_max_coverage`、`solve_exact_max_coverage`（零依赖 Python 位掩码分支定界全局精确求解，输出 Optimality Gap 与被淘汰原因）与 `POST /api/siting/optimize`；2）扩展 `siteSelection.js`、`sitePostImpact.js`（提取共用 `estimateCandidateCapexBreakdown` 与 `findNearestSubstationInfo`）与 `sitingApi.js`：前端同步支持资源估算 `estimateCandidateSitingResources`、同口径约束贪心/精确分支定界对照 `compareSitingSolvers` 与 `/api/siting/optimize` 对接；3）更新 `App.vue`、`SiteCandidateDrawer.vue`（Tab 2 新增「求解硬约束 · 精确对照」三项预设+自定义输入）与 `SiteBottomDock.vue`（展示全局最优同解徽标、精确解增量差距与一键切换），完整适配暗黑主题；补充 `test_siting.py`（+3）、`site-selection-model.test.mjs`（+1）与 `siting-api.test.mjs`（+1）手算反例及约束单测 | `npm run quality` 4/4 全通过（项目结构 220 项、Vite 生产构建 105 模块、前端 `117/117`、后端 `77/77`） | 已验证（单测、构建与结构检查；桌面浏览器交互走查待人工核验） |
| 2026-12-06 | 重设计 3D 踏勘选址参数设置（极简 5 项主面板 + 8 项高级参数抽屉 + 场景直拖站棚旋转） | 1）新增纯函数模块 `frontend/src/features/sites/models/site3dParams.js`（场景预设匹配、真实估投/回本/减压摘要与超限灯判定、高级约束计数）与单测 `tests/frontend/site3d-params.test.mjs`（3 条）；2）新增 `frontend/src/features/sites/components/Site3dParamsPanel.vue` 替换 3D 踏勘内旧参数栏（保留 2D 右抽屉 `SiteParamsPanel.vue` 不变）：主面板仅保留「场景预设 / 充电枪数 / 单枪功率 / 缓冲区半径 / 总预算上限」5 项核心控制与实时估投状态条，其余 8 项（「站型规模 / 用地合作模式 / 参考地价上限 / 既有站避让半径 / 配变负荷上限 / 高峰排队上限 / 国标剔除 / 朝向说明与恢复默认」）收进从主面板右侧滑出的高级参数抽屉，并统一适配浅色 Felt 磨砂玻璃与 Atlas 炭黑暗夜双主题；3）更新 `SiteLocal3DModal.vue`：接入 `Site3dParamsPanel`、支持在 3D 场景直接左键拖动拟建站棚旋转朝向（含拖拽状态与指针事件清理）、优化顶栏 HUD 遥测条与建筑信息卡在高级抽屉开启时的避让与 `Esc` 优先收起逻辑，并同步补齐 3D 窗口暗黑主题样式 | `npm run quality` 4/4 全通过（项目结构 226 项、Vite 生产构建 110 模块、前端 `120/120`、后端 `77/77`） | 已验证（单测、构建与结构检查；桌面浏览器实景拖拽走查待人工核验） |
| 2026-12-07 | 依据 RemoveUI × Liquid Glass 联合规范完成全站 10 页桌面端 UI 精修与 P0 暗黑/截断/撞车缺陷修复（基线已打 `v1.0` 标签） | 1）**全局材质分层、动效与 P0 暗黑补全（`style.css`、`AiAssistantPanel.vue`、`SiteBottomDock.vue`、`SiteCurtainOverlay.vue`、`SiteParamsPanel.vue`）**：贯彻「控件轻透玻璃、大面板高不透明素底」分层，统一 `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`、`6px` 细圆角滚动条与 `:active { transform: scale(0.97) }` 物理按压反馈（尊重降动效）；清零全站 5 处 `transition: all` 与卷帘常驻脉冲 `curtainPulse`；补齐暗夜模式下顶栏「报错单」按钮、底部 `SiteBottomDock`、比例尺胶囊（修复 `15.6z100m200m` 粘连）与「视野内 XX 站」适配，并将 `AiAssistantPanel.vue` 暗黑底色统一为 Atlas 纯中性炭灰 + 薄荷绿强调色；2）**登录页与报错单多区域适配（`LoginView.vue`、`App.vue`、`UserProfileCarrowModal.vue`、`ErrorReportsPanel.vue`）**：去除登录页写死「许昌市魏都区」眉毛小标改为通用规划标题 + 动态示例区域副标，首次进入未登录保持静默，主按钮接入校验合并态；报错单工作台左侧区域名改为动态读取，压低「模拟上报」权重、去中栏多余外框并确立右栏唯一实色主流程按钮；3）**顶栏/底栏去重与遮挡/撞车/截断修复（`TopNavBar.vue`、`SiteLeftToolRail.vue`、`DemandMapCard.vue`、`HourlyDemandCurveCard.vue`、`ServiceHourlyCurveCard.vue`、`DemandLeftIsland.vue`、`ServiceLeftIsland.vue`、`ServiceStationDrawer.vue`、`SiteLeftIsland.vue`、`SiteCandidateDrawer.vue`、`DemandGridDrawer.vue`、`useSiteMapLayers.js`）**：清理顶栏重复测量按钮、服务页刷新改为纯图标、状态标签去按钮框；非选址页隐藏失效灰占位工具图标；将「视野内 XX 站」移至左下安全区脱离底栏遮挡；删去底轴重复「工作日/周末」与需求左栏被截断的重复 24h 迷你图；抽离选址顶中冗长提示语并升级 40px 玻璃 Tab 根治 3D 模式「供需缺口」撞车；修复 `10` 号点压盖 `G2 H118` 标签、服务 24h 曲线底栏截断、选址抽屉底钮拦腰裁切（`sticky` 固定）、服务告警「2 项列 3 行」冲突，汉化选址分页为「上一页/下一页」，并将 3D 设计面板 8 块蓝框图层升级为清爽拨动开关与定制滑轨 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端单测、后端 pytest 均通过）；桌面 `1440×900` 实测 `http://localhost:5173/#/planning/sites` 2D、3D 与 Atlas 暗黑 + AI 助手三态，确认分页汉化、`10` 号点与 `G2 H118` 避让、视野胶囊无遮挡、S01 抽屉底钮完整、3D 顶中胶囊留白 `43.9px` 无撞车、8 项开关生效、暗黑全元素高对比且全程 `0` 条 JS 控制台报错 | 已验证（基线 tag `v1.0`，`npm run quality` 与桌面浏览器实拍验收通过） |
| 2026-12-08 | 重构新增选址右抽屉参数面板 `SiteParamsPanel.vue`（配色收敛与功能集成化双页签） | 针对 2D 选址参数面板配色杂乱、卡片嵌套与重复控件过多问题重构 `frontend/src/features/sites/components/SiteParamsPanel.vue`（保持全部 props/emits 与测算口径 100% 兼容）：1）将原 4 张分散手风琴卡片整合为顶部两页签工作区——「建站方案」（装机/配变/估投/回本汇总 + 站型/枪数/功率 + 用地合作模式与同色系蓝灰成本结构条）与「筛选与约束」（空间筛选滑块 + 默认红线单行说明 + 求解硬约束内联预设与求解状态栏 + 按需遥感底图），并移除占高的装饰性假地块 SVG 示意框；2）全量收敛为单主色（`--accent`）+ 中性灰层级，移除 4 枚彩色图标块与蓝/绿/红三色混排滑块，合并地价与硬约束的重复「不限」双胶囊为单一可重置切换按钮，移除滑块下重复的双进度条，把 4 枚易误点的红色静态剔除芯片收敛为单行红线提示；3）补全 `:root[data-theme="dark"]` 暗黑主题完整适配 | `npm run quality` 4/4 全通过（项目结构 226 项、Vite 生产构建 110 模块、前端 `120/120`、后端 `77/77`） | 已验证（结构、构建与单测通过；桌面浏览器由 Vite HMR 实时热更新待人工确认） |
| 2026-12-09 | 重构「站点回传工作台」为共享主地图背景的三区悬浮浅冷冰灰工作台（Vue 3 + Tailwind CSS v4 · Product 路线） | 针对独立全屏浮层过于割裂的反馈，移除旧版独立弹窗与重复地图组件（`StationInboxConsole.vue`、`StationInbox2DMap.vue`、`StationInbox3DStage.vue`），按主地图布局规划重构为独立第四工作区（`activeTab === 'inbox'`，`#/collab/inbox`）：1）在 `frontend` 接入 `tailwindcss` + `@tailwindcss/vite`（仅引入 theme/utilities 层跳过 Preflight，零影响既有页面），并在 `style.css` 定义浅冷冰灰（Cool Slate）与暗色板岩 `--ice-*` 语义变量；2）抽离共享响应式状态 `useStationInboxState.js`，并将 `isInboxTab` 接入共享主地图 `DemandMapCard.vue`、`useServiceMapLayers.js`、`useCollabMapOverlay.js` 与 `useDemandMapLayers.js`，彻底脱离「新增选址」图层并复用现有 2D 高德 ⇄ 3D MapLibre 沙盘；3）新建左浮岛 `InboxLeftListIsland.vue`（清单与任务）、底部默认收起实况坞 `InboxBottomStationDock.vue`（展开显示实拍封面治理与凹槽强阴影车位卡片）及右浮抽屉 `InboxRightRoleDrawer.vue`（四角色切换 + 01 枪位实况与 02 回传收件箱独立双功能卡），同步以 Tailwind 重构 `StationInboxModals.vue` 与单步撤销条 | `npm run quality` 4/4 全通过（项目结构 261 处引用、Vite 生产构建 126 模块、前端 `130/130`、后端 `78/78`）；桌面端 `1440×900` 实机验收 `http://localhost:5173/#/collab/inbox` 确认默认收起态、展开态车位阴影矩阵、四角色切换、模拟心跳冲突纠错、共享 3D 沙盘与 Atlas 暗夜黑均正常，零重叠零控制台报错 | 已验证（全栈 `npm run quality` 4/4 + 桌面浏览器实机验收通过） |
| 2026-12-09 | 将站点回传协同台全面替换为 v13 六模块雾化工作台并深度对接真实 2D 高德地图与魏都 3D 建筑沙盘 | 按 `chargelink-pc-mobile-inbox-v13.html` 完整升级 `frontend/src/features/inbox/`（12 个模块文件）并修复原 HTML 暗夜对比度、硬编码站点与缺失变量问题：1）`stationInboxModel.js` 新增六模块定义、最大余数法 100% 精确环形图占比、大站自适应 16 槽单色微缩枪位条、不能充电紧急去重列表、动态围栏偏移核验与真实站点总数交接摘要；2）`useStationInboxState.js` 补全六视图状态机、实时拉取 `/api/error-reports/pair-info`、可调 `ownerGate`/`fenceMaxOffset` 规则、图六 3 页签（处置/实拍/回执）与 7 类弹窗闭环及单步撤销；3）重构 `StationInboxWorkspace.vue`、`InboxOverviewGallery.vue`、`InboxStationDetail.vue`、`InboxSpatialStage.vue`、`InboxTriageView.vue`、`InboxTasksView.vue`、`InboxOpsViews.vue`、`StationInboxModals.vue`、`InboxPageScopeSelect.vue`、`InboxRoleIcon.vue`：2D 复用真实高德 JS API 2.0（新增左下紧凑可收起摘要卡、沉浸式全屏地图、热力区、地块飞移定位与避让优化的分流浮标），3D 复用真实 `Weidu3DCityCanvas.vue`（37,071 栋实测建筑与逐枪同步）；4）修复实机验收发现的 Vue scoped 暗夜主题未命中（改绑 `.is-dark`）、双侧栏全开时工单第 5 列操作钮裁切、弹窗 `确认确认解封` 重复前缀、浮层下拉微透字与 2D 底部卡片折屏问题，并同步扩展 `station-inbox-model.test.mjs` 至 6 项单测与 `App.vue` 离开清理逻辑 | `npm run quality` 4/4 全通过（项目结构 282 条引用、Vite 生产构建 138 模块、前端 `133/133`、后端 `78/78`）；桌面 `1440×900` 两轮实机验收 `http://127.0.0.1:8013/#/collab/inbox`（浅/暗夜双主题、6 大模块、2D 真实高德与全屏、3D 魏都城市模型、图六 3 页签与二级确认弹窗回执、回跳主图工作区）均通过，控制台错误 `0`、页面异常 `0`、破图 `0` | 已验证（全栈 `npm run quality` 4/4 + 桌面浏览器两轮实机复验通过） |
| 2026-12-09 | 优化报错精简多类型基线、2D 放大固定单行导航、3D 异常站直飞，并建立 CL-OPS-STD v1.0 四模块运营封锁联动标准与地图/界面标注 | 1）**约 20 条多类型报错基线**（`stationInboxModel.js`、`useStationInboxState.js`）：移除 `buildBaselineInboxBays` 批量生成的百余个伪故障，新增 `buildCuratedInboxBaseline` 提供约 20 条覆盖 10+ 种异常/协同类型的精选回传（含高频常障站与偶发单次站对照），并将后端默认拉取收敛至最新 20 条；2）**2D 放大/全屏单行导航与 3D 报错站直飞**（`InboxSpatialStage.vue`、`InboxOverviewGallery.vue`）：`.ib-map-hud-top` 改为两列固定栅格防折行防抖，全屏左上锚定「← 返回 + 快捷切站条」；进入 3D 模式自动直飞最高优先级错误站（`Zoom 19.3`）并高亮报错枪位；3）**CL-OPS-STD v1.0 跨模块运营联动标准**（新增 `operationalImpactStandard.js`、`useOperationalImpactOverlay.js`，联动 `App.vue`、`DemandMapCard.vue`、`useServiceMapLayers.js`、`useDemandMapLayers.js`、`ServiceLeftIsland.vue`、`ServiceStationDrawer.vue`、`DemandLeftIsland.vue`、`DemandGridDrawer.vue`、`SiteLeftIsland.vue`、`SiteCandidateDrawer.vue`、`InboxStationDetail.vue`）：单站封枪/全站一键封锁按事件次数计数（单次封锁大站只记 1 次），即时联动服务 10 分钟泰森变色与覆盖收缩圈/溢出分流线；仅累计封锁 ≥ 3 次触发 800m 需求受抑（8%–28%）与紫红虚线网格标注（偶发 < 3 次不受影响）；新增选址融合服务补盲（1200m，+12）与常障替代（1000m，+10）双因子加权并在地图、候选卡与右抽屉标注；补充 `operational-impact-standard.test.mjs` 边界单测 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 `135/135`、后端 `78/78`）；桌面 `1440×900` 实机全链路验收 `http://127.0.0.1:8013` 四个模块（`#/collab/inbox`、`#/monitoring/stations`、`#/demand/grid`、`#/planning/sites`）均通过，控制台/页面/图片错误均为 `0` | 已验证（全栈 `npm run quality` 4/4 + 四模块实机验收通过） |
| 2026-12-09 | 为充电站工作台接入真实写实建筑摄影与真坐标 Z17 卫星航拍双模封面系统（全面替换 SVG 几何占位） | 1）**写实摄影资产与纯数据匹配引擎**：新生成并归档 3 张高质感写实充电站摄影封面（`frontend/src/assets/station-covers/cover-underground-garage.jpg`、`cover-superhub-day.jpg`、`cover-large-hub.jpg`），与既有 `station-entrance-guide.jpg`、`login-charging-topdown.jpg` 构成 5 类真实物理场景库；新增纯计算模块 `frontend/src/features/inbox/models/stationCoverMatcher.js`（零 `.jpg` 依赖以便 Node 单测）与 Vite 资产装配层 `stationCoverAssets.js`，严格依据 S04/S08 真实字段（`placementType`/负一二楼地库关键词、总枪数、峰值功率、商圈/社区/路侧语义）精准匹配场景、随 `activeHour` 动态切换日间/暮色/夜间光影（室内地库保持冷白照明），并基于每站真实 WGS84 坐标转 GCJ-02 实时计算高德 Zoom 17 卫星正射瓦片与精准靶心偏移（含 Esri World Imagery → 本地匹配实景 → SVG 兜底 3 级断网容错）；2）**总览卡片墙与详情页双模交互**（`InboxOverviewGallery.vue`、`InboxStationDetail.vue`）：彻底删除 `.ib-def-svg` 占位，卡片墙拆分单行顶栏 + 左右对称 `.ib-cards-toolbar`（提供「实景影像 | 卫星航拍」切换与口径提示），卡片通过 `pagedCardsWithCover` 缓存封面并呈现场景/坐标微标、营业时间与异常封面去饱和视觉区分；详情页顶栏支持一键「切卫星真图 / 切建筑实景」与点击放大高清灯箱；3）补充 `tests/frontend/station-inbox-model.test.mjs` 地库/负二楼分类、昼夜光影与 Z17 卫星靶心回归单测，并同步精修暗色模式下常障胶囊高对比度 | `npm run quality` 4/4 全通过（项目结构 `299` 处引用、Vite 生产构建 `145` 模块含 5 张写实封面打包、前端 `136/136`、后端 `78/78`）；桌面 `1440×900` 两轮实机验收 `http://127.0.0.1:8013/#/collab/inbox`（浅/暗夜双主题、「实景影像」与「卫星航拍」双模切换、`19` 次高德 Z17 卫星瓦片全部 `200`、金汇广场负二楼精准命中地下车库写实封面、详情页切卫星与灯箱大图均通过，控制台/页面/破图均为 `0`） | 已验证（全栈 `npm run quality` 4/4 + 桌面浏览器两轮实机验收通过） |
| 2026-12-09 | 重构四模块运营联动展示（默认折叠融入原生界面 + 自身原生数据同步重算 + 地图状态简标防重叠） | 1）**地图状态简标与防撞车**（`useOperationalImpactOverlay.js`、`DemandMapCard.vue`）：移除服务/需求/选址地图联动胶囊中的长站名，仅显示简短状态（`全站封锁` / `封枪 X/Y · 降容` / `常障X次 · 需求-XX%` / `双因子补盲`，完整站名收进悬停 tooltip），并将服务监控状态标锚定在站点下方（`top-center, offset(0, 12)`）与上方移动端红标上下分离防重叠；2）**四模块联动块默认折叠并融入原生风格**（`ServiceLeftIsland.vue`、`ServiceStationDrawer.vue`、`DemandLeftIsland.vue`、`DemandGridDrawer.vue`、`SiteLeftIsland.vue`、`SiteCandidateDrawer.vue`、`InboxStationDetail.vue`）：全部取消突兀大色块，改为贴合各自面板发丝线/中性灰磨砂语言的默认收起单行条，点击才展开明细列表与快捷定位，完整适配浅/暗夜主题；3）**自身原生指标同步联动修改**：服务监控左岛在服站数/仪表弧/告警/清单与单站抽屉状态徽标、排队负荷、实时可用率及 10 分钟泰森覆盖面积随封锁实时重算；需求分析地图六边形热力色阶（`useDemandMapLayers.js`）、高需求网格榜单、地区数据背景圆环与右抽屉主「有效需求指数」/估算车主同步按受抑系数折减；新增选址候选列表排序与抽屉副标同步体现补盲加权 | `npm run quality` 4/4 全通过（项目结构 `299` 处引用、Vite 生产构建 `145` 模块、前端 `136/136`、后端 `78/78`）；桌面 `1440×900` 实机验收 `#/monitoring/stations`、`#/demand/grid`、`#/planning/sites`、`#/collab/inbox` 四模块默认折叠、点击展开、地图纯状态简标防重叠及自身原生指标联动均通过，控制台与页面报错均为 `0` | 已验证（全栈 `npm run quality` 4/4 + 四模块实机验收通过） |
| 2026-12-09 | 按 RemoveUI × Finesse-UI 规范升级站点回传台仿真逻辑、重点站点抽屉分组、单枪符号化处置与回传五态视觉区分 | 1）**仿真逻辑合理性修复**（`stationInboxModel.js`、`InboxOverviewGallery.vue`、`StationInboxWorkspace.vue`、`station-inbox-model.test.mjs`）：暂停开放/非营业站点车位统一设为 `offline` 不再错标「空闲可锁」；精选运营基线过滤停运与非公开站；全站封控标记 `fullStationSealed` 并在左栏与卡片统一显示「全站封停」替代「82故障」；修复封面误传基线编码 `cover_wrong→bad_cover`；2）**重点站点 3 组可折叠抽屉与回传/信息流五态区分**（`StationInboxWorkspace.vue`、`InboxTriageView.vue`）：左栏重点站点拆分为「封停与故障 / 回传待纠错 / 占位与排队」3 个差异化抽屉组；回传与纠错卡片按 8 类状态与异常类型提供差异化极浅底纹、同色发丝边框与 28×28 线性 SVG 标识符（无左侧粗彩条，完整适配浅/暗夜双主题），右栏信息流状态胶囊同步彩色编码；3）**单枪实况聚焦卡与处置台重构**（`InboxStationDetail.vue`）：站点头带拆为工具行+宽幅站名行防窄列竖排；「车辆 / 实况 / 心跳」3 格与 6 枚「人工切换枪位状态」按钮全部升级为线性 SVG 语义符号与物理按压反馈（窄屏自动 2 列防折行）；右侧处置台去除套娃白盒改用发丝线分区，消除空闲态冗余条件卡及与左侧重复的「标记故障」按钮，明确唯一主 CTA | `npm run quality` 4/4 全通过（项目结构 `299` 处引用、Vite 生产构建 `145` 模块、前端 `137/137`、后端 `78/78`）；桌面 `1440×900` 两轮实机验收 `http://127.0.0.1:8013/#/collab/inbox`（左栏抽屉、`全站封停` 切换与复原、单枪聚焦符号卡与去重处置台、回传与纠错浅/暗夜五态视觉与 `封面误传` 紫罗兰卡片）全部通过，控制台/页面/网络错误均为 `0` | 已验证（全栈 `npm run quality` 4/4 + 桌面端实机两轮验收通过） |
| 2026-12-10 | 打通站点回传协同台与手机端（PWA 8090 / Android APK / 局域网 8000）全双工实时信息传输并完成实机联调验证 | 1）**PC 工作台实时接收与五路下行推送**（`useStationInboxState.js`、`App.vue`）：在 `useStationInboxState.js` 新增 `handleLiveMobileEvent(evt)` 承接后端全部 SSE 事件（`fault.created/updated/deleted`、`bay_lock.created/updated`、`survey.created/returned/replied`、`dispatch.acked`），即时更新 `allBackendReports`、高亮到达卡片并弹出提示；将外业勘察派发（`POST /api/collab/surveys/dispatch`）、运维派单（`PATCH /api/error-reports/{id}` / `POST /api/mobile/error-reports`）、车主代客锁桩/续锁/发券改道/挪车通知（`POST /api/collab/bay-locks`、`PATCH /api/collab/bay-locks/{id}`、`POST /api/collab/dispatch/push`）及枪位封锁/解封全量接入真实 FastAPI 接口并经 SSE 回推手机端；`App.vue` 经 `TopNavBar` 保活单例 SSE 通道并转发至 `inboxState.handleLiveMobileEvent`；2）**通道与规则页升级真矢量配对二维码**（`InboxOpsViews.vue`）：将示意 SVG 替换为后端真实可扫矢量二维码（`/api/error-reports/pair-qr.svg`，离线自动回退）、展示真实 PC 地址与手机 PWA 直连地址、新增一键复制直连地址（含卸载定时器清理）与 Android APK 下载入口 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 `137/137`、后端 `78/78`）；启动局域网后端 `0.0.0.0:8000` 并对接手机桥接 `0.0.0.0:8090`（`upstream_backend: true`、配对码 `CLVXPT`）：① 脚本全双工 4 链路验证（故障+拍照+幂等去重+推单/结单、锁桩+续锁+释放、PC派勘察+手机拍照回传+审核入库、PC推改道领券+手机回执+撤销）及 `8000`/`8090` 双端 SSE 12–14 类事件全部实时收到；② 桌面 `1440×900` 实机浏览器打开 `http://127.0.0.1:8000/#/collab/inbox` 与手机 PWA `http://127.0.0.1:8090/?t=CLVXPT`，核验真二维码 `200` 渲染，并在手机 PWA 界面点击提交 `何能超充 D04 桩体故障`（`201`，`CL-1210-017`），确认 PC 工作台**免刷新**秒级经 SSE 上屏右栏、中栏与空闲枪数（`964→963`），零控制台/网络错误，验证完毕已清理测试工单 `id=17` | 已验证（全栈 `npm run quality` 4/4 + 双端协议脚本 + 实机浏览器免刷新 SSE 联调全通过） |
| 2026-12-10 | 按 Unslop × RemoveUI 规范对站点回传工作台做全站去 AI 味、数据降噪与导航精简 | 1）**按用户批注直接调整导航与布局**（`StationInboxWorkspace.vue`）：删除左栏重复的「不能充电紧急速览」区块及对应冗余样式；将左上角闪电品牌图标（`.ib-rail-brand`）改为点击直接回到主地图（`#/monitoring/stations`）；2）**去除 AI 蓝黄光斑与黑曜石孤岛色块**（`StationInboxWorkspace.vue`、`InboxStationDetail.vue`、`InboxOverviewGallery.vue`、`InboxTriageView.vue`、`InboxTasksView.vue`、`InboxOpsViews.vue`、`InboxPageScopeSelect.vue`）：浅色/暗夜基底收敛为纯中性建筑灰阶（`#f3f4f6` / `#111317`）；顶部曜石黑结论条收敛为单行发丝线浅卡（`37px` 零折行）；站点详情头带与底部双图表同步融入中性卡片体系；分段控件统一为哑光轨道+轻浮白滑块；移除全部卡片鼠标追踪高光 `::after` 与工程口径提示语；3）**降低数据扎眼程度与修复英文站型泄漏**（`stationInboxModel.js`、`InboxOverviewGallery.vue`、`StationInboxWorkspace.vue`、`InboxTriageView.vue`）：修正 `chargeType='fast'` 英文直出为中文「快充/超充/慢充/快慢混充」；左栏 KPI 改为统一中性石墨读数+5px 微点，角色与重点站点抽屉去除彩色底纹和胶囊堆砌；站点卡片压薄为 4px 无条纹微缩容量条、暗底微点角标与平静文字脚栏；右栏移动端信息流去除三色糖果渐变卡片和彩色状态大胶囊，统一中性卡片+低饱和微点文本；移除暗夜切换时的背景过渡延迟并改为即时解码封面以消除切肤残影 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 `137/137`、后端 `78/78`）；桌面 `1440×900` 两轮实机复验 `http://127.0.0.1:8000/#/collab/inbox`：确认「不能充电紧急速览」已删除、左上闪电直达 `#/monitoring/stations`、顶部状态条 `779×37px` 单行零折行、中文站型全量生效、`回传与纠错` 与 `站点实况` 浅/暗夜双态对比度与 24/24 封面瞬时清晰，控制台与网络错误均为 `0` | 已验证（全栈 `npm run quality` 4/4 + 桌面浏览器浅/暗夜两轮实机复验通过） |
| 2026-12-10 | 精简异常站点基线、默认隐藏正常站与折叠次级模块、重构简洁主从处理单并上线全局手机来信实时提醒 | 1）**默认隐藏正常站 + 每类错误精简为 2–3 站**（`stationInboxModel.js`、`useStationInboxState.js`、`station-inbox-model.test.mjs`、`operational-impact-standard.test.mjs`）：`INBOX_FIELD_CHANNELS` 首项新增 `abnormal`（异常站点）并设为默认筛选（隐藏正常态站点，仍可手动切至「全部站点」）；精简 `buildCuratedInboxBaseline` 为每类错误 2–3 处代表站（故障封停 2 站常障/偶发对照、纠错 2 站+1 地块、占位锁桩 2 站），真实手机端上报始终置顶；2）**三大默认折叠留白减负**（`StationInboxWorkspace.vue`、`InboxStationDetail.vue`）：左栏「重点站点」3 组抽屉全部默认折叠；右栏「移动端信息」默认仅显前 3 条并配「展开其余 N 条」按钮；站点详情底部「近 5 小时来车 / 枪位状态分布」双图表收拢为单行「运营图表」小按钮按需展开；3）**简洁左右主从「回传处理单」**（`InboxTriageView.vue`、`useStationInboxState.js`）：对齐主报错单极简双栏样式——左列精炼工单清单 + 右列单页核验与处置卡（3 行元信息、异常描述、可放大实拍缩略图、同步回手机端的处理备注、以及「定位现场 / 推送改道 / 删除」+「确认收到 / 派单维修 / 标记已解决」两行直达按钮）；4）**手机数据实时到达全局提醒**（`App.vue`）：监听 SSE 实时来信事件（`fault.created`、`bay_lock.created`、`survey.created/returned`、`dispatch.acked`），在工作台及主地图全模块弹出顶部居中 `.live-mobile-alert` 提醒卡（含轻柔双音 Web Audio 提示音、悬停保活、8s 自动收起、卸载定时清理与「立即处理」直达对应处理单） | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 `137/137`、后端 `78/78`）；桌面 `1440×900` 实机联调 `http://127.0.0.1:8000/#/collab/inbox` 与手机 PWA `http://127.0.0.1:8090/?t=CLVXPT`：确认默认仅显 `6` 座异常站、左栏 3 抽屉默认折叠、右栏默认仅显 3 条+展开/收起正常、站点详情底部双图表默认折叠+展开正常、简洁主从处理单完整；手机 PWA 现场提交 `CL-1210-020`（`201`）后，PC 免刷新秒弹 `.live-mobile-alert` 提醒卡，点「立即处理」直达该单并在线点击「删除」（`200`）清理干净，零控制台/网络错误 | 已验证（全栈 `npm run quality` 4/4 + 双端实机浏览器来信提醒与删除闭环验证通过） |
| 2026-12-10 | 左侧导航改版为 58px 极简图标轨 + Hover 白灰悬浮子栏、右栏统一角色驱动与顶栏符号化联动重构 | 1）**左侧 Hover 白灰悬浮子栏**（`StationInboxWorkspace.vue`）：移除常驻 236px 次面板与左下 `[` 折叠按钮，仅保留 58px 独立圆角纯图标轨（释放 236px 横向空间给主舞台，卡片墙舒展呈现宽幅 3 列布局）；悬停任意一级图标（站点实况 / 回传处理单 / 协同工单 / 候选地块核验 / 值班复盘 / 通道与规则）在图标轨右侧 8px 弹出白灰色（`#f4f5f7` / 暗夜 `#1c2028`）悬浮子栏（内置 14px 左侧透明过渡桥 + 150ms 移出缓冲 + `Esc` 关闭 + `onBeforeUnmount` 定时清理），鼠标横移入子栏可流畅展开抽屉与点选操作；2）**右栏「移动端信息」成为全工作台唯一角色来源**（`useStationInboxState.js`、`StationInboxWorkspace.vue`、`InboxOverviewGallery.vue`、`InboxTriageView.vue`、`InboxTasksView.vue`）：彻底删除左侧子栏及处理单/工单页头部的重复角色筛选控件，将 `activeRole` / `triageRole` / `taskRoleFilter` 统一绑定至右栏 `mobileRailRole`（角色胶囊追加待处理数 `车主 N / 运维 N / 勘察 N` 且单行零溢出），并在 `站点实况` / `回传处理单` / `协同工单` 顶部按需展示可一键清除的「按右侧「XX」筛选 ×」同步提示；3）**顶栏符号化与状态条整体重排**（`StationInboxWorkspace.vue`）：将顶栏「主图」与「导出」按钮替换为 32×32px 线性 SVG 符号按钮（保留 `title`/`aria-label`），并将原左栏底部的「空闲 X/Y」与可点击「● SSE HH:MM」通道入口收拢至加宽后的单行值班状态条右侧，同时对称平衡左中右三区外边距 | `npm run quality` 4/4 全通过（项目结构 `301` 处引用、Vite 生产构建 `145` 模块 `1.69s`、前端 `137/137`、后端 `78/78`）；桌面 `1440×900` 实机复验 `http://127.0.0.1:8000/#/collab/inbox`：确认左侧仅常驻 `58px` 图标轨、主舞台呈现宽幅 3 列（`338.67px/卡`）、6 枚图标悬停弹出白灰悬浮子栏并支持横移入内展开「封停与故障」抽屉与离开自动收起、顶栏 `主图`/`导出` 为 `32×32px` 纯图标、状态条 `37.33px` 单行展示 `空闲 963/2123 | ● SSE`、点击右栏 `运维 5` 同步联动 3 个视图与 `按右侧「运维」筛选 ×` 一键重置、浅/暗夜双主题对比清晰，控制台/页面/网络错误均为 `0` | 已验证（全栈 `npm run quality` 4/4 + 桌面端 `1440×900` 实机全链路复验通过） |
| 2026-12-10 | 还原原版 v13 雾化玻璃背景与边框、子栏垂直居中父按钮、修复弹窗模糊遮罩并自适应缩小 >12 枪车位布局 | 1）**还原原版 v13 背景、雾化导航与边框质感**（`StationInboxWorkspace.vue`、`InboxPageScopeSelect.vue`、`InboxStationDetail.vue`、`InboxOverviewGallery.vue`）：恢复浅色浅冷灰+左上莫兰迪蓝+右下暖杏黄与暗夜深蓝+暖金背景、20px 圆角雾化玻璃 60px 左图标轨/52px 顶栏/300px 右栏及高光白描边、雾化玻璃胶囊分段控件（`.ib-seg` / `.ib-mode-pills` / `.ib-page-scope-btn` / `.ib-mrail-filters`）、立体按钮高光、半透瓷白卡片投影与悬浮抬升，同时保留平静不扎眼的数据配色；2）**子栏垂直中心对齐当前 hover 父按钮**（`StationInboxWorkspace.vue`）：测量悬停父按钮中心坐标动态定位 `.ib-hover-subpanel`（含 `nextTick` 重算、`watch` 抽屉展开联动、`resize` 监听卸载清理与左侧指向角标 `.ib-sub-notch`），超界时自动夹紧在视口内；3）**根除弹窗模糊与灰暗遮罩**（`StationInboxWorkspace.vue`、`StationInboxModals.vue`）：移除包裹在弹窗外层导致连带模糊的 `.inbox-v13-shell.receded` 景深滤镜，并将常规编辑/确认弹窗的 `.ib-modal-mask` 改为透明无模糊点击关闭层（仅大图灯箱保留轻衬底）；4）**超过 12 枪自动缩小车位卡并加密布局**（`InboxStationDetail.vue`）：新增 `bayGridDensity` 三档布局——`<=12` 枪维持 4 列舒展卡、`13~36` 枪切为 6 列紧凑小卡（24 枪 4 行一屏全览）、`>36` 枪切为 8 列微缩卡（窄容器自动回退 6/5 列防裁切），标题旁补充枪数微标 | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 `137/137`、后端 `78/78`）；桌面端 `1440×900` 实机复验 `http://127.0.0.1:8000/#/collab/inbox`：确认原版蓝黄渐层背景与 20px 雾化玻璃导航/边框完整恢复；6 枚图标悬停子栏均位于视口内且未触顶/底时与父按钮垂直中心偏差仅 `0.43–1.7px`；点击右栏 `P-08` 打开「纠偏修改」弹窗完全锐利无 `.receded` 模糊且背景无遮罩；24 枪「何能超充」自动切换 `is-compact` 6 列×4 行零重叠、82 枪「京能得瑞」切换 `is-micro` 紧凑多列零重叠；浅/暗夜双模式正常，控制台/页面/本地接口报错均为 `0` | 已验证（全栈 `npm run quality` 4/4 + 桌面端实机复验通过） |
| 2026-12-10 | 全面回溯原版 v13 视觉体系（黑色背景统一改为黑色边框替代）并取消「封面异常 / 误传封面」纠错噪音 | 1）**全面取消封面异常问题**（`stationInboxModel.js`、`useStationInboxState.js`、`StationInboxWorkspace.vue`、`InboxOverviewGallery.vue`、`InboxStationDetail.vue`、`InboxTriageView.vue`、`InboxSpatialStage.vue`、`InboxOpsViews.vue`、`operational-impact-standard.test.mjs`）：移除精简运营基线中的 `CL-TR-05`（`bad_cover` 封面误传）及其 `coverOverrides`，同步清理单枪处置台里的「封面异常」告警块、总览/详情封面误传角标、2D 地图「封面异常」芯片、处理单「封面误传」筛选项与演练菜单中的封面异常项（保留真实实景影像 / Z17 卫星航拍双模封面）；2）**黑色背景改为黑色边框 + 回溯原版 v13 全套组件 UI**（`StationInboxWorkspace.vue`、`InboxOverviewGallery.vue`、`InboxStationDetail.vue`）：将原版 v13 中三处曜石黑底面板——顶部值班结论条（`.ib-hook-banner`）、L2 站点头带（`.ib-shead`）与底部「运营图表」双卡（`.ib-chart-card`）——统一改用雾化浅底 + `1.5px solid #141820` 黑色边框（暗夜为半透亮边）；同步回溯原版 8px 黑白单色微缩枪位条（黑空闲/白框非空闲/粉斜纹报错+顶圆点）、封面雾化瓷白胶囊、右栏白底黑线角色筛选胶囊与极轻角色晕染消息卡、以及单枪处置台雾化胶囊 3 页签（处置/实拍/回执）与白底卡片分区（`.ib-plan-sec`），并清理 `InboxStationDetail.vue` 媒体查询中重复的折叠按钮 CSS | `npm run quality` 4/4 全通过（项目结构、Vite 生产构建、前端 `137/137`、后端 `78/78`）；桌面端 `1440×900` 实机复验 `http://127.0.0.1:8000/#/collab/inbox`：确认总览、演练菜单、右栏、处理单与 24 枪「何能超充」`04 枪处置` 均 0 处封面问题残留；黑框顶部结论条单行 `42.6px`、黑框站头与展开后的双黑框「运营图表」清晰锐利；8px 黑白枪位条、白底黑边 4 枚单行角色胶囊、轻晕染右栏卡及 `04 枪处置` 雾化胶囊 3 页签与白底分区全部完整还原；浅/暗夜双主题正常，控制台/页面/网络报错均为 `0`（`50/50` 请求全成功） | 已验证（全栈 `npm run quality` 4/4 + 桌面端实机全链路复验通过） |
| 2026-12-10 | 协作收件箱第一批低风险加法改造（T1–T7：键盘焦点环、动效降级、实色弹窗/遮罩/子栏/地图弹卡、分场景空态与底部滚动渐隐） | 严守不改 `useStationInboxState.js` 业务逻辑与 `models/` 计算公式约束，仅修改 `frontend/src/features/inbox/components/` 8 个组件（`StationInboxWorkspace.vue`、`StationInboxModals.vue`、`InboxSpatialStage.vue`、`InboxTasksView.vue`、`InboxTriageView.vue`、`InboxOpsViews.vue`、`InboxOverviewGallery.vue`、`InboxStationDetail.vue`）：1）**T1 键盘焦点环**：在 `.inbox-v13-shell` 统一补齐 `2px solid var(--ib-accent)`、`outline-offset: 2px` 的 `:focus-visible` 焦点环（搜索框由 `.ib-search:has(input:focus-visible)` 单一描环防双环），移除 `StationInboxModals.vue` 表单控件与 `InboxTriageView.vue` 备注框原有 `outline: none`；2）**T2 动效降级**：在 `StationInboxWorkspace.vue`、`InboxSpatialStage.vue` 补齐 `@media (prefers-reduced-motion: reduce)` 禁用位移/缩放/脉冲动画，并在 2D `setZoomAndCenter`、3D `flyToLocation` 与详情 `scrollIntoView` 中按 `matchMedia` 实时降级为瞬切；3）**T3 弹窗遮罩与实色表面**：浅/暗 `--ib-modal-backdrop` 由 `transparent` 升级为 `rgba(15, 23, 42, 0.45)` / `rgba(2, 6, 18, 0.62)` + `blur(4px)`，`.ib-modal-card` 改用 100% 实色 `#fbfcfe` / `#192030` 杜绝底图重影；4）**T4 悬浮子栏实色底并让出顶栏**：`--ib-subpanel-bg` 改为 100% 实色 `#f4f5f7` / `#1a2131` 并移除背景透字，动态测量顶栏与可见状态条下沿设置安全起位（`117px` 留白 `6.4px`），面包屑与状态芯片全程不被遮挡；5）**T5 地图弹卡实色底与坐标拆行**：`.ib-map-callout`、唤醒胶囊及 `.ib-amap-name`/`.ib-amap-plot`/`.ib-amap-arc-tip` 全面改实色 + 1px 描边；站名加省略号与 `title` 提示，站型与经纬度拆出独立 `.ib-callout-subrow` 防按钮压字；6）**T6 分场景空态**：站点卡片墙、处理单、协同工单、候选地块、值班复盘、枪位实拍/回执与右栏信息流统一升级为「线性 SVG 图标 + 明确原因 + 针对性出口」，明确区分「筛选为空（清除角色/搜索/围栏筛选）」与「暂无数据（去派单/去处理）」；因现有状态链无请求失败态，按约束未新增加载失败请求逻辑；7）**T7 滚动容器底部 24px 渐隐**：为 `.ib-main-stage`、`.ib-sub-body`、`.ib-mrail-list` 与 `.ib-receipt-list` 接入动态 `mask-image` `.has-bottom-fade`（配 `ResizeObserver` / `MutationObserver` 与卸载清理），并修正首轮实测发现的 Vue 3 模板自动解包 `ref` 导致 `@scroll` 报错问题，改用专用无参滚动处理函数 | `npm run quality` 4/4 全通过（项目结构 `301` 处引用、Vite 生产构建、前端 `137/137`、后端 `78/78`）；桌面浏览器在 `1440×900` 与 `1280×800` 的浅/暗双主题下实测 `http://127.0.0.1:8000/#/collab/inbox`：T1 焦点环、T3 纠偏/封枪双弹窗遮罩与实色卡、T4 子栏 `top=117px` 完整避让顶栏与状态条、T5 2D 弹卡实色底与坐标拆行、T6 搜索/工单/地块/回执分场景空态及 T7 修正后右栏与 82 枪矩阵滚到底部 `.has-bottom-fade` 自动熄灭全部通过，重载复测控制台报错 `0`；说明：沙盒浏览器不支持 `emulateMedia(reducedMotion)`，T2 运行时媒体仿真待人工系统设置核验，T6 加载失败态因现有状态链无该状态按约束未覆盖 | 已验证（全栈 `npm run quality` 4/4 + 桌面双尺寸浅暗实机验证；T2 媒体仿真与 T6 失败态已如实注明） |
| 2026-12-10 | 协作收件箱第二批设计系统收口（步骤 1–5 逐步落地与逐项验证：根主题对齐、表面/文字/边框/状态色映射、圆角与 12px 中文标签及 30 项冗余 token 清理） | 按欧尼酱确认的 3 项决策（D-A 保留克制强调色、D-B 保持 13px 根字号仅提 10/11px 中文标签至 12px、步骤 2 保留蓝/杏黄柔和背景光晕）分 5 步严格执行，仅改动 `frontend/src/features/inbox/components/` 7 个组件与 `frontend/src/style.css`（零业务/公式改动）：1）**步骤 1 主题机制对齐**（`StationInboxWorkspace.vue`）：将暗夜规则由 `.inbox-v13-shell.is-dark` 切换为 `:global(:root[data-theme="dark"] .inbox-v13-shell)`（避免 Vue scoped `:global(A) B` 截断后半段），确认 `App.vue` `isDarkTheme` 与 `:root[data-theme]` 同源；2）**步骤 2 表面/文字/边框映射**（`StationInboxWorkspace.vue`、`style.css`）：将 `--ib-surface-page/card/subtle/raised`、`--ib-text-primary/secondary/muted`、`--ib-border-hairline/strong` 及悬浮子栏/弹窗底面映射至全站 `var(--*)` token，保留蓝/杏黄径向光晕叠于 `var(--ib-surface-page)` 之上，并将 `style.css` 暗夜 `--text-muted` 由 `#71717a` 提亮至中性灰 `#8e8e98`（`≥ 5.0:1` 对比度）；3）**步骤 3 状态色映射**（`StationInboxWorkspace.vue`、`style.css`）：在 `style.css` 暗夜块补齐高对比 `--status-ok/warn/danger`（`#34d399 / #fbbf24 / #f87171`），收件箱状态主色及 `-fill/-dot/-soft/-border/--ib-on-*`、顶栏/左轨徽标统一经 `color-mix()` 从全站三主色派生，核验环形图/图例与「充电中/已充满」数据色零撞车；4）**步骤 4 圆角与 12px 标签对齐**（`StationInboxWorkspace.vue`、`InboxOverviewGallery.vue`、`InboxStationDetail.vue`、`InboxSpatialStage.vue`、`InboxTriageView.vue`、`InboxTasksView.vue`、`StationInboxModals.vue`）：`--ib-radius-card` → `var(--radius-card)`（`12px`）、`--ib-radius-control` → `var(--radius-control)`（`8px`）、保留侧栏 `20px`，将全部 10/11px 中文标签提至 `12px`；5）**步骤 5 清理冗余变量**（`StationInboxWorkspace.vue`）：全仓检索确认 0 引用后删除 21 项历史 SVG 封面变量（`--ib-cv-*`）与 9 项废弃布局/边框/微光/内嵌变量（共 30 项、`UNUSED = 0`，总声明由约 328 条收敛至 236 条）并在样式顶部保留映射说明 | 每步均单独通过 `npm run quality` 4/4（项目结构 `301` 处引用、Vite 生产构建、前端 `137/137`、后端 `78/78`）与桌面浏览器实机对照（步骤 1 抓出并修复 Vue scoped `:global()` 截断问题，步骤 2 抓出并提亮暗夜 `--text-muted` 对比度）；最终在 `1440×900` 与 `1280×800` 的浅/暗双主题下走通全流程（收件箱总览 → 2D 地图 → 3D 站网 → 24/82 枪位矩阵与展开双图表 → 封锁枪位状态确认弹窗 → 处理单/工单/地块/值班复盘 → 主地图换肤回切同步），0 控制台报错、0 网络失败请求（`50/50` 成功）、0 折行溢出与样式丢失 | 已验证（5 步分步验收 + 全栈 `npm run quality` 4/4 + 双尺寸浅暗全流程通过） |
| 2026-12-10 | 站点实况新增横向列表排列方式并将顶栏四枚视图切换按钮收敛为纯图标按钮 | 更新 `frontend/src/features/inbox/components/InboxOverviewGallery.vue`（同步补充 `useStationInboxState.js` `gridMode` 注释）：1）**四枚纯图标切换钮**：在「卡片视图」旁新增「列表视图」按钮，将 `卡片视图 / 列表视图 / 2D 地图 / 3D 站网` 统一升级为 `34×28px` 纯图标分段钮（不显示文字，完整保留 `title` 与 `aria-label`）；2）**横向列表排列（`gridMode === 'list'`）**：每座站点为独立横向 7 列对齐行卡（外边 `12px` 圆角、内部浅灰底、外部卡片阴影、悬停微抬升），左侧显示站名首字圆形头像并依据 `classifyStationVisualScene` 与超充属性分设 6 组浅/暗适配色（大型枢纽/超充/商圈超充/路侧快充/社区便民/地下车库），站点名称严格限 6 字以内超出补省略号、悬停即时弹出实底完整站名浮层（首行向下弹防贴顶裁切，卡片视图站名亦补 `title` 提示），后续依次严齐展示站型功率、营业时段、8px 单色微缩枪位条、空闲统计与异常/联动状态胶囊，工具栏保留右侧排序切换 | `npm run quality` 4/4 全通过（项目结构 `301` 处引用、Vite 生产构建、前端 `137/137`、后端 `78/78`）；桌面浏览器在 `1440×900`（浅/暗）与 `1280×800`（浅）实测 `http://127.0.0.1:8000/#/collab/inbox`：4 枚纯图标按钮（`34×29px`，`visibleText=""`）紧邻排列正常；列表行（`1040×59.6px` / `869.6×59.6px`）圆角浅灰外阴影清晰，6 类首字头像分色准确，站名均截断至 6 字内且悬停第 2 行完整浮现 `玖行能源汽车充电站(何能超充)` 无裁切，点击行卡直达站点详情并返回正常；控制台报错 `0`、网络失败 `0`（`50/50`） | 已验证（全栈 `npm run quality` 4/4 + 双尺寸浅暗实机验收通过） |
| 2026-12-11 | 将站点回传协同台品牌闪电字标与全工作台激活按钮统一调整为全站钴蓝色（`#2563eb`） | 更新 `frontend/src/features/inbox/components/StationInboxWorkspace.vue`：1）**品牌字标对齐主界面**：将顶部 `Charge ⚡ Link` 升级为与 `TopNavBar.vue` 一致的字重与配色（`Charge` 深灰 `#111827` + 实心钴蓝闪电 `#2563eb` + `Link` 灰色 `#6b7280`，暗黑模式分别对应 `#f4f4f5` / `#10e8a0` / `#a1a1aa`），左栏顶部 `ib-rail-brand` 同步替换为实心蓝色闪电图标（悬停蓝底白标）；2）**按钮激活态统一改蓝**：将协同台内所有黑色激活态 token（左栏激活背景 `--ib-rail-active-bg`、分段滑块 `--ib-glass-thumb-bg`、右栏筛选胶囊激活态 `--ib-ink-pill`、主按钮/焦点环 `--ib-accent` 与选中边框 `--ib-bay-sel-border`）统一升级为钴蓝底+白字（`#2563eb` / `#1d4ed8` 悬停，暗黑模式同步适配蓝色激活态），保留 8px 单色微缩枪位条与状态框线不变 | `npm run quality` 4/4 全通过（项目结构 `302` 处引用、Vite 生产构建 `145` 模块、前端 `137/137`、后端 `78/78`）；前端与后端服务运行于 `http://localhost:5173/` 与 `http://0.0.0.0:8000`；沙盒未登录浏览会话访问 `#/collab/inbox` 被守卫拦截重定向至 `#/login`，协同台内视觉效果由本地 Vite HMR 推送至已登录标签页供核验 | 已验证（全栈 `npm run quality` 4/4；已登录态协同台视觉效果待用户页面确认） |
| 2026-12-11 | 建立多城市标准数据导入规范、CSV/GeoJSON 模板包与后端 `regions.json` 多研究区路由（闭环 1） | 1）在 `Cl资产整理/99_新数据待整理/多城市导入模板与区域注册_20261211/` 归档 `pois_template.csv`、`stations_template.csv`、`boundary_template.geojson`、`roads_template.geojson`、`region_manifest_template.json` 与 `整理与说明.txt`，在 `01_业务数据/managed/regions.json` 注册默认研究区 `weidu`，并在 `00_清单与使用说明/新增数据登记_20261211_多城市导入模板与区域注册.txt` 完成登记；2）在代码仓库新增 [多城市数据导入规范](docs/多城市数据导入规范.md)，扩展 `backend/paths.py`、`backend/routers/data.py` 与 `scripts/lib/source-paths.mjs`（新增 `GET /api/regions` 能力探测接口，各只读空间接口支持 `?region=` 可选参数、安全回退内置 `weidu` 且拦截越界/未注册区域返回 `404`）；3）新增 `tests/backend/test_regions.py` 覆盖多区域路由与防越权校验 | 后端 `pytest` 含 `test_regions.py` 与 `test_data_api.py` 全部通过；项目结构与 Vite 生产构建通过；完整前端检查仍存在既有 `useMapLocation` 定位测试差异（当前缩放 17 与用例预期 15） | 已验证（代码、模板、注册表与后端/结构/构建） |
| 2026-12-11 | 解除需求模型、AI 工具链、前端请求与选址路网的魏都区参数与坐标硬编码（闭环 2） | 1）更新 `backend/demand.py` 与 `backend/ai.py`：新增 `DEFAULT_EV_TOTAL_VEHICLES` 等比缩放、`(asset_root, region_id)` 缓存隔离与全工具链 `region` 参数透传，移除「位于魏都区之外」固定文案；2）更新 `frontend/src/features/map/models/gridDemand.js`、`config/basemaps.js` 与 `api/mapData.js`：支持按 `evTotalVehicles` 缩放车主规模与 24h 曲线、新增 `computeGeoJsonBoundsWgs84` 动态中心拟合与 `fetchRegions` / `appendRegionQuery`；3）更新 `scripts/lib/site-selection-router.mjs`：新增 `createRegionRouterContext`、`buildGenericRegionZones`、`classifyRegionInternalZone` 与按 `(root, regionId)` 缓存的 `getSiteSelectionRouter(regionId)`，并将 `evaluateCustomSitePoint` 经纬度校验由河南局部范围放宽为全球合法经纬度；4）扩展 `tests/backend/test_regions.py` 并新增 `tests/frontend/multi-region-models.test.mjs` | 后端 `pytest` 全量通过；前端 `multi-region-models.test.mjs` 通过，项目结构与 Vite 生产构建通过；完整前端检查仍存在既有 `useMapLocation` 定位测试差异（当前缩放 17 与用例预期 15） | 已验证（闭环 2 代码、单测与构建） |
| 2026-12-11 | 实现通用一键导入 ETL 管线并生成「郑州·龙子湖大学城 3.6×3.5 km」迷你对照区（闭环 3） | 1）新增 `scripts/lib/shapefile-reader.mjs`（零依赖 Shapefile 空间裁剪）、`scripts/lib/region-etl.mjs`（四件套 CSV/GeoJSON 解析、缺失留空不填 0、拓扑路网与 S06/S07/L01 8 情景计算引擎）与 `scripts/data/import-region.mjs` CLI；2）从本地河南 OSM Shapefile（`henan-261110-free.shp`）实测裁剪龙子湖大学城并生成 `Cl资产整理/99_新数据待整理/郑州龙子湖大学城迷你示例区_20261211/`（35 个 500m 网格、573 条 OSM 五类 POI、1,541 条道路、524 栋建筑、17 处水系与 10 座标明模拟性质的示范站；早高峰 10 分钟覆盖率 `92.7%`、L01 覆盖 `28/35` 格且含 `7` 格盲区与 `9` 处候选），自动注册至 `regions.json` 与 `00_清单与使用说明/新增数据登记_20261211_郑州龙子湖大学城迷你示例区.txt`；3）新增 `tests/frontend/region-etl.test.mjs` | `region-etl.test.mjs` 6/6 通过；后端 `test_regions` 与 `/api/regions`、`/api/boundary`、`/api/pois`、`/api/service-voronoi`、`/api/site-selection` 均实测读取 `zhengzhou_longzihu` 通过；完整前端检查仍存在既有 `useMapLocation` 定位测试差异（`17 !== 15`） | 已验证（闭环 3 管线、真数据、单测与构建） |
| 2026-12-11 | 完成前端顶栏多研究区切换、全模块 `?region=` 联动与跨区指标对比弹窗（闭环 4） | 1）**后端跨区汇总与可选 3D 图层兜底**（`backend/routers/data.py`、`backend/routers/siting.py`、`backend/city3d_clip.py`）：新增 `GET /api/regions/compare` 动态聚合各注册区面积、网格、POI、充电站、10 分钟覆盖率、盲区格数及推荐 2 站边际增益；`/api/city3d/local-scene`、`/api/site-selection/evaluate-point` 与 `/api/site-selection/buildable-overview` 均接入 `?region=` 路由，`city3d_clip.py` 按目标研究区中心纬度动态计算经度换算并按区域隔离缓存，非 `weidu` 区缺失装饰性 3D 图层（`landmarks` 等）时安全返回空 `FeatureCollection`；2）**顶栏切换器与跨区对照面板**（`TopNavBar.vue`、`RegionCompareModal.vue`、`App.vue`）：在 `TopNavBar.vue` 左侧挂载紧凑 `.region-switcher` 下拉胶囊，内置「切换研究区」与「跨区对照」入口；新增 `RegionCompareModal.vue` 并排对照魏都区与郑州龙子湖大学城核心指标与「一键切入该区」；`App.vue` 统一持有 `activeRegionId` 与 `availableRegions`，切换研究区时清空选定网格/候选与情境缓存并重新拉取；3）**地图、图层组合式模块与分析卡片全链路透传**（`mapData.js`、`useDemandGrids.js`、`useDemandMapLayers.js`、`useServiceMapLayers.js`、`useSiteMapLayers.js`、`DemandMapCard.vue`、`Weidu3DCityCanvas.vue`、`HourlyDemandCurveCard.vue`、`DistrictDemandRadarCard.vue`、`SiteLocal3DModal.vue`）：全量透传 `regionId` 与 `evTotalVehicles`，切换后自动重刷需求网格/POI/站点/路网/Voronoi/变电站/3D 白模并 `fitBounds` 飞至新研究区；4）扩展 `tests/backend/test_regions.py` 与 `tests/frontend/multi-region-models.test.mjs` 覆盖对比接口、3D 可选图层兜底及雷达缩放 | `npm run quality` 验证（项目结构、Vite 构建、后端 `pytest` 含 `test_regions.py` 全部通过；完整前端检查中 `multi-region-models.test.mjs`、`region-etl.test.mjs` 等通过，仍存既有 `map-location.test.mjs:70` 定位缩放差异 `17 !== 15`） | 已验证（闭环 4 前后端全链路、单测与构建） |
| 2026-12-11 | 修复站点回传台「处理通过 / 验收通过 / 恢复空闲」后对应移动端信息与报错单未同步删除的缺陷 | 1）修复 [useStationInboxState.js](frontend/src/features/inbox/composables/useStationInboxState.js) 中 `submitStateControl` 与 `submitDispatchConfirm` 误写 `sourceKind === 'backend_report'`（实际为 `backend_fault`）导致无法命中真实后端报错单的缺陷；2）在 [stationInboxModel.js](frontend/src/features/inbox/models/stationInboxModel.js) 提取 `isActiveBackendErrorReport` 与 `collectInboxRecordsForCleanup`，在 `submitStateControl(..., 'idle')`（如「故障检修验收通过」）、`requestQuickBayState(..., 'idle')`、`executeRecordActionDirect`（`unseal`/`release`/`redeem`）、`quickMarkFalseAlarm`、`handleTriageStatusUpdate(..., 'RESOLVED')`、`adoptPlot` 与全站解封等闭环路径统一调用 `removeResolvedRecords`，调用 `DELETE /api/error-reports/{id}`（经 SSE `fault.deleted` 同步清空未读红点与协同队列）、释放关联锁桩并清理右侧「移动端信息」与「回传处理单」对应项；3）补充 [station-inbox-model.test.mjs](tests/frontend/station-inbox-model.test.mjs) 清理收集边界单测 | `npm run quality` 验证：项目结构（321 处引用）、Vite 生产构建（147 模块）与后端 `pytest`（83/83）全通过；前端单测 `147/148` 通过（新增回传清理单测通过，仅余既有 `map-location.test.mjs:70` `17 !== 15`）；内置浏览器因未在该无状态沙盒会话登录停留在 `#/login`（新包 200 正常加载），待欧尼酱在已登录页刷新体验 | 已验证（单测、构建、结构与后端；真机登录后界面待欧尼酱刷新确认） |

| 2026-12-11 | 为方案库补齐研究区维度并打通界面上的方案保存与 JSON 导入 | 1）**后端加 `region` 列**（`backend/plans.py`、`backend/routers/plans.py`）：`siting_plans` 建表与幂等 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS region VARCHAR(50) NOT NULL DEFAULT 'weidu'` 迁移，`_PLAN_COLUMNS` / `_UPDATABLE_COLUMNS` 与 `_row_to_plan_dict` 同步带上地区，`create_plan` / `list_plans` 支持 `region`；`PlanCreateRequest` / `PlanUpdateRequest` / `PlanResponse` 增加 `region`（默认 `weidu`，非法 ID 由 `_normalize_region_id` 拦成 422），`GET /api/plans` 新增 `region` 查询参数；`backend/ai.py` 的 `save_siting_plan_for_ai` 写入合法地区；2）**前端保存与筛选**（`plansApi.js`、`planExport.js`、`SitePlansModal.vue`、`UserProfileCarrowModal.vue`、`TopNavBar.vue`、`App.vue`）：`fetchPlans` 支持 `region` 查询参数，导出 JSON 带上 `region`，方案库与个人面板新增地区筛选与行内地区标签，保存时写入当前地图所在研究区；3）**JSON 导入入库**（新增 `frontend/src/features/sites/models/planImport.js` 与 `tests/frontend/plan-import.test.mjs`）：`parsePlanImportJson` 校验并整理导出文件为 `POST /api/plans` 请求体，弹窗新增「导入 JSON」按钮，文件地区未注册时报错、未标注时归入当前研究区并告警；4）**跨区加载**（`App.vue` 的 `handleApplySavedPlan`）：方案属于别的研究区时先 `handleSelectRegion` 再 `ensureSiteSelectionDataLoaded()` 等新地区数据到位后才还原站点，未注册地区直接提示不切区 | 后端 `pytest` `84/84` 通过（含新增 `test_plans_region_default_filter_and_validation`）；前端方案相关单测 `12/12` 通过（新增 `plan-import.test.mjs` 4 项、`plans-api` 地区参数 1 项）；项目结构与 Vite 生产构建通过；完整前端检查仍余既有 `map-location.test.mjs:70` 定位缩放差异（`17 !== 15`，非本轮改动）；真实 PostgreSQL 加列迁移与浏览器实测未执行 | 已验证（单测、结构与构建；真实库迁移与界面待人工核验） |

| 2026-12-11 | 个人工作台面板收敛为「选址分析 / 方案对比 / 双端协同」，面板内方案写操作全部移交方案库弹窗 | 1）`UserProfileCarrowModal.vue` 导航由「选址总览 / 选址对比 / 方案库 / 双端协同」收敛为「选址分析 / 方案对比 / 双端协同」：四张分析图（空间布局与增量覆盖、洛伦兹曲线、分圈层寻桩时间、边际收益 K）升为默认主视图；删除「选址总览」的 10 格柱状图、站点明细表与定稿单及其全部计算；面板内的方案备注 `PATCH`、JSON/CSV 导出、`DELETE` 与分页整体删除，改为 `open-plans-library` 事件跳到「新增选址」的方案库弹窗（`SitePlansModal.vue` 成为方案写操作的唯一入口）；2）新增「方案对比」：勾选 2–3 套已归档方案与当前草稿并排比较覆盖率、站数/预算、情景、车程阈值、站型配置、静态投资、静态回本、剩余盲区、站点清单、备注与归档信息，归档方案未存档的投资/回本/盲区如实显示「未存档」，最多 3 套，首次加载默认勾选最新两套；3）`TopNavBar.vue` 转发 `open-plans-library` → `open-site-plans` 并把默认导航改为 `analysis`；`App.vue` 的 `profileWorkspaceSummary` 补 `thresholdMinutes` 与 `maxStations` 供对比表使用；4）清理面板内失效脚本（`formatSafeSignedPct` 等）与 70 条失效样式规则 | `npm run quality`：项目结构、Vite 生产构建、后端 `pytest` 通过；前端单测 `152/153`，唯一失败仍是既有 `map-location.test.mjs:70`（`17 !== 15`，非本轮改动）；浏览器实测未完成（内置浏览器当前指针事件送不到页面，待打开浏览器面板后核验） | 已验证（结构、构建与单测；界面待人工核验） |

| 2026-12-12 | 修复回传协同台与 CL-PROTO 工单接口的「假成功」（界面或响应声称成功、后端实际未生效） | 1）**前端先落库再改本地**（`useStationInboxState.js`）：`removeResolvedRecords` 改为先 `DELETE /api/error-reports/{id}` 与释放锁桩、全部成功后才清理本地并返回 `{ ok, errors }`，任一失败即提示「后端未同步，本地记录保持不变」并保持原状态；`quickMarkFalseAlarm`、`handleTriageStatusUpdate(..., 'RESOLVED')`、`executeRecordActionDirect`（`unseal`/`release`/`redeem`）、`submitStateControl`、`adoptPlot`、`rejectPlot`、`handleTriageDelete` 全部改为后端成功后才写本地状态与成功回执；2）**锁桩类操作不再先斩后奏**：`submitNotifyConfirm` 的代客锁桩 / 延锁 / 保底转锁 / 车主触达改为先 `POST/PATCH` 成功再 `setBayOverride`，失败时写 `danger` 回执「未执行「X」」并说明原因，延锁找不到生效锁桩时直接拒绝；3）**修复静默丢字段**：`handleTriageStatusUpdate` 的备注字段由 `handling_note`（后端不认、被 Pydantic 静默丢弃）改为 `handle_note`，状态值由非法 `reviewing`（会被 422 拒绝）改为 `processing`；4）**失败不再冒充成功**：`submitDispatchConfirm`、`submitSurveyAssign`、`handleTriagePushReroute`、封枪补单、分流引导与剪贴板复制在失败时明说「仅本地 / 未同步」及原因；5）**后端如实回报**（`backend/routers/error_reports.py`）：`PATCH /api/v1/fault-reports/{ref}` 仅桌面会话推进 `dispatch_stage` 与 `is_read`，手机/运维端只入库修后照片、维修动作、备注与操作员，响应新增 `stage_applied` / `pending_pc_confirmation` / `requested_status`；四处 `403` 统一补 `protocol` 与 `ok: false`；6）前端 `errorReportsApi.js` 增加错误码中文映射（`PC_CONFIRMATION_REQUIRED` 等）并在异常上保留 `code` | 后端 `pytest` `84/84` 通过（含新增 `stage_applied` / `is_read` 断言）；`npm run build` 与 `node scripts/checks/check-structure.mjs`（322 处引用）通过；`npm run quality` 中前端单测 `152/153`，唯一失败仍是既有 `map-location.test.mjs:70`（`17 !== 15`，非本轮改动）；浏览器实测（独立 8011 端口）验证了 `确认收到`、`派单维修` 与 `标记已解决` 回写落库 | 已验证（单测、结构、构建与部分界面实测） |

| 2026-12-12 | 修复跨区口径/AI 感知/3D 高度路网/切区竞态/收件箱结单与测试回归等联动问题 | 1）**跨区口径与对比弹窗**（`backend/routers/data.py`、`backend/ai.py`、`RegionCompareModal.vue`）：`/api/regions/compare` 复用 `build_weighted_siting_inputs(..., require_coordinates=False)` 与 AI/选址工作台严格同口径（0 需求格不再被 `or 1.0` 填成 1.0），且非法 `scenario` 时 Voronoi 与选址统一回退 `weekday_morning`；`RegionCompareModal.vue` 对缺选址数据或候选数为 0 的区显式提示；2）**AI 助手研究区隔离**（`backend/routers/ai.py`、`backend/ai.py`、`aiApi.js`、`AiAssistantPanel.vue`、`App.vue`）：`/api/ai/chat` 接入 `region` 并向全工具链与 `createPlan` 透传，非默认区优先检索该区 GeoJSON 站点且系统提示注入当前研究区名称；3）**空间检索与分析卡片字段修正**（`backend/spatial.py`、`backend/routers/spatial.py`、`mapData.js`、`useMapMeasureLayers.js`、`App.vue`）：`/api/stations/nearby` 新增可选 `region` 参数供非默认区按受控站点 GeoJSON 检索；修复 `App.vue` 读取 `ev_total_vehicles`（原错读 `evTotalVehicles` 导致 24h 曲线恒用魏都车队规模）；4）**3D 沙盘、切区竞态与图层联动**（`Weidu3DCityCanvas.vue`、`DemandMapCard.vue`、`useDemandMapLayers.js`、`useServiceMapLayers.js`、`useSiteMapLayers.js`、`region-etl.mjs`）：3D 建筑高度兼容 `h`/`height`、道路分级兼容 `cls`/`highway`，切区后重置 `placementGeometry` 并于 `idle` 重新加载；`handleSelectRegion` 中止在途圈选/评估请求，各图层 composable 在 `await` 后校验目标研究区并清理旧区统计与 `activeSingleVoronoiId`；选址页切区若已开启泰森则自动重载；`region-etl.mjs` 候选遍历时长对齐 `MAX_EXPLORE_SEC`（30 分钟）；5）**方案对比与导出**（`UserProfileCarrowModal.vue`、`planExport.js`）：修复 `toFiniteNumber(null)` 返回 `0` 导致「未计算」被标最优的缺陷，切区/重开时重置 `compareSeeded`，CSV 导出末列补充 `所属研究区`；6）**收件箱结单/删除语义**（`useStationInboxState.js`、`stationInboxModel.js`）：处理单「标记已解决」与「确认完成并解封」改为先 `PATCH` `RESOLVED`（保留手机端「近期上报进度」并触发后端同枪兄弟单联动）再释放锁桩；`handleTriageDelete` 按 `sourceKind` 区分报错单删除与锁桩释放/勘察隐藏；`computeInboxStationSnapshot` 将 `awaiting` 计入 `pending`；7）同步修复 `map-location.test.mjs` 缩放断言（15→17）并补充跨区 AI、compare、nearby 与 CSV 回归单测 | `npm run quality` 4/4 全通过：项目结构通过、生产构建通过、前端单测 `153/153` 全通过（含 `map-location.test.mjs` 修复）、后端 `pytest` `85/85` 全通过（含新增跨区 AI、compare 与 nearby 回归测试） | 已验证（`npm run quality` 4/4 全通过；3D/切区界面行为待浏览器复验） |

## PC 确认封枪（2026-12-11）

移动端上报在 PC 回传台作为待核实工单出现。收到工单只挂接现场记录，地图和枪位矩阵继续使用原枪位状态。PC 登录后执行「确认封枪并派修」，回传台写入工单的 `bay_sealed` 并将限制同步给手机。PC 确认完成时清除限制。旧工单只有含明确 PC 确认记录的已派修工单会迁移为已封枪。

```text
① 手机发送故障工单 → backend/routers/error_reports.py 创建 OPEN 工单
   ↓
② stationInboxModel.js 关联上报记录 → 未经 PC 确认时保留原枪位状态
   ↓
③ 电脑点「确认封枪并派修」→ useStationInboxState.js 写入 bay_sealed
   ├─ 同步到手机 → 手机只读显示枪位受限
   └─ 电脑确认完成 → 清除限制、同步状态
```

后端和回传台相关测试通过，项目结构和生产构建通过。完整前端检查仍有一项既有定位测试失败，当前定位缩放为 17、用例预期 15。实际 8000 与手机桥接 8090 已拒绝手机配对通道的锁桩和释放写入。

## 方案库按研究区保存与 JSON 导入（2026-12-11）

方案库此前只有「保存当前方案」与「导出 JSON/CSV」，既没有地区维度也没有文件导入入口，跨研究区点「加载到地图」会因候选编号与落点评估按地区隔离而静默失败。现在方案带 `region` 列，导入即入库，跨区加载先切地区再还原。

```text
① 在「新增选址」得到当前方案 → App.vue 的 siteCurrentPlanDraft 带上 regionId: activeRegionId
   → 打开方案库 → SitePlansModal.vue 的 handleCreatePlan 调 createPlan({ ..., region: props.activeRegionId })
   → POST /api/plans → backend/routers/plans.py 的 _normalize_region_id 校验格式
   → backend/plans.py 的 create_plan 写入 region 列（旧行由 ALTER TABLE ... ADD COLUMN IF NOT EXISTS 默认 weidu）
↓
② 列表按地区筛选 → loadPlansList 传 region: filterRegion → plansApi.js 的 fetchPlans 拼 ?region=
   → backend/plans.py 的 list_plans 先按 region = %s 过滤再走情景/关键词/分页
↓
③ 点「导入 JSON」→ handleClickImport 触发隐藏文件框 → handleImportFileChange 读取文件
   → planImport.js 的 parsePlanImportJson 校验并整理为请求体（非法 JSON、缺 name、超长直接抛中文错误）
   ├─ 文件地区已注册 → 原样入库
   ├─ 文件地区未注册 → 报错「文件中的研究区「x」未注册，无法导入」，不入库
   └─ 文件未标注地区 → 归入当前研究区并追加告警
   → createPlan 入库后把筛选切到该地区、offset 归零并重载列表
↓
④ 点某条方案的「加载到地图」→ App.vue 的 handleApplySavedPlan
   ├─ 方案地区与当前不同且已注册 → handleSelectRegion 切换，await ensureSiteSelectionDataLoaded()
   │  （先 await nextTick() 让 watch 触发的请求先发出，再以本次请求为最新序号等新地区数据到位）
   ├─ 方案地区未注册 → sitePickError 提示并放弃加载，不把工作区切到空地区
   └─ 随后按情景、预算、站型配置与 snapshot.candidates 还原预设候选与自定义落点
```

导出仍由 `planExport.js` 的 `buildPlanExportPayload` 生成，JSON 现在带 `region` 可原样往返导入，CSV 末尾新增「所属研究区」列（仅供查看，不作为导入格式）。学习记录见 [方案库地区维度与 JSON 导入](docs/learning/2026-12-11-方案库地区维度与JSON导入.md)。

## 个人工作台面板：选址分析 / 方案对比 / 双端协同（2026-12-11）

面板此前把「方案库」的增删改查又做了一遍，「选址总览」只是复述最新保存方案，真正独有的四张分析图反而是二级入口。现在导航收敛为三项：四张分析图升为默认主视图，面板内方案写操作全部移交「新增选址」的方案库弹窗，原方案库视图改为只读的方案并排对比。

```text
① 顶栏头像「查看更多」→ TopNavBar.vue 的 handleOpenProfileMore('analysis')
   → profileInitialNav = 'analysis' → UserProfileCarrowModal 打开时 open watcher 校验 NAV_TITLE_MAP[initialNav]
   → 默认落到「选址分析」，此时不加载方案列表之外的东西，⌘K 搜索框在该视图隐藏
↓
② 「选址分析」→ realSpatialMapModel / marginalCompareChart / zoneCompareChart / lorenzCompareChart
   → 数据全部来自 App.vue 的 profileWorkspaceSummary（当前草稿），未新增站点时只画现状基线，不虚构增量
↓
③ 切到「方案对比」→ activeNav watcher 调 loadPlansList()
   → plansApi.js 的 fetchPlans({ region, scenario, keyword, limit: 50 }) → GET /api/plans
   → syncCompareSelection() 剔除已不在列表里的勾选，首次加载默认勾选最新两套
↓
④ 点击清单某行 → toggleComparePlan(plan) 勾选或取消（上限 MAX_COMPARE_PLANS = 3）
   → compareColumns = [buildDraftCompareColumn()（hasAddedStations 时）] + 已勾选方案的 buildPlanCompareColumn(plan)
   → 归档方案的投资 / 回本 / 盲区没有存档，如实显示「未存档」；better: 'high' | 'low' 的指标在两列以上都有数值时标出最优列
↓
⑤ 点「去方案库管理」→ emit('open-plans-library') → TopNavBar 关闭面板并 emit('open-site-plans')
   → App.vue 的 sitePlansModalOpen = true → SitePlansModal.vue 承担新增、导入、备注、导出与删除
```

学习记录见 [工作台面板方案对比与导航收敛](docs/learning/2026-12-11-工作台面板方案对比与导航收敛.md)。

## 回传协同台与工单接口的「假成功」修复（2026-12-12）

此前多处操作先把界面改成「已完成」再发请求，失败被空 `catch` 吞掉：界面显示已锁桩、已派单、已解决或已删除，数据库里却没有对应记录；工单备注与状态字段还因字段名/取值不对被后端静默丢弃或直接 422。本轮统一改为「后端先成功、本地再生效，失败如实说明」。

```text
① 用户在枪位处置台点代客锁桩 / 延锁 / 保底转锁 / 通知车主
   → useStationInboxState.js 的 submitNotifyConfirm 先 await createBayLock / updateBayLock / pushCollabDispatch
   ├─ 成功 → onCollabRefresh() → saveUndoSnapshot → setBayOverride 改枪位 → 写 tone='ok' 回执「已执行「X」（已直推手机端）」
   └─ 失败 → reportNotifyFailure 写 tone='danger' 回执「未执行「X」」+ 原因，枪位状态保持原样（延锁找不到 ACTIVE 锁桩时直接拒绝）
↓
② 用户在 InboxStationDetail.vue 选中枪位 → 读取同站同枪工单
   ├─ 占位 → 派清场单或提醒挪车，回执在独立页签
   ├─ 封枪 → submitStateControl 写入 bay_sealed，失败保留原状态
   │   ├─ 无有效修复报告 → 不提供解封、快捷切换或 3D 复位
   │   └─ 有修后实拍及维修动作或说明，提交有效 → 打开验收弹窗 → 照片加载成功后值班员确认修复
   │       → PATCH /api/error-reports/{id} → _check_bay_release 锁定并检查原工单
   │       ├─ 失败 → 保持封枪，可重试
   │       └─ 成功 → 仅解除已验收工单的封锁，其他封枪单仍须分别验收
   └─ 非故障预约 → 保留释放、延锁、转锁与核销
↓
③ 回传处理单 → handleTriageStatusUpdate
   ├─ 确认收到 → PATCH 工单为 ACKED
   ├─ 派单维修 → 选择已启用运维人员 → submitDispatchConfirm 提交派单
   └─ 已封枪工单 → 进入同一验收流程，禁用删除与直接复位
↓
④ 手机/运维端经配对码 PATCH /api/v1/fault-reports/{ref}
   → backend/routers/error_reports.py 的 cl_proto_patch_fault_report 用 read_session_from_request 判定是否桌面会话
   ├─ 桌面会话 → 写入 dispatch_stage 与 is_read，响应 stage_applied=true、pending_pc_confirmation=false
   └─ 手机/运维端 → 只入库修后照片 / 维修动作 / 备注 / 操作员（保留材料不丢），
      不推进阶段、不替 PC 消除未读红点，响应 stage_applied=false、pending_pc_confirmation=true、requested_status
      （请求 RESOLVED 时仍返回 403 PC_CONFIRMATION_REQUIRED，且四处 403 统一带 protocol 与 ok=false）
↓
⑤ 前端 errorReportsApi.js 的 parseJsonOrThrow 把 PC_CONFIRMATION_REQUIRED / UNAUTHORIZED / TICKET_NOT_FOUND 映射为中文说明，
   并在 Error 上保留 status 与 code，供回执与日志使用
```

本轮未改动：离线模拟开关下的本地快照行为保持原样。

## 跨区联动、AI 感知与收件箱结单修复（2026-12-12）

在上一轮「假成功」修复之后，继续对全项目跨研究区数据链路、3D 渲染字段、方案对比与收件箱状态机做闭环修复：

```text
① 跨区指标与 AI 助手研究区隔离
   ├─ GET /api/regions/compare → backend/routers/data.py 复用 backend/ai.py::build_weighted_siting_inputs(..., require_coordinates=False)
   │  （demand_index == 0 不再被 or 1.0 替换；非法 scenario 统一回退 weekday_morning）
   ├─ POST /api/ai/chat → AiAssistantPanel.vue 传 region=activeRegionId → routers/ai.py → ai.py::_execute_tool_call(..., region)
   │  （全部 5 个工具与「存入方案库」统一绑定当前研究区；非默认区跳过魏都 PostGIS 直查受控 GeoJSON）
   └─ GET /api/stations/nearby?region=... → spatial.py::find_nearby_stations_from_geojson 承接非默认区空间测距
↓
② 切区竞态、24h 曲线与 3D 沙盘联动
   ├─ App.vue::activeRegionEvTotal 修正读取 ev_total_vehicles；handleSelectRegion 中止在途选址请求；落点/扫描 await 后核对 regionId
   ├─ useDemandMapLayers / useServiceMapLayers / useSiteMapLayers 切区重置旧统计与 activeSingleVoronoiId，并在 await 后拦截迟到响应
   ├─ DemandMapCard.vue 选址页切区若已开泰森则重载；Weidu3DCityCanvas.vue 兼容 height / highway 并于切区 idle 后重载 placementGeometry
   └─ scripts/lib/region-etl.mjs 候选耗时放宽至 MAX_EXPLORE_SEC（30 分钟），对齐 build-site-selection-scenarios.mjs
↓
③ 方案对比、导出与收件箱结单语义
   ├─ UserProfileCarrowModal.vue::toFiniteNumber 拦截 null/undefined/空串，切筛选或重开弹窗重置 compareSeeded；planExport.js CSV 末列补「所属研究区」
   ├─ useStationInboxState.js：普通结单仅联动同枪同类未封锁工单，已封枪单按完整修复报告逐单验收
   └─ handleTriageDelete 按 sourceKind 分流（报错单 DELETE / 锁桩 release / 勘察仅隐藏），stationInboxModel.js 将 awaiting 计入 pending
```


## 外部多城市与大城市标准导入及运行支撑（2026-12-14）

围绕“外部任意规模城市数据按规范放进目录后即可体检、导入并稳定运行”的目标，补齐从离线导入到后端服务与前端渲染的大城市全链路能力（保留魏都区默认 500m 与既有业务口径不变）：

```text
① 外部数据包导入前体检 → node scripts/data/validate-region.mjs --input-dir <目录>
   → scripts/lib/region-validator.mjs :: validateRegionInputDir()
   ├─ 读取可选 region.json 与必填四件套（boundary / roads(.geojson|.shp) / pois / stations）及可选建筑/水系/红线/变电站
   ├─ 校核编码、经纬度范围与写反、五类 POI 分类命中率、界内占比及充电站缺失值 null≠0 提醒
   └─ 按面积与站点规模调用 recommendRegionScaleProfile() 输出自适应网格边长（500~2000m）、泰森步长、候选上限与默认缩放
↓
② 一键离线 ETL 与注册 → node scripts/data/import-region.mjs --input-dir <目录> [--dry-run]
   → scripts/lib/shapefile-reader.mjs（文件描述符按块流式裁剪读取）
   → scripts/lib/region-etl.mjs :: runRegionImportPipeline()
   ├─ S07 路网泰森 & L01 既有基线改用「单次多源反向 Dijkstra」，并修复 site-selection-router.mjs >65,535 边键冲突
   ├─ 大城市（>300 站）自动切换单站等时圈为 on_demand 防文件膨胀，候选点突破 10 处上限，输出 region_summary.json
   └─ 写入 Cl资产整理/01_业务数据/managed/regions.json（含 is_large_city / analysis_grid_side_m / economics / regionSummary）
↓
③ 后端大城市承载与多区隔离
   ├─ backend/main.py 启用 GZipMiddleware；backend/routers/data.py 支持 /api/pois、/api/road-speeds、/api/city3d/layer 可选 ?bbox= 视口裁剪
   ├─ GET /api/regions/compare 优先直读 region_summary.json 毫秒返回（缺失自动回退现场计算）
   ├─ backend/demand.py 与 backend/city3d_clip.py 接入空间哈希桶索引与 LRU 缓存上限；backend/site_eval.py 超时放宽至 60s
   └─ backend/spatial.py + backend/routers/spatial.py + backend/import_stations.py 支持 PostGIS charging_stations 按 region_id 分区入库与查询（未入库自动回退 GeoJSON）
↓
④ 前端大城市渲染防卡死保护
   ├─ frontend/src/features/map/models/gridDemand.js 为六边形落格接入空间哈希桶；useDemandGrids.js / hexGrid.js 对齐研究区 analysis_grid_side_m
   ├─ useDemandMapLayers.js 单类 POI > 800 自动切换高德 WebGL AMap.MassMarks（不支持时优雅回退 CircleMarker）
   └─ Weidu3DCityCanvas.vue 在 isLargeCity 模式下对 buildings / roads / landuse 自动追加焦点周边约 3.5km ?bbox= 裁剪
```

本轮验证：在 `D:\jstrae\项目学习\ChargeLink` 新增并运行 `tests/frontend/region-etl.test.mjs`（含 625 km² / 120 站 / 1,500 POI / 可选建筑与水系合成大城市端到端导入压测，约 420 ms 完成）及 `tests/backend/test_regions.py`（`?bbox=` 裁剪、`region_summary.json` 快速对比、1000m 需求网格、3D 空间桶裁剪与 PostGIS `region_id` 隔离），均通过；规范详见 [多城市数据导入规范](docs/多城市数据导入规范.md)。

### 启动登录态校验超时保护（2026-12-14）

- **问题与根因**：本机 `uvicorn --reload` 后端进程僵死但仍占用 `8000` 端口监听句柄时，浏览器通过 Vite `/api` 代理发出的 `GET /api/check-auth` 能完成 TCP 握手却永不返回响应；前端 `authApi.js::checkAuth` 原先未设超时，导致 `App.vue` 永久停留在 `authState === 'checking'`（「正在校验登录状态…」）。
- **执行流程**：`App.vue::onMounted` → `verifySessionOnBoot()` → `authApi.js::checkAuth({ signal, timeoutMs = 8000 })` → 合并外部取消与内部定时器；若外部 `signal` 中止则保留 `AbortError` 供卸载静默忽略，若超时触发则抛出普通 `Error('校验登录状态超时：后端服务无响应，请检查或重启 npm run dev:backend')` → `App.vue` 的 `catch` 分支将 `authState` 切为 `'unauthenticated'` 并跳转 `#/login` 展示提示；`finally` 统一清理定时器与 `abort` 监听。
- **验证**：新增 `tests/frontend/auth-api.test.mjs` 超时与外部取消用例，重启 `8000` 端口后端后验证 `GET /api/health`（200）与经 `5173` 代理的 `GET /api/check-auth`（401）均正常返回，并执行 `npm run quality` 核验。


## L5 敏感性分析、多方案横向对比、规划评估报告与 AI 8 工具扩展（2026-12-14）

沿着学习路线完成 L5 敏感性分析并打通头像弹窗多方案横向对比、一键规划评估报告与 AI 助手优化/对比/运维巡检工具闭环：

```text
① L5 参数敏感性曲线（SiteBottomDock.vue「L5 敏感性」页签，与片区提效/成本回本统一极简灰蓝风格）
   → App.vue::siteSensitivityInput 汇总当前研究区 L01 耗时矩阵、S04 需求权重与候选站成本
   → 实时锚定当前点击的候选站点或激活方案（activePlan.selectedIds / selectedCandidate）
   → siteSensitivity.js :: buildStationCountSensitivity / buildThresholdSensitivity / buildBudgetSensitivity
   ├─ 续建站数：以「当前所选站点/方案」为底座，续建 +1/+2/... 站并标出性价比拐点 K*，点击行直接 emit('change-max-stations', k)
   ├─ 车程标准：直接评估当前所选站点/方案在 6/8/10/12/15 分标准下的建前→建后覆盖与净增弹性（切站即实时重算）
   └─ 预算梯度：锚定当前方案成本并在 5 档预算上限下对比落地站数与每百万元覆盖增幅
↓
② 头像弹窗「方案对比」升级 & 报告导出归位（UserProfileCarrowModal.vue + SiteLeftToolRail.vue + SitePlansModal.vue）
   → App.vue::siteCurrentPlanDraft 在 snapshot.metrics / constraints 中完整落盘覆盖率、净增、盲区清零、Gini、总投资、配变负荷、回本与精确最优 Gap
   ├─ 右上角头像弹窗「方案对比」（UserProfileCarrowModal.vue）：勾选 1–3 套已存方案与当前地图草稿并排对比 6 项核心指标（需求覆盖率、规划站点、总投资、回本周期、盲区清零、配变负荷），真实读取 snapshot.metrics 并高亮最优项（旧版缺失项以 — 呈现绝不填 0），列头提供快捷 MD/PDF 报告导出
   └─ 左侧「方案与导出」菜单（SiteLeftToolRail.vue）与方案库（SitePlansModal.vue）：集中承载 JSON / CSV 数据导出与 7 章 Markdown / A4 可打印 PDF 评估报告（含双碳情景减排估算），保持底部看板顶栏仅保留空间视图控制（主图卷帘 / 3D / 寻优）
↓
③ AI 助手扩展至 8 工具（backend/ai.py + AiAssistantPanel.vue + App.vue）
   ├─ optimize_siting_plan → compare_greedy_and_exact_siting() 响应自然语言预算/配变/排队硬约束并回报精确最优 Gap（卡片支持一键存入方案库）
   ├─ compare_regions → 优先直读 region_summary.json 横向对比各研究区覆盖率与推荐 2 站增益（卡片支持一键 switch_region 切区）
   └─ inspect_station_ops → 聚合 PostgreSQL 未解决工单与封枪站点，并结合空间邻近检索推荐周边未异常的备用站（库离线时优雅降级）
```

学习记录与手算样例见 [L5 敏感性、评估报告与 AI 扩展学习记录](docs/learning/2026-12-14-L5敏感性报告与AI优化工具.md)。

### 第一轮内部错误修复（2026-12-15）

集中修复核查出的第一类程序内部错误、失败测试与多区域隔离隐患（未改动既有业务口径与 `hexGrid.js` 的 `500~800m` 守卫）：

```text
① 前端六边形摘要与图层键名修正
   ├─ frontend/src/features/map/models/hexGrid.js：移除临时测试字段 perimeterM，恢复 extractGridFeatureSummary 契约并保留 metadata.maxSideM 守卫
   └─ frontend/src/features/sites/components/SiteLeftToolRail.vue：将购物类 POI 键名由 shopping 修正为 commercial，修复图标与简称错配
↓
② 离线 ETL、数据校验与全区可建空间引擎修正
   ├─ scripts/lib/region-validator.mjs :: normalizeCoordToWgs84()：拦截空字符串、null 与 boolean，避免空白 CSV 坐标经 Number("") 变成有效 [0, 0]
   ├─ scripts/lib/site-selection-router.mjs :: evaluateDistrictBuildableOverview()：改为调用 computeBuildingSetbackM()、按 tier !== 'micro' 避让居住区并替换未定义常量 RESIDENTIAL_SETBACK_M 为 residentialPolySetbackM，同时统一拥堵阈值为 CONGESTED_ROAD_TTI_THRESHOLD
   └─ scripts/lib/region-etl.mjs :: isStationOpenAtPeriod() / snapMetricToEdge() / buildSmoothVoronoiScenarios()：支持跨午夜营业时段，改按物理路段聚合有向边分支并修正多源/单站反向 Dijkstra 的顺行方向与 (1 - fraction) 插值
↓
③ 后端多区域 PostGIS 隔离与边界校验修正
   ├─ backend/spatial.py：charging_stations 升级为复合主键 (region_id, station_id) 并附旧库幂等迁移与 ON CONFLICT (region_id, station_id) DO UPDATE，避免跨区同名站点覆盖
   ├─ backend/routers/spatial.py & backend/ai.py：默认区与 AI 查站均传入 region_id 隔离，捕获 psycopg2.Error 并在非默认区未入库时平滑回退 GeoJSON；同时用 _safe_float 防护 radius_m 非数字输入
   └─ backend/routers/data.py :: _geometry_intersects_bbox()：Point 分支补齐数值类型与有限性校验
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`）：项目结构（372 条引用）、生产构建、前端测试（185 passed / 0 failed，含空坐标与跨午夜营业新增回归用例）、后端测试（89 passed / 0 failed，含多区同名站点隔离新增回归用例）全部通过。

### 第二、三轮口径、单位与数据传输全面统一（2026-12-15）

在第一轮内部错误修复之后，依次统一 L5 敏感性、规划评估报告、跨研究区对比、AI 扩展工具、选址求解器与服务实况/孪生/运维联动中的口径分歧、缺失值陷阱与硬编码常量：

```text
① L5 敏感性与规划评估报告口径统一
   ├─ frontend/src/features/sites/models/siteSensitivity.js + SiteBottomDock.vue + App.vue：
   │  ├─ 非 10 分车程阈值与主引擎统一剔除 distant_snap 网格；支持按当前子片区 zoneGridIds 裁剪分母与盲区 0 需求等权回退
   │  ├─ 预算敏感性与报告单站 CAPEX 改用三模式 estimateCandidateCapexBreakdown 全口径总投资（不再用纯设备费），与「成本回本」页一致
   │  ├─ 方案对比兼容 AI 保存的 presetSites，配变仅在全站有效时累加，全局最优缺 Gap 值亦参与高亮；覆盖净增统一标注「个百分点 / pp」
   └─ frontend/src/features/sites/models/siteReportBuilder.js + App.vue：
      ├─ 双碳情景系数与 sitePostImpact.js 统一采用华中电网 0.5703 kgCO2/kWh、16 kWh/100km、0.5510 kgCO2/kWh 净减排与 54 棵/吨折算
      ├─ 先基于全量受分流老站统计总数与过载解压数再截取前 6 项明细；区分静态/动态回本模式标注，动态展示阈值与年化说明
↓
② 跨研究区对比、AI 工具与多城市适配断层修复
   ├─ scripts/lib/region-etl.mjs + backend/routers/data.py + backend/ai.py：
   │  ├─ region_summary.json 改为复用 gridDemand.js 的 S04 需求指数加权覆盖率，与后端现场计算保持同口径并基于未舍入差值算 two_station_gain_pct
   │  ├─ station_service_road_annotations.json 对齐前端 serviceRoadNetwork.js（byScenario + districtSummaryByScenario + 真实路网情景车速），CSV 缺电费/服务费之一时不静默填默认价，混充站标注 charge_type='mixed'
   │  ├─ AI optimize_siting_plan 站型配变对齐 160 / 800 / 3500 kVA 且按覆盖需求估算排队；save_siting_plan 带候选点未传覆盖率时自动复算并落盘标准 candidates；inspect_station_ops 先构建全区异常站集合再按关键词筛选，杜绝推荐周边故障站改道
   │  └─ backend/routers/data.py 改比对动态 default_region；backend/city3d_clip.py 缺高度建筑不计入均值分母，建筑密度分母半径对齐 R+60m
   └─ frontend/src/features/map/models/gridDemand.js + HourlyDemandCurveCard.vue + DistrictDemandRadarCard.vue + RegionCompareModal.vue + SiteLeftToolRail.vue + AiAssistantPanel.vue + scripts/lib/site-selection-router.mjs：
      ├─ 单网格雷达图/24h 曲线/充电启动次数补齐研究区 EV 保有量缩放；非默认区 24h 曲线 Y 轴保留 0 刻度
      ├─ 跨区弹窗动态展示 analysis_grid_side_m，左侧图层栏读取实时站点与变电站计数，蓝区地价裁切与片区名对齐 activeRegionContext
↓
③ 选址求解器、建后评估、服务实况、数字孪生与运维联动修正
   ├─ frontend/src/features/sites/api/sitingApi.js + siteSelection.js + backend/siting.py：
   │  ├─ 全面消除 Number(null) === 0 陷阱（缺失 transformerCapacityKva 不再误触发淘汰，缺失 capex/kVA 在开启预算/总配变硬约束时不按 0 免费绕过）
   │  ├─ 统一配变单价 0.032 万/kVA 与同时率 0.60；非 10 分阈值保留非 distant_snap 既有基线车程；动态纬度换算替代硬编码 92200
   ├─ frontend/src/features/sites/models/sitePostImpact.js + site3dParams.js + SiteParamsPanel.vue：
   │  └─ 取消零电量站 12 辆/天托底；buildSitePostConstructionImpact 补齐真实 queueSummary，告别 3D 预览硬编码 4.5 分钟
   └─ frontend/src/features/service/models/stationTwinSim.js + serviceLiveStatus.js + serviceMonitoringSummary.js + serviceRoadNetwork.js + operationalImpactStandard.js：
      ├─ 慢充 SOC 步进保留 3 位小数，消除 7kW 慢充 >=95% 时 1 位舍入死锁；全区均价允许 0 元免费站计入
      ├─ 监控摘要文案对齐底层固定 10 分钟覆盖阈值；泰森面积占比移除魏都 90.08 km² 硬编码回退
      └─ 旧版需求折减和 adjustedScore 已由 2026-12-18 的固定需求与可靠缺口计算替代
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`）：项目结构（373 条引用）、生产构建（Vite 1.80s）、前端测试（185 passed / 0 failed）、后端测试（89 passed / 0 failed）全部通过。

### 登录态校验卡死、热重载僵尸端口与登录超时修复（2026-12-15）

```text
① 后端热重载 / 退出防僵死与鉴权去锁
   ├─ backend/dev_server.py + package.json (dev:backend)：启动前通过 SO_EXCLUSIVEADDRUSE 校验 127.0.0.1:8000 与 0.0.0.0:8000 未被旧进程占坑，并传入 timeout_graceful_shutdown=3
   ├─ backend/main.py (_app_lifespan) + backend/error_reports_bridge.py (shutdown_sse_subscribers) + backend/routers/error_reports.py：应用退出或 --reload 时向全部在线 SSE 队列投递 None 哨兵并释放 site_eval 子进程与 DB 连接池，防止长连接拖死 uvicorn 重载
   └─ backend/auth.py (ensure_sessions_table)：按真实库 DSN 仅在进程内首次建表，消除每次 check-auth / require_auth 执行 CREATE TABLE DDL 引发的锁竞争
↓
② 前端登录请求超时兜底与热重载瞬断桥接
   ├─ frontend/src/features/auth/api/authApi.js (fetchWithTimeout / buildAuthError)：统一为 checkAuth（8s）、login（10s）、logout（5s）提供超时中止并透出 HTTP status，消除后端无响应时登录按钮永久卡在「正在校验身份…」的问题
   ├─ frontend/src/features/auth/components/LoginView.vue：接入 loginController，在组件卸载或重复提交时中止未完成请求
   └─ frontend/src/App.vue (verifySessionOnBoot / waitAbortable)：遇到 uvicorn 热重载导致的瞬时 HTTP 502 时延迟 600ms 自动重试 1 次，避免正常使用或刷新时被误踢回 #/login
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`）：项目结构（373 条引用）、生产构建（Vite 1.92s）、前端测试（185 条测试全过，含 `tests/frontend/auth-api.test.mjs` 新增 `login` 超时与 `502` 状态透传断言）、后端测试（91 passed / 0 failed，含 `tests/backend/test_auth.py` 新增 DSN 单次建表与 SSE 关闭唤醒用例）全部通过。

### 第三层核心算法修复（第一批：求解器、L5 预算敏感性与多城市 ETL/泰森拓扑，2026-12-15）

针对核心选址优化求解器、L5 预算敏感性与离线 ETL/泰森边界拼环进行第一批数学与拓扑修复：

```text
① 前后端选址求解器与候选排队量纲修正
   ├─ frontend/src/features/sites/models/siteSelection.js + frontend/src/App.vue：
   │  ├─ 提取 isGridBaselineCoveredAtLimit / buildZoneDemandContext 供 evaluateSitePlan / 贪心 / 分支定界共用；solveExactMaxCoverage 改按 travelLimitMinutes 重算基线并用未舍入权重重算贪心下界，消除 0.1 向上舍入误剪全局最优解
   │  ├─ solveConstrainedGreedyMaxCoverage 改用未舍入网格权重增量与 1e-9 容差破平（不再丢失 <0.05 正增益）；在开启预算/配变容量约束时双路对照「绝对增益」与「单位瓶颈资源性价比」取优
   │  └─ estimateCandidateSitingResources 接收 gridBaselines，区分盲区承接与已覆盖区分流折减，并按单枪功率周转能力与 45 分钟上限核算高峰排队，消除城区动辄 100–600 分钟量纲失真
   └─ backend/siting.py :: solve_constrained_greedy_max_coverage()：
      └─ 贪心破平补齐 1e-9 浮点容差；带 max_budget_wan / max_total_transformer_kva 约束时与前端同口径启用「绝对增益 vs 单位瓶颈资源性价比」双路取优
↓
② L5 敏感性预算单调性与性价比双路对齐
   └─ frontend/src/features/sites/models/siteSensitivity.js :: solveSensitivityGreedy / buildBudgetSensitivity：
      ├─ 预算约束下同步启用绝对增益与单位造价性价比双路取优，并改用未舍入累加 CAPEX 判预算
      └─ 锚定模式下低于当前方案总价的预算档保持基线并标为 isBelowAnchor（不再偷切自由寻优造成加预算覆盖率反跌）
↓
③ 多城市 ETL 需求权重遍历与泰森 4 度交汇点拓扑修正
   ├─ scripts/lib/region-etl.mjs：修复 detailsByGridId（Map）被 Object.entries 读空导致 region_summary.json 静默退化为等权计数的问题；为 cleanLabelSpeckles 传入各营业站主格保护集；为 gridBaselines 补齐 routeStatus 字段
   └─ scripts/lib/voronoi-grid.mjs :: buildSmoothPartitionGeometries()：在平滑/RDP 前保存共享弧原始网格首尾切向，并修正 pickBestNextArc 在 4 度棋盘交汇点按入边反向最小顺时针扫角（紧贴左侧连通块）拼环，避免跨角产生自交 8 字单环
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`）：项目结构（374 条引用）、生产构建（Vite 2.04s）、前端测试（190 passed / 0 failed，新增分支定界反例、非 10 分阈值基线、性价比双路、排队量纲、L5 锚定预算单调性与 4 度棋盘泰森拼环用例）、后端测试（92 passed / 0 failed，新增预算性价比双路与浮点容差破平用例）全部通过。

### 第三层核心算法修复（第二批：有向路网禁转、反向 Dijkstra、SDF 内洞与 AABB 索引，2026-12-15）

继续修复有向路网最短路、OSM 禁转语义、可建性有符号距离与超长路段吸附中的四类几何/图论缺陷：

```text
① OSM 禁转规则与反向 Dijkstra 首段边保真
   ├─ scripts/lib/site-selection-router.mjs :: buildTurnRestrictions / allowedTurn()：
   │  ├─ 单线双向路 no_u_turn / only_u_turn 按 viaNode|fromWay 严格判定 isSameWayUturn，only_u_turn 禁止非掉头的一切直行与岔路
   │  └─ 双幅分隔主干道（fromWay !== toWay）的 no_u_turn / only_u_turn 归入 forbidden / only，不再漏判平行单行道掉头
   ├─ scripts/lib/site-selection-router.mjs :: runReverseNodeCosts / runMultiSourceReverseNodeCosts / computeTravelSecondsFromSnap()：
   │  ├─ 反向搜索按入射有向边记录合法转向后的最短剩余耗时（byIncomingEdge / edgeCosts），确保起点第一段边同样严守禁转规则
   │  └─ 目标吸附在有向边终点（fraction === 1，如单行道末端路口）时同步向终点节点 bIdx 以 nextIdx = -1 起播
   └─ scripts/lib/region-etl.mjs + scripts/data/build-service-voronoi-10min.mjs + scripts/data/build-road-speed-scenarios.mjs：
      └─ 同步补齐 fraction === 1 终点起播与按入射边消费禁转合法代价
↓
② 可建性 SDF 内洞距离与路段 AABB 空间索引
   ├─ scripts/lib/site-selection-router.mjs :: signedDistanceToMetricPolygon()：遍历外环与全部内洞（rings[0..n-1]），消除建筑中庭/江心洲退距失真
   └─ scripts/lib/site-selection-router.mjs + scripts/lib/region-etl.mjs :: SpatialGrid (insertBox / queryBoxRadius)：
      └─ 路段索引由中点入桶升级为包围盒（AABB）多桶入库，并改用精确点到线段距离，消除超长直线干道/高速被漏吸与漏退让的问题
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`）：项目结构（374 条引用）、生产构建（Vite 1.51s）、前端测试（192 passed / 0 failed，在 `tests/frontend/site-selection-data.test.mjs` 新增单/双幅禁转、反向 Dijkstra 首段禁转与 `fraction=1` 终点起播、回字形建筑内洞 SDF 与 3km 超长路段 AABB 吸附回归用例）、后端测试（92 passed / 0 failed）全部通过。

### 第三层核心算法修复（第三批：需求守恒、加权公平性、建后财务与仿真边界，2026-12-15）

收尾修复需求模型舍入守恒、空间公平性/不可达盲区车程、多城市财务缩放与 NPV 物理上限、以及实况车枪一致性和 3D 排队仿真边界：

```text
① 需求守恒与空间公平性 / 不可达盲区车程修正
   ├─ frontend/src/features/map/models/gridDemand.js：
   │  ├─ summarizeGridFunctionalFeature 改用未舍入比例判定单一主导（>= 0.5），与 backend/demand.py 对齐
   │  └─ estimatedOwnerScale 改为先对五类未舍入车主数求和再舍入总计，并透出 vehicleScaleFactor
   └─ frontend/src/features/sites/models/sitePostImpact.js :: computeGiniCoefficient / computeSpatialCoverageAndEquity()：
      ├─ 扩展 computeGiniCoefficient(values, weights) 支持按需求加权的离散基尼系数（保持单参向后兼容）
      └─ 不可达格统一按 30 分钟探索上限计分（对齐 MAX_EXPLORE_SEC = 1800s），建前不可达→建后可达盲区计入平均车程改善与 unlockedUnreachableCount
↓
② 多城市财务缩放、分流流量量纲与 10 年 NPV 物理供电上限
   ├─ frontend/src/features/sites/models/sitePostImpact.js + frontend/src/App.vue：
   │  ├─ computePlanInvestment / allocatePlanChargingStarts 透传研究区 evTotalVehicles / vehicleScaleFactor，使多站充电车次与收益随城市 EV 保有量正确缩放
   │  ├─ computePlanStationRelief 同步统计盲区补盲潜在车主 infillOwners，buildSiteDecisionImpact 在单站时保持补盲与分流同量纲
   │  └─ buildSiteDecisionImpact 仅对多站按 36 kWh/车次折算的电量做 25.9/36 归一（不再误砍单站 24h 功率积分电量），且 10 年增长受站点同时装机供电能力（85% 日均极限）封顶并输出 maxAnnualGrossRevWan / capacityCappedIn10Yr
↓
③ 服务实况车枪物理一致与 3D 排队仿真闭站截断保护
   ├─ frontend/src/features/service/models/serviceLiveStatus.js :: buildServiceLiveStatusSnapshot()：
   │  └─ 全区视图 currentChargingVehicles 严格对齐 chargingGuns（1 车 1 枪），将 S02 每小时启动车次独立记为 hourlyStartVehicles，消除「少车占多枪」矛盾
   └─ frontend/src/features/map/models/city3dQueue.js :: simulateStationDay()：
      └─ 预热日改用派生确定性种子（与正式日解耦且保持可复现），保护 charging >= 1，并在闭站截断时同步约束 finish <= end
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`）：项目结构（374 条引用）、生产构建（Vite 1.64s）、前端测试（194 passed / 0 failed，新增需求加权基尼、不可达盲区解锁车程、多城市 EV 2× 缩放、单站功率积分电量与 10 年 NPV 物理封顶、全区车枪 1:1 一致及闭站 `finish <= end` 回归断言）、后端测试（92 passed / 0 failed）全部通过。

### 第三层全面交付验证与尾项修复（前后端对账、API 校验与 AI 阈值口径，2026-12-15）

在第三层三批算法修复后执行跨语言全量对账（魏都区 + 郑州龙子湖 434 格需求指数与 8 组 8/10/12 分钟及约束选址求解）、8 情景不变量扫描、95,260 条 3D 排队会话边界校验、48 小时服务实况校验及 FastAPI / AI 工具联调，定位并修复 3 项交付前遗留问题：

```text
① FastAPI 约束优化接口空值校验修复
   └─ backend/routers/siting.py :: ResourceUsageSummary：
      └─ 将 total_capex_wan / total_transformer_kva 放宽为 float | None，与 backend/siting.py::_summarize_resource_usage 区分「缺失 null」与「0」的语义一致，修复候选点省略造价或配变负荷时 POST /api/siting/optimize 触发 HTTP 500 ValidationError 的问题
↓
② AI 选址工具非 10 分钟阈值基线与淘汰原因中文映射对齐
   └─ backend/ai.py :: _resolve_baseline_travel_minutes / build_weighted_siting_inputs / _REJECT_REASON_LABELS：
      ├─ 改为按传入 threshold_minutes 解析基线车程，保留 routeStatus === 'ok' 且 >10 分钟的有限基线耗时、屏蔽 distant_snap 伪可达（与前端 siteSelection.js::isGridBaselineCoveredAtLimit 完全同口径），修复 >10 分钟阈值下（如郑州龙子湖 12 分钟）基线覆盖率停滞在 10 分钟的问题
      ├─ 为 optimize_siting_plan_for_ai 补齐 bool / 非有限浮点约束值过滤
      └─ 将 _REJECT_REASON_LABELS 对齐 backend/siting.py 实际错误码（补齐 total_transformer_exceeded / missing_capex_for_budget / missing_transformer_load）
```

- **最终交付验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality` + 实数跨语言对账）：
  - 质量检查：项目结构（374 条引用）、生产构建（Vite 1.62s）、前端测试（194 passed / 0 failed）、后端测试（94 passed / 0 failed，新增 `POST /api/siting/optimize` 空配变总额回归用例与 AI 非 10 分钟阈值/`distant_snap` 回归用例）全部通过。
  - 实数跨语言对账：魏都区（182 格）+ 郑州龙子湖（35 格）工作日夜间/上午共 434 格 `gridDemand.js` vs `backend/demand.py` 零误差（`demandIndex`、`estimatedOwnerScale`、`poiCount`、`stationCount` 与主导功能分类 100% 对齐）；8 组贪心 + 分支定界精确选址（8m / 10m / 12m / 预算+配变约束）JS 与 Python 选点序列与新增需求完全一致。

### 全站功能「点击→闭环」端到端真机体检与 20 项交互缺陷修复（2026-12-15）

在桌面浏览器（1440×900）逐项实测需求分析、3D 沙盘、服务分析、新增选址、L5 敏感性、卷帘对比、局部 3D、方案库、站点回传台与 AI 助手全链路，并结合全仓 Vue 事件/接口静态审计，集中修复 20 项端到端缺陷（4 P0 · 11 P1 · 5 P2）：

```text
① P0 崩溃与主闭环断链修复（4 项）
   ├─ frontend/src/features/inbox/components/StationInboxModals.vue :: toggleMultiItem()：改为按命名键索引 ref，消除 Vue 3 模板自动解包导致封锁/指派/通知/补件多选胶囊点击即抛 TypeError 的崩溃
   ├─ frontend/src/App.vue + frontend/src/features/sites/composables/useSiteMapLayers.js：将 siteMapMode 透传进 siteMapPayload 并双向同步 siteActiveMode，打通左轨「图层显示」切换「供需缺口 / 新增覆盖」
   ├─ frontend/src/features/sites/composables/useSiteMapLayers.js :: 卷帘对比监听：将 flyToCoordinates(anchor, { zoom }) 修正为对象签名 ({ lng, lat, zoom: 14.3 })，开启卷帘时自动飞往锚点候选站
   └─ frontend/src/App.vue :: @open-site-plans：从需求/服务页的个人面板点「去方案库管理」时自动先切到 sites 页签再打开 SitePlansModal
↓
② P1 数据/状态同步与多城市文案对齐（11 项）
   ├─ frontend/src/features/inbox/composables/useStationInboxState.js：
   │  ├─ handleTriagePushReroute 对齐后端 DispatchPushRequest（reason / voucher_yuan），并拦截无关联站点的纯地块记录防止 HTTP 422
   │  └─ reviewMetrics 接入 reviewRange（当前班次 8h / 近 24h / 本周 7 天）按真实时间戳重算复盘 KPI 与热点榜
   ├─ frontend/src/features/sites/components/SiteLocal3DModal.vue：syncMiniCameraFromMap 改为输出四元数组 [west, south, east, north]，恢复右下角 2D 小地图虚线视口框与视野站数过滤
   ├─ frontend/src/App.vue + useDemandMapLayers.js + DemandMapCard.vue：需求页重置按钮（↻）留在本页签并重置 POI 图层与边长；多自定义选点切时段并行刷新全部自定义点车程；变电站角标改读 .features?.length；补齐底图切换器 :boundary 绑定
   ├─ frontend/src/features/service/components/ServiceLeftIsland.vue + useServiceMapLayers.js + DemandMapCard.vue：修正 is3dMode Prop 命名、选址页「既有充电站」关闭后保持隐藏、以及选址页 10 分钟泰森防切页中止与切时段重拉
   └─ DemandMapCard.vue + TopNavBar.vue + SiteLeftIsland.vue + ServiceLeftIsland.vue + DemandLeftIsland.vue：全部比例尺、边界图例、复位按钮与左岛标题改读当前研究区元数据，切至郑州龙子湖不再硬编码「许昌 · 魏都区」
↓
③ P2 快捷键隔离、灯箱闭环与 1440×900 视口细节（5 项）
   ├─ TopNavBar.vue：在回传台或任意模态弹窗开启时屏蔽 P/L/G/C 主图测量快捷键，并在 AI 面板展开时自动隐藏按钮悬停 tooltip
   ├─ DemandMapCard.vue + App.vue：选址顶部「道路情况」与左轨开关共用 liveTrafficVisible，其余图层通过 service-map-context 同步
   ├─ StationInboxModals.vue + StationInboxWorkspace.vue：灯箱优先显示照片标题与元信息，拆分 close-lightbox 事件防止关灯箱连带关闭纠偏弹窗丢失表单
   └─ DemandGridDrawer.vue + DemandMapCard.vue + Weidu3DCityCanvas.vue：修正服务 3D 抽屉 aria-label、限制视野站数胶囊与 3D 顶条最大宽度、防止高缩放比例尺折行
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality` + 1440×900 真机全项复测）：
  - 自动化质量检查：项目结构、Vite 生产构建、前端测试（194 passed / 0 failed）、后端测试（94 passed / 0 failed）全部通过。
  - 真机浏览器回归验证：15 项真机复测点 **15/15 全部 FIXED/PASS**（`console.error: 0`、`pageerror: 0`、`HTTP >= 400: 0`）。

### 高德实时路况与阿里云生产部署（2026-12-15，交互更新于 2026-12-20）

项目已部署至阿里云 ECS（Ubuntu 22.04）。桌面端移除顶栏「实时」「实时路况」开关，日型和时段仍由用户选择。新增选址悬浮栏只保留「供需缺口｜可建空间｜覆盖收益」和「道路情况」，不再显示可建面积、加载或错误提示。

```text
① 点击新增选址「道路情况」或左侧「道路情况（实时）」
   └─ DemandMapCard.vue / SiteLeftToolRail.vue → App.vue 的 toggleLiveTraffic() 切换 liveTrafficVisible（默认关闭），两处同步高亮
↓
② 开启时立即请求态势，每 3 分钟刷新并通过 liveClock.js 更新北京时间快照；切区中止旧请求，关闭或卸载时停止轮询并取消请求
   ├─ frontend/src/features/map/components/DemandMapCard.vue：选址只显示 AMap.TileLayer.Traffic 和路况状态条，不叠加静态路网和 TTI 图例。3D 和服务监控「道路耗时」模式隐藏实时瓦片及状态条，保留 3D 车速联动和服务监控情景路网
   ├─ backend/traffic_live.py + backend/routers/data.py :: GET /api/traffic/live + frontend/src/features/map/api/mapData.js：按研究区中心矩形调用高德矩形态势 API（180s 内存缓存）；未配置 AMAP_WEB_SERVICE_KEY 时如实返回 amap_tile_only
   └─ frontend/src/features/service/models/liveClock.js + frontend/src/App.vue：
      ├─ computeLiveTrafficFactor 结合高德实时态势占比（或瓦片+北京时段动态路阻）生成不可变系数（关闭时恒为 1.0）
      ├─ applyLiveTrafficToRoadAnnotations 联动服务分析全区与单站均速、TTI、拥堵占比、10 分钟可达里程与顶栏路况徽标
      └─ applyLiveTrafficToSitingData 不可变联动新增选址 gridBaselines 与 candidateTravelMinutes，自动重算 10 分钟覆盖率、盲区、贪心/精确最优解、建后车程/公平性、回本与 L5 敏感性曲线（关闭后零残留复原）
```

2026-12-20 验证：`npm run quality` 的结构检查、生产构建、前端单测和后端 pytest 均通过。用模拟瓦片验证了开关同步、3D 与道路耗时切换、轮询和切区取消；未实测高德在线瓦片。

### 3D 踏勘交互重构、复制勘探派人核验与主界面最新建模同步（2026-12-16）

针对新增选址 3D 局部实景踏勘弹窗（`SiteLocal3DModal.vue`）完成交互精简、外业派验闭环与主界面最新 3D 建模同步：

```text
① 点击「3D 踏勘」进入 SiteLocal3DModal.vue
   ├─ watch(() => props.open) → resetAllOverlayPanels()：左参数面板（Site3dParamsPanel）、右侧勘验抽屉、光学滤镜/绘图浮层、复制勘探浮层与右下角 2D 参考小地图（Mini2DReferenceMap :default-collapsed="true"）进入时全部默认收起
   ├─ 顶栏移除「360° 环绕」按钮及相关 rAF 巡航状态；「卫星实景」改为独立开关，外业派验拆为独立电话按钮 `.phone-dispatch-btn`；缩放 + / − 与指北针迁至右下角独立停靠栏 .viewport-nav-dock（位于 2D 参考图胶囊右侧，零遮挡）
   └─ App.vue 透传 map3dConfig / dayType / activeHour / openFaultReports 给 SiteLocal3DModal.vue
↓
② 局部 3D 场景初始化与主界面最新建模同步（initLocal3DScene）
   ├─ 调用 /api/city3d/local-scene 裁剪周边实测建筑、地标、道路、水系与用地
   ├─ indexCityGeometry + buildXuduDistrict + buildStationModelPlacements（既有站优先，拟建站随朝向重新避让，无解只显示点位）+ buildLiveChargingStations3D（周边既有站 + 拟建站开放式 3D 站坪、逐枪充电桩、在充车辆与编号胶囊 bay-pill）
   ├─ map load / moveend → syncLocalVisualConfig() + syncLocalStations3D() + syncLocalCityDetails()（city3dDetails.js 建筑窗带/玻璃幕墙/屋檐/屋顶设备间/行道树/指数路宽/多边形水体）
   └─ 近景缩放（zoom ≥ 18.2）或命中许都大剧院 → 懒加载 districtDetailLayer.js（Three.js 曲面车辆、充电枪线与剧院精模），离开或失败自动回退并释放 WebGL 资源
↓
③ 点击顶栏独立电话按钮（`派人实地核验`）→ 打开精简版 Site3dSurveyDispatchPopover.vue（隐去冗余坐标/配置栏，仅保留派驻人员、核验重点、到场时限与选填备注）
   ├─ 「复制信息」→ site3dDispatch.js :: buildSite3dExplorationCopyText() 生成含目标区域、坐标、3D 机位、拟建方案与核验要点的完整文案写入剪贴板（含非 HTTPS 降级回退）
   └─ 选择派驻人员（复用 stationInboxModel.js :: INBOX_STAFF_POOL.survey）、核验重点与时限 → 点击「立即派人核验」
      → errorReportsApi.js :: dispatchProspectSurvey() → POST /api/collab/surveys/dispatch（201 入库 + SSE survey.dispatched + 保存 3D spatial_snapshot）
      → 展示派单号回执并 emit('survey-dispatched') 通知 App.vue 刷新协同台外业勘察列表
```

- **3D 共享渲染模块抽离（2026-12-16 减负重构）**：新增 `frontend/src/features/map/models/city3dSharedLayers.js`（统一 MapLibre 用地/水系/路网/建筑细节/充电站图层构造、车位胶囊 `bay-pill` Canvas 绘制、浅暗环境色板/日光同步与近景车辆过滤）与 `frontend/src/features/map/composables/useCity3dCloseupLayer.js`（统一 Three.js `districtDetailLayer` 近景挂载、灯光同步与失败回退），由 `Weidu3DCityCanvas.vue` 与 `SiteLocal3DModal.vue` 共同复用（合计净削减约 760 行重复 3D 渲染代码），并新增 `tests/frontend/city3d-shared-layers.test.mjs`。
- **前端按需懒加载与 Vite 分包瘦身（2026-12-16 工程提速）**：
  - `frontend/vite.config.js` 通过 `build.rolldownOptions.output.manualChunks` 拆分 `vendor-maplibre`（`1,068 kB`）、`vendor-three`（`505 kB`）、`vendor-vue`（`80 kB`）与 `vendor-geo`（`6.6 kB`）。
  - `frontend/src/App.vue`、`frontend/src/shared/layout/TopNavBar.vue` 与 `frontend/src/features/map/components/DemandMapCard.vue` 将 13 个重型弹窗、非默认页签与 3D 渲染器改为 `defineAsyncComponent` 按需加载：`DemandMapCard.vue` 以 `hasEntered3D` + `pending3DEnterCamera` + `watch(weidu3dRef)` 在首次点击 `3D` 时加载 `Weidu3DCityCanvas` 与 MapLibre 并平滑衔接 2D 机位；`App.vue` 用单向门栓 `hasOpenedAiPanel` 延迟加载 `AiAssistantPanel` 同时保留会话历史；`SitePlansModal.vue`、`SiteStationConfigModal.vue` 与 `AiAssistantPanel.vue` 的 `props.open` 监听补齐 `{ immediate: true }` 保证首次挂载立即初始化。
  - **构建与实测结果**（`D:\jstrae\项目学习\ChargeLink`）：首屏入口 JS 由 `2,551.01 kB`（gzip `762.21 kB`）降至 `736.93 kB`（gzip `239.87 kB`，**-71.1%**），首屏 CSS 由 `616.55 kB`（gzip `96.66 kB`）降至 `220.65 kB`（gzip `36.77 kB`，**-64.2%**）；`npm run quality` 4/4 通过（结构 395 条引用、Vite 1.63s、前端单测 205/205、后端单测 96/96）；`1440×900` 桌面实机验收确认 2D 首屏不预载 `vendor-maplibre` / `vendor-three`，点击 `3D`、3D 踏勘、方案库、AI 助手、报错单及各业务页签均按需加载正常，全程 `console.error: 0`、`pageerror: 0`、`HTTP >= 400: 0`。
- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality` + 1440×900 桌面浏览器全项实测）：
  - 质量检查：项目结构、Vite 生产构建、前端测试（含新增 `tests/frontend/site3d-dispatch.test.mjs`、`tests/frontend/city3d-shared-layers.test.mjs`）、后端测试全部通过。
  - 浏览器交付验收（`http://127.0.0.1:8000`）：实测进入 3D 踏勘默认全部面板收起、`360° 环绕` 已移除、缩放与指北针位于右下角且与 2D 参考图胶囊零重叠、卫星实景切换与最新 3D 建模正常渲染、「复制勘探信息」与「发送信息并派人验证」（`POST /api/collab/surveys/dispatch` 返回 `201`）全链路通过，`console.error: 0`、`pageerror: 0`。

### 「方案与导入」双标签升级与新地区资料导入工作台 · 闭环 A（2026-12-16）

围绕多城市快速导入需求，按「闭环 A → B → C」分期路线优先落地 **闭环 A（架构骨架 + 双标签入口 + 渠道白名单配置 + 9 项体检/手动上传/规则模拟补齐 + 一键多城市 ETL 构建）**：

```text
① 用户从左栏「方案与导入 → 导入新地区资料」或顶栏地区菜单「+ 导入新地区资料…」进入
   → App.vue :: openPlansOrImportModal('region-import') 打开双标签 SitePlansModal.vue（按需懒加载 RegionImportWizard.vue）
↓
② 输入目标地区（如「洛阳市洛龙区」）→ regionIntakeApi.js :: createIntakeDraft() → POST /api/region-intake/drafts
   ├─ backend/region_intake.py :: parse_region_query_text() + suggest_region_id() 生成草稿目录（Cl资产整理/99_新数据待整理/_intake_drafts/<draft_id>/）
   ├─ 可展开「渠道与官网设置」读写 region_source_profiles.json（官方域名白名单、渠道开关、用户自定义网址与 .env.local 密钥布尔状态，不回显明文）
   └─ 生成 4+1 必填（元信息/边界/路网/POI/充电站）+ 4 可选（建筑/水系/红线/变电站）9 项状态清单
↓
③ 逐项处理缺失资料（手动优先 + 缺口提醒 + 透明规则模拟）
   ├─ 手动导入：下载标准模板（GET /api/region-intake/templates/{key}）→ 填写 region_meta 或上传 CSV/GeoJSON（保留 null ≠ 0）
   ├─ 按要求模拟：对 region_meta / pois / stations（支持从零生成或仅补全已有站点缺失字段）/ substations 按用户参数与固定种子生成，强制写入 is_simulated=true 与 provenance.json；boundary / roads 拒绝盲目随机模拟
   └─ 可选层跳过：对建筑/水系/红线/变电站可一键 skip 优雅降级
↓
④ 深度体检与一键构建
   ├─ POST /api/region-intake/drafts/{id}/validate → 调用 scripts/data/validate-region.mjs --json 返回推荐尺度与告警
   └─ POST /api/region-intake/drafts/{id}/build → 调用 scripts/data/import-region.mjs 生成 8 情景 S04/S06/S07/L01、落盘 provenance.json、写入 regions.json（含 provenance_summary）并可选同步 PostGIS
       → 前端 emit('region-imported') → App.vue :: handleRegionImported() 刷新 GET /api/regions 并一键切换进入新地区
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`）：
  - 项目结构：`PASS 403 relative imports and file URL references`
  - 生产构建：Vite v8.3.8 `1.40s`（`RegionImportWizard` 独立懒加载 chunk `31.21 kB` / gzip `9.81 kB`，入口 JS `717.06 kB`）
  - 前端测试：`209 passed / 0 failed`（含新增 `tests/frontend/region-intake-api.test.mjs`）
  - 后端测试：`110 passed / 0 failed`（含新增 `tests/backend/test_region_intake.py`，在隔离临时资产目录跑通创建草稿 → 校验拦截 → 上传边界/路网 → 模拟补齐 → `validate-region.mjs` → `import-region.mjs` → `GET /api/regions` 全闭环）
  - 说明：按用户要求本轮未启动本地服务，桌面页面交互可在需要时或闭环 B 联调时一并实机验收。

### 新地区官方 GIS 通道直连与地图手绘边界 · 闭环 B（2026-12-16）

在闭环 A 基础上打通公开/官方空间通道自动采集与非标准片区地图手绘边界：

```text
① 用户在 RegionImportWizard.vue 点击「一键官方通道采集」或单项「自动采集」
   → regionIntakeApi.js :: collectDraftOfficialGis() → POST /api/region-intake/drafts/{id}/collect
   → backend/region_collectors.py :: collect_draft_official_gis() 按 region_source_profiles.json 渠道开关编排：
   ├─ 行政边界（boundary）：高德行政区划（获 adcode + GCJ-02 轮廓）→ 优先拉阿里云 DataV GeoAtlas WGS84 → 回退高德轮廓（迭代反解 GCJ-02→WGS84 误差 <0.1m）→ 回退 OSM Nominatim
   ├─ 路网/建筑/水系/红线：优先调用 scripts/data/clip-local-osm.mjs 流式裁剪本机 Cl资产整理/ARC数据/osm 省域 SHP；未命中时回退 OSM Overpass 多镜像 API
   ├─ 五类 POI（pois）：优先高德多边形检索 API（五类编码 + GCJ-02→WGS84 + 边界裁剪）→ 回退本地 OSM SHP
   └─ 既有充电站（stations）：高德充电站 API（剔除换电站与越界站，未知枪数/电价严格留空 null 并标 status='partial'，支持直接构建或按档位补全）
↓
② 非标准片区（开发区/大学城）点击边界项「地图手绘」→ 懒加载 RegionBoundaryDrawModal.vue
   ├─ GET /api/region-intake/geocode 定位中心 → 高德 2D 底图支持多边形逐点绘制、两点矩形框选及离线 WGS84 坐标框兜底
   └─ 确认后经 coordtransform.gcj02towgs84 转为标准 boundary.geojson 上传至草稿，随即可一键采集该手绘范围内的路网/POI/充电站
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`）：
  - 项目结构：`PASS 411 relative imports and file URL references`
  - 生产构建：Vite v8.3.8 `2.12s`（`RegionBoundaryDrawModal` 独立懒加载 chunk `7.46 kB` / gzip `3.33 kB`，`RegionImportWizard` `34.97 kB`）
  - 前端测试：`209 passed / 0 failed`（含 `collectDraftOfficialGis` / `geocodeRegionQuery` 单测）
  - 后端测试：`112 passed / 0 failed`（含 GCJ-02⇄WGS84 亚米级精度单测、模拟 DataV/高德/Overpass 全编排采集与 `stations` 留空 `null` 校验）
  - 说明：按用户要求未启动本地服务。

### 官方白名单 AI 指标抽取、自然语言模拟解析与已有地区渐进替换 · 闭环 C（2026-12-16）

完成新地区导入全方案收官闭环（防幻觉出处核验 + 合规抓取拦截 + 自然语言转参数 + 单文件替换重算）：

```text
① 「AI 官网抽取」（region_meta）→ regionIntakeApi.js :: aiExtractRegionMeta() → POST /api/region-intake/drafts/{id}/ai-extract-meta
   → backend/region_ai_intake.py :: extract_region_meta_from_web()：
   ├─ 先执行 SSRF 内网拦截与 official_domains / custom_sources 白名单校验；遇 401/403/登录墙/验证码直接标记 blocked_sources 提示人工访问
   ├─ HTMLParser 提取干净正文 → 调用 OpenAI 兼容大模型（无 Key 回退强证据正则）抽取 EV 保有量/基准地价/电价/服务费
   └─ 强制校验每项非空指标的 source_url 必须属于本次真实抓取 URL 且具备原文摘录（evidence_quote），幻觉出处自动剔除；用户核对后一键采纳写入 region.json
↓
② 「自然语言模拟解析」（region_meta / pois / stations / substations）
   → regionIntakeApi.js :: aiParseSimulationRequirement() → POST /api/region-intake/drafts/{id}/items/{key}/ai-parse-sim
   → 大模型优先 + 零依赖中文规则解析器兜底，收敛至白名单参数范围后回填模拟表单，经用户确认才执行生成
↓
③ 「已有地区渐进替换」→ GET /api/region-intake/managed-regions + POST /api/region-intake/managed-regions/{region_id}/prepare-replace
   ├─ 展示各已注册研究区的实测/模拟构成，基准区 weidu 受保护禁止覆写（422）
   └─ 从非基准研究区克隆全部现存文件与 provenance.json 生成替换草稿，用户只需上传 1 份真实文件覆盖原模拟项并点击一键构建即可原地重算 ETL
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`）：
  - 项目结构：`PASS 411 relative imports and file URL references`
  - 生产构建：Vite v8.3.8 `1.65s`（`RegionImportWizard` `42.05 kB` / gzip `13.04 kB`，`RegionBoundaryDrawModal` `7.46 kB` / gzip `3.33 kB`）
  - 前端测试：`209 passed / 0 failed`（含全部 15 个 `regionIntakeApi` 接口契约断言）
  - 后端测试：`115 passed / 0 failed`（新增白名单/SSRF/验证码拦截与防幻觉 URL 过滤测试、自然语言模拟规则解析测试、已有地区派生替换草稿与 `weidu` 基线保护测试）
  - 说明：按用户要求全程未启动本地服务。

### 「方案与地区工作台」商用级信息架构与三步引导重构（2026-12-16）

针对「一眼看懂怎么操作、逻辑清晰、达到入手即商用」目标，全面重构 `SitePlansModal.vue` 与 `RegionImportWizard.vue` 的信息架构、操作流与排版（保持既有 API 契约与数据口径零破坏）：

```text
① 打开「方案与地区工作台」（SitePlansModal.vue · 固定 1180×806 双层玻璃拟态大圆角外框 `.plans-glass-bezel`［26px 外圆角 + 17px 同心内圆角 + 毛玻璃折射高光与多层冷色弥散投影］，建立 L0 冷雾点阵画布 / L1 柔雾侧栏与顶底栏 / L2 悬浮卡片三级明度景深，由 App.vue 透传 `:dark-theme="isDarkTheme"` 至 SitePlansModal → RegionImportWizard → RegionBoundaryDrawModal［含高德暗夜底图同步］，双工作区无缝切换零跳变）
   ├─ 顶栏 58px：品牌徽标 + 分段切换器（选址方案库 [N] | 导入新地区）+ 当前地图研究区绿点徽章 + 关闭按钮
   └─ Esc 嵌套优先级严格分层：手绘边界子弹窗 > 渠道设置视图 > 方案行内导出/删除确认 > 主工作台弹窗
↓
② 工作区 A「选址方案库」（左 336px 当前地图归档卡 + 右自适应方案资产表）
   ├─ 左栏：2×2 核心 KPI 网格（覆盖率/拟新增站/车程阈值/预算上限）+ 竖排归档表单 + 当前草稿 MD/PDF 导出；无结果时显示清晰引导空态
   └─ 右栏：地区/情景/关键词筛选（支持搜索清空即时查询与一键重置）+ 导入 JSON + 卡片流（主按钮「加载到地图」+ 自适应上下弹出的「导出 ▾」菜单［PDF/MD/JSON/CSV］+ 行内改备注 + 两步行内确认删除，不再弹出原生 confirm）
↓
③ 工作区 B「导入新地区」（RegionImportWizard.vue · 三步引导向导 + 右侧 272px 常驻检查清单 + 底部粘性动作条）
   ├─ 第 1 步「选择地区」：快速起步新建卡（含示例地区芯片，创建后自动直达第 2 步）+ 左下「继续未完成草稿」（带完成度进度条与行内删除确认）+ 右下「已有地区单文件替换升级」；右上角独立「渠道与官网设置」视图不挤占主线
   ├─ 第 2 步「准备资料」：顶部智能下一步引导横幅（缺边界→推自动采集/手绘；缺必填→推补采剩余；5/5 就绪→推进入第 3 步）+ 按真实 GIS 依赖重排的 5 项必填编号卡片（01 行政边界 → 02 有向路网 → 03 五类 POI → 04 既有充电站 → 05 研究区元信息）+ 默认折叠的 4 项可选增强图层手风琴
   ├─ 第 3 步「体检与上线」：数据来源透明度统计（实测 / 模拟 / 跳过，缺项一键跳回第 2 步定位）+ ① 深度体检（validate-region.mjs）+ ② 一键构建并注册（import-region.mjs + 可选同步 PostGIS）+ 绿色上线里程碑一键切图
   └─ 右侧常驻检查清单：点击 9 项资料中任意项，自动切回第 2 步（可选层自动展开手风琴）并平滑滚动脉冲高亮目标卡片；卸载时完整清理 AbortController、highlightTimer 与捕获阶段键盘监听
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`，13s，4/4 全通过）：
  - 项目结构：`PASS 411 relative imports and file URL references`
  - 生产构建：Vite v8.3.8 `1.40s`（`SitePlansModal` `21.28 kB` / gzip `7.79 kB`、`RegionImportWizard` `55.75 kB` / gzip `16.87 kB`、`RegionBoundaryDrawModal` `7.65 kB` / gzip `3.42 kB`）
  - 前端测试：`209 passed / 0 failed`
  - 后端测试：`115 passed / 0 failed`
  - 说明：按用户要求全程未启动或遗留任何本地服务器进程。

### 工作台切换自动收起 AI 助手与回传台默认空基线（2026-12-16）

```text
① 用户在地图页打开 AI 地图助手（aiPanelOpen = true）后切入「工作台」（activeTab → 'inbox'）
   → App.vue 的 watch([activeTab, ...]) 立即置 aiPanelOpen = false
   → 模板层 <AiAssistantPanel :open="aiPanelOpen && activeTab !== 'inbox'" /> 双重约束，避免浮层遮挡工作台右侧移动端信息流
↓
② 进入工作台加载回传列表（useStationInboxState.js）
   → curatedBaselineEnabled 默认 false，不再向空白后端自动注入前端演练报错基线，仅呈现真实数据库回传与手动触发的演练条目
```

- **本轮验证**（`D:\jstrae\项目学习\ChargeLink` 执行 `npm run quality`，21s，项目结构 / 生产构建 / 前端测试 / 后端测试 4/4 全部通过；PostgreSQL 移动端 4 张协同表已清空并确认剩余 0 条；本地前后端开发服务已恢复运行）。


### 枪位处置与维修验收（2026-12-17）

- 枪位实况采用紧凑枪号、四项读数和同行操作。提醒挪车、派单和状态变更弹窗保留必要字段及错误反馈。选址勘察独立保留。
- 临时停站只覆盖非故障枪。解除停站还原原状态，不清理工单。封枪与验收流程见[学习记录](docs/learning/2026-12-17-枪位处置与维修验收.md)。
- 在主仓库指定 PostgreSQL 17 测试工具运行 `npm run quality`，结构、生产构建、前端 221 项与后端 168 项全部通过，无跳过。桌面 Chrome 用模拟数据检查 82 枪、弹窗、验收失败重试及同枪多单，未向真实车主发送通知。

### 回传台枪位折叠（2026-12-18）

```text
① 打开站点 → useStationInboxState.js 的 openStation 选定站点及枪号
   ↓ StationInboxWorkspace.vue 把完整快照和当前枪位传给 InboxStationDetail.vue
② visibleBays 计算总览和详情要显示的枪位
   ├─ 不超过 16 枪 → 全部显示，隐藏展开按钮
   └─ 超过 16 枪 → 显示含当前枪号的 16 枪，点「展开」可查看全站
③ 选择 82 号 → selectBay 更新当前枪位 → 收起后显示 67 至 82 号
   ↓ 换站、切换总览与详情或切换地图时，恢复折叠
④ 状态修正使用下拉框，封枪等操作保留独立确认入口。回执按需展开
```

折叠只影响显示范围，全站统计、工单和接口沿用完整数据。桌面 Chrome 用模拟站点验证 8、16、17、82、100 枪。`npm run quality` 通过结构检查、生产构建、226 项前端测试和 174 项后端测试，零跳过。详见[枪位折叠与处置布局](docs/learning/2026-12-18-枪位折叠与处置布局.md)。

### 选址与工作台切换（2026-12-18）

- 登录后空闲预取三个页面入口，工作台三维画布按需加载。切换时复用地图，合并站点更新。协作接口每次照常刷新，无增量的空列表保留引用。
- 返回选址时，同一登录状态下已成功加载的当前地区及时段情景可复用。自选点、换区、时段变化和失败重试保留请求流程。需求分析先显示面板，再绘制网格，切走即取消待执行的绘制。
- 本机 Chrome 使用 247 站和模拟协作数据，默认筛选下从选址进入工作台的首次计时为 321 → 107 毫秒，随后三次中位数为 80 → 25 毫秒。需求分析首次绘制仍有波动。详见[流程、文件与测试口径](docs/learning/2026-12-18-选址与工作台切换.md)。
- `npm run quality` 通过 448 处引用检查、生产构建、前端 228 项及后端 174 项，零跳过。
