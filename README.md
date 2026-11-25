# Charge_Link

本次以学习为主，围绕“需求分析、充电站服务分析、新增选址分析”逐步实现完整分析链。在旧项目和已整理数据的基础上，每次只完成一个能理解、能运行、能验证的小功能；保留已有内容，不全盘覆盖，也不先整套搬入旧系统。

## 当前状态与目录分工

截至 2026-11-17，已完成前端 Vue 3 + Vite（JavaScript）最小工程基线与代码检查入口初始化，并将 AI 辅助产物、学习笔记与质量检查报告外置到项目外的 `D:\jstrae\项目学习\ChargeLink_AI`。目前尚未接入 MapLibre 地图页面、业务模块代码或 Python 后端服务。详细分支、课题与过关条件见 [项目学习路线](docs/项目学习路线.md)。

| 位置 | 职责 | 当前处理方式 |
| --- | --- | --- |
| `D:\jstrae\项目学习\ChargeLink` | 项目代码、运行配置、结构检查脚本与核心开发文档 | 已初始化根 `package.json`（workspaces）与 `frontend/` Vue 工程 |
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
   复用前两模块结果，解释每个选址点的边际贡献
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

## 共同基础与当前下一步

| 顺序 | 小任务 | 过关条件 |
| --- | --- | --- |
| A0 | 读边界GeoJSON、网格ID与站点CSV少量记录 | 能说清Feature、属性、几何、来源与不同版本的区别 |
| A1 | 建立一个能运行的地图页面 | 能从入口讲到页面挂载、地图创建、结果显示与离开清理 |
| A2 | 接通资产路径、后端数据入口与边界/网格图层 | 能追踪文件→接口→浏览器，缺失与加载失败有明确结果 |
| A3 | 点击网格显示详情 | 事件与状态对应正确，未知值不改成0，监听与地图正确释放 |

下一次从A0“认识数据与字段”开始。先能解释输入，再学习运行入口；按任务逐项引入旧版可用实现，不把完整恢复全部旧功能当成开课前提。

当前技术沿用旧版Vue、MapLibre与Python/FastAPI，先保留现有JavaScript写法；数据库、TypeScript和更复杂结构按实际学习需求再引入。检查入口在第一个编程任务时接好，每次代码修改继续遵守原有质量要求。

## 结构梳理的基本方式

逐项学习并复用旧版中已经清楚的职责划分：前端入口与导航、业务模块 `features/`、共享内容 `shared/`、历史模块 `legacy/`；后端按接口、业务计算、资料目录和公共工具划分。迁入时核对实际文件再更新对应表，不提前批量改名、挪文件或重新设计目录。

每次优化从用户动作开始，记录“调用处 → 定义处 → 参数 → 返回值 → 调用方后续动作”。说明组件自己的状态、跨模块共享状态和数据来源，明确同步执行、await 等待、并行请求及事件回调的区别。拆分代码要有独立职责，不为了文件变短增加空壳封装。

### 功能结构总览

这里记录 ChargeLink 中已经实际接入的结构与上一版参考入口对照。每完成一项学习任务，依据实际文件更新职责和状态。

