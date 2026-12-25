[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Apk,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$SignerSha256,
    [Parameter(Mandatory)][ValidateRange(1, 2100000000)][int]$VersionCode,
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$')][string]$VersionName,
    [string]$BuildTools = $(if ($env:ANDROID_HOME) { Join-Path $env:ANDROID_HOME 'build-tools/36.0.0' }
        else { Join-Path $env:LOCALAPPDATA 'Android/Sdk/build-tools/36.0.0' }),
    [string]$Objdump,
    [string]$ApkAnalyzer
)

function Assert-GoogleResources($Resources, [string]$SignerSha1) {
    $configFile = Join-Path $PSScriptRoot 'android/app/src/release/google-services.json'
    if (!(Test-Path -LiteralPath $configFile -PathType Leaf)) { throw 'Missing production Android Firebase registration.' }
    try { $config = Get-Content -Raw -LiteralPath $configFile | ConvertFrom-Json -ErrorAction Stop }
    catch { throw 'Invalid Android Firebase registration.' }
    $id = 'app.hexigrid.mobile'
    $client = @($config.client | Where-Object { $_.client_info.android_client_info.package_name -ceq $id })
    if ($client.Count -ne 1 -or $config.project_info.project_id -cne 'hexigrid' -or
        $config.project_info.project_number -ne '1007956777224' -or
        $client[0].client_info.mobilesdk_app_id -cnotmatch '^1:1007956777224:android:[a-f0-9]+$') {
        throw 'Expected a single production Android app in the HexiGrid Firebase project.'
    }
    $client = $client[0]
    $oauthPattern = '^1007956777224-[a-z0-9]+\.apps\.googleusercontent\.com$'
    $android = $client.oauth_client | Where-Object {
        $_.client_type -eq 1 -and $_.client_id -cmatch $oauthPattern -and
        $_.android_info.package_name -ceq $id -and ($_.android_info.certificate_hash -replace ':','') -eq $SignerSha1
    }
    $web = $client.oauth_client | Where-Object client_type -eq 3 | Select-Object -First 1
    if (!$android -or $web.client_id -cnotmatch $oauthPattern) {
        throw 'Production OAuth registration must include the APK signer and the project web client.'
    }
    $expected = @{
        project_id = $config.project_info.project_id
        gcm_defaultSenderId = $config.project_info.project_number
        google_app_id = $client.client_info.mobilesdk_app_id
        google_api_key = ($client.api_key | Where-Object current_key | Select-Object -First 1).current_key
        default_web_client_id = $web.client_id
    }
    foreach ($name in $expected.Keys) {
        $item = @($Resources | Select-String "resource 0x[0-9a-f]+ string/$name\s*$" -Context 0,1)
        if (!$expected[$name] -or $item.Count -ne 1 -or
            $item[0].Context.PostContext[0].Trim() -cne ('() "' + $expected[$name] + '"')) {
            throw "The APK is missing the production Firebase value for $name."
        }
    }
}

function Assert-GoogleBridge([string]$Tool, [string]$Path) {
    $activity = & $Tool dex code --class app.hexigrid.mobile.MainActivity --method 'onCreate(Landroid/os/Bundle;)V' $Path
    if ($LASTEXITCODE -or ($activity -join ' ') -notmatch 'const-class (\w+), Lapp/hexigrid/mobile/GoogleAccountPlugin;\s+invoke-virtual \{p0, \1\}, [^ ]+->registerPlugin\(') {
        throw 'MainActivity must register the native Google account plugin.'
    }
    $plugin = & $Tool dex code --class app.hexigrid.mobile.GoogleAccountPlugin $Path
    if ($LASTEXITCODE -or !($plugin -match 'name = "HexiGoogleAccount"') -or
        !($plugin -match '"https://www.googleapis.com/auth/drive.appdata"') -or
        !($plugin -match '"https://www.googleapis.com/auth/gmail.send"')) {
        throw 'Missing native Google identity, Drive app-data or iLands wake scope.'
    }
    foreach ($method in 'status','signIn','signOut','workspaceKey','idToken','authorizeDrive','authorizeGmail') {
        if (($plugin -join ' ') -notmatch "\.method public (?:declared-synchronized )?$method\(Lcom/getcapacitor/PluginCall;\)V\s+\.registers \d+\s+\.annotation runtime Lcom/getcapacitor/PluginMethod;") {
            throw "Missing Google bridge method $method."
        }
    }
}

