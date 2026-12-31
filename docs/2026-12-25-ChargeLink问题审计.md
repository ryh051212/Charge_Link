# ChargeLink 当前问题审计

记录日期为 2026-12-25。审计对象为 D 盘主仓库的 `correct2` 工作区，包含当时已有的未提交改动。本文汇总桌面切页、资源与性能、需求分析、服务分析和新增选址的核验结果，作为后续逐项复验的依据。

```text
① 用户切换页签、时段或快慢充通道
   → useAppAuthSession.js 更新 activeTab 和路由，App.vue 挂载对应侧栏
   ├─ 页面脚本不可用 → 路由已切换，侧栏可能空白
   └─ 页面脚本可用 → 侧栏渲染，中心地图随页签调整图层
      ↓
② 对应页签请求路网矩阵和地图资产
   ├─ 请求完成 → 将网格需求、站点容量和车程交给双通道 E2SFCA
   └─ 快速切走 → 前端取消该页的在途请求，再进入时可能重新发起
      ↓
③ twoStepAccess.js 计算网格保障率、快慢充缺口和站点分配负荷
   ├─ 服务分析 → 站点负荷进入排队估算
   └─ 新增选址 → 候选站按可达性、容量和约束计算边际收益及推荐顺序
```

## 一、内部算法

### 1. 单通道选址混用快慢充总需求

**已复现，会改变推荐站。** 选址切到「直流快充」后，E2SFCA 返回快充保障率，求解入口仍传入网格总需求。一个总需求 100 辆、快充需求 40 辆、现有快充服务 20 辆的网格，快充保障率为 50%，缺口应为 `40 × (1 − 50%) = 20` 辆。前端本地评估算出 50 辆，API 同时发出 `demand=100`、`baseline_satisfaction=0.5`、`dc_gap=20`，后端按总需求重算并将快充缺口放大至 50 辆。

双候选样例中，A 站对应上述网格，B 站可补另一个网格的 30 辆快充缺口，最多建设一站。当前后端选 A 并报补 50 辆，按快充需求统一口径后选 B 并报补 30 辆。交流慢充走同一条求解链，也需要对称复验。

