$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    New-Item -ItemType Directory -Path .deps -Force | Out-Null
    function Get-PinnedPackage([string]$Name, [string]$Uri, [string]$Sha256) {
        $zip = ".deps/$Name.zip"
        $dir = ".deps/$Name"
        if ((Test-Path "$dir/.verified") -and ((Get-Content "$dir/.verified") -eq $Sha256)) { return }
        if (!(Test-Path $zip)) {
            & curl.exe --fail --location --retry 2 --output "$zip.part" $Uri
            if ($LASTEXITCODE) { throw "Download failed: $Name" }
            Move-Item -LiteralPath "$zip.part" -Destination $zip
        }
        if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $Sha256) {
            throw "Checksum mismatch: $zip"
        }
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        if ($Name -eq 'dr') {
            & tar.exe -xf $zip -C $dir --strip-components 1 --exclude '*.pdb' --exclude '*/docs' --exclude '*/drmemory' --exclude '*/samples'
        } else {
            & tar.exe -xf $zip -C $dir
        }
        if ($LASTEXITCODE) { throw "Could not extract $zip" }
        Set-Content -LiteralPath "$dir/.verified" -Value $Sha256 -Encoding ascii
    }
    Get-PinnedPackage dr 'https://github.com/DynamoRIO/dynamorio/releases/download/cronbuild-11.92.20811/DynamoRIO-Windows-11.92.20811.zip' 'F98BE1063031CE6CD5D4D6B601BAE6A6C979B93260513B007F9A12BAC6A0E47B'
    Get-PinnedPackage webview2 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4443.33/microsoft.web.webview2.1.0.4443.33.nupkg' 'A570CB0767DB31C525040C4F889AA32CEDBD71FF92D5FC2E0E98B85F9530D44B'
} finally {
    Pop-Location
}