function Assert-GoogleAssets($Archive) {
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try {
        foreach ($name in 'auth-ui.js','google-backup.js','vendor/firebase-google.js','google-workspace-backup.mjs','standalone-runtime.js') {
            $inputStream = $Archive.GetEntry("assets/public/$name").Open()
            try { $digest = [BitConverter]::ToString($sha256.ComputeHash($inputStream)).Replace('-', '') }
            finally { $inputStream.Dispose() }
            if ($digest -ne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot "../public/$name") -Algorithm SHA256).Hash) {
                throw "Stale Android account asset $name. Run npm run sync again."
            }
        }
    } finally { $sha256.Dispose() }
    $reader = [IO.StreamReader]::new($Archive.GetEntry('assets/public/index.html').Open())
    try { $html = $reader.ReadToEnd() } finally { $reader.Dispose() }
    if ($html -notmatch 'id="authGoogle"' -or $html -notmatch 'id="authKeepLocal"' -or
        $html -notmatch '(?s)src="/vendor/firebase-google.js".*src="/standalone-runtime.js".*src="/android-start.js".*src="/auth-ui.js".*src="/google-backup.js"') {
        throw 'The Android shell is missing the Google sign-in controls or scripts.'
    }
    $reader = [IO.StreamReader]::new($Archive.GetEntry('assets/public/vendor/firebase-google.js').Open())
    try { $vendor = $reader.ReadToEnd() } finally { $reader.Dispose() }
    foreach ($binding in 'HexiGoogleAccount','authorizeDrive','workspaceKey','driveRange') {
        if (!$vendor.Contains($binding)) { throw "Missing Android Google binding $binding in the web bundle." }
    }
}

function Assert-NativePageAlignment($Archive, [string]$Tool, [string]$BuildToolsDirectory) {
    $libraries = @($Archive.Entries | Where-Object { $_.FullName -match '^lib/(arm64-v8a|x86_64)/[^/]+\.so$' })
    foreach ($abi in 'arm64-v8a', 'x86_64') {
        foreach ($name in 'libgojni.so', 'libtailscale.so') {
            if (!$Archive.GetEntry("lib/$abi/$name")) { throw "Missing Phone Link library for $abi ($name)." }
        }
    }
    if (!$Tool) {
        $sdk = Split-Path (Split-Path (Get-Item -LiteralPath $BuildToolsDirectory).FullName -Parent) -Parent
        $ndk = Join-Path $sdk 'ndk'
        $Tool = Get-ChildItem -LiteralPath $ndk -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } |
            Sort-Object { [version]$_.Name } -Descending |
            ForEach-Object { Join-Path $_.FullName 'toolchains/llvm/prebuilt/windows-x86_64/bin/llvm-objdump.exe' } |
            Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
            Select-Object -First 1
    }
    if (!$Tool -or !(Test-Path -LiteralPath $Tool -PathType Leaf)) {
        throw 'Install the Android NDK or supply -Objdump with the path to llvm-objdump.exe.'
    }

    $tempLibrary = Join-Path ([IO.Path]::GetTempPath()) ("hexigrid-audit-$([guid]::NewGuid().ToString('N')).so")
    foreach ($library in $libraries) {
        try {
            [IO.Compression.ZipFileExtensions]::ExtractToFile($library, $tempLibrary)
            $programHeaders = & $Tool -p $tempLibrary
            if ($LASTEXITCODE -ne 0) { throw "Could not inspect the ELF program headers for $($library.FullName)." }
            $loads = @($programHeaders | Where-Object { $_ -match '^\s*LOAD\s' })
            if (!$loads.Count) { throw "No ELF load segments were found in $($library.FullName)." }
            foreach ($load in $loads) {
                if ($load -notmatch '\balign 2\*\*(\d+)\s*$' -or [int]$Matches[1] -lt 14) {
                    throw "$($library.FullName) has a load segment below 16 KiB alignment."
                }
            }
        } finally {
            if (Test-Path -LiteralPath $tempLibrary) { Remove-Item -LiteralPath $tempLibrary }
        }
    }
    return $libraries.Count
}

