Add-Type -AssemblyName System.Drawing
$dir=Join-Path $PSScriptRoot '../../../work/scan'
New-Item -ItemType Directory -Force $dir|Out-Null
foreach($file in Get-ChildItem "$PSScriptRoot/frames/*.png"){
 $bmp=[Drawing.Bitmap]::new($file.FullName)
 $data=$bmp.LockBits([Drawing.Rectangle]::new(0,0,$bmp.Width,$bmp.Height),[Drawing.Imaging.ImageLockMode]::ReadOnly,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
 $bytes=[byte[]]::new($data.Stride*$bmp.Height+8)
 [BitConverter]::GetBytes($bmp.Width).CopyTo($bytes,0)
 [BitConverter]::GetBytes($bmp.Height).CopyTo($bytes,4)
 [Runtime.InteropServices.Marshal]::Copy($data.Scan0,$bytes,8,$bytes.Length-8)
 $bmp.UnlockBits($data)
 [IO.File]::WriteAllBytes("$dir/$($file.BaseName).raw",$bytes)
 $bmp.Dispose()
}
