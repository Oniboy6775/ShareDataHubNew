param(
  [Parameter(Mandatory)][string]$Jdk,
  [Parameter(Mandatory)][string]$BuildTools,
  [Parameter(Mandatory)][string]$Platform,
  [switch]$FirstRelease
)
$ErrorActionPreference = 'Stop'
$work = Join-Path $env:TEMP ("sharedatahub-apk-" + [guid]::NewGuid())
$assets = Join-Path $PSScriptRoot '../frontend/public'
$keys = Join-Path $env:LOCALAPPDATA 'ShareDataHub\Signing'
$store = Join-Path $keys 'release.p12'
$credential = Join-Path $keys 'password.dpapi'
$jar = Join-Path $Platform 'android.jar'
function Invoke-AndroidTool([string]$exe) {
  & $exe @args
  if ($LASTEXITCODE -ne 0) { throw "$exe failed ($LASTEXITCODE)" }
}
New-Item -ItemType Directory -Path "$work/res/drawable-nodpi", "$work/classes", "$work/dex" | Out-Null
Copy-Item "$assets/android-chrome-512x512.png" "$work/res/drawable-nodpi/logo.png"
Push-Location $work
try {
  Invoke-AndroidTool "$BuildTools/aapt2.exe" compile --dir res -o resources.zip
  Invoke-AndroidTool "$BuildTools/aapt2.exe" link -o base.apk -I $jar --manifest "$PSScriptRoot/AndroidManifest.xml" resources.zip
  Invoke-AndroidTool "$Jdk/bin/javac.exe" --release 8 -classpath $jar -d classes "$PSScriptRoot/MainActivity.java"
  Invoke-AndroidTool "$Jdk/bin/jar.exe" cf classes.jar -C classes .
  Invoke-AndroidTool "$Jdk/bin/java.exe" -cp "$BuildTools/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 26 --lib $jar --output dex classes.jar
  Invoke-AndroidTool "$Jdk/bin/jar.exe" uf base.apk -C dex classes.dex
  Invoke-AndroidTool "$BuildTools/zipalign.exe" -f 4 base.apk aligned.apk
  if ($FirstRelease) {
    if (Test-Path $store) { throw 'Signing identity exists. Omit -FirstRelease.' }
    New-Item -ItemType Directory -Path $keys -Force | Out-Null
    if (!(Test-Path $credential)) {
      $bytes = New-Object byte[] 32
      [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
      ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force | ConvertFrom-SecureString | Set-Content $credential
    }
  }
  $secret = Get-Content $credential | ConvertTo-SecureString
  $env:SDH_SIGN_PASS = [Net.NetworkCredential]::new('', $secret).Password
  if ($FirstRelease) {
    Invoke-AndroidTool "$Jdk/bin/keytool.exe" -genkeypair -alias sharedatahub -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=ShareDataHub' -storetype PKCS12 -keystore $store '-storepass:env' SDH_SIGN_PASS
  }
  Invoke-AndroidTool "$Jdk/bin/java.exe" -jar "$BuildTools/lib/apksigner.jar" sign --ks $store --ks-pass env:SDH_SIGN_PASS --out ShareDataHub.apk aligned.apk
  Invoke-AndroidTool "$Jdk/bin/java.exe" -jar "$BuildTools/lib/apksigner.jar" verify --verbose --print-certs ShareDataHub.apk
  Invoke-AndroidTool "$BuildTools/aapt.exe" dump badging ShareDataHub.apk | Select-String 'package:|application-label:|launchable-activity:'
  New-Item -ItemType Directory -Path "$assets/downloads" -Force | Out-Null
  Copy-Item ShareDataHub.apk "$assets/downloads/ShareDataHub.apk"
} finally {
  Remove-Item Env:SDH_SIGN_PASS -ErrorAction SilentlyContinue
  Pop-Location
}
