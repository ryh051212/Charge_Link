import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  GEOFENCE_LIMIT_M,
  REPAIR_REJECT_TAGS,
  SURVEY_REJECT_TAGS,
  buildFinancePatchFromSurvey,
  evaluateGeofence,
  extractPendingEpcSurveys,
  matchCandidatePlotSurvey,
} from '../../frontend/src/features/sites/models/fieldSurveyReflow.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const readSource = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')
const fileExists = (relative) => fs.existsSync(path.join(root, relative))

// 用布尔断言避免失败时把整份 SFC / YAML 输出到终端。
const expectMatch = (source, pattern, message) => assert.ok(pattern.test(source), message)
const expectCount = (source, pattern, min, message) => {
  const matched = source.match(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))
  assert.ok((matched?.length || 0) >= min, message)
}

const candidateDrawerSource = readSource('frontend/src/features/sites/components/SiteCandidateDrawer.vue')
const leftIslandSource = readSource('frontend/src/features/sites/components/SiteLeftIsland.vue')
const inboxModalsSource = readSource('frontend/src/features/inbox/components/StationInboxModals.vue')
const appSource = readSource('frontend/src/App.vue')

// ---------------------------------------------------------------------------
// 1. 纯模型 fieldSurveyReflow.js
// ---------------------------------------------------------------------------

test('GEOFENCE_LIMIT_M 为 25，evaluateGeofence 严格区分 0 / 25 / 25.1 / null', () => {
  assert.equal(GEOFENCE_LIMIT_M, 25)
  assert.deepEqual(evaluateGeofence(0), { exceeded: false, label: '围栏内' })
  assert.deepEqual(evaluateGeofence(25), { exceeded: false, label: '围栏内' })
  assert.deepEqual(evaluateGeofence(25.1), { exceeded: true, label: '超 25m 围栏' })
  assert.deepEqual(evaluateGeofence(null), { exceeded: false, label: '未上报定位偏移' })
  assert.deepEqual(evaluateGeofence(undefined), { exceeded: false, label: '未上报定位偏移' })
})

test('快捷驳回标签常量与方案契约一致', () => {
  assert.deepEqual(SURVEY_REJECT_TAGS, [
    '误传封面',
    'GPS偏移超25m',
    '入口实拍不清晰',
    '踏勘信息不完整',
  ])
  assert.deepEqual(REPAIR_REJECT_TAGS, [
    '修后实拍不清晰',
    '缺少维修动作',
    '未核验枪位编号',
    '故障尚未排除',
  ])
})

test('buildFinancePatchFromSurvey 保留 0 万元增容费，缺失或 null 不输出覆盖键', () => {
  const zeroSurvey = {
    plot_survey: {
      transformer_dist_m: 18,
      grid_upgrade_difficulty: 'medium',
      grid_upgrade_extra_wan: 0,
      est_dc_bays: 6,
      est_ac_bays: 4,
      property_type: 'commercial',
    },
  }
  const zeroPatch = buildFinancePatchFromSurvey(zeroSurvey)
  assert.equal(zeroPatch.gridUpgradeExtraWan, 0)
  assert.notEqual(zeroPatch.gridUpgradeExtraWan, null)
  assert.equal(zeroPatch.gridUpgradeExtraWan, 0)
  assert.equal(zeroPatch.dcGuns, 6)
  assert.equal(zeroPatch.acGuns, 4)
  assert.equal(zeroPatch.propertyType, 'commercial')
  assert.equal(Object.hasOwn(zeroPatch, 'gridUpgradeExtraWan'), true)

  // 缺失、null、空字符串都必须保持「不覆盖」，不能用 0 兜底。
  const missingPatch = buildFinancePatchFromSurvey({ plot_survey: { transformer_dist_m: 20 } })
  assert.equal(Object.hasOwn(missingPatch, 'gridUpgradeExtraWan'), false)
  assert.equal(Object.hasOwn(missingPatch, 'dcGuns'), false)
  assert.equal(Object.hasOwn(missingPatch, 'propertyType'), false)

  const nullPatch = buildFinancePatchFromSurvey({
    plot_survey: {
      grid_upgrade_extra_wan: null,
      est_dc_bays: null,
      est_ac_bays: '',
      property_type: '',
    },
  })
  assert.equal(Object.hasOwn(nullPatch, 'gridUpgradeExtraWan'), false)
  assert.equal(Object.hasOwn(nullPatch, 'dcGuns'), false)
  assert.equal(Object.hasOwn(nullPatch, 'acGuns'), false)
  assert.equal(Object.hasOwn(nullPatch, 'propertyType'), false)

  const emptyPatch = buildFinancePatchFromSurvey(null)
  assert.equal(Object.hasOwn(emptyPatch, 'gridUpgradeExtraWan'), false)
  const emptySurveyPatch = buildFinancePatchFromSurvey({})
  assert.equal(Object.hasOwn(emptySurveyPatch, 'gridUpgradeExtraWan'), false)
})