| 功能 | 现行实际入口 / 参考入口 | ChargeLink 当前状态 |
| --- | --- | --- |
| 前端工程与顶部导航栏 | `package.json`、`frontend/package.json`、`frontend/vite.config.js`、`frontend/index.html`、`frontend/src/main.js`、`frontend/src/App.vue`、`frontend/src/style.css`、`frontend/src/shared/layout/TopNavBar.vue`、`frontend/src/features/service/models/serviceNav.js` | 已实现双模式顶部导航栏单 `div` 与 `hashchange` 生命周期同步：在「需求分析」页签保留原品牌、页签、工作日/周末凹凸胶囊、4 节点 SVG 时间滑动条与分析设置/导出/重置按钮；在「服务监控」页签切换为带代表钟点的时间滑动条（如 `09:00 · 上午`）、分时路网情景状态胶囊（如 `● 路网早高峰`）、带卸载定时器清理的「刷新」按钮与「情景数据」口径徽标（已移除 `5 / 10 / 15 分钟` 车程切换器，车程固定为 `10 分钟` 研究基线） |
| 应用登录与会话 | 参考：`frontend/src/features/auth/` | 待按学习进度评估是否接入 |
| 地图、图层与地点详情 | `frontend/src/features/map/config/amapLoader.js`、`frontend/src/features/map/config/basemaps.js`、`frontend/src/features/map/models/hexGrid.js`、`frontend/src/features/map/models/poiLayers.js`、`frontend/src/features/map/models/gridDemand.js`、`frontend/src/features/map/api/mapData.js`、`frontend/src/features/map/composables/useMapLocation.js`、`frontend/src/features/map/components/GridInfoPanel.vue`、`frontend/src/features/map/components/OwnerScalePieChart.vue`、`frontend/src/features/map/components/DistrictDemandRadarCard.vue`、`frontend/src/features/map/components/HourlyDemandCurveCard.vue`、`frontend/src/features/map/components/MapSearchBox.vue`、`frontend/src/features/map/components/MapLayerControl.vue`、`frontend/src/features/map/components/MapBasemapSwitcher.vue`、`frontend/src/features/map/components/MapLegendControl.vue`、`frontend/src/features/map/components/HexGridCalloutPopup.vue`、`frontend/src/features/map/components/DemandMapCard.vue` | 已接入谷歌浏览器满屏四边对齐的**两栏阔屏桌面布局（方案 A1）+ 统一浅色系视觉层次升级 + 高德地图 JS API 2.0 正式引擎**（左侧 `GridInfoPanel.vue` 四卡悬浮栏 + 右侧阔屏 `DemandMapCard.vue` 需求地图与下方 `.bottom-analysis-band` 横向双联分析带）：冷雾柔光背景上悬浮 4 张统一浅色卡片——① 网格概览与双列 KPI 卡（含需求等级徽标、0–100 热力进度条、浅色全区排位与均值差条及浮层只读「权重明细」）、② 「地区数据背景」卡（带柔光投影的 SVG 环形饼图 + 五类功能区行内嵌入浅色比例条 + 底部充电站/全局参数摘要，支持「格内数据 / 全局参数」切换）、③ 固定三卡槽高度的格内充电站信息卡（左侧 3px 状态色条，前 3 处平铺，超出 3 处第 3 张起向下叠放折叠并支持移入展开，不足 3 处等高空置槽补齐）、④ 左下角「高需求网格定位」Top 5 卡（每行全宽柔色热力进度底条，5 行等分填满底边且在 1280×800 零裁剪）；打开页面自动选中定位所在六边形（兜底中心基准格 `H150`）而不自动弹窗遮挡地图；右侧地图通过 `@amap/amap-jsapi-loader` 与本机 `frontend/.env.local`（模板见 `frontend/.env.example`，不入库）接入**高德 JS API 2.0**，顶栏将「复位魏都区」精简为**地球仪图标按钮**，右下角放大/缩小（`+ / −`）正上方竖排接入仿高德风格的 `MapBasemapSwitcher.vue` 底图切换器（支持在**素雅规划 `whitesmoke` / 标准地图 `normal` / 卫星影像 + 路网标注 / 纯净路网** 4 套高德官方底图间零重载切换，并与顶栏「图层 ▾」双向同步）与 **`2D / 3D` 高德官方全城 3D 建筑楼块切换按钮**（使用 `AMap.Buildings` `zIndex: 45` 呈现许昌全城高德官方 3D 建筑物白模并置于扁平 2D 六边形热力之上，开启 3D 时平滑倾斜至 `pitch: 56° / rotation: -18°` 且远景自动推进至 16 级近景，并与抽屉内「3D 建筑」复选框双向同步）；网格热力严格区分 `null` 缺失与 `0` 已知零值，左下角高德版权、`AMap.Scale` 公制比例尺与折叠动态图例三层错落零重叠，点击网格/搜索/Top 5 按需弹出极简 `HexGridCalloutPopup.vue` 空间对比浮窗与电线投影；主区底部 `.bottom-analysis-band` 并排放置左侧 `HourlyDemandCurveCard.vue`「24 小时需求曲线」（详见 [D3 学习记录](docs/learning/D3_24小时需求时间曲线.md)）与右侧 `DistrictDemandRadarCard.vue`「时段功能区需求」大视野雷达图卡（放宽列宽并放大五边形半径至 `RADIUS=80`、五轴外侧直接呈现功能区名称与当前时段实时数值、右侧精简为紧凑四时段比例切换条与聚焦时段合计卡），左右两栏顶底严丝合缝对齐 |
| 服务监控（模块二） | `frontend/src/features/service/models/serviceNav.js`、`frontend/src/features/service/models/serviceHourlyCurve.js`、`frontend/src/features/service/models/serviceMap.js`、`frontend/src/features/service/models/serviceLiveStatus.js`、`frontend/src/features/service/models/serviceMonitoringSummary.js`、`frontend/src/features/service/models/serviceRoadNetwork.js`、`frontend/src/features/service/composables/useResizableCard.js`、`frontend/src/features/service/components/ServiceLiveStatusCard.vue`、`frontend/src/features/service/components/ServiceOverviewCard.vue`、`frontend/src/features/service/components/ServiceEfficiencyCard.vue`、`frontend/src/features/service/components/ServiceAlertsCard.vue`、`frontend/src/features/service/components/ServiceStationPopover.vue`、`frontend/src/features/service/components/ServiceHourlyCurveCard.vue`（与需求分析共享 `frontend/src/features/map/components/DemandMapCard.vue`） | 已完成 `unslop` 桌面仪器感视觉重构、全卡片拖拉缩放响应、**S06 多源融合路网速度及服务能力标注**与 **S07 纯道路耗时（不计排队）单站/全区 10 分钟泰森分区、分站 POI 独立控制及纵向图例**接入：双模式顶栏（`09:00 · 上午`、分时路网情景、刷新与「情景数据」标签；固定 `10 分钟` 车程基线）、左侧完整四卡悬浮栏（① `ServiceLiveStatusCard.vue` 实时枪位负荷与入口导视、② `ServiceOverviewCard.vue` 247 站四分类环形图、③ `ServiceEfficiencyCard.vue` 真实 S06 `10 分钟路网覆盖率` 与反向 Dijkstra `平均到站时长 + TTI`、④ `ServiceAlertsCard.vue` 负荷/闭站与真实 `拥堵受限/路网盲区` 点击定位瓶颈路段）、主区共享 `DemandMapCard.vue`（在「服务分区」视图支持「单站泰森 / 全区泰森 / 可重叠范围」三态切换与「站点与POI ▾」折叠抽屉逐站独立控制不同充电站的 `站标 / 泰森 / 本站 5 类 POI 点位`，左下角采用纵向排列图例并支持点选站点状态显隐及按需追加 5 类 POI 图例；在「道路耗时/运行趋势」视图叠加 OSM + CJJ37/许昌治堵 + 高德 POI/TTI 分时拥堵着色路网与点击路段浮卡；可拖拽电话线浮窗 `ServiceStationPopover.vue` 内嵌单站泰森、本站 POI 与叠图对比操作）及底部可调高通栏 `ServiceHourlyCurveCard.vue` |
| 供需、时段、布局与道路规划 | `scripts/lib/road-speed-model.mjs`、`scripts/data/build-road-speed-scenarios.mjs`、`scripts/lib/voronoi-grid.mjs`、`scripts/data/build-service-voronoi-10min.mjs`（参考：`frontend/src/features/planning/`、`backend/core/`、`backend/api/`） | 已基于 `02_研究区基础数据/roads/`（2,987 条 OSM 道路、16,804 节点、28,705 有向边）融合 CJJ37-2012/道交法实施条例、许昌绿波带与商圈老城堵点资料及高德 1,993 POI/225 交通政府设施（GCJ-02→WGS84 纠偏），完成 8 情景路网速度、182 网格 10 分钟有向 OD 覆盖与 247 站服务能力标注生成（`S06_20261124`），并在 `60 m` 精细采样场（`25,022` 点）上以纯驾车耗时（≤ 10 分钟、严格不计排队）通过**共享拓扑弧平滑 + Douglas-Peucker 折线化简**生成零锯齿 8 情景路网泰森多边形，结合 **Marching Squares** 生成每座可用站的光滑 10 分钟可重叠等时圈与 5 档光滑重叠深度面（`S07_20261124`） |
| 充电设施目录与双碳扩展 | 参考：`frontend/src/features/stations/`、`frontend/src/features/carbon/`、`backend/catalog/` | 后续扩展，保留旧版参考 |
| 数据路径入口 | `scripts/lib/source-paths.mjs`、`frontend/vite.config.js`（参考：`backend/source_paths.py`） | 已建立 `Cl资产整理` 受控白名单映射（`boundary`、`pois`、`stations`、`roadSpeeds`、`stationRoadAnnotations`、`serviceVoronoiIndex` 及 8 情景 `serviceVoronoi_<scenario>`）并提供只读 `/api/boundary`、`/api/pois`、`/api/stations`、`/api/road-speeds`、`/api/station-service-annotations` 与 `/api/service-voronoi?scenario=<key>` 接口；Python 端路径映射待后端接入时同步 |
| 质量检查与 AI 产物外置 | `scripts/checks/check-structure.mjs`、`scripts/checks/code-quality.mjs`、`.gitignore` | `npm run quality` 已接入并验证通过；检查报告与 AI 辅助记录外置到 `../ChargeLink_AI/`；`.codex/hooks.json` 参考配置外置保存，仓库内自动 Stop hook 尚未启用 |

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

