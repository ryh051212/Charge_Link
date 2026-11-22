import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const errors = []

// 递归收集指定目录中需要检查的源码文件；目录尚未创建时返回空数组。
function filesIn(relative) {
  const fullPath = path.join(root, relative)
  if (!fs.existsSync(fullPath)) return []

  const files = []
  const entries = fs.readdirSync(fullPath, { withFileTypes: true })
  for (const entry of entries) {
    const name = path.posix.join(relative, entry.name)
    if (entry.isDirectory()) {
      files.push(...filesIn(name))
    } else if (/\.(vue|js|mjs|css)$/.test(name)) {
      files.push(name)
    }
  }
  return files
}

let checked = 0
for (const file of ['frontend/src', 'tests/frontend', 'scripts'].flatMap(filesIn)) {
  const text = fs.readFileSync(path.join(root, file), 'utf8')
  const references = [...text.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?)(['"])(\.{1,2}\/[^'"]+)\1/g)]
  for (const match of references) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[2].split('?')[0]))
    checked++
    if (!fs.existsSync(path.join(root, target))) {
      errors.push(`${file}: unresolved import ${match[2]}`)
    }
  }

  // 动态路径仅验证首次插值前的固定目录前缀，避免误报运行时拼接路径。
  for (const match of text.matchAll(/new URL\(\s*(['"`])(\.{1,2}\/.*?)\1\s*,\s*import\.meta\.url/gs)) {
    const relative = match[2].split('${')[0]
    const target = path.resolve(root, path.dirname(file), relative)
    checked++
    if (!fs.existsSync(target)) {
      errors.push(`${file}: unresolved URL prefix ${relative}`)
    }
  }
}

if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else {
  console.log(`PASS ${checked} relative imports and file URL references.`)
}
