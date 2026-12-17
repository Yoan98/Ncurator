# Use Windows' Chinese OCR model locally. Input paths are returned screenshots only.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]
$convert = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Wait-RecognitionOperation($Operation, [type]$ResultType) {
    $convert.MakeGenericMethod($ResultType).Invoke($null, @($Operation)).GetAwaiter().GetResult()
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('zh-Hans'))
if (-not $engine) { throw 'Windows Chinese OCR is unavailable' }

# A second pass recovers thin strokes on light attachment cards. Keep the
# original colours for text on coloured backgrounds. Never write image copies.
Add-Type -TypeDefinition @'
public static class OcrContrast {
    public static void Apply(byte[] bgra) {
        for (int i = 0; i < bgra.Length; i += 4) {
            int gray = (29 * bgra[i] + 150 * bgra[i+1] + 77 * bgra[i+2]) >> 8;
            int contrast = 128 + (gray - 175) * 3;
            bgra[i] = bgra[i+1] = bgra[i+2] = (byte)System.Math.Max(0, System.Math.Min(255, contrast));
        }
    }
}
'@

function Read-ImageLines($Decoder, [bool]$HighContrast) {
    $transform = [Windows.Graphics.Imaging.BitmapTransform]::new()
    $longest = [Math]::Max($Decoder.PixelWidth, $Decoder.PixelHeight)
    $scale = [Math]::Min(2.0, [Windows.Media.Ocr.OcrEngine]::MaxImageDimension / $longest)
    $transform.ScaledWidth = [uint32]($Decoder.PixelWidth * $scale)
    $transform.ScaledHeight = [uint32]($Decoder.PixelHeight * $scale)
    $transform.InterpolationMode = if ($HighContrast) { 'Cubic' } else { 'Linear' }
    $bitmap = Wait-RecognitionOperation ($Decoder.GetSoftwareBitmapAsync(
        [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
        [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied,
        $transform,
        [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,
        [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage
    )) ([Windows.Graphics.Imaging.SoftwareBitmap])
    try {
        if ($HighContrast) {
            $pixels = [byte[]]::new($bitmap.PixelWidth * $bitmap.PixelHeight * 4)
            $buffer = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($pixels)
            $bitmap.CopyToBuffer($buffer)
            [OcrContrast]::Apply($pixels)
            $bitmap.CopyFromBuffer($buffer)
        }
        $result = Wait-RecognitionOperation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        foreach ($line in $result.Lines) {
            $words = @($line.Words)
            if ($words.Length -eq 0) { continue }
            $start = $words[0].BoundingRect
            $end = $words[-1].BoundingRect
            @{
                text = $line.Text.Normalize([Text.NormalizationForm]::FormKC) -replace '\s', ''
                x = ($start.X + $end.X + $end.Width) / (2 * $bitmap.PixelWidth)
                y = ($start.Y + $end.Y + $end.Height) / (2 * $bitmap.PixelHeight)
            }
        }
    } finally { $bitmap.Dispose() }
}

$texts = [System.Collections.Generic.List[object]]::new()
foreach ($image in $args) {
    $file = Wait-RecognitionOperation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($image)) ([Windows.Storage.StorageFile])
    $stream = Wait-RecognitionOperation ($file.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    try {
        $decoder = Wait-RecognitionOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $original = @(Read-ImageLines $decoder $false)
        # Only merge observations of the same line across passes. Identical
        # messages in different rows must still flag a duplicate send.
        $extra = @(foreach ($candidate in (Read-ImageLines $decoder $true)) {
            $same = $original.Where({
                $_.text -ceq $candidate.text -and
                [Math]::Abs($_.x - $candidate.x) * $decoder.PixelWidth -le 4 -and
                [Math]::Abs($_.y - $candidate.y) * $decoder.PixelHeight -le 4
            }, 'First')
            if (!$same.Count) { $candidate }
        })
        $texts.Add($original + $extra)
    } finally { $stream.Dispose() }
}
ConvertTo-Json -Depth 5 -Compress -InputObject $texts.ToArray()