当前已完成根 `package.json`（workspaces）、`frontend/` Vue 3 + Vite（JavaScript）顶部导航栏、桌面左右两栏（左侧 `GridInfoPanel` 四张独立浮卡：网格概览与 KPI、选中地区数据背景与全局/站数摘要饼图、格内充电站叠放展开卡片、左下角 Top 5 高需求网格定位 + 右侧阔屏「需求地图」卡片与底部 `.bottom-analysis-band` 横向双联分析带：高德标准底图 + 魏都区边界 + `500–800 m` 可调网格与点击高亮 + `1,993` 条五类 POI + `247` 条充电地点 + 图层组织面板 + 按需弹出对比浮窗 + 左 `HourlyDemandCurveCard`「24 小时需求曲线」与右 `DistrictDemandRadarCard`「时段功能区需求」横排雷达图联动），以及 `tests/frontend/` 前端单元测试；尚未新建 Python 后端测试。

## 数据约定

新增数据先放 `D:\jstrae\项目学习\Cl资产整理\99_新数据待整理\主题_YYYYMMDD\`，核对后归类并更新资产清单。原始数据、加工版本与模拟情景分别标记，未知值不填成零。

资产目录已重新分类，不兼容旧 `ChargeLink_Source` 的整套相对路径。不能直接改一个根路径就声称数据接入完成；需要按实际文件建立映射，并验证后端、脚本和网页所需数据。旧项目原读取路径继续保留，本次不修改它。

## 当前变更记录

| 日期 | 功能或任务 | 结构与说明同步 | 验证结果 | 状态 |
| --- | --- | --- | --- | --- |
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