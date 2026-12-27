# Windows multi-resolution application icon. Coordinates match ui/mark.svg.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
function Write-MemScopeIcon([string]$Destination) {
    $sizes = @(16, 24, 32, 48, 64, 128, 256)
    $shapes = @(
        @{Color='#72F7DA'; XY=@(20,2,37,11,20,20,3,11)},
        @{Color='#31D5C2'; XY=@(3,15,20,24,37,15,37,21,20,30,3,21)},
        @{Color='#20A9B3'; XY=@(3,25,20,34,37,25,37,30,20,39,3,30)},
        @{Color='#113F48'; XY=@(20,8,26,11,20,14,14,11)}
    )
    $packets = [System.Collections.Generic.List[byte[]]]::new()
    foreach ($s in $sizes) {
        $bmp = [System.Drawing.Bitmap]::new($s,$s)
        $graphics = [System.Drawing.Graphics]::FromImage($bmp)
        $graphics.SmoothingMode = 'AntiAlias'
        $graphics.ScaleTransform($s/40.0, $s/40.0)
        foreach ($shape in $shapes) {
            $brush = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml($shape.Color))
            $points = for ($i=0; $i -lt $shape.XY.Length; $i+=2) {
                [System.Drawing.PointF]::new($shape.XY[$i],$shape.XY[$i+1])
            }
            $graphics.FillPolygon($brush,[System.Drawing.PointF[]]$points)
            $brush.Dispose()
        }
        $stream = [System.IO.MemoryStream]::new()
        $bmp.Save($stream,[System.Drawing.Imaging.ImageFormat]::Png)
        $packets.Add($stream.ToArray())
        $stream.Dispose()
        $graphics.Dispose()
        $bmp.Dispose()
    }
    $file = [System.IO.BinaryWriter]::new([System.IO.File]::Create($Destination))
    try {
        $file.Write([uint16]0)
        $file.Write([uint16]1)
        $file.Write([uint16]$sizes.Count)
        $offset = 6 + 16*$sizes.Count
        for ($i=0; $i -lt $sizes.Count; ++$i) {
            $file.Write([byte]($sizes[$i]%256))
            $file.Write([byte]($sizes[$i]%256))
            $file.Write([uint16]0)
            $file.Write([uint16]1)
            $file.Write([uint16]32)
            $file.Write([int]$packets[$i].Length)
            $file.Write([int]$offset)
            $offset += $packets[$i].Length
        }
        foreach ($data in $packets) { $file.Write($data) }
    } finally { $file.Dispose() }
}
