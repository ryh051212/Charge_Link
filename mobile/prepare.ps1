# 从主仓库执行，只在空的新目录中组装移动端，保留相邻工程的未提交修改。
param([ValidatePattern('^cl-apk(-[a-z0-9]+)?$')][string]$Folder = 'cl-apk')
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path '../ChargeLink_AI/mobile-liquid-glass').Path
$stage = ".tmp/$Folder"
if (Test-Path -LiteralPath $stage) { throw "目录已存在，请使用新的工作目录 $stage" }
New-Item -ItemType Directory -Path $stage | Out-Null
foreach ($name in 'src','public','package.json','index.html','tsconfig.json') {
    Copy-Item -LiteralPath (Join-Path $source $name) -Destination $stage -Recurse
}
git apply --check "--directory=$stage" mobile/workbench.patch
if ($LASTEXITCODE -ne 0) { throw '移动源码已变化，请先核对差异' }
git apply "--directory=$stage" mobile/workbench.patch
if ($LASTEXITCODE -ne 0) { throw '未能应用工作台修改' }
foreach ($file in Get-ChildItem -LiteralPath 'mobile/src' -Recurse -File) {
    $relative = $file.FullName.Substring((Resolve-Path 'mobile/src').Path.Length + 1)
    $target = Join-Path "$stage/src" $relative
    if (Test-Path -LiteralPath $target) { throw "新增文件已存在 $relative" }
    Copy-Item -LiteralPath $file.FullName -Destination $target
}
$entry = Join-Path $stage 'src/App.tsx'
$code = Get-Content -LiteralPath $entry -Raw -Encoding utf8
$old = "import { Screen06Vehicle, Screen07Crowd, Screen08Dispatch, ScreenFaultDrafts } from '@/screens/ExtendedScreens'"
if (-not $code.Contains($old)) { throw '移动端上报入口已修改，请核对 App.tsx' }
$imports = "import { Screen06Vehicle, Screen08Dispatch, ScreenFaultDrafts } from '@/screens/ExtendedScreens'`nimport { Screen07Crowd } from '@/screens/OwnerReports'"
[IO.File]::WriteAllText((Resolve-Path $entry).Path, $code.Replace($old, $imports), [Text.UTF8Encoding]::new($false))
New-Item -ItemType Junction -Path "$stage/node_modules" -Target (Join-Path $source 'node_modules') | Out-Null
