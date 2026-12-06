@echo off
rem ===========================================================================
rem  엣지 4분할 — 2번째 모니터 2x2
rem  같은 폴더의 4split_urls.txt (4줄: 1~4번 칸 주소) 를 읽어
rem  2번째 모니터를 정확히 2x2 로 나눠 Microsoft Edge 창 4개를 배치합니다.
rem  파일이 없으면 처음 한 번만 주소를 물어보고 저장합니다.
rem  파일 맨 아래 마커 줄 뒤쪽이 PowerShell 파트입니다 (배치가 잘라서 실행).
rem ===========================================================================
chcp 65001 >nul
setlocal
set "FOURSPLIT_HOME=%~dp0"
set "FOURSPLIT_MODE=%~1"
set "FOURSPLIT_BAT=%~f0"
title 엣지 4분할 — 2번째 모니터 2x2

powershell -NoProfile -ExecutionPolicy Bypass -Command "$t = [IO.File]::ReadAllText($env:FOURSPLIT_BAT, [Text.Encoding]::UTF8); $k = '#<FOURSPLIT' + '-PS>'; $i = $t.IndexOf($k); if ($i -lt 0) { Write-Host '  PowerShell 블록을 찾지 못했습니다.' -ForegroundColor Red; exit 2 }; try { Invoke-Expression $t.Substring($i + $k.Length) } catch { Write-Host ''; Write-Host ('  [실행 오류] ' + $_.Exception.Message) -ForegroundColor Red; exit 1 }"

set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo   문제가 생겨 실행을 멈췄습니다. 위 안내를 확인하세요.
  echo   계속하려면 아무 키나 누르세요.
  pause >nul
  endlocal & exit /b %RC%
)
endlocal & exit /b 0
#<FOURSPLIT-PS>
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

# ============================================================================
#  Microsoft Edge 4분할 멀티뷰 — 2번째 모니터 2×2 배치 (PowerShell 파트)
#  배치 파일이 이 블록만 잘라 Invoke-Expression 으로 실행한다.
# ============================================================================
$BrowserName = 'Microsoft Edge'
$ProcName    = 'msedge'
$ExeLeaf     = 'msedge.exe'
$ExeCandidates = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
)

$WorkDir = $env:FOURSPLIT_HOME
if (-not $WorkDir) { $WorkDir = (Get-Location).Path }
if (-not $WorkDir.EndsWith('\')) { $WorkDir = $WorkDir + '\' }
$UrlFile = Join-Path $WorkDir '4split_urls.txt'
$Mode    = $env:FOURSPLIT_MODE

function Write-Head {
    param([string]$Text)
    Write-Host ''
    Write-Host ('  ' + $Text) -ForegroundColor Cyan
    Write-Host ('  ' + ('=' * 60)) -ForegroundColor DarkCyan
}

function Normalize-Url {
    param([string]$Value)
    if ($null -eq $Value) { return '' }
    $u = $Value.Trim()
    if ($u -eq '') { return '' }
    if ($u -match '^https?://') { return $u }   # -match 는 대소문자 무시
    if ($u -match '^[a-z][a-z0-9+.-]*://') { return '' }   # chrome:// 등은 대상 아님
    return 'https://' + $u
}

# ---------------------------------------------------------------- Win32 헬퍼
$win32 = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class SplitWin
{
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern int GetClassName(IntPtr hWnd, StringBuilder buf, int max);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool MoveWindow(IntPtr hWnd, int x, int y, int w, int h, bool repaint);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool ShowWindow(IntPtr hWnd, int cmd);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);

    private static List<IntPtr> _list;
    private static EnumWindowsProc _cb;
    private static string _cls;

    public static IntPtr[] Visible(string cls)
    {
        _cls = cls;
        _list = new List<IntPtr>();
        _cb = delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            StringBuilder sb = new StringBuilder(256);
            GetClassName(h, sb, 256);
            if (string.Equals(sb.ToString(), _cls, StringComparison.OrdinalIgnoreCase)) _list.Add(h);
            return true;
        };
        EnumWindows(_cb, IntPtr.Zero);
        return _list.ToArray();
    }

    public static int PidOf(IntPtr h)
    {
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        return (int)pid;
    }
}
'@

function Enable-Win32 {
    Add-Type -TypeDefinition $win32 -Language CSharp
}

function Get-BrowserWindows {
    $handles = @([SplitWin]::Visible('Chrome_WidgetWin_1'))
    $result = @()
    foreach ($h in $handles) {
        $wpid = [SplitWin]::PidOf($h)
        if ($wpid -le 0) { continue }
        $pname = ''
        try { $pname = (Get-Process -Id $wpid -ErrorAction Stop).ProcessName.ToLower() } catch { continue }
        if ($pname -eq $ProcName) { $result += $h }
    }
    return $result
}

function Wait-NewWindow {
    param([long[]]$Before, [int]$TimeoutSec)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        $now = @(Get-BrowserWindows)
        foreach ($h in $now) {
            if ($Before -notcontains $h.ToInt64()) { return $h }
        }
        Start-Sleep -Milliseconds 300
    }
    return $null
}

