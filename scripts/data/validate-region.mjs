import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatValidationReport, validateRegionInputDir } from '../lib/region-validator.mjs'

// 外部研究区数据包体检 CLI：
// 用法：node scripts/data/validate-region.mjs --input-dir <目录> [--region-id <id>] [--name <名称>] [--json]

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (!next || next.startsWith('--')) {
      args[key] = true
    } else {
      args[key] = next
      i += 1
    }
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args['input-dir']) {
    console.error('用法：node scripts/data/validate-region.mjs --input-dir <外部数据包目录> [--region-id <id>] [--name <名称>] [--json]')
    process.exitCode = 1
    return
  }

  const result = validateRegionInputDir(args['input-dir'], {
    regionId: args['region-id'],
    regionName: args.name,
    city: args.city,
    district: args.district,
    evTotalVehicles: args['ev-vehicles'] ? Number(args['ev-vehicles']) : undefined,
    analysisGridSideM: args['grid-side'] ? Number(args['grid-side']) : undefined,
    voronoiCellSizeM: args['voronoi-cell'] ? Number(args['voronoi-cell']) : undefined,
    maxCandidates: args['max-candidates'] ? Number(args['max-candidates']) : undefined,
  })

  if (args.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(formatValidationReport(result))
  }
  if (!result.ok) {
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
