param([switch]$SkipNative, [switch]$Smoke, [switch]$Package)
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    & .\tools\deps.ps1
    if (!$SkipNative) {
        foreach ($arch in 'x64','x86') {
            & .\tools\compile.cmd $arch
            if ($LASTEXITCODE) { throw "Build failed for $arch" }
        }
    }
    $root = $PWD.Path
    $outDir = if ($Smoke) { "$root\build\desktop-test" } else { "$root\dist\MemScope" }
    foreach ($name in 'ui','examples','licenses','runtime/x86','runtime/x64') {
        New-Item -ItemType Directory -Path "$outDir/$name" -Force | Out-Null
    }
    foreach ($bits in '32','64') {
        $arch = if ($bits -eq '64') { 'x64' } else { 'x86' }
        $sdk = "$root\.deps\dr"
        $bin = "$outDir\runtime\bin$bits"
        $lib = "$outDir\runtime\lib$bits"
        New-Item -ItemType Directory -Path $bin,"$lib/release" -Force | Out-Null
        foreach ($dll in 'drrun.exe','drconfiglib.dll','drinjectlib.dll') {
            Copy-Item -LiteralPath "$sdk\bin$bits\$dll" -Destination $bin -Force
        }
        foreach ($dll in 'drearlyhelp1.dll','drearlyhelp2.dll','drpreinject.dll') {
            Copy-Item -LiteralPath "$sdk\lib$bits\$dll" -Destination $lib -Force
        }
        Copy-Item -LiteralPath "$sdk\lib$bits\release\dynamorio.dll" -Destination "$lib\release" -Force
        Copy-Item -LiteralPath "build\$arch\mscope.dll" -Destination "$outDir\runtime\$arch" -Force
    }
    Copy-Item -LiteralPath 'build\x64\matrix.exe' -Destination "$outDir\examples" -Force
    Copy-Item -LiteralPath 'examples\matrix.c' -Destination "$outDir\examples" -Force
    Copy-Item -LiteralPath '.deps\dr\License.txt' -Destination "$outDir\licenses\DynamoRIO.txt" -Force
    Copy-Item -LiteralPath '.deps\dr\ACKNOWLEDGEMENTS' -Destination "$outDir\licenses\DynamoRIO-acknowledgements.txt" -Force
    Copy-Item -LiteralPath '.deps\webview2\LICENSE.txt' -Destination "$outDir\licenses\WebView2.txt" -Force
    Copy-Item -LiteralPath '.deps\webview2\NOTICE.txt' -Destination "$outDir\licenses\WebView2-notice.txt" -Force
    Copy-Item -LiteralPath '.deps\webview2\build\native\x64\WebView2Loader.dll' -Destination $outDir -Force
    $wv = "$root\.deps\webview2\lib\net462\Microsoft.Web.WebView2"
    Copy-Item -LiteralPath "$wv.Core.dll","$wv.WinForms.dll" -Destination $outDir -Force
    Get-ChildItem -Path ui -File -Include '*.js','*.html','*.css','*.svg' -Recurse |
        ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination "$outDir\ui" -Force }
    foreach ($readme in 'README.md','docs/trace-format.md') {
        if (Test-Path $readme) { Copy-Item -LiteralPath $readme -Destination $outDir -Force }
    }
    . .\tools\icon.ps1
    Write-MemScopeIcon "$root\build\MemScope.ico"
    $options = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
        '/win32manifest:desktop\app.manifest','/win32icon:build\MemScope.ico',
        '/reference:System.Web.Extensions.dll',"/reference:$wv.Core.dll","/reference:$wv.WinForms.dll",
        "/out:$outDir\MemScope.exe",'desktop\MemScope.cs','desktop\Capture.cs')
    if ($Smoke) { $options += '/define:SMOKE','tests\DesktopSmoke.cs' }
    & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" @options
    if ($LASTEXITCODE) { throw 'Desktop compilation failed' }
    if (!$Smoke -and $Package) {
        # Use a whitelist. No local records, runtime logs or WebView profile in the zip.
        $files = @('MemScope.exe','WebView2Loader.dll','Microsoft.Web.WebView2.Core.dll',
                   'Microsoft.Web.WebView2.WinForms.dll','README.md','trace-format.md',
                   'examples','licenses','ui','runtime')
        if (Test-Path "$outDir\trace.ps1") { $files += 'trace.ps1' }
        & tar.exe -a -cf "$root\dist\MemScope-Windows-x64.zip" -C $outDir @files
        if ($LASTEXITCODE) { throw 'Packaging failed' }
        Get-FileHash -LiteralPath "$root\dist\MemScope-Windows-x64.zip" -Algorithm SHA256
    }
    Get-Item -LiteralPath "$outDir\MemScope.exe" | Format-Table FullName,Length
} finally {
    Pop-Location
}