function Place-Window {
    param([IntPtr]$Handle, $Rect)
    [void][SplitWin]::ShowWindow($Handle, 9)                      # SW_RESTORE
    [void][SplitWin]::MoveWindow($Handle, $Rect.X, $Rect.Y, $Rect.W, $Rect.H, $true)
    Start-Sleep -Milliseconds 250
    [void][SplitWin]::SetWindowPos($Handle, [IntPtr]::Zero, $Rect.X, $Rect.Y, $Rect.W, $Rect.H, 0x0054)  # NOZORDER|NOACTIVATE|SHOWWINDOW
    return [SplitWin]::MoveWindow($Handle, $Rect.X, $Rect.Y, $Rect.W, $Rect.H, $true)
}

# ---------------------------------------------------------------- 실행
try {
    Write-Head ($BrowserName + ' 4분할 — 2번째 모니터 2×2 배치')

    if ($Mode -eq 'edit') {
        if (-not (Test-Path -LiteralPath $UrlFile)) {
            [System.IO.File]::WriteAllLines($UrlFile, [string[]]@('', '', '', ''), [System.Text.UTF8Encoding]::new($false))
        }
        Start-Process -FilePath 'notepad.exe' -ArgumentList ('"' + $UrlFile + '"') | Out-Null
        Write-Host ('  주소 파일을 열었습니다: ' + $UrlFile)
        exit 0
    }

    # 1) 주소 4개 준비 -----------------------------------------------------
    $urls = [string[]]@('', '', '', '')
    $haveFile = Test-Path -LiteralPath $UrlFile
    if ($haveFile) {
        $lines = [System.IO.File]::ReadAllLines($UrlFile, [System.Text.Encoding]::UTF8)
        $clean = New-Object 'System.Collections.Generic.List[string]'
        foreach ($line in $lines) {
            $lineText = $line.Trim()
            if ($lineText.StartsWith('#')) { continue }
            $clean.Add($lineText)
        }
        if ($clean.Count -gt 4) {
            Write-Host '  4split_urls.txt 는 위에서 4줄까지만 사용합니다.' -ForegroundColor DarkGray
        }
        $n = [Math]::Min(4, $clean.Count)
        for ($i = 0; $i -lt $n; $i++) {
            $norm = Normalize-Url $clean[$i]
            if (($clean[$i] -ne '') -and ($norm -eq '')) {
                Write-Host ('  ' + ($i + 1) + '번 줄은 지원하지 않는 주소 형식이라 건너뜁니다: ' + $clean[$i]) -ForegroundColor Yellow
            }
            $urls[$i] = $norm
        }
    }

    $filled = @($urls | Where-Object { $_ -ne '' })
    if ((-not $haveFile) -or ($filled.Count -eq 0)) {
        Write-Host '  처음 실행입니다. 4개 칸에 띄울 사내 사이트 주소를 넣어 주세요.'
        Write-Host '  (그냥 Enter = 그 칸은 비워 둠 / 앞에 http:// 를 안 쓰면 https:// 로 붙습니다)'
        Write-Host '  (나중에 같은 폴더의 4split_urls.txt 를 고쳐도 됩니다)'
        for ($i = 0; $i -lt 4; $i++) {
            $cur = $urls[$i]
            $prompt = '  ' + ($i + 1) + '번 칸 URL'
            if ($cur -ne '') { $prompt = $prompt + ' [' + $cur + ']' }
            $answer = Read-Host $prompt
            if ($answer -eq '') { $answer = $cur }
            $urls[$i] = (Normalize-Url $answer)
        }
        [System.IO.File]::WriteAllLines($UrlFile, [string[]]$urls, [System.Text.UTF8Encoding]::new($false))
        Write-Host ''
        Write-Host ('  저장했습니다: ' + $UrlFile) -ForegroundColor Green
        $haveFile = $true
    }

    $filled = @($urls | Where-Object { $_ -ne '' })
    if ($filled.Count -eq 0) {
        Write-Host '  주소가 하나도 없어 실행을 멈춥니다. 4split_urls.txt 를 채워 주세요.' -ForegroundColor Yellow
        exit 3
    }

    Write-Host '  이번에 열 주소'
    for ($i = 0; $i -lt 4; $i++) {
        if ($urls[$i] -ne '') { Write-Host ('   ' + ($i + 1) + ') ' + $urls[$i]) }
        else { Write-Host ('   ' + ($i + 1) + ') (비어 있음 — 건너뜀)') -ForegroundColor DarkGray }
    }

    # 2) 브라우저 실행 파일 ------------------------------------------------
    $exe = $null
    foreach ($cand in $ExeCandidates) {
        if ($cand -and (Test-Path -LiteralPath $cand)) { $exe = $cand; break }
    }
    if (-not $exe) {
        $roots = @(
            'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths',
            'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths',
            'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths'
        )
        foreach ($root in $roots) {
            $key = Join-Path $root $ExeLeaf
            if (Test-Path -LiteralPath $key) {
                $val = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).'(default)'
                if ($val -and (Test-Path -LiteralPath $val)) { $exe = $val; break }
            }
        }
    }
    if (-not $exe) {
        throw ($BrowserName + ' 실행 파일(' + $ExeLeaf + ')을 찾지 못했습니다. 설치되어 있는지 확인하세요.')
    }
    Write-Host ''
    Write-Host ('  브라우저: ' + $exe) -ForegroundColor DarkGray

    # 3) 2번째 모니터 사각형 계산 -----------------------------------------
    Add-Type -AssemblyName System.Windows.Forms
    $screens = @([System.Windows.Forms.Screen]::AllScreens)
    if ($screens.Count -eq 0) { throw '모니터 정보를 읽지 못했습니다.' }

    $target = $null
    foreach ($s in $screens) { if (-not $s.Primary) { $target = $s; break } }
    $onlyOne = $false
    if (-not $target) {
        foreach ($s in $screens) { if ($s.Primary) { $target = $s; break } }
        $onlyOne = $true
    }
    if (-not $target) { $target = $screens[0] }

    $wa = $target.WorkingArea
    $mw = [int]$wa.Width
    $mh = [int]$wa.Height
    $halfW = [int][Math]::Floor($mw / 2)
    $halfH = [int][Math]::Floor($mh / 2)

    $rects = @(
        [pscustomobject]@{ X = [int]$wa.X;              Y = [int]$wa.Y;              W = $halfW;     H = $halfH },
        [pscustomobject]@{ X = [int]($wa.X + $halfW);   Y = [int]$wa.Y;              W = ($mw - $halfW); H = $halfH },
        [pscustomobject]@{ X = [int]$wa.X;              Y = [int]($wa.Y + $halfH);   W = $halfW;     H = ($mh - $halfH) },
        [pscustomobject]@{ X = [int]($wa.X + $halfW);   Y = [int]($wa.Y + $halfH);   W = ($mw - $halfW); H = ($mh - $halfH) }
    )

    if ($onlyOne) { Write-Host '  모니터가 1대뿐이라 주 모니터를 4등분합니다.' -ForegroundColor Yellow }
    Write-Host ('  대상 화면: ' + $target.DeviceName + '   ' + $mw + ' x ' + $mh + '  (원점 ' + $wa.X + ', ' + $wa.Y + ')')
    Write-Host ('  작업 영역 기준(작업 표시줄 제외): ' + $wa.Width + ' x ' + $wa.Height)

    # 4) 창 4개 열고 배치 --------------------------------------------------
    Enable-Win32
    $seen = @()
    foreach ($w in @(Get-BrowserWindows)) { $seen += $w.ToInt64() }
    $placed = 0
    $failed = 0

    Write-Host ''
    for ($i = 0; $i -lt 4; $i++) {
        if ($urls[$i] -eq '') { continue }
        $r = $rects[$i]
        $label = '  ' + ($i + 1) + '번 칸'
        Write-Host ($label + ' → ' + $urls[$i])
        Write-Host ('          위치 ' + $r.X + ',' + $r.Y + '  크기 ' + $r.W + 'x' + $r.H) -ForegroundColor DarkGray

        $argLine = '--app="' + $urls[$i] + '" --window-position=' + $r.X + ',' + $r.Y + ' --window-size=' + $r.W + ',' + $r.H
        Start-Process -FilePath $exe -ArgumentList $argLine | Out-Null

        $handle = Wait-NewWindow -Before $seen -TimeoutSec 20
        if ($null -eq $handle) {
            Write-Host '          창을 찾지 못했습니다. (같은 주소가 이미 열려 있으면 그 창을 씁니다)' -ForegroundColor Yellow
            $failed++
            continue
        }
        $seen += $handle.ToInt64()
        $moved = Place-Window -Handle $handle -Rect $r
        $placed++
        if ($moved) {
            Write-Host '          배치 완료' -ForegroundColor Green
        }
        else {
            Write-Host '          창은 열렸지만 위치 이동이 거부되었습니다(브라우저를 관리자 권한으로 실행 중일 수 있음)' -ForegroundColor Yellow
            $failed++
        }
    }

    Write-Host ''
    if ($placed -eq 0) {
        Write-Host '  배치한 창이 없습니다. 브라우저가 이미 실행 중인지 확인해 보세요.' -ForegroundColor Yellow
        exit 4
    }
    Write-Host ('  완료: ' + $placed + '개 창을 2×2로 배치했습니다.') -ForegroundColor Green
    if ($failed -gt 0) {
        Write-Host ('  (' + $failed + '개 칸은 창을 찾지 못해 배치하지 못했습니다)') -ForegroundColor Yellow
        exit 5
    }
    Write-Host '  창이 겹쳐 보이면 잠시 뒤 다시 실행하거나, 창을 하나씩 최대화/복원해 보세요.'
    Write-Host ''
    Write-Host '  주소를 바꾸려면: 이 파일을 마우스 오른쪽 클릭 → 편집, 또는 4split_urls.txt 수정'
    exit 0
}
catch {
    Write-Host ''
    Write-Host ('  [오류] ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
