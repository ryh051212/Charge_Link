import test from 'node:test'
import assert from 'node:assert/strict'
import { arrivalDecision, recommend, forecastTransfer } from '../../frontend/src/features/inbox/models/arrivalDecision.js'
import { hasValidRepairReport } from '../../frontend/src/features/service/composables/useMobileCollabState.js'

const source = {
  station: { id: 'a', lat: 34, lng: 113 }, queue: 0,
  bays: [0, 14, 22, 31].map((remainingMinutes, i) => ({
    bayCode: 'DC-0' + (i + 1), kind: 'dc', st: i ? 'charging' : 'idle', remainingMinutes,
  })),
}
const report = { bay_id: 'D01', device_id: 'a' }
test('留站排除故障枪，同类空枪可立即换充，缺候选不虚构站点', () => {
  const result = arrivalDecision(source, [], report)
  assert.equal(result.stay.wait, 14)
  assert.deepEqual(result.candidates, [])
  assert.equal(arrivalDecision(source, [], { bay_id: 'D02' }).stay.wait, 0)
  assert.equal(arrivalDecision({ ...source, queue: 3 }, [], report).stay.wait, 49)
  assert.equal(arrivalDecision({ ...source, bays: source.bays.slice(0, 1) }, [], report).stay.wait, null)
})

test('邻站释放与竞争按预计到达时刻计算', () => {
  const supply = { idle: 1, charging: 2, queue: 0, releases: [{ remainingMinutes: 4 }] }
  const first = forecastTransfer(supply, 5, 0.6, 0, 35)
  assert.deepEqual([first.net, first.risk, first.total], [1.4, 'medium', 5])
  const second = forecastTransfer({ ...supply, releases: [{ remainingMinutes: 16 }, { remainingMinutes: 20 }] }, 4, 0.5, 1, 35)
  assert.deepEqual([second.net, second.risk, second.total], [-0.5, 'high', 20])
  assert.equal(recommend({ wait: 14 }, first), 'transfer')
  assert.equal(recommend({ wait: 14 }, second), 'stay')
  for (const [wait, risk, expected] of [[3,'low','stay'],[4,'low','transfer'],[8,'high','stay'],[9,'high','transfer'],[4,'high','stay']]) {
    assert.equal(recommend({ wait }, { risk, total: 0 }), expected)
  }
})

test('速度回退与预约锁桩只扣一次，定向推送按设备排除', () => {
  const other = { station: { lat: 34 + 1500 / 111320, lng: 113, id: 'b', name: '乙站' }, isOpen: true, loadPct: 0,
    bays: [{ kind: 'dc', st: 'idle' }, { kind: 'dc', st: 'locked' }, { kind: 'ac', st: 'idle' }] }
  const task = { active: true, dispatch_kind: 'ARRIVAL_DECISION', pushed_at: new Date().toISOString(), to_station: '乙站', decision_payload: { transfer: {} } }
  const result = arrivalDecision(source, [other], report, { history: ['a','b'].map(target_device_id => ({ ...task, target_device_id })) })
  const b = result.candidates[0]
  assert.deepEqual([b.idle,b.guided,b.travel_source,b.drive], [1,1,'distance_fallback',5])
  assert.equal(arrivalDecision(source, [other], report, { speedFor: () => 24, traffic: { factor: 2 } }).candidates[0].drive, 10)
})

test('有效修复报告须有新实拍和动作或说明', () => {
  for (const [photo,action,note,time,expected] of [['p','a','','t',true],['p','','n','t',true],['p','a','','',false],[' ','a','n','t',false],['p',' ',' ','t',false]]) {
    assert.equal(hasValidRepairReport({after_photo_urls:[photo],repair_actions:[action],repair_note:note,repair_submitted_at:time}),expected)
  }
})
