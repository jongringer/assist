#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SRT×4 바탕화면 아이콘 설치 .bat 생성기 (rev 3 — 크롬 확장 4분할 주소 연결판).

구성(설치 .bat 한 파일, UTF-8(BOM 없음) + CRLF):
  · 앞부분: 순수 ASCII 배치 헤더 — PowerShell 을 불러 자기 파일의 PS 블록만 잘라 실행
  · 뒷부분: '#<SRT4-PS>' 마커 뒤 PowerShell 블록
      - %LOCALAPPDATA%\\SRT-4split\\ 에
          srt-x4.ico          (아이콘, base64 내장)
          SRT-4split.ps1      (실행 런처: 크롬 새 창 → 2번 모니터 최대화, base64 내장)
          SRT-4split.cmd      (런처 호출용 배치, base64 내장)
          srt-x4-url.txt      (4분할 화면 주소 = chrome-extension://<ID>/viewer.html)
        를 풀고, 바탕화면(OneDrive 포함)에 'SRT×4.lnk' 바로가기를 만든다.
      - 설치 때 크롬(User Data\\*\\Secure Preferences·Preferences)을 훑어
        '4분할 보안 멀티뷰' 확장의 32자리 ID 를 자동 탐색해 기본 주소로 제시한다.
        (Enter = 그대로 사용 / 다른 주소 붙여넣기 허용)
"""
import base64
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FILES = os.path.join(ROOT, "files")
BUILD = os.path.join(HERE, "build")

EXT_ID = "pghgbfkhaeojiaafdpgbeiofkpnmghok"   # manifest.json 'key' 로 고정된 확장 ID
VIEWER_PATH = "viewer.html"


def b64_bytes(data, width=76):
    enc = base64.b64encode(data).decode("ascii")
    return "\n".join(enc[i:i + width] for i in range(0, len(enc), width))


def b64(path, width=76):
    with open(path, "rb") as f:
        return b64_bytes(f.read(), width)


# ──────────────────────────────────────────────────────────────────────────────
# 실행 런처 (PowerShell 5.1, UTF-8 BOM 으로 저장) — 크롬 새 창 → 2번 모니터 최대화
# ──────────────────────────────────────────────────────────────────────────────
LAUNCHER = r"""# ============================================================================
#  SRT×4 — '4분할 보안 멀티뷰' 화면을 2번 모니터에 최대화로 연다
#  주소: 같은 폴더 srt-x4-url.txt 의 첫 줄(# 주석·빈 줄 제외)
#  동작: 이미 4분할 창이 떠 있으면 그 창을 2번 모니터로 / 없으면 크롬 새 창
# ============================================================================
$ErrorActionPreference = 'Stop'
$Here       = Split-Path -Parent $MyInvocation.MyCommand.Path
$UrlFile    = Join-Path $Here 'srt-x4-url.txt'
$LogFile    = Join-Path $Here 'srt-x4-last.log'
$DefaultUrl = 'chrome-extension://__EXT_ID__/__VIEWER__'

function Write-Log([string]$Text) {
    try {
        $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $Text + "`r`n"
        [System.IO.File]::AppendAllText($LogFile, $line, (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

function Show-Notice([string]$Text) {
    Write-Log ('NOTICE: ' + $Text)
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [void][System.Windows.Forms.MessageBox]::Show($Text, 'SRT×4', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning)
    } catch { }
}

# ---------------------------------------------------------------- Win32 헬퍼
$Win32Source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class Srt4Win
{
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    private delegate bool MonitorEnumProc(IntPtr hMon, IntPtr hdc, IntPtr rect, IntPtr data);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern int GetClassName(IntPtr hWnd, StringBuilder buf, int max);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder buf, int max);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc cb, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern bool GetMonitorInfo(IntPtr hMon, ref MONITORINFO mi);

    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int x, int y, int w, int h, bool repaint);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();

    private static List<IntPtr> _list;
    private static EnumWindowsProc _cb;
    private static string _cls;

    public static IntPtr[] WindowsOfClass(string cls)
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

    public static string Title(IntPtr h)
    {
        StringBuilder sb = new StringBuilder(512);
        GetWindowText(h, sb, 512);
        return sb.ToString();
    }

    public static int PidOf(IntPtr h)
    {
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        return (int)pid;
    }

    public class Mon
    {
        public int Left, Top, Right, Bottom;
        public bool Primary;
    }

    private static List<Mon> _mons;
    private static MonitorEnumProc _mcb;

    public static Mon[] Monitors()
    {
        _mons = new List<Mon>();
        _mcb = delegate (IntPtr hMon, IntPtr hdc, IntPtr rect, IntPtr data)
        {
            MONITORINFO mi = new MONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
            if (GetMonitorInfo(hMon, ref mi))
            {
                Mon m = new Mon();
                m.Left = mi.rcWork.Left;
                m.Top = mi.rcWork.Top;
                m.Right = mi.rcWork.Right;
                m.Bottom = mi.rcWork.Bottom;
                m.Primary = (mi.dwFlags & 1u) == 1u;
                _mons.Add(m);
            }
            return true;
        };
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, _mcb, IntPtr.Zero);
        return _mons.ToArray();
    }
}
'@

function Enable-Win32 {
    if (-not ('Srt4Win' -as [type])) {
        Add-Type -TypeDefinition $Win32Source -Language CSharp
    }
}

function Get-Browser {
    $chrome = New-Object 'System.Collections.Generic.List[string]'
    $edge   = New-Object 'System.Collections.Generic.List[string]'
    foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
        if (-not $base) { continue }
        try { $chrome.Add((Join-Path $base 'Google\Chrome\Application\chrome.exe')) } catch { }
        try { $edge.Add((Join-Path $base 'Microsoft\Edge\Application\msedge.exe')) } catch { }
    }
    foreach ($c in $chrome) {
        if (Test-Path -LiteralPath $c) {
            return [pscustomobject]@{ Exe = $c; Proc = 'chrome'; Name = '크롬' }
        }
    }
    foreach ($c in $edge) {
        if (Test-Path -LiteralPath $c) {
            return [pscustomobject]@{ Exe = $c; Proc = 'msedge'; Name = '엣지' }
        }
    }
    $roots = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths',
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths'
    )
    foreach ($leaf in @('chrome.exe', 'msedge.exe')) {
        foreach ($root in $roots) {
            $key = Join-Path $root $leaf
            if (Test-Path -LiteralPath $key) {
                $v = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).'(default)'
                if ($v -and (Test-Path -LiteralPath $v)) {
                    if ($leaf -like 'chrome*') { return [pscustomobject]@{ Exe = $v; Proc = 'chrome'; Name = '크롬' } }
                    return [pscustomobject]@{ Exe = $v; Proc = 'msedge'; Name = '엣지' }
                }
            }
        }
    }
    return [pscustomobject]@{ Exe = $null; Proc = $null; Name = $null }
}