test('matchCandidatePlotSurvey 优先按 station_id 匹配，其次按坐标 150m 内匹配', () => {
  const byStation = {
    id: 'amap:C1',
    station_id: 'amap:C1',
    coordinates: [113.85, 34.04],
  }
  const stationSurveys = [
    {
      survey_id: 'SV-STATION',
      task_type: 'candidate_plot',
      station_id: 'amap:C1',
      lng: 114.2,
      lat: 34.5,
      plot_survey: { transformer_dist_m: 30 },
      status: 'SUBMITTED',
    },
    {
      survey_id: 'SV-FAR',
      task_type: 'candidate_plot',
      station_id: 'amap:OTHER',
      lng: 113.9,
      lat: 34.08,
      plot_survey: { transformer_dist_m: 99 },
      status: 'SUBMITTED',
    },
  ]
  const stationHit = matchCandidatePlotSurvey(byStation, stationSurveys)
  assert.ok(stationHit, '应按 station_id 匹配到 candidate_plot 踏勘记录')
  assert.equal(stationHit.survey_id, 'SV-STATION')

  // 无 station_id 时按坐标 150m 内匹配：约 50m 命中，约 1.4km 不命中。
  const byCoords = { id: 'local-1', coordinates: [113.85, 34.04] }
  const coordSurveys = [
    {
      survey_id: 'SV-NEAR',
      task_type: 'candidate_plot',
      station_id: '',
      lng: 113.8505,
      lat: 34.0402,
      plot_survey: { transformer_dist_m: 22 },
      status: 'SUBMITTED',
    },
    {
      survey_id: 'SV-TOO-FAR',
      task_type: 'candidate_plot',
      station_id: '',
      lng: 113.86,
      lat: 34.05,
      plot_survey: { transformer_dist_m: 77 },
      status: 'SUBMITTED',
    },
  ]
  const coordHit = matchCandidatePlotSurvey(byCoords, coordSurveys)
  assert.ok(coordHit, '应按坐标 150m 内匹配到 candidate_plot 踏勘记录')
  assert.equal(coordHit.survey_id, 'SV-NEAR')

  // 超出 150m 或非 candidate_plot 均不匹配。
  assert.ok(!matchCandidatePlotSurvey(byCoords, [coordSurveys[1]]))
  assert.ok(!matchCandidatePlotSurvey(byCoords, [
    { survey_id: 'SV-EPC', task_type: 'epc_quick', station_id: '', lng: 113.85, lat: 34.04, plot_survey: {} },
  ]))
  assert.ok(!matchCandidatePlotSurvey(byCoords, []))
})

test('extractPendingEpcSurveys 仅保留未驳回且未转候选的 epc_quick 记录', () => {
  const surveys = [
    { survey_id: 'E-PENDING', task_type: 'epc_quick', status: 'SUBMITTED' },
    { survey_id: 'E-REJECTED', task_type: 'epc_quick', status: 'REJECTED' },
    { survey_id: 'E-APPROVED', task_type: 'epc_quick', status: 'APPROVED' },
    { survey_id: 'C-PLOT', task_type: 'candidate_plot', status: 'SUBMITTED' },
    { survey_id: 'F-FIELD', task_type: 'FIELD_SUBMIT', status: 'SUBMITTED' },
  ]
  const pendingIds = extractPendingEpcSurveys(surveys).map((item) => item.survey_id)
  assert.ok(pendingIds.includes('E-PENDING'), '待审 epc_quick 应保留')
  assert.ok(!pendingIds.includes('E-REJECTED'), '已驳回 epc_quick 不应保留')
  assert.ok(!pendingIds.includes('E-APPROVED'), '已转候选/已通过的 epc_quick 不应保留')
  assert.ok(!pendingIds.includes('C-PLOT'), 'candidate_plot 不应混入 EPC 速勘待审')
  assert.ok(!pendingIds.includes('F-FIELD'), '普通 FIELD_SUBMIT 不应混入 EPC 速勘待审')
  assert.deepEqual(extractPendingEpcSurveys(null), [])
  assert.deepEqual(extractPendingEpcSurveys([]), [])
})

// ---------------------------------------------------------------------------
// 2. 前端组件静态守护（N6 / N7 / N8 / App.vue）
// ---------------------------------------------------------------------------

