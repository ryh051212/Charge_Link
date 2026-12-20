@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist "build-owner-apk.ps1" (
  echo Missing mobile\build-owner-apk.ps1. No build was started.
  goto failed
)
echo Building ChargeLink owner APK...
set "OWNER_BUILD_START="
for /f %%T in ('powershell.exe -NoProfile -Command "[DateTime]::UtcNow.Ticks"') do set "OWNER_BUILD_START=%%T"
if not defined OWNER_BUILD_START goto failed
powershell.exe -NoProfile -File ".\build-owner-apk.ps1"
if errorlevel 1 goto failed
powershell.exe -NoProfile -Command "$since = [long]$env:OWNER_BUILD_START; $files = Get-ChildItem -LiteralPath '..' -Filter '*.apk' -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTimeUtc.Ticks -ge $since -or $_.CreationTimeUtc.Ticks -ge $since } | Sort-Object LastWriteTimeUtc -Descending; if (!$files) { Write-Warning 'No new APK found inside ChargeLink. Check the build output above for a custom output path or an up-to-date build.'; exit 2 }; foreach ($apk in $files) { Write-Host $apk.FullName; Write-Host 'SHA256:' (Get-FileHash -LiteralPath $apk.FullName -Algorithm SHA256).Hash }"
if errorlevel 1 goto unconfirmed
popd
pause
exit /b 0
:failed
echo Build failed. Check the error above.
:unconfirmed
popd
pause
exit /b 1