function Get-BrowserWindows([string]$ProcName) {
    $out = New-Object 'System.Collections.Generic.List[IntPtr]'
    foreach ($h in @([Srt4Win]::WindowsOfClass('Chrome_WidgetWin_1'))) {
        $p = [Srt4Win]::PidOf($h)
        if ($p -le 0) { continue }
        $pn = ''
        try { $pn = (Get-Process -Id $p -ErrorAction Stop).ProcessName.ToLower() } catch { continue }
        if ($pn -eq $ProcName) { $out.Add($h) }
    }
    return $out.ToArray()
}

function Find-ViewerWindow([string]$ProcName) {
    foreach ($h in @(Get-BrowserWindows $ProcName)) {
        $t = [Srt4Win]::Title($h)
        if ($t -and (($t -match '4분할') -or ($t -match '멀티뷰'))) { return $h.ToInt64() }
    }
    return [long]0
}

function Get-TargetMonitor {
    $mons = @([Srt4Win]::Monitors())
    if ($mons.Count -eq 0) { return [pscustomobject]@{ Monitor = $null; OnlyOne = $true } }
    foreach ($m in $mons) {
        if (-not $m.Primary) { return [pscustomobject]@{ Monitor = $m; OnlyOne = $false } }
    }
    return [pscustomobject]@{ Monitor = $mons[0]; OnlyOne = $true }
}

