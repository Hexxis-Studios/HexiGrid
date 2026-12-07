[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Apk,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$SignerSha256,
    [Parameter(Mandatory)][ValidateRange(1, 2100000000)][int]$VersionCode,
    [string]$BuildTools = $(if ($env:ANDROID_HOME) { Join-Path $env:ANDROID_HOME 'build-tools/36.0.0' }
        else { Join-Path $env:LOCALAPPDATA 'Android/Sdk/build-tools/36.0.0' }),
    [string]$Objdump
)

function Assert-NativePageAlignment($Archive, [string]$Tool, [string]$BuildToolsDirectory) {
    $libraries = @($Archive.Entries | Where-Object { $_.FullName -match '^lib/(arm64-v8a|x86_64)/[^/]+\.so$' })
    if (!$libraries.Count) { return 0 }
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
if ($signers.Count -ne 1 -or $signers[0] -ne $SignerSha256) {
    throw 'The APK signer does not match the expected release certificate.'
}

$badging = & $aapt dump badging $package.FullName
if ($LASTEXITCODE -ne 0) { throw 'Android could not read the APK package information.' }
if (-not ($badging -match "^package: name='app\.hexigrid\.mobile' versionCode='$VersionCode' ") -or
    $badging -match '^application-debuggable' -or -not ($badging -match '^launchable-activity:')) {
    throw 'Expected a non-debuggable HexiGrid release with the requested version code and a launcher activity.'
}

$manifest = & $aapt dump xmltree $package.FullName AndroidManifest.xml
if ($LASTEXITCODE -ne 0 -or -not ($manifest -match 'android:allowBackup\([^)]*\)=\(type 0x12\)0x0\s*$') -or
    -not ($manifest -match 'android:networkSecurityConfig\(')) {
    throw 'The release manifest must disable Android backup and declare the local networking policy.'
}

& $zipalign -c -P 16 4 $package.FullName
if ($LASTEXITCODE -ne 0) { throw 'The APK failed ZIP alignment verification.' }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($package.FullName)
try {
    $required = @(
        'assets/public/index.html',
        'assets/public/android-start.js',
        'assets/public/standalone-runtime.js',
        'assets/public/browser-vault.js',
        'assets/public/agent-profile-sync.mjs',
        'assets/public/vendor/firebase-google.js',
        'assets/public/google-workspace-backup.mjs',
        'assets/public/workspace-documents.mjs',
        'assets/public/workspace-media.mjs',
        'assets/public/avatar-model-bytes.mjs',
        'assets/public/local-memory-facts.mjs',
        'assets/public/dated-memory-history.mjs',
        'assets/public/memory-entities.mjs',
        'assets/licenses/TailSocks-LICENSE.txt'
    )
    foreach ($name in $required) {
        $entry = $zip.GetEntry($name)
        if (!$entry -or $entry.Length -eq 0) { throw "The release APK is missing $name." }
    }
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
    NativeLibrariesChecked = $nativeLibrariesChecked
    ApkSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $package.FullName).Hash
}
