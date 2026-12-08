#!/usr/bin/env node
/**
 * 把 docs/images 下的 PNG 截图转成 JPEG（质量 88），供 README 使用。
 * 用法：node tools/shot-compress.mjs
 * 说明：截图含大量渐变与小字，PNG 压缩率低（单张 400KB+）；
 *       JPEG q88 视觉上无差别，体积降到 1/3 左右，README 加载更快。
 *       用 PowerShell + System.Drawing 实现，不引入额外依赖。
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync, unlinkSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = resolve(ROOT, 'docs/images');

const pngs = readdirSync(DIR).filter(f => f.endsWith('.png'));
if (!pngs.length) { console.log('没有 PNG 需要转换'); process.exit(0); }

const ps = `
Add-Type -AssemblyName System.Drawing
$dir = '${DIR.replace(/\\/g, '\\\\')}'
$files = @(${pngs.map(f => `'${f}'`).join(',')})
foreach ($f in $files) {
  $src = Join-Path $dir $f
  $dst = [IO.Path]::ChangeExtension($src, '.jpg')
  $img = [System.Drawing.Image]::FromFile($src)
  $bmp = New-Object System.Drawing.Bitmap($img.Width, $img.Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::White)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($img, 0, 0, $img.Width, $img.Height)
  $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, 88)
  $bmp.Save($dst, $enc, $ep)
  $g.Dispose(); $bmp.Dispose(); $img.Dispose()
  $oldKB = [math]::Round((Get-Item $src).Length/1KB)
  $newKB = [math]::Round((Get-Item $dst).Length/1KB)
  Write-Output ("  {0}  {1} KB -> {2} KB" -f $f, $oldKB, $newKB)
  Remove-Item $src -Force
}
`;

const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
process.stdout.write(r.stdout || '');
if (r.stderr) process.stderr.write(r.stderr);
if (r.status !== 0) { console.error('转换失败'); process.exit(1); }

const left = readdirSync(DIR).filter(f => f.endsWith('.png'));
console.log(`\n剩余 PNG: ${left.length}`);
const total = readdirSync(DIR).reduce((s, f) => s + statSync(join(DIR, f)).size, 0);
console.log(`docs/images 总计: ${(total / 1024 / 1024).toFixed(2)} MB`);