function Place-OnMonitor([IntPtr]$Handle, $Monitor) {
    if ($null -eq $Monitor) { return }
    $x = [int]$Monitor.Left
    $y = [int]$Monitor.Top
    $w = [int]($Monitor.Right - $Monitor.Left)
    $h = [int]($Monitor.Bottom - $Monitor.Top)

    [void][Srt4Win]::ShowWindow($Handle, 9)                 # SW_RESTORE
    Start-Sleep -Milliseconds 120
    [void][Srt4Win]::SetWindowPos($Handle, [IntPtr]::Zero, $x, $y, $w, $h, 0x0040)   # SWP_SHOWWINDOW
    Start-Sleep -Milliseconds 180
    [void][Srt4Win]::ShowWindow($Handle, 3)                 # SW_MAXIMIZE
    Start-Sleep -Milliseconds 350

    # 최대화가 먹히지 않은 창은 작업 영역 크기로 직접 채운다
    $r = New-Object 'Srt4Win+RECT'
    $ok = $false
    try { $ok = [Srt4Win]::GetWindowRect($Handle, [ref]$r) } catch { $ok = $false }
    if (-not $ok) {
        $r = New-Object 'Srt4Win+RECT'
    }
    $rw = $r.Right - $r.Left
    $rh = $r.Bottom - $r.Top
    if (($r.Left -ne $x) -or ($r.Top -ne $y) -or ($rw -lt ($w - 6)) -or ($rh -lt ($h - 6))) {
        [void][Srt4Win]::MoveWindow($Handle, $x, $y, $w, $h, $true)
    }
    [void][Srt4Win]::SetForegroundWindow($Handle)
}

