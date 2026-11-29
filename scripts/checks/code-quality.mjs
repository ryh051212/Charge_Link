import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const projectRoot = fileURLToPath(new URL('../../', import.meta.url))

// 质量报告默认输出到项目外的 ChargeLink_AI 目录，避免 AI/工具检查产物留在项目仓库中。
function resolveAiReportPath(root) {
  const aiRoot = process.env.CHARGELINK_AI_DIR
    ? path.resolve(process.env.CHARGELINK_AI_DIR)
    : path.resolve(root, '../ChargeLink_AI')
  return path.join(aiRoot, 'reports/code-quality/report.json')
}

// 借助 Git 索引列出源码快照，自动排除 node_modules、dist 与外置 AI 目录。
export function sourceSnapshot(root) {
  const result = spawnSync('git', [
    'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    'frontend', 'backend', 'tests', 'scripts', 'package.json', 'package-lock.json', 'pytest.ini',
    'frontend/package.json', 'frontend/vite.config.js', 'AGENTS.md',
  ], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })

  if (result.error || result.status !== 0) {
    throw new Error(`无法读取 Git 源码清单：${result.error?.message || result.stderr}`)
  }

  const files = {}
  const names = [...new Set(result.stdout.split('\0').filter(Boolean))].sort()
  for (const name of names) {
    if (!/\.(js|mjs|cjs|vue|css|html|py|sql|json)$/.test(name) && name !== 'AGENTS.md') continue
    const absolute = path.join(root, name)
    files[name] = fs.existsSync(absolute)
      ? createHash('sha256').update(fs.readFileSync(absolute)).digest('hex')
      : 'deleted'
  }
  return files
}

// 先写临时文件再原子替换，避免中途失败留下残缺的 JSON。
export function writeJson(destination, value) {
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  const temporary = `${destination}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`)
    fs.renameSync(temporary, destination)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}

export function runChecks(root, changedFiles) {
  const tasks = [
    { name: '项目结构', args: ['scripts/checks/check-structure.mjs'] },
    { name: '生产构建', args: [path.join(root, 'node_modules/vite/bin/vite.js'), 'build'], cwd: path.join(root, 'frontend') },
  ]

  const frontendTestDir = path.join(root, 'tests/frontend')
  if (fs.existsSync(frontendTestDir)) {
    const frontendTests = fs.readdirSync(frontendTestDir)
      .filter(name => name.endsWith('.test.mjs'))
      .sort()
      .map(name => `tests/frontend/${name}`)
    if (frontendTests.length) {
      tasks.push({ name: '前端测试', args: ['--test', ...frontendTests] })
    }
  }

  // 后端测试使用 backend/.venv 中的 Python；虚拟环境缺失时如实记为失败，不跳过。
  if (fs.existsSync(path.join(root, 'tests/backend'))) {
    tasks.push({
      name: '后端测试',
      command: path.join(root, 'backend/.venv/Scripts/python.exe'),
      args: ['-m', 'pytest', '-q'],
    })
  }

  const checks = []
  for (const task of tasks) {
    const started = Date.now()
    const result = spawnSync(task.command || process.execPath, task.args, {
      cwd: task.cwd || root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    })
    const output = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join('\n')
    checks.push({
      name: task.name,
      passed: !result.error && result.status === 0,
      exitCode: result.status,
      durationMs: Date.now() - started,
      output,
    })
  }

  const reportPath = resolveAiReportPath(root)
  const report = {
    checkedAt: new Date().toISOString(),
    passed: checks.every(check => check.passed),
    changedFiles,
    checks,
    review: '自动检查不能判断全部可读性与业务语义；请按 AGENTS.md 复查实际改动。',
  }
  writeJson(reportPath, report)
  return { report, reportPath }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { report, reportPath } = runChecks(projectRoot, Object.keys(sourceSnapshot(projectRoot)))
    for (const check of report.checks) {
      console.log(`${check.passed ? '通过' : '失败'}：${check.name}`)
      if (!check.passed) console.error(check.output.slice(-8000))
    }
    console.log(`检查报告：${reportPath}`)
    process.exitCode = report.passed ? 0 : 1
  } catch (error) {
    console.error(`代码检查未完成：${error.message}`)
    process.exitCode = 1
  }
}
