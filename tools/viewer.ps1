# Bundle the same tested viewer for offline use without the Windows host.
function Write-MemScopeViewer([string]$Source,[string]$OutputPath) {
    $utf8 = [Text.UTF8Encoding]::new($false)
    $html = [IO.File]::ReadAllText((Join-Path $Source 'index.html'),$utf8)
    $css = [IO.File]::ReadAllText((Join-Path $Source 'style.css'),$utf8)
    $logo = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $Source 'mark.svg')))
    $html = $html.Replace('<link rel="stylesheet" href="style.css">',"<style>$css</style>")
    $html = $html.Replace('"mark.svg"','"data:image/svg+xml;base64,' + $logo + '"')
    $hashes = @()
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        foreach ($tag in [regex]::Matches($html,'<script src="([a-z]+\.js)"></script>')) {
            $script = [IO.File]::ReadAllText((Join-Path $Source $tag.Groups[1].Value),$utf8)
            # Inline script hashes cover the actual source after HTML newline normalization.
            $script = $script -replace '\r\n?', [char]10
            if ($script -match '</script') { throw "Unexpected closing script tag in $($tag.Value)" }
            $digest = [Convert]::ToBase64String($sha.ComputeHash($utf8.GetBytes($script)))
            $hashes += "'sha256-$digest'"
            $html = $html.Replace($tag.Value,"<script>$script</script>")
        }
    } finally {
        $sha.Dispose()
    }
    if ($hashes.Count -lt 7 -or $html.Contains('<script src=')) { throw 'Viewer scripts missing' }
    $html = $html.Replace("script-src 'self'", "script-src " + ($hashes -join ' '))
    $html = $html.Replace("connect-src 'self'", "connect-src 'none'")
    [IO.File]::WriteAllText($OutputPath, $html, $utf8)
}