# ---------------------------------------------------------------- 실행
try {
    Write-Log ('---- start  url-file=' + $UrlFile)

    $url = $DefaultUrl
    if (Test-Path -LiteralPath $UrlFile) {
        $line = $null
        try {
            $line = (Get-Content -LiteralPath $UrlFile -Encoding UTF8 |
                     Where-Object { $_.Trim() -ne '' -and (-not $_.Trim().StartsWith('#')) } |
                     Select-Object -First 1)
        } catch { }
        if ($line) { $url = $line.Trim() }
    }
    $url = $url.Trim('"').Trim("'")
    if ($url -eq '') { $url = $DefaultUrl }
    Write-Log ('target=' + $url)

    $browser = Get-Browser
    if (-not $browser.Exe) {
        Show-Notice ("크롬(또는 엣지) 실행 파일을 찾지 못했습니다.`r`n`r`n브라우저를 설치한 뒤 다시 눌러 주세요.")
        exit 1
    }
    Write-Log ('browser=' + $browser.Name + '  ' + $browser.Exe)

    Enable-Win32
    try { [void][Srt4Win]::SetProcessDPIAware() } catch { }

    $target = Get-TargetMonitor
    if ($target.Monitor) {
        Write-Log ('monitor work area: ' + $target.Monitor.Left + ',' + $target.Monitor.Top + '  ' + ($target.Monitor.Right - $target.Monitor.Left) + 'x' + ($target.Monitor.Bottom - $target.Monitor.Top) + '  primary=' + $target.Monitor.Primary + '  onlyOne=' + $target.OnlyOne)
    }

    # 이미 열려 있는 4분할 창이 있으면 새로 열지 않고 그 창을 2번 모니터로
    $existing = [long](Find-ViewerWindow $browser.Proc)
    if ($existing -ne 0) {
        Place-OnMonitor ([IntPtr]$existing) $target.Monitor
        Write-Log 'reused existing viewer window'
        exit 0
    }

    $before = New-Object 'System.Collections.Generic.List[long]'
    foreach ($h in @(Get-BrowserWindows $browser.Proc)) { $before.Add($h.ToInt64()) }

    $launchArgs = '--new-window "' + $url + '"'
    Start-Process -FilePath $browser.Exe -ArgumentList $launchArgs | Out-Null
    Write-Log ('launched: ' + $launchArgs)

    $handle = [IntPtr]::Zero
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        foreach ($h in @(Get-BrowserWindows $browser.Proc)) {
            if (-not $before.Contains($h.ToInt64())) { $handle = $h; break }
        }
        if ($handle.ToInt64() -ne 0) { break }
        Start-Sleep -Milliseconds 300
    }
    if ($handle.ToInt64() -eq 0) {
        Start-Sleep -Milliseconds 900
        $again = [long](Find-ViewerWindow $browser.Proc)
        if ($again -ne 0) { $handle = [IntPtr]$again }
    }
    if ($handle.ToInt64() -eq 0) {
        Show-Notice ("4분할 창을 찾지 못했습니다.`r`n`r`n브라우저는 열렸지만 창 위치를 옮기지 못했습니다. 열린 창을 2번 모니터로 끌어다 놓아 주세요.`r`n`r`n주소: " + $url)
        exit 2
    }

    Place-OnMonitor $handle $target.Monitor
    Write-Log 'placed new window'
    exit 0
}
catch {
    Show-Notice ("SRT×4 실행 중 문제가 생겼습니다.`r`n`r`n" + $_.Exception.Message)
    exit 1
}
"""

LAUNCHER = (LAUNCHER.replace("__EXT_ID__", EXT_ID)
                    .replace("__VIEWER__", VIEWER_PATH)
                    .replace("\n", "\r\n"))

# 런처 호출용 배치 (ASCII 만) — 콘솔은 최소화해서 띄우고 바로 빠진다
RUNNER_CMD = (
    "@echo off\r\n"
    "rem ===========================================================================\r\n"
    "rem  SRT x4 - open the '4 split secure multiview' extension view on the 2nd monitor\r\n"
    "rem  Target address: srt-x4-url.txt in this folder (first line that is not a comment).\r\n"
    "rem  The real work is in SRT-4split.ps1 (window placement).\r\n"
    "rem ===========================================================================\r\n"
    "setlocal\r\n"
    'set "PS=%~dp0SRT-4split.ps1"\r\n'
    'if not exist "%PS%" goto missing\r\n'
    'start "" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%PS%"\r\n'
    "endlocal\r\n"
    "exit /b 0\r\n"
    ":missing\r\n"
    "echo.\r\n"
    "echo   SRT-4split.ps1 not found next to this file.\r\n"
    "echo   Run srt-x4-desktop-setup.bat once to install it again.\r\n"
    "pause >nul\r\n"
    "endlocal\r\n"
    "exit /b 1\r\n"
)


# ──────────────────────────────────────────────────────────────────────────────
# 설치 PowerShell
# ──────────────────────────────────────────────────────────────────────────────
PS_TEMPLATE = r"""
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
try { $Host.UI.RawUI.WindowTitle = 'SRT×4 바탕화면 아이콘 설치' } catch { }

function Say([string]$Text, [string]$Color = 'Gray') { Write-Host ('  ' + $Text) -ForegroundColor $Color }
function Head([string]$Text) {
    Write-Host ''
    Say $Text 'Cyan'
    Say ('=' * 64) 'DarkCyan'
}

$Root = Join-Path $env:LOCALAPPDATA 'SRT-4split'
New-Item -ItemType Directory -Force -Path $Root | Out-Null

function Write-B64File([string]$Path, [string]$B64) {
    $clean = ($B64 -replace '\s', '')
    [System.IO.File]::WriteAllBytes($Path, [Convert]::FromBase64String($clean))
}

Head 'SRT×4 — 바탕화면 아이콘 설치 (4분할 확장 화면 연결)'
Say ('설치 폴더: ' + $Root)
Write-Host ''

# ── 1) 아이콘 ────────────────────────────────────────────────────────────────
$IcoPath = Join-Path $Root 'srt-x4.ico'
$IcoB64 = @'
__ICO__
'@
Write-B64File $IcoPath $IcoB64
Say ('① 아이콘 저장 완료  srt-x4.ico  (' + [Math]::Round((Get-Item -LiteralPath $IcoPath).Length / 1024, 1) + ' KB)') 'Green'