$ErrorActionPreference = 'Stop'
$package = Get-Item -LiteralPath $Apk
if ($package.PSIsContainer -or $package.Extension -ne '.apk') { throw 'Supply one signed Android APK.' }
$aapt = Join-Path $BuildTools 'aapt.exe'
$zipalign = Join-Path $BuildTools 'zipalign.exe'
$apksigner = Join-Path $BuildTools 'lib/apksigner.jar'
$java = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin/java.exe' } else { 'java.exe' }

$signature = & $java -jar $apksigner verify --print-certs $package.FullName
if ($LASTEXITCODE -ne 0) { throw 'Android could not verify the APK signature.' }
$signers = @($signature | ForEach-Object {
    if ($_ -match '^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})$') { $Matches[1] }
})
if ($signers.Count -ne 1 -or $signers[0] -ne $SignerSha256 -or
    $SignerSha256 -ne '818952798FA5197323EED80A574C5F2D5B6F0D68770674BA0188842E68381446') {
    throw 'The APK signer does not match the expected release certificate.'
}
$signerSha1 = @($signature | ForEach-Object {
    if ($_ -match '^Signer #1 certificate SHA-1 digest: ([a-f0-9]{40})$') { $Matches[1] }
})
if ($signerSha1.Count -ne 1) { throw 'Missing signer SHA-1 for Google registration verification.' }

$badging = & $aapt dump badging $package.FullName
if ($LASTEXITCODE -ne 0) { throw 'Android could not read the APK package information.' }
if (-not ($badging -match "^package: name='app\.hexigrid\.mobile' versionCode='$VersionCode' ") -or
    $badging -match '^application-debuggable' -or -not ($badging -match '^launchable-activity:')) {
    throw 'Expected a non-debuggable HexiGrid release with the requested version code and a launcher activity.'
}
if ($VersionName -and -not ($badging -match "^package: .* versionName='$([regex]::Escape($VersionName))' ")) {
    throw 'The APK display version does not match the requested release.'
}

$manifest = & $aapt dump xmltree $package.FullName AndroidManifest.xml
if ($LASTEXITCODE -ne 0 -or -not ($manifest -match 'android:allowBackup\([^)]*\)=\(type 0x12\)0x0\s*$') -or
    -not ($manifest -match 'android:networkSecurityConfig\(')) {
    throw 'The release manifest must disable Android backup and declare the local networking policy.'
}
if ($manifest -match 'BIND_ACCESSIBILITY_SERVICE|android\.accessibilityservice|MetaAiAccessibilityService|"(?:com\.facebook\.aura|ai\.ilands\.app)"') {
    throw 'The release manifest still declares an accessibility service or phone app package query.'
}
# Release resource optimization shortens XML paths. Resolve the manifest's
# actual reference and inspect the compiled policy, including the host scope.
$policyRef = @($manifest | ForEach-Object {
    if ($_ -match 'android:networkSecurityConfig\([^)]*\)=@(0x[0-9a-f]+)') { $Matches[1] }
})
if ($policyRef.Count -ne 1) { throw 'Could not identify the network security configuration.' }
$resources = & (Join-Path $BuildTools 'aapt2.exe') dump resources $package.FullName
if ($LASTEXITCODE) { throw 'Android could not read the APK resources.' }
if (!($manifest -match 'com\.google\.firebase\.provider\.FirebaseInitProvider')) { throw 'Missing Android Firebase initialization.' }
Assert-GoogleResources $resources $signerSha1[0]
if (!$ApkAnalyzer) {
    $sdk = Split-Path (Split-Path (Get-Item -LiteralPath $BuildTools).FullName -Parent) -Parent
    $ApkAnalyzer = Join-Path $sdk 'cmdline-tools/latest/bin/apkanalyzer.bat'
}
Assert-GoogleBridge $ApkAnalyzer $package.FullName
$policy = @($resources | Select-String "resource $($policyRef[0]) xml/network_security_config\s*$" -Context 0,1)
if ($LASTEXITCODE -or $policy.Count -ne 1 -or $policy[0].Context.PostContext[0] -notmatch '\(file\) (res/\S+\.xml) ') {
    throw 'Could not resolve the network security configuration.'
}
$xml = & $aapt dump xmltree $package.FullName $Matches[1]
$rules = ($xml | ForEach-Object { $_.Trim() -replace ' \(line=\d+\)$', '' }) -join ' '
if ($LASTEXITCODE -or $rules -ne 'E: network-security-config E: base-config A: cleartextTrafficPermitted=(type 0x12)0x0 E: domain-config A: cleartextTrafficPermitted=(type 0x12)0xffffffff E: domain A: includeSubdomains=(type 0x12)0x0 C: "127.0.0.1"') {
    throw 'Expected Android to permit cleartext traffic only for 127.0.0.1.'
}