代码位置为 [页面需求输入](../frontend/src/features/sites/composables/useSiteWorkspace.js#L379)、[前端分区缺口](../frontend/src/features/sites/models/siteSelection.js#L935)、[API 载荷](../frontend/src/features/sites/api/sitingApi.js#L45)和[后端缺口计算](../backend/planning/siting.py#L158)。

### 2. 网格保障率与站点排队使用不同的需求分配结果

**已用双站样例复现。** 网格的保障率按站点容量与加权需求计算。站点的分配负荷按车程权重拆分，分配时没有使用站点容量。100 辆快充需求到两站均为 2 分钟，大站可承接 100 辆、小站可承接 10 辆。当前给两站各分 50 辆，分别得到 50% 和 500% 负荷，同时给出网格已服务 100 辆。服务页用分配负荷进一步估算排队，容量差异较大时可能放大小站过载。

代码位置为 [站点分流及负荷](../frontend/src/features/service/models/twoStepAccess.js#L464)、[网格保障率](../frontend/src/features/service/models/twoStepAccess.js#L515)和[排队估算](../frontend/src/features/service/models/serviceQueueModel.js#L38)。

### 3. 快慢充单通道盲区在分区汇总和选址收益中的归类不一致

**已复现。** 快充缺 40 辆、慢充全部满足的网格，可达慢充站，综合分型为 G1。分区汇总按「是否存在任一可达在服通道」得到盲区缺口 0 辆、能力缺口 40 辆。选址 API 发送由 G1 推出的 `is_blind=true`，后端将同一笔 40 辆全部计入补盲收益。这会影响方案对比和报告中的补盲、扩容归因。

代码位置为 [综合分型与缺口汇总](../frontend/src/features/service/models/twoStepAccess.js#L873)、[选址载荷中的盲区标记](../frontend/src/features/sites/api/sitingApi.js#L60)和[收益拆分](../backend/planning/siting.py#L354)。

### 4. 路网矩阵部分匹配时，未匹配网格会被判成盲区

**边界已复现，实际资产是否错配待核验。** `hasMatchingGridRoutes()` 只要求至少一个网格 ID 匹配。两格样例中，矩阵只含一格，校验仍通过，另一格的 100 辆需求被判成 G1 盲区。缺少矩阵行本身无法区分数据版本错配、网格未吸附和确实没有可达站。该问题可能影响需求、服务和选址三个模块。复验需要同时覆盖合法的稀疏矩阵和混入其他版本网格的矩阵。

代码位置为 [矩阵匹配规则](../frontend/src/features/service/models/twoStepAccess.js#L135)、[空车程行处理](../frontend/src/features/service/models/twoStepAccess.js#L390)和[路网矩阵响应](../scripts/cli/eval-site-point.mjs#L17)。

### 5. What-If 的高需求门槛与车主规模口径发生变化

**已复现两处。**

- 需求翻倍时，综合需求 P75 固定在基线的 62.5，快充 P75 从 37.5 升到 75，慢充 P75 从 25 升到 50。综合 G 分型同时读取各通道的分型，因此「由达标转红」会受通道门槛变化影响。
- EV 倍率固定为 1.0、公共桩依赖系数单独调到 1.3 时，某格的公共充电需求从 100 变成 130 辆，估算车主规模也从 200 变成了 260 辆。两者使用了同一个组合倍率，公共桩使用倾向被计入车主规模。当前核验覆盖模型字段。

代码位置为 [推演倍率与车主规模](../frontend/src/features/map/models/demandScenario.js#L172)、[基线门槛传递](../frontend/src/features/map/models/demandScenario.js#L267)和[快慢充分位数](../frontend/src/features/service/models/twoStepAccess.js#L822)。

### 6. 候选容量缺失和有限容量求解边界

- **候选站容量全部缺失。** 后端可以退到可达缺口全额消减。一个缺口 80 辆的样例中，容量未知的候选站获得了 80 辆收益。只要候选集中已有明确的有限容量，缺容量候选会走剔除分支，两种情况下缺失值的含义不同。 [有限容量开关](../backend/planning/siting.py#L231) · [边际消减](../backend/planning/siting.py#L433)
- **候选站使用有限容量。** 精确求解入口直接返回贪心可行解。样例中 `optimal=false`、搜索节点为 0，后端方法名仍为 `exact_branch_and_bound`。桌面底栏已有未证明最优的提示，方案和接口验收仍须以 `optimal` 为准。 [后端求解分支](../backend/planning/siting.py#L882) · [底栏提示](../frontend/src/features/sites/components/SiteBottomDock.vue#L1119)

## 二、性能、切屏与资源

### 1. 路网矩阵是主要等待项

**实际服务已测。** 魏都区工作日早高峰的 `/api/site-selection/station-travel` 同情景请求约 4.6–5.3 秒，原始响应约 1.02 MB。桌面快速切页过程中同区同情景共请求 10 次，其中 9 次在浏览器端被取消。

需求、服务和选址分别管理矩阵请求。服务页切走会取消请求并清空矩阵，需求页的缓存只能在成功返回后命中，三个模块之间没有共享同一在途结果。后端通过单个工作进程串行等待结果，每个请求对符合时段条件的营业站分别运行反向 Dijkstra，再扫网格生成矩阵。这条链路耗时会让面板先出现，等矩阵返回后再补充路网供需结果。

代码位置为 [服务页加载](../frontend/src/features/service/composables/useServiceStationLoads.js#L6)、[需求页加载](../frontend/src/features/map/composables/useDemandTwoStepAccess.js#L125)、[选址页加载](../frontend/src/features/sites/composables/useSiteWorkspace.js#L240)、[后端工作进程](../backend/planning/site_eval.py#L140)和[路网重算](../scripts/cli/eval-site-point.mjs#L17)。

### 2. 页面脚本失败时侧栏缺少清晰提示

**受控阻断已复现。** 阻断需求页 JS 后，地址和地图都完成切换，需求侧栏未出现，浏览器报告 `Failed to fetch dynamically imported module`。恢复资源后再次进入，侧栏可以显示。正常切页中该脚本成功加载。

另向生产服务请求一个不存在的 `/assets/*.js`，实际返回 `200 text/html`，内容为 SPA 首页。若旧页面在重新构建后仍请求旧文件名，会收到错误的资源类型。这条静态资源回退路径已验证，用户现场是否发生了这种旧资源请求尚待现场记录确认。

代码位置为 [异步页面定义](../frontend/src/App.vue#L23)和[生产静态资源回退](../backend/main.py#L200)。

### 3. 首次进页和首次进 3D 有明确的加载成本

下表为隔离桌面 Chrome 在本机生产构建中的一轮结果。需求、服务和运维的数字是侧栏或工作区节点出现的时间，3D 数字是画布出现的时间。

| 操作 | 首次进入 | 再次进入 |
| --- | ---: | ---: |
| 需求分析侧栏 | 126 ms | 50 ms |
| 服务分析侧栏 | 553 ms | 32 ms |
| 运维协同工作区 | 324 ms | — |
| 3D 画布 | 约 1.44 s | — |

首次服务切换和地图初始化有时间重叠，测到主线程长任务。3D 的街景与车辆模型请求返回 200。浏览器切到后台后切回，正常测试中未出现持续白屏。构建中入口 JS 约 779 kB，MapLibre 约 1,068 kB，Three.js 约 605 kB，以上体积均为压缩传输前的构建产物大小。

## 三、当前报错与质量检查

### 1. 服务站抽屉漏掉估算来源

**正式测试已失败。** 模型仍返回「全区均值估算（待加载路网矩阵）」，排队卡片只渲染详情正文，遗漏了估算来源。矩阵不可用时会显示估算负荷和排队量，用户无法从卡片辨认这些结果的依据。 [抽屉模板](../frontend/src/features/service/components/ServiceStationDrawer.vue#L928) · [失败测试](../tests/frontend/service-station-load.test.mjs#L171)

### 2. 运行与构建中的其余告警

- 快速切屏实测期间，临时后端记录了 Windows `ConnectionResetError [WinError 10054]`。正常浏览器记录未观察到对应的 HTTP 500。
- Vite 构建通过，同时报告大分包，以及 `useStaffRoster.js`、`useMobileCollabState.js` 同时被静态和动态导入，动态导入对这两个模块没有单独分包。
- 测试运行记录了 Vue 生命周期调用位置、无效 `watch` 来源以及 Starlette 测试客户端依赖弃用告警。
- 归档时的 `git diff --check` 还发现服务站抽屉现有改动中有一处行尾空白。 [对应位置](../frontend/src/features/service/components/ServiceStationDrawer.vue#L939)

### 3. 验证结果与范围

| 项目 | 审计结果 |
| --- | --- |
| 完整质量检查 | 结构引用 696 项通过，Vite 生产构建通过，前端 405 通过、1 失败，后端 256 通过、零跳过 |
| 算法专项回归 | 前端 20 项、后端选址 19 项通过。本文的单独反例直接运行生产模型和后端求解函数 |
| 本机接口 | 现有 8000 后端和 5173 代理健康检查返回 200，PostGIS 已连通。抽查魏都区和龙子湖的核心资产返回 200 |
| 桌面浏览器 | 验证三个分析页与运维协同台的切换，记录快速切页和受控脚本失败。3D 覆盖画布出现与部分模型响应，逐图层实景验收待执行 |

本机审计时生成的 [质量报告](../.code-quality/switch-audit/reports/code-quality/report.json)、[正常切页记录](../.code-quality/switch-audit/browser-production.json)和[受控阻断记录](../.code-quality/switch-audit/browser-blocked.json)保存在仓库忽略目录内。表内数字为审计时记录。

## 四、修复与复验顺序

1. **先修单通道选址口径和缺口归类。** 快充样例的缺口应为 20 辆，双候选样例应选 B 补 30 辆。前端预览、后端结果和方案报告应使用同一通道、同一需求量及相同的盲区分类。同步保留未知容量、零容量和有限容量的独立样例。
2. **再校验站点分配与网格服务量。** 用同车程、不同容量的双站样例对照网格结果、站点负荷和排队。用部分匹配矩阵样例验证未配对网格状态。What-If 分别验收总量与快慢充 P75，以及 EV 倍率和公共桩依赖系数的作用。
3. **处理矩阵计算与切页重复工作。** 对同研究区、资产版本和时段实测请求次数、取消后重进和矩阵回填时间。覆盖切地区和切时段，核对旧请求的响应归属。
4. **收尾静态资源和服务抽屉回归。** 复验缺失 JS 的响应类型、页面加载失败后的可见提示，以及矩阵暂缺时的估算来源，再跑项目全量质量检查和桌面切页。