# ── 2) 실행 런처 ─────────────────────────────────────────────────────────────
$LauncherPs1 = Join-Path $Root 'SRT-4split.ps1'
$LauncherCmd = Join-Path $Root 'SRT-4split.cmd'
$Ps1B64 = @'
__LAUNCHER__
'@
$CmdB64 = @'
__RUNNER__
'@
Write-B64File $LauncherPs1 $Ps1B64
Write-B64File $LauncherCmd $CmdB64
Say '② 실행 런처 저장 완료  (SRT-4split.ps1 · SRT-4split.cmd)' 'Green'

# ── 3) 4분할 화면 주소 — 크롬 저장 정보에서 확장 ID 자동 탐색 ────────────────
$KnownId = '__EXT_ID__'
$ExtName = '4분할 보안 멀티뷰'
$UrlFile = Join-Path $Root 'srt-x4-url.txt'

function Get-ExtensionEntries {
    $list = New-Object 'System.Collections.Generic.List[object]'
    $roots = New-Object 'System.Collections.Generic.List[object]'
    if ($env:LOCALAPPDATA) {
        $roots.Add([pscustomobject]@{ Path = (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'); Browser = '크롬' })
        $roots.Add([pscustomobject]@{ Path = (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data'); Browser = '엣지' })
    }
    foreach ($root in $roots) {
        if (-not (Test-Path -LiteralPath $root.Path)) { continue }
        $dirs = @(Get-ChildItem -LiteralPath $root.Path -Directory -ErrorAction SilentlyContinue)
        foreach ($d in $dirs) {
            foreach ($fname in @('Secure Preferences', 'Preferences')) {
                $file = Join-Path $d.FullName $fname
                if (-not (Test-Path -LiteralPath $file)) { continue }
                $raw = $null
                try { $raw = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8) } catch { continue }
                $settings = $null
                try { $settings = ($raw | ConvertFrom-Json).extensions.settings } catch { $settings = $null }
                $countBefore = $list.Count
                if ($settings) {
                foreach ($p in $settings.PSObject.Properties) {
                    $id = [string]$p.Name
                    if ($id -notmatch '^[a-p]{32}$') { continue }
                    $s = $p.Value
                    $name = ''
                    $path = ''
                    $state = -1
                    try { if ($s.manifest -and $s.manifest.name) { $name = [string]$s.manifest.name } } catch { }
                    try { if ($s.path) { $path = [string]$s.path } } catch { }
                    try { if ($null -ne $s.state) { $state = [int]$s.state } } catch { }
                    $list.Add([pscustomobject]@{
                        Browser = $root.Browser
                        Profile = $d.Name
                        Id      = $id
                        Name    = $name
                        Path    = $path
                        State   = $state
                        Source  = $fname
                    })
                }
                }
                # JSON 해석이 실패했거나 항목을 못 읽어도, 파일 안에 확장 ID 문자열이 있으면 인정한다
                if (($list.Count -eq $countBefore) -and ($raw -match [regex]::Escape($KnownId))) {
                    $list.Add([pscustomobject]@{
                        Browser = $root.Browser
                        Profile = $d.Name
                        Id      = $KnownId
                        Name    = $ExtName
                        Path    = ''
                        State   = -1
                        Source  = $fname + ' (본문 검색)'
                    })
                }
            }
        }
    }
    return $list.ToArray()
}

function Get-BestExtension($Entries) {
    $best = $null
    $bestScore = 0
    foreach ($e in $Entries) {
        $score = 0
        $matched = $false
        if ($e.Id -eq $KnownId) { $score += 100; $matched = $true }
        if ($e.Name -eq $ExtName) { $score += 60; $matched = $true }
        elseif ($e.Name -match '4분할|멀티뷰|4split|multiview') { $score += 40; $matched = $true }
        if ($e.Path -match '4split|multiview') { $score += 20; $matched = $true }
        if (-not $matched) { continue }
        if ($e.State -eq 1) { $score += 5 }
        if ($e.Profile -eq 'Default') { $score += 2 }
        if ($e.Browser -eq '크롬') { $score += 1 }
        if ($score -gt $bestScore) { $bestScore = $score; $best = $e }
    }
    return $best
}

function Normalize-Target([string]$Value) {
    if ($null -eq $Value) { return '' }
    $u = $Value.Trim().Trim('"').Trim("'")
    if ($u -eq '') { return '' }
    if ($u -match '^[a-zA-Z][a-zA-Z0-9+.\-]*://') { return $u }
    return 'https://' + $u
}

Head '4분할 화면 주소 확인'

$SavedUrl = ''
if (Test-Path -LiteralPath $UrlFile) {
    try {
        $first = (Get-Content -LiteralPath $UrlFile -Encoding UTF8 |
                  Where-Object { $_.Trim() -ne '' -and (-not $_.Trim().StartsWith('#')) } |
                  Select-Object -First 1)
        if ($first) { $SavedUrl = $first.Trim() }
    } catch { }
}

$entries = @(Get-ExtensionEntries)
$found = Get-BestExtension $entries
$defaultUrl = ''

if ($found) {
    $defaultUrl = 'chrome-extension://' + $found.Id + '/viewer.html'
    Say '크롬 저장 정보에서 4분할 확장을 찾았습니다.' 'Green'
    $stateText = '사용 안 함'
    if ($found.State -eq 1) { $stateText = '사용' }
    Say ('  브라우저: ' + $found.Browser + '   프로필: ' + $found.Profile + '   상태: ' + $stateText)
    if ($found.Name) { Say ('  확장 이름: ' + $found.Name) }
    Say ('  주소: ' + $defaultUrl) 'White'
    if (($found.Browser -eq '엣지') -or (($found.Profile -ne 'Default') -and ($found.Profile -ne ''))) {
        Say "  안내 — 이 확장이 다른 브라우저/프로필에 있습니다. 아이콘은 크롬(기본 프로필)로 열리므로, 그 화면이 안 뜨면 크롬을 그 프로필로 열어 둔 뒤 다시 눌러 보세요." 'Yellow'
    }
} else {
    Say ('크롬 저장 정보에서 ‘' + $ExtName + '’ 확장 ID를 찾지 못했습니다.') 'Yellow'
    Say '  크롬에서 4분할 화면을 한 번 연 뒤, 주소창의 chrome-extension://.../viewer.html 주소를 복사해 붙여넣어 주세요.'
    Say ('  (Enter만 누르면 예전에 만든 4분할 확장의 고정 주소를 씁니다: chrome-extension://' + $KnownId + '/viewer.html)') 'DarkGray'
    Say ('  크롬·엣지에서 읽은 확장 항목: ' + $entries.Count + '개') 'DarkGray'
    if ($SavedUrl) { $defaultUrl = $SavedUrl }
    else { $defaultUrl = 'chrome-extension://' + $KnownId + '/viewer.html' }
}

if ($SavedUrl -and ($SavedUrl -ne $defaultUrl)) {
    Say ('  지난번에 저장해 둔 주소: ' + $SavedUrl) 'DarkGray'
}

Write-Host ''
$answer = ''
try { $answer = Read-Host ('  주소 [Enter = ' + $defaultUrl + ']') } catch { $answer = '' }

$target = $defaultUrl
if ($answer -and $answer.Trim() -ne '') { $target = $answer }
$target = Normalize-Target $target
if ($target -eq '') { $target = $defaultUrl }

if ($target -match '^(chrome|edge|about):') {
    Say ('  주의: ' + $target + ' 은(는) 브라우저가 밖에서 열어 주지 않는 형식입니다. chrome-extension://.../viewer.html 또는 http(s) 주소를 권합니다.') 'Yellow'
}

[System.IO.File]::WriteAllText($UrlFile, $target + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
Say ('③ 주소 저장 완료: ' + $target) 'Green'
Say ('   (' + $UrlFile + ')') 'DarkGray'

# ── 4) 바탕화면 바로가기 'SRT×4' ────────────────────────────────────────────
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
    Say ('  ' + $LauncherCmd)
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
        if ($old -and ($old -ne $LauncherCmd)) {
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
    $sc.TargetPath = $LauncherCmd
    $sc.WorkingDirectory = $Root
    $sc.IconLocation = ($IcoPath + ',0')
    $sc.Description = 'SRT×4 — 4분할 확장 화면을 2번 모니터에 최대화로 열기'
    $sc.WindowStyle = 7
    $sc.Save()
    Say ('④ 바로가기 만들기 완료: ' + $lnk) 'Green'
    $made++
}

# 아이콘 캐시 새로 고침을 요청(탐색기)
try {
    $sig = '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, int flags, IntPtr item1, IntPtr item2);'
    $t = Add-Type -MemberDefinition $sig -Name 'ShellNotify4' -Namespace 'SRT4' -PassThru
    $t::SHChangeNotify(0x08000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero)
} catch { }

Write-Host ''
Say '설치가 끝났습니다. 바탕화면의 ‘SRT×4’ 아이콘을 두 번 누르면 4분할 화면이 2번 모니터에 최대화로 열립니다.' 'White'
Say '· 이미 4분할 창이 떠 있으면 새로 열지 않고 그 창을 2번 모니터로 옮깁니다.'
Say ('· 주소를 바꾸려면 이 파일을 고치세요: ' + $UrlFile)
Say '· 아이콘이 옛 모양으로 보이면 바탕화면에서 F5(새로 고침)를 한 번 눌러 주세요.'
Write-Host ''

$tryRun = ''
try { $tryRun = Read-Host '  지금 한 번 시험 실행할까요? (y = 지금 열기 / Enter = 나중에)' } catch { $tryRun = '' }
if ($tryRun -and $tryRun.Trim().ToLower().StartsWith('y')) {
    Say '시험 실행 중...' 'Cyan'
    try {
        Start-Process -FilePath 'powershell.exe' -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $LauncherPs1 + '"') | Out-Null
        Say '창이 2번 모니터에 뜨지 않으면, 열린 창을 그 모니터로 끌어다 놓고 다시 시험해 보세요.' 'DarkGray'
    } catch {
        Say ('시험 실행 실패: ' + $_.Exception.Message) 'Yellow'
    }
}

Write-Host ''
exit 0
"""


def build():
    ico_b64 = b64(os.path.join(FILES, "srt-x4.ico"))

    launcher_bytes = b"\xef\xbb\xbf" + LAUNCHER.encode("utf-8")
    launcher_b64 = b64_bytes(launcher_bytes)
    runner_b64 = b64_bytes(RUNNER_CMD.encode("ascii"))

    os.makedirs(BUILD, exist_ok=True)
    with open(os.path.join(BUILD, "SRT-4split.ps1"), "wb") as f:
        f.write(launcher_bytes)
    with open(os.path.join(BUILD, "SRT-4split.cmd"), "wb") as f:
        f.write(RUNNER_CMD.encode("ascii"))

    header = (
        "@echo off\r\n"
        "rem ===========================================================================\r\n"
        "rem  SRT x4 - desktop shortcut installer (icon + 4-split extension view)\r\n"
        "rem  One click: writes the icon, the launcher and the target address to\r\n"
        "rem  %LOCALAPPDATA%\\SRT-4split and creates a desktop shortcut named SRT x4.\r\n"
        "rem  The installer reads Chrome's profile files to find the 4-split extension ID\r\n"
        "rem  and asks for chrome-extension://<ID>/viewer.html (Enter keeps it).\r\n"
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
    ps = ps.replace("__ICO__", ico_b64)
    ps = ps.replace("__LAUNCHER__", launcher_b64)
    ps = ps.replace("__RUNNER__", runner_b64)
    ps = ps.replace("__EXT_ID__", EXT_ID)

    text = header + ps.replace("\r\n", "\n").replace("\n", "\r\n")
    out = os.path.join(FILES, "srt-x4-desktop-setup.bat")
    with open(out, "wb") as f:
        f.write(text.encode("utf-8"))
    print("launcher ps1:", len(launcher_bytes), "bytes")
    print("launcher cmd:", len(RUNNER_CMD.encode("ascii")), "bytes")
    print("bat:", out, os.path.getsize(out), "bytes")


if __name__ == "__main__":
    build()