test('SiteCandidateDrawer 按需渲染默认折叠的「外业踏勘」栏并可回填财务/配置', () => {
  expectMatch(candidateDrawerSource, /fieldSurveyReflow\.js/, '应引入 fieldSurveyReflow 纯模型')
  expectMatch(candidateDrawerSource, /plotSurvey\s*:\s*\{/, '应声明可选 prop plotSurvey')
  expectMatch(candidateDrawerSource, /['"]apply-plot-survey['"]/, '应声明 apply-plot-survey emit')
  expectMatch(candidateDrawerSource, /v-if="[^"]*plotSurvey/, '仅在存在 plotSurvey 时渲染外业踏勘栏')
  expectMatch(candidateDrawerSource, /外业踏勘/, '应显示「外业踏勘」栏标题')
  expectMatch(candidateDrawerSource, /回填至财务\/配置/, '应提供「回填至财务/配置」按钮')
  expectMatch(candidateDrawerSource, /evaluateGeofence|geofence_exceeded/, '围栏徽标应消费围栏判定结果')
  expectMatch(candidateDrawerSource, /emit\(\s*['"]apply-plot-survey['"]/, '点击回填应 emit apply-plot-survey')
  for (const [pattern, name] of [
    [/transformer_dist_m|箱变距离/, '箱变距离'],
    [/grid_upgrade|增容/, '增容难度/费用'],
    [/est_dc_bays|快慢|车位/, '可划快慢车位'],
    [/property_coop|物业/, '物业配合度'],
    [/site_risks|风险/, '现场风险'],
  ]) {
    expectMatch(candidateDrawerSource, pattern, `应展示 5 项硬核实测：${name}`)
  }
  expectMatch(
    candidateDrawerSource,
    /(?:plotSurvey|survey|field)\w*(?:Open|Expanded|Fold|Collapse)\w*\s*=\s*ref\(\s*false\s*\)/i,
    '外业踏勘栏默认折叠',
  )
})

test('SiteLeftIsland 仅在存在 EPC 速勘时显示默认折叠胶囊并支持转候选点', () => {
  expectMatch(leftIslandSource, /epcQuickSurveys\s*:\s*\{/, '应声明可选 prop epcQuickSurveys')
  expectMatch(leftIslandSource, /['"]promote-epc-survey['"]/, '应声明 promote-epc-survey emit')
  expectMatch(leftIslandSource, /v-if="[^"]*epcQuickSurveys\.length/, '仅 epcQuickSurveys 非空时渲染')
  expectMatch(leftIslandSource, /EPC 速勘待审/, '应显示「EPC 速勘待审」胶囊')
  expectMatch(leftIslandSource, /转候选点/, '应提供「转候选点」按钮')
  expectMatch(leftIslandSource, /emit\(\s*['"]promote-epc-survey['"]/, '点击转候选点应 emit promote-epc-survey')
  expectMatch(
    leftIslandSource,
    /epc\w*(?:Open|Expanded|Fold|Collapse)\w*\s*=\s*ref\(\s*false\s*\)/i,
    'EPC 速勘列表默认折叠',
  )
})

test('StationInboxModals 接入快速驳回标签行并保留 repair_reject_reason 提交', () => {
  expectMatch(inboxModalsSource, /fieldSurveyReflow\.js/, '应引入快捷驳回标签常量')
  expectCount(inboxModalsSource, /REPAIR_REJECT_TAGS/, 2, '维修验收驳回弹层应消费 REPAIR_REJECT_TAGS 标签行')
  expectCount(inboxModalsSource, /SURVEY_REJECT_TAGS/, 2, '勘察/工单驳回弹层应消费 SURVEY_REJECT_TAGS 标签行')
  expectMatch(inboxModalsSource, /repair_reject_reason/, '维修验收驳回仍提交 repair_reject_reason')
  expectMatch(inboxModalsSource, /v-model="[^"]*(?:[Rr]eject|[Rr]eason)[^"]*"/, '应提供驳回原因输入框供标签一键填入')
})

test('App.vue 接入 N6/N7 踏勘联动并按需拉取踏勘记录', () => {
  const overlays = readSource('frontend/src/features/sites/components/SiteWorkspaceOverlays.vue')
  const workspace = readSource('frontend/src/features/sites/composables/useSiteWorkspace.js')
  expectMatch(appSource, /<SiteWorkspaceOverlays\b/, 'App 应挂载选址浮层')
  expectMatch(overlays, /:plot-survey="state\.siteSelectedPlotSurvey"/, '应绑定当前候选点踏勘')
  expectMatch(overlays, /@apply-plot-survey="state\.handleApplyPlotSurvey"/, '应监听踏勘回填')
  expectMatch(overlays, /:epc-quick-surveys="state\.sitePendingEpcSurveys"/, '应绑定待审 EPC 速勘')
  expectMatch(overlays, /@promote-epc-survey="state\.handlePromoteEpcSurvey"/, '应监听速勘转候选点')
  expectMatch(workspace, /gridUpgradeExtraWan/, '回填处理应写入财务假设 gridUpgradeExtraWan')
  expectMatch(workspace, /siteNeedsCollabSurveys = computed\(\(\) => authState\.value === 'authenticated' && activeTab\.value === 'sites'/, '仅登录且进入选址时拉取')
  expectMatch(workspace, /watch\(\[siteNeedsCollabSurveys, regionEpoch\][\s\S]{0,400}await fetchCollabSurveys\(/, '进入选址或切区时应按需拉取踏勘记录')
})

// ---------------------------------------------------------------------------
// 3. Docker 部署底座静态守护
// ---------------------------------------------------------------------------

test('.dockerignore 严格排除密钥、本机依赖与无关目录', () => {
  assert.ok(fileExists('.dockerignore'), '.dockerignore 应存在')
  const source = readSource('.dockerignore')
  for (const pattern of [
    /^\.env/m,
    /^\.venv/m,
    /node_modules/,
    /frontend\/node_modules/,
    /__pycache__/,
    /^\.git\/?$/m,
    /\.pytest_cache/,
    /docs\/learning/,
    /^mobile\/?$/m,
  ]) {
    expectMatch(source, pattern, `.dockerignore 缺少规则：${pattern}`)
  }
})

test('Dockerfile 两阶段构建、非 root 运行并配置 /api/health HEALTHCHECK', () => {
  assert.ok(fileExists('Dockerfile'), 'Dockerfile 应存在')
  const source = readSource('Dockerfile')
  expectMatch(source, /FROM node:20-alpine AS frontend-build/, 'Stage 1 应使用 node:20-alpine')
  expectMatch(source, /npm run build/, 'Stage 1 应构建前端生产包')
  expectMatch(source, /FROM python:3\.12-slim AS runtime/, 'Stage 2 应使用 python:3.12-slim')
  expectMatch(source, /backend\/requirements\.txt/, '应安装 backend/requirements.txt')
  expectMatch(source, /COPY --chown=app:app backend/, '应拷贝 backend/')
  expectMatch(source, /frontend\/dist/, '应拷贝 frontend/dist/')
  expectMatch(source, /EXPOSE\s+8000/, '应暴露 8000 端口')
  expectMatch(source, /HEALTHCHECK[\s\S]{0,500}\/api\/health/, 'HEALTHCHECK 应探活 /api/health')
  const userMatch = source.match(/^USER\s+(\S+)/m)
  assert.ok(userMatch, '应通过 USER 切换到非 root 账号')
  assert.notEqual(userMatch[1].trim().toLowerCase(), 'root', '运行账号不得为 root')
})

test('docker-compose 使用 PostGIS、全部凭据走环境变量且零硬编码密码', () => {
  assert.ok(fileExists('docker-compose.yml'), 'docker-compose.yml 应存在')
  const source = readSource('docker-compose.yml')
  expectMatch(source, /image:\s*postgis\/postgis:16-3\.4-alpine/, '数据库镜像应为 postgis/postgis:16-3.4-alpine')
  for (const key of [
    'ENABLE_OPS_COLLAB',
    'ENABLE_PUBLIC_H5',
    'PUBLIC_H5_BASE_URL',
    'RBAC_USERS_JSON',
  ]) {
    expectMatch(source, new RegExp(key), `compose 应透传环境变量 ${key}`)
  }
  expectMatch(source, /\$\{DB_PASSWORD/, '数据库密码应通过 ${DB_PASSWORD} 注入')
  expectMatch(source, /\$\{ADMIN_PASSWORD/, '管理员密码应通过 ${ADMIN_PASSWORD} 注入')

  const secretLines = source.split(/\r?\n/).filter((line) => {
    if (/^\s*#/.test(line)) return false
    if (!/(?:PASSWORD|SECRET|TOKEN)\s*[:=]/i.test(line)) return false
    return !/\$\{[A-Z0-9_]+/.test(line)
  })
  assert.deepEqual(secretLines, [], `compose 不得出现硬编码密码：${secretLines.join(' | ')}`)
})

test('docker-compose.planning-only.yml 关闭运维协同与公开 H5', () => {
  assert.ok(fileExists('docker-compose.planning-only.yml'), 'docker-compose.planning-only.yml 应存在')
  const source = readSource('docker-compose.planning-only.yml')
  expectMatch(source, /ENABLE_OPS_COLLAB:\s*["']false["']/, '纯规划交付应关闭 ENABLE_OPS_COLLAB')
  expectMatch(source, /ENABLE_PUBLIC_H5:\s*["']false["']/, '纯规划交付应关闭 ENABLE_PUBLIC_H5')
})