& $zipalign -c -P 16 4 $package.FullName
if ($LASTEXITCODE -ne 0) { throw 'The APK failed ZIP alignment verification.' }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($package.FullName)
try {
    if ($zip.GetEntry('assets/public/android-agent-apps.js') -or $zip.GetEntry('assets/public/android-ilands-room.mjs')) {
        throw 'The APK contains the retired Android app conversation bridge.'
    }
    $required = @(
        'assets/public/index.html',
        'assets/hexos/browser.html',
        'assets/hexos/browser.css',
        'assets/hexos/browser.js',
        'assets/public/android-start.js',
        'assets/public/android-privacy.js',
        'assets/public/privacy.html',
        'assets/public/standalone-runtime.js',
        'assets/public/browser-vault.js',
        'assets/public/agent-profile-sync.mjs',
        'assets/public/vendor/firebase-google.js',
        'assets/public/auth-ui.js',
        'assets/public/google-backup.js',
        'assets/public/google-workspace-backup.mjs',
        'assets/public/workspace-documents.mjs',
        'assets/public/workspace-media.mjs',
        'assets/public/workspace-dimension-files.mjs',
        'assets/public/standalone-dimensions.mjs',
        'assets/public/workspace-computers.mjs',
        'assets/public/avatar-model-bytes.mjs',
        'assets/public/local-memory-facts.mjs',
        'assets/public/dated-memory-history.mjs',
        'assets/public/memory-entities.mjs',
        'assets/public/licenses/emojibase.txt',
        'assets/public/vendor/three-LICENSE.txt',
        'assets/public/vendor/web-llm-LICENSE.txt',
        'assets/public/hexos-assembly.webp',
        'assets/public/hexos-heartbeat.webp',
        'assets/public/hexos-rotation.webp',
        'assets/licenses/TailSocks-LICENSE.txt'
    )
    foreach ($name in $required) {
        $entry = $zip.GetEntry($name)
        if (!$entry -or $entry.Length -eq 0) { throw "The release APK is missing $name." }
    }
    Assert-GoogleAssets $zip
    $nativeLibrariesChecked = Assert-NativePageAlignment $zip $Objdump $BuildTools
    foreach ($entry in $zip.Entries) {
        if ($entry.FullName -match '(?:^|/)(?:\.env(?:\.|$)|google-services\.json$|client_secret[^/]*\.json$|credentials[^/]*\.json$)|\.(?:jks|keystore|pem|key|p12|pfx)$') {
            throw "The APK contains a private configuration or credential file at $($entry.FullName)."
        }
    }
} finally {
    $zip.Dispose()
}

[pscustomobject]@{
    ApplicationId = 'app.hexigrid.mobile'
    VersionCode = $VersionCode
    CertificateSha256 = $signers[0]
    GoogleRegistrationVerified = $true
    NativeLibrariesChecked = $nativeLibrariesChecked
    ApkSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $package.FullName).Hash
}
