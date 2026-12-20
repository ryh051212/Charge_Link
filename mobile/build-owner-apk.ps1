# 在主仓库中构建 Android 调试版。保留原始底包及之前的调度追踪版。
param(
    [string]$ApkSignerJar = $env:APKSIGNER_JAR,
    [switch]$PublishPreview
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$stage = '.tmp/cl-apk'
if (-not (Test-Path -LiteralPath $stage)) {
    & ./mobile/prepare.ps1
}
if (-not (Select-String -LiteralPath "$stage/src/App.tsx" -Pattern "@/screens/OwnerReports" -Quiet)) {
    throw '工作目录缺少新版入口，请核对移动工程'
}
# 旧工作目录仅对原版聊天组件补丁升级，不覆盖自行编辑过的副本。
$chat = "$stage/src/components/AiChatEntry.tsx"
if ((Get-FileHash -LiteralPath $chat).Hash -eq '74C291210A4AD645BBD1ECF9C9F60F40885FAAA804884DBC3D88BDAB9E20C8CE') {
    git apply "--directory=$stage" "--include=$chat" mobile/workbench.patch
    if ($LASTEXITCODE) { throw '无法应用 AI 对话补丁' }
}
git apply --reverse --check "--directory=$stage" "--include=$chat" mobile/workbench.patch
if ($LASTEXITCODE) { throw 'AI 对话工作副本与补丁不一致，请核对本地编辑' }
# 对已组装源码仅更新本模块；遇到非预期文件时停止，避免覆盖本地编辑。
foreach ($source in Get-ChildItem -LiteralPath 'mobile/src' -Recurse -File) {
    $relative = [IO.Path]::GetRelativePath((Resolve-Path 'mobile/src').Path, $source.FullName)
    $target = Join-Path "$stage/src" $relative
    if (-not (Test-Path -LiteralPath $target)) {
        Copy-Item -LiteralPath $source.FullName -Destination $target
    } elseif ((Get-Content -LiteralPath $source.FullName -Raw) -cne (Get-Content -LiteralPath $target -Raw)) {
        throw "源码与工作副本不一致，请核对 $relative"
    }
}

node --test --test-isolation=none mobile/suggestion-geometry.test.mjs
if ($LASTEXITCODE) { throw '空间重叠测试失败' }
node "$stage/node_modules/typescript/bin/tsc" --project $stage --pretty false
if ($LASTEXITCODE) { throw '移动端类型检查失败' }
node mobile/build.mjs
if ($LASTEXITCODE) { throw '移动端构建失败' }
python mobile/package_apk.py
if ($LASTEXITCODE) { throw '底包或资源校验失败' }

$keystore = Join-Path $HOME '.android/chargelink-preview-debug.keystore'
if (-not $ApkSignerJar) {
    $sdk = @($env:ANDROID_SDK_ROOT, $env:ANDROID_HOME, "$env:LOCALAPPDATA/Android/Sdk")
    $locations = @(foreach ($folder in $sdk) {
        if ($folder) { Join-Path $folder 'build-tools/*/lib/apksigner.jar' }
    })
    $locations += 'D:/C_Moved/Local_wxdevtools/User Data/*/WeappPlugin/*/toolkit/android/lib/apksigner.jar'
    $ApkSignerJar = (Get-ChildItem -Path $locations -File -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
}
if (-not $ApkSignerJar -or -not (Test-Path -LiteralPath $keystore)) { throw '缺少签名工具或原调试证书' }
$output = Join-Path $stage 'ChargeLink-Weidu-AI输入修复版-debug.apk'
if (Test-Path -LiteralPath $output) {
    $output = Join-Path $stage ("ChargeLink-Weidu-AI输入修复版-{0}-debug.apk" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
}
if (Test-Path -LiteralPath $output) { throw "已有同名安装包，请先保留或更名 $output" }
java -jar $ApkSignerJar sign --ks $keystore --ks-key-alias androiddebugkey --ks-pass pass:android --out $output "$stage/unsigned.apk"
if ($LASTEXITCODE) { throw '签名失败' }
$signature = java -jar $ApkSignerJar verify --verbose --print-certs $output
if ($LASTEXITCODE -or -not ($signature -match '47b55027d1748671a9f9485d47028fa20a518d22e546796ed5b1c4fff9f22cce')) {
    throw '签名校验失败或与原包不同'
}
python mobile/package_apk.py $output
if ($LASTEXITCODE) { throw '成品资源校验失败' }
if ($PublishPreview) {
    python -X utf8 mobile/publish_owner_preview.py $output
    if ($LASTEXITCODE) { throw 'APK 已生成，独立预览目录更新失败' }
}
Write-Output (Resolve-Path -LiteralPath $output).Path
