#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SRT×4 바탕화면 아이콘 설치 .bat 생성기.

구성(모두 한 파일, UTF-8(BOM 없음) + CRLF):
  · 앞부분: 순수 ASCII 배치 헤더 — PowerShell 을 불러 자기 파일의 PS 블록만 잘라 실행
  · 뒷부분: '#<SRT4-PS>' 마커 뒤 PowerShell 블록
      - srt-x4.ico, 크롬/엣지 4분할 .bat, 브라우저 자동 선택 런처를
        %LOCALAPPDATA%\\SRT-4split\\ 에 풀어 놓고
      - 바탕화면(OneDrive 포함)에 'SRT×4.lnk' 바로가기를 만든다(아이콘 = srt-x4.ico)
"""
import base64
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FILES = os.path.join(ROOT, "files")


def b64(path, width=76):
    data = base64.b64encode(open(path, "rb").read()).decode("ascii")
    return "\n".join(data[i:i + width] for i in range(0, len(data), width))


RUNNER = r"""@echo off
rem SRT x4 - 2nd monitor 4-split launcher (Chrome first, then Edge)
rem URLs are shared with chrome-4split.bat / edge-4split.bat: 4split_urls.txt in this folder.
setlocal
set "HERE=%~dp0"
set "CHROME="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME=1"
if not defined CHROME if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME=1"
if not defined CHROME if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" set "CHROME=1"
if not defined CHROME goto use_edge
call "%HERE%chrome-4split.bat"
goto done
:use_edge
if not exist "%HERE%edge-4split.bat" goto no_browser
call "%HERE%edge-4split.bat"
goto done
:no_browser
echo.
echo   Chrome or Edge was not found on this PC. Install one of them and run again.
echo   (Korean guidance: Chrome/Edge is not installed - install one and run again.)
set "RC=1"
goto end
:done
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo   Something went wrong. See the message above. Press any key to close.
  pause >nul
)
:end
endlocal & exit /b %RC%
"""

PS_TEMPLATE = r"""
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
try { $Host.UI.RawUI.WindowTitle = 'SRT×4 바탕화면 아이콘 설치' } catch { }

function Say([string]$Text, [string]$Color = 'Gray') { Write-Host ('  ' + $Text) -ForegroundColor $Color }
function Head([string]$Text) {
    Write-Host ''
    Say $Text 'Cyan'
    Say ('=' * 62) 'DarkCyan'
}

$Root = Join-Path $env:LOCALAPPDATA 'SRT-4split'
New-Item -ItemType Directory -Force -Path $Root | Out-Null

function Write-B64File([string]$Path, [string]$B64) {
    $clean = ($B64 -replace '\s', '')
    [System.IO.File]::WriteAllBytes($Path, [Convert]::FromBase64String($clean))
}

Head 'SRT×4 — 바탕화면 아이콘 설치'
Say ('설치 폴더: ' + $Root)
Write-Host ''

# ── 1) 아이콘 ────────────────────────────────────────────────────────────────
$IcoPath = Join-Path $Root 'srt-x4.ico'
$IcoB64 = @'
__ICO__
'@
Write-B64File $IcoPath $IcoB64
Say ('① 아이콘 저장 완료  srt-x4.ico  (' + [Math]::Round((Get-Item -LiteralPath $IcoPath).Length / 1KB, 1) + ' KB)') 'Green'

# ── 2) 4분할 실행 스크립트(크롬·엣지) ───────────────────────────────────────
$ChromeBat = Join-Path $Root 'chrome-4split.bat'
$EdgeBat   = Join-Path $Root 'edge-4split.bat'
$RunnerCmd = Join-Path $Root 'SRT-4split.cmd'

$ChromeB64 = @'
__CHROME__
'@
$EdgeB64 = @'
__EDGE__
'@
Write-B64File $ChromeBat $ChromeB64
Write-B64File $EdgeBat $EdgeB64

$RunnerText = @'
__RUNNER__
'@
[System.IO.File]::WriteAllText($RunnerCmd, ($RunnerText -replace "`r?`n", "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
Say '② 4분할 실행 스크립트 저장 완료  (chrome-4split.bat · edge-4split.bat · SRT-4split.cmd)' 'Green'

# ── 3) 바탕화면 바로가기 'SRT×4' ────────────────────────────────────────────
function Get-DesktopDirs {
    $list = New-Object 'System.Collections.Generic.List[string]'
    $reg = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
    try {
        $v = (Get-ItemProperty -Path $reg -Name 'Desktop' -ErrorAction Stop).'Desktop'
        if ($v) {
            $v = [Environment]::ExpandEnvironmentVariables([string]$v)
            if ((Test-Path -LiteralPath $v) -and (-not $list.Contains($v))) { $list.Add($v) }
        }
    } catch { }
    $cands = @()
    $cands += @([Environment]::GetFolderPath('Desktop'))
    $cands += @((Join-Path $env:USERPROFILE 'Desktop'))
    if ($env:OneDrive) { $cands += @((Join-Path $env:OneDrive 'Desktop')) }
    if ($env:OneDriveCommercial) { $cands += @((Join-Path $env:OneDriveCommercial 'Desktop')) }
    if ($env:OneDriveConsumer) { $cands += @((Join-Path $env:OneDriveConsumer 'Desktop')) }
    foreach ($p in $cands) {
        if (-not $p) { continue }
        if ((Test-Path -LiteralPath $p) -and (-not $list.Contains($p))) { $list.Add($p) }
    }
    return ,$list
}

$desktops = Get-DesktopDirs
if ($desktops.Count -eq 0) {
    Say '바탕화면 폴더를 찾지 못했습니다. 아래 파일을 직접 바탕화면으로 복사한 뒤, 오른쪽 클릭 → 바로가기 만들기로 아이콘을 지정하세요.' 'Yellow'
    Say ('  ' + $RunnerCmd)
    Say ('  ' + $IcoPath)
    exit 1
}

$sh = New-Object -ComObject WScript.Shell
$made = 0
foreach ($desk in $desktops) {
    $lnk = Join-Path $desk 'SRT×4.lnk'
    if (Test-Path -LiteralPath $lnk) {
        $old = $null
        try { $old = $sh.CreateShortcut($lnk).TargetPath } catch { }
        if ($old -and ($old -ne $RunnerCmd)) {
            $bak = Join-Path $desk 'SRT×4 (예전).lnk'
            try {
                if (Test-Path -LiteralPath $bak) { Remove-Item -LiteralPath $bak -Force }
                Move-Item -LiteralPath $lnk -Destination $bak -Force
                Say ('   같은 이름의 예전 바로가기를 ‘’SRT×4 (예전).lnk’’로 옮겨 두었습니다: ' + $desk) 'Yellow'
            } catch {
                Say ('   예전 바로가기를 옮기지 못했습니다(그대로 덮어씁니다): ' + $_.Exception.Message) 'Yellow'
            }
        }
    }
    $sc = $sh.CreateShortcut($lnk)
    $sc.TargetPath = $RunnerCmd
    $sc.WorkingDirectory = $Root
    $sc.IconLocation = ($IcoPath + ',0')
    $sc.Description = 'SRT×4 — 2번 모니터 4분할 (크롬/엣지)'
    $sc.WindowStyle = 1
    $sc.Save()
    Say ('③ 바로가기 만들기 완료: ' + $lnk) 'Green'
    $made++
}

# 아이콘 캐시 새로 고침을 요청(탐색기)
try {
    $sig = '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, int flags, IntPtr item1, IntPtr item2);'
    $t = Add-Type -MemberDefinition $sig -Name 'ShellNotify4' -Namespace 'SRT4' -PassThru
    $t::SHChangeNotify(0x08000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero)
} catch { }

Write-Host ''
Say '설치가 끝났습니다. 바탕화면의 ‘SRT×4’ 아이콘을 두 번 누르면 2번 모니터 4분할이 실행됩니다.' 'White'
Say ('· 처음 실행 때 4개 칸의 사내 사이트 주소를 한 번만 물어봅니다(그냥 Enter = 그 칸 비움). 저장 위치: ' + (Join-Path $Root '4split_urls.txt'))
Say '· 아이콘이 옛 모양으로 보이면 바탕화면에서 F5(새로 고침)를 한 번 눌러 주세요.'
Say '· 기존 바로가기의 아이콘만 바꾸려면: 바로가기 오른쪽 클릭 → 속성 → 바로가기 탭 → 아이콘 변경 → 아래 파일 선택' 'DarkGray'
Say ('    ' + $IcoPath) 'DarkGray'
Write-Host ''
exit 0
"""


def build():
    ico = b64(os.path.join(FILES, "srt-x4.ico"))
    chrome = b64(os.path.join(FILES, "chrome-2nd-monitor-4split.bat"))
    edge = b64(os.path.join(FILES, "edge-2nd-monitor-4split.bat"))

    header = (
        "@echo off\r\n"
        "rem ===========================================================================\r\n"
        "rem  SRT x4 - desktop shortcut installer (icon + 2nd monitor 4-split)\r\n"
        "rem  One click: writes the icon and the 4-split scripts to %LOCALAPPDATA%\\SRT-4split\r\n"
        "rem  and creates a desktop shortcut named  SRT x4  with that icon.\r\n"
        "rem  Everything after the marker line below is PowerShell (read as UTF-8).\r\n"
        "rem ===========================================================================\r\n"
        "chcp 65001 >nul\r\n"
        "setlocal\r\n"
        'set "SRT4_BAT=%~f0"\r\n'
        "title SRT x4 desktop icon setup\r\n"
        'powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:SRT4_BAT,[Text.Encoding]::UTF8); $k=\'#<SRT4\'+\'-PS>\'; $i=$t.IndexOf($k); if($i -lt 0){ Write-Host \'  payload not found\'; exit 2 }; try{ Invoke-Expression $t.Substring($i+$k.Length) }catch{ Write-Host \'\'; Write-Host (\'  [ERROR] \'+$_.Exception.Message) -ForegroundColor Red; exit 1 }"\r\n'
        "\r\n"
        'set "RC=%ERRORLEVEL%"\r\n'
        'if not "%RC%"=="0" (\r\n'
        "  echo.\r\n"
        "  echo   Something went wrong. See the message above.\r\n"
        "  echo   If it keeps failing, right-click this file and Run as administrator.\r\n"
        "  pause >nul\r\n"
        ")\r\n"
        "endlocal & exit /b %RC%\r\n"
        "#<SRT4-PS>\r\n"
    )

    ps = PS_TEMPLATE
    ps = ps.replace("__ICO__", ico).replace("__CHROME__", chrome).replace("__EDGE__", edge)
    ps = ps.replace("__RUNNER__", RUNNER.replace("\n", "\r\n").rstrip("\r\n"))

    text = header + ps.replace("\r\n", "\n").replace("\n", "\r\n")
    out = os.path.join(FILES, "srt-x4-desktop-setup.bat")
    with open(out, "wb") as f:
        f.write(text.encode("utf-8"))
    print("bat:", out, os.path.getsize(out), "bytes")


if __name__ == "__main__":
    build()
