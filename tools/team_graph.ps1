# Live team graph for the Maemae Moa team. Run inside a Herdr pane.
# Source is ASCII-only on purpose: Windows PowerShell 5.1 misreads UTF-8 files without a BOM.
# Display text lives in team_graph.labels.json (UTF-8); without that file the English defaults below are used.
param(
    [string]$LeadPane = 'w1:p1',
    [int]$FrameMs = 200,
    [int]$AgentSeconds = 2,
    [int]$GitSeconds = 6,
    [int]$HistoryMinutes = 30,
    [int]$Width = 0,
    [int]$Height = 0,
    [ValidateSet('Auto', 'Claude', 'Codex')]
    [string]$Team = 'Auto',
    [switch]$Once,
    [switch]$Plain
)

$ErrorActionPreference = 'Continue'
$repoDir = Split-Path -Parent $PSScriptRoot
$worktreeDir = Join-Path (Split-Path -Parent $repoDir) ((Split-Path -Leaf $repoDir) + '-worktrees')
$claudeWorktreeDir = $worktreeDir
$codexWorktreeDir = Join-Path (Split-Path -Parent $repoDir) (((Split-Path -Leaf $repoDir) -replace '-claude$', '') + '-codex-worktrees')
$handoffFile = Join-Path $repoDir '.team\codex-graph-handoff.json'
$script:ActiveTeam = 'Claude'
$progressFile = Join-Path $repoDir '.team\progress.json'
$labelFile = Join-Path $PSScriptRoot 'team_graph.labels.json'
$historyFile = Join-Path $repoDir '.team\graph_history.json'
$worktimeFile = Join-Path $repoDir '.team\graph_worktime.json'

$E = [string][char]27
function Rgb([int]$r, [int]$g, [int]$b) { return "${E}[38;2;${r};${g};${b}m" }
function Glyph([int]$code) { return [string][char]$code }

$Bold = "${E}[1m"
$col = @{
    Lead   = (Rgb 203 166 247)
    Front  = (Rgb 137 220 235)
    Back   = (Rgb 166 227 161)
    Review = (Rgb 249 226 175)
    Nas    = (Rgb 137 180 250)
    Text   = (Rgb 205 214 244)
    Gray   = (Rgb 147 153 178)
    Dim    = (Rgb 88 91 112)
    White  = (Rgb 255 255 255)
    Work   = (Rgb 250 179 135)
    Done   = (Rgb 166 227 161)
    Block  = (Rgb 243 139 168)
    Hash   = (Rgb 180 190 254)
    Faint  = (Rgb 49 50 68)
}
$g = @{
    TL = (Glyph 0x256D); TR = (Glyph 0x256E); BR = (Glyph 0x256F); BL = (Glyph 0x2570)
    H = (Glyph 0x2500); V = (Glyph 0x2502); TD = (Glyph 0x252C); TU = (Glyph 0x2534); X = (Glyph 0x253C)
    CL = (Glyph 0x250C); CR = (Glyph 0x2510); Heavy = (Glyph 0x2501)
    Ring = (Glyph 0x25CB); Dia = (Glyph 0x25C6); Check = (Glyph 0x2714)
    Bar = (Glyph 0x258C); Mid = (Glyph 0x00B7); Full = (Glyph 0x2588); Shade = (Glyph 0x2591)
    Sq = (Glyph 0x25A0); Dots = (Glyph 0x2026)
}
$spinner = @(0x280B, 0x2819, 0x2839, 0x2838, 0x283C, 0x2834, 0x2826, 0x2827, 0x2807, 0x280F | ForEach-Object { [string][char]$_ })

$roles = @(
    @{ Key = 'FRONT';  Name = 'claude-frontend'; Dir = 'mobile'; Branch = 'work/mobile'; Metric = 'web';   Color = $col.Front }
    @{ Key = 'BACK';   Name = 'claude-backend';  Dir = 'server'; Branch = 'work/server'; Metric = 'app';   Color = $col.Back }
    @{ Key = 'REVIEW'; Name = 'claude-reviewer'; Dir = 'review'; Branch = 'work/review'; Metric = 'tests'; Color = $col.Review }
    @{ Key = 'LEDGER'; Name = 'claude-ledger';   Dir = 'ledger'; Branch = 'work/ledger'; Metric = 'ledger'; Color = $col.Nas }
)
foreach ($role in $roles) {
    # Keep the same history row across the handoff; only the live agent name changes.
    $role.HistoryKey = $role.Name
    $role.Suffix = $role.Name -replace '^claude-', ''
}

# ---------- labels ----------

$L = @{
    title = 'MAEMAE MOA'; team = 'CLAUDE TEAM'; codexTeam = 'CODEX TEAM'; lead = 'LEAD'
    roles = @{ FRONT = 'FRONT'; BACK = 'BACK'; REVIEW = 'REVIEW'; NAS = 'NAS'; LEDGER = 'LEDGER' }
    refs = @{ main = 'main'; mobile = 'mobile'; server = 'server'; review = 'review'; nas = 'nas'; ledger = 'ledger' }
    status = @{ working = 'working'; idle = 'idle'; done = 'done'; blocked = 'BLOCKED'; offline = 'offline'; unknown = 'unknown' }
    metric = @{ web = 'web {0:N0} ln'; app = 'app {0:N0} ln'; tests = 'tests {0:N0}'; nas = 'plan {0:N0} ln +{1}'; ledger = 'ledger {0:N0} ln'; empty = '-' }
    ahead = '+{0}'; dirty = '~{0}'; noWorktree = 'worktree not created'
    pipeline = 'PIPELINE'; commits = 'COMMITS'; quit = 'Ctrl+C'
    timeline = 'LAST {0} MIN - 1 CELL = 1 MIN'; now = 'now'; mergeFrom = 'merge {0}'; worked = 'WORKED'
    herdrDown = 'herdr not reachable - retrying'
    units = @{ s = 's'; m = 'm'; h = 'h'; d = 'd' }
    ago = ''
}
if (Test-Path -LiteralPath $labelFile) {
    try {
        $loaded = (Get-Content -LiteralPath $labelFile -Raw -Encoding UTF8 | ConvertFrom-Json)
        foreach ($p in $loaded.PSObject.Properties) {
            if ($p.Value -is [string]) { $L[$p.Name] = $p.Value }
            elseif ($L.ContainsKey($p.Name) -and $L[$p.Name] -is [hashtable]) {
                foreach ($q in $p.Value.PSObject.Properties) { $L[$p.Name][$q.Name] = [string]$q.Value }
            }
        }
    }
    catch { }
}
foreach ($role in $roles) { $role.Label = [string]$L.roles[$role.Key] }

$script:Frame = 0
$script:HerdrOk = $true
$script:Agents = @{}
$script:State = @{}
$script:History = @{}
$script:HistorySaved = [long]0
$script:WorkSeconds = [double]0
$script:WorkTick = $null
$script:WorkSaved = [datetime]::MinValue
$script:WorkShown = [double]0
$script:Git = @{}
$script:Commits = @()
$script:Progress = $null
$script:W = 0
$script:H = 0

# ---------- canvas ----------

function Test-WideCode([int]$n) {
    if ($n -lt 0x1100) { return $false }
    return (($n -le 0x115F) -or ($n -ge 0x2E80 -and $n -le 0xA4CF) -or ($n -ge 0xAC00 -and $n -le 0xD7A3) -or
        ($n -ge 0xF900 -and $n -le 0xFAFF) -or ($n -ge 0xFE30 -and $n -le 0xFE4F) -or
        ($n -ge 0xFF00 -and $n -le 0xFF60) -or ($n -ge 0xFFE0 -and $n -le 0xFFE6))
}

function Get-TextWidth([string]$s) {
    $w = 0
    for ($i = 0; $i -lt $s.Length; $i++) { if (Test-WideCode ([int]$s[$i])) { $w += 2 } else { $w += 1 } }
    return $w
}

function Fit([string]$s, [int]$max) {
    if ($max -le 0 -or [string]::IsNullOrEmpty($s)) { return '' }
    $w = 0
    $sb = New-Object System.Text.StringBuilder
    for ($i = 0; $i -lt $s.Length; $i++) {
        $cw = 1
        if (Test-WideCode ([int]$s[$i])) { $cw = 2 }
        if (($w + $cw) -gt $max) { break }
        [void]$sb.Append($s[$i])
        $w += $cw
    }
    return $sb.ToString()
}

function New-Canvas([int]$h, [int]$w) {
    $script:H = $h
    $script:W = $w
    $script:CH = New-Object 'object[]' $h
    $script:CK = New-Object 'object[]' $h
    for ($r = 0; $r -lt $h; $r++) {
        $a = New-Object 'string[]' $w
        $b = New-Object 'string[]' $w
        for ($c = 0; $c -lt $w; $c++) { $a[$c] = ' '; $b[$c] = '' }
        $script:CH[$r] = $a
        $script:CK[$r] = $b
    }
}

function Put([int]$r, [int]$c, [string]$text, [string]$color) {
    if ($r -lt 0 -or $r -ge $script:H -or [string]::IsNullOrEmpty($text)) { return }
    $rowC = $script:CH[$r]
    $rowK = $script:CK[$r]
    $w = $script:W
    for ($i = 0; $i -lt $text.Length; $i++) {
        if ($c -ge $w) { break }
        $ch = [string]$text[$i]
        $n = [int]$text[$i]
        $wide = $false
        if ($n -ge 0x1100) {
            if ($n -ge 0xD800 -and $n -le 0xDFFF) { $ch = '?' } else { $wide = Test-WideCode $n }
        }
        if ($c -ge 0) {
            if ($wide -and ($c + 1) -ge $w) { break }
            $rowC[$c] = $ch
            $rowK[$c] = $color
            if ($wide) { $rowC[$c + 1] = ''; $rowK[$c + 1] = $color }
        }
        if ($wide) { $c += 2 } else { $c += 1 }
    }
}

function PutRight([int]$r, [int]$rightCol, [string]$text, [string]$color) {
    Put $r ($rightCol - (Get-TextWidth $text) + 1) $text $color
}

function Put-Box([int]$r, [int]$c, [int]$bw, [int]$bh, [string]$color) {
    Put $r $c ($g.TL + ($g.H * ($bw - 2)) + $g.TR) $color
    for ($i = 1; $i -lt ($bh - 1); $i++) {
        Put ($r + $i) $c $g.V $color
        Put ($r + $i) ($c + $bw - 1) $g.V $color
    }
    Put ($r + $bh - 1) $c ($g.BL + ($g.H * ($bw - 2)) + $g.BR) $color
}

function Get-CanvasLines([bool]$ansi) {
    $lines = New-Object System.Collections.Generic.List[string]
    for ($r = 0; $r -lt $script:H; $r++) {
        $rowC = $script:CH[$r]
        $rowK = $script:CK[$r]
        $sb = New-Object System.Text.StringBuilder
        $cur = ''
        for ($c = 0; $c -lt $script:W; $c++) {
            if ($ansi) {
                $k = $rowK[$c]
                if ($k -ne $cur -and $rowC[$c] -ne ' ') {
                    [void]$sb.Append("${E}[0m")
                    if ($k) { [void]$sb.Append($k) }
                    $cur = $k
                }
            }
            [void]$sb.Append($rowC[$c])
        }
        if ($ansi) { [void]$sb.Append("${E}[0m") }
        $lines.Add($sb.ToString())
    }
    return $lines
}

# ---------- formatting ----------

function Format-Age([long]$unixSeconds) {
    $d = [long]([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $unixSeconds)
    if ($d -lt 0) { $d = 0 }
    $text = ''
    if ($d -lt 60) { $text = ('{0}{1}' -f $d, $L.units.s) }
    elseif ($d -lt 3600) { $text = ('{0}{1}' -f [Math]::Floor($d / 60), $L.units.m) }
    elseif ($d -lt 86400) { $text = ('{0}{1}' -f [Math]::Floor($d / 3600), $L.units.h) }
    else { $text = ('{0}{1}' -f [Math]::Floor($d / 86400), $L.units.d) }
    return ($text + $L.ago)
}

function Format-Span([TimeSpan]$t) {
    if ($t.TotalSeconds -lt 60) { return ('{0}{1}' -f [int][Math]::Floor($t.TotalSeconds), $L.units.s) }
    if ($t.TotalMinutes -lt 60) { return ('{0}{1}' -f [int][Math]::Floor($t.TotalMinutes), $L.units.m) }
    return ('{0}{1} {2}{3}' -f [int][Math]::Floor($t.TotalHours), $L.units.h, $t.Minutes, $L.units.m)
}

function Get-StatusStyle([string]$status) {
    $word = [string]$L.status[$status]
    if (-not $word) { $word = [string]$L.status.unknown }
    switch ($status) {
        'working' { return @{ Icon = $spinner[$script:Frame % $spinner.Count]; Word = $word; Color = $col.Work } }
        'idle'    { return @{ Icon = $g.Ring; Word = $word; Color = $col.Gray } }
        'done'    { return @{ Icon = $g.Check; Word = $word; Color = $col.Done } }
        'blocked' {
            $c = $col.Block
            if (([Math]::Floor($script:Frame / 3) % 2) -eq 0) { $c = $Bold + $col.Block }
            return @{ Icon = '!'; Word = $word; Color = $c }
        }
        'offline' { return @{ Icon = $g.Mid; Word = $word; Color = $col.Dim } }
        default   { return @{ Icon = '?'; Word = $word; Color = $col.Gray } }
    }
}

function Get-StatusOf([string]$key) {
    if ($script:State.ContainsKey($key)) { return [string]$script:State[$key].Status }
    return 'offline'
}

function Get-ElapsedOf([string]$key) {
    if ($script:State.ContainsKey($key)) { return (Format-Span ((Get-Date) - $script:State[$key].Since)) }
    return ''
}

function Get-CellColor([string]$status) {
    switch ($status) {
        'working' { return $col.Work }
        'blocked' { return $col.Block }
        'done'    { return $col.Done }
        'idle'    { return $col.Gray }
        default   { return $col.Dim }
    }
}

# Shorten text so it reads as a deliberate abbreviation instead of a cut-off line.
function Get-ShortText([string]$s, [int]$max) {
    if ($max -le 0 -or [string]::IsNullOrEmpty($s)) { return '' }
    if ((Get-TextWidth $s) -le $max) { return $s }
    $cut = Fit $s ($max - 1)
    $sp = $cut.LastIndexOf(' ')
    if ($sp -gt [int]($cut.Length / 2)) { $cut = $cut.Substring(0, $sp) }
    $open = $cut.LastIndexOf('(')
    if ($open -gt 0 -and $cut.IndexOf(')', $open) -lt 0) { $cut = $cut.Substring(0, $open) }
    return ($cut.TrimEnd([char[]]@(' ', ',', ':', [char]0x00B7)) + $g.Dots)
}

function Get-ShortSubject([string]$s, [int]$max) {
    if ([string]::IsNullOrEmpty($s)) { return '' }
    $text = $s.Trim()
    $m = [regex]::Match($text, "^Merge (?:remote-tracking )?branch '([^']+)'")
    if ($m.Success) { $text = ($L.mergeFrom -f $m.Groups[1].Value) }
    while ($text -match '\s*\([^()]*\)\s*$') { $text = ($text -replace '\s*\([^()]*\)\s*$', '') }
    if ((Get-TextWidth $text) -le $max) { return $text }
    $first = ($text -split ',\s')[0]
    if ($first.Length -lt $text.Length -and ((Get-TextWidth $first) + 1) -le $max) { return ($first + $g.Dots) }
    return (Get-ShortText $text $max)
}

# Team work time: wall-clock seconds during which at least one agent (lead included) was working.
# It only advances while this graph is running, and is kept in .team\graph_worktime.json.
function Test-TeamWorking {
    foreach ($k in (@('__lead') + @($roles | ForEach-Object { $_.Name }))) {
        if ((Get-StatusOf $k) -eq 'working') { return $true }
    }
    return $false
}

function Format-Clock([double]$seconds) {
    $s = [long][Math]::Floor($seconds)
    return ('{0}:{1:00}:{2:00}' -f [long][Math]::Floor($s / 3600), [long]([Math]::Floor($s / 60) % 60), [long]($s % 60))
}

# First run only: estimate the time already worked from commit times (gaps up to 30 minutes count, plus 15 minutes per session).
function Get-WorkEstimate {
    try {
        $stamps = @(& git -C $repoDir log --all --format=%ct 2>$null | ForEach-Object { [long]$_ } | Sort-Object -Unique)
        if ($stamps.Count -eq 0) { return [double]0 }
        $total = [double]900
        for ($i = 1; $i -lt $stamps.Count; $i++) {
            $gap = $stamps[$i] - $stamps[$i - 1]
            if ($gap -le 1800) { $total += $gap } else { $total += 900 }
        }
        return $total
    }
    catch { return [double]0 }
}

function Read-WorkTime {
    if (Test-Path -LiteralPath $worktimeFile) {
        try { $script:WorkSeconds = [double]((Get-Content -LiteralPath $worktimeFile -Raw -Encoding UTF8 | ConvertFrom-Json).seconds); return } catch { }
    }
    $script:WorkSeconds = Get-WorkEstimate
}

function Save-WorkTime {
    try {
        $json = (@{ seconds = [long][Math]::Floor($script:WorkSeconds); saved = (Get-Date).ToString('s') } | ConvertTo-Json -Compress)
        [IO.File]::WriteAllText($worktimeFile, $json, (New-Object System.Text.UTF8Encoding $false))
        $script:WorkSaved = Get-Date
    }
    catch { }
}

function Update-WorkTime {
    $now = Get-Date
    if ($null -ne $script:WorkTick) {
        $delta = ($now - $script:WorkTick).TotalSeconds
        # a long gap means the machine slept or the loop stalled: do not count it
        if ($delta -gt 0 -and $delta -lt 60 -and (Test-TeamWorking)) { $script:WorkSeconds += $delta }
    }
    $script:WorkTick = $now
    if ($live -and ($now - $script:WorkSaved).TotalSeconds -ge 20) { Save-WorkTime }
}

# ---------- data ----------

function Update-TeamSelection($agents) {
    $selected = $Team
    if ($selected -eq 'Auto') {
        $selected = 'Claude'
        if (Test-Path -LiteralPath $handoffFile) {
            try {
                $handoff = Get-Content -LiteralPath $handoffFile -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($handoff.state -eq 'codex') { $selected = 'Codex' }
                elseif ($handoff.state -eq 'pending') {
                    $previous = @($agents | Where-Object { $_.name -eq 'claude-frontend' })
                    $next = @($agents | Where-Object { $_.name -in @('codex-frontend', 'codex-backend', 'codex-reviewer', 'codex-ledger') })
                    if ($previous.Count -eq 1 -and $previous[0].agent_status -in @('idle', 'done') -and $next.Count -eq 4) {
                        $previousDir = Join-Path $claudeWorktreeDir 'mobile'
                        $head = & git -C $previousDir rev-parse HEAD 2>$null
                        $headOk = ($LASTEXITCODE -eq 0 -and $head -and $head -ne $handoff.frontendBaseline)
                        $dirty = @(& git -C $previousDir status --porcelain --untracked-files=all 2>$null)
                        $clean = ($LASTEXITCODE -eq 0 -and $dirty.Count -eq 0)
                        if ($headOk -and $clean) {
                            $selected = 'Codex'
                            if ($live) {
                                $handoff.state = 'codex'
                                $handoff | Add-Member -NotePropertyName completedAt -NotePropertyValue (Get-Date).ToString('s') -Force
                                $handoff | Add-Member -NotePropertyName frontendCommit -NotePropertyValue ([string]$head) -Force
                                [IO.File]::WriteAllText($handoffFile, ($handoff | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding $false))
                                Save-WorkTime
                                Save-ActivityLog
                            }
                        }
                    }
                }
            }
            catch { }
        }
    }
    if ($selected -eq $script:ActiveTeam) { return }
    $script:ActiveTeam = $selected
    if ($selected -eq 'Codex') {
        $L.team = $L.codexTeam
        $script:worktreeDir = $codexWorktreeDir
        foreach ($role in $roles) { $role.Name = 'codex-' + $role.Suffix; $role.Branch = 'work/codex-' + $role.Dir }
    }
}

function Update-Agents {
    $list = $null
    try {
        $raw = (& herdr agent list 2>$null | Out-String)
        $list = ($raw | ConvertFrom-Json).result.agents
        $script:HerdrOk = $true
    }
    catch { $script:HerdrOk = $false; return }
    Update-TeamSelection $list
    $map = @{}
    foreach ($a in $list) {
        if ($a.name) { $map[[string]$a.name] = $a }
        if ($a.pane_id -eq $LeadPane) { $map['__lead'] = $a }
    }
    $script:Agents = $map
    $keys = @('__lead') + @($roles | ForEach-Object { $_.Name })
    foreach ($k in $keys) {
        $st = 'offline'
        if ($map.ContainsKey($k)) { $st = [string]$map[$k].agent_status }
        if (-not $script:State.ContainsKey($k) -or $script:State[$k].Status -ne $st) {
            $script:State[$k] = @{ Status = $st; Since = (Get-Date) }
        }
    }
}

# Activity log: one entry per wall-clock minute and agent, holding the strongest status seen in that minute.
function Get-NowMinute { return [long][Math]::Floor([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() / 60) }

function Get-StatusRank([string]$status) {
    switch ($status) {
        'blocked' { return 4 }
        'working' { return 3 }
        'done'    { return 2 }
        'idle'    { return 1 }
        default   { return 0 }
    }
}

function Save-ActivityLog {
    try {
        $out = @{}
        foreach ($k in $script:History.Keys) {
            $row = @{}
            foreach ($m in $script:History[$k].Keys) { $row[[string]$m] = [string]$script:History[$k][$m] }
            $out[[string]$k] = $row
        }
        [IO.File]::WriteAllText($historyFile, ($out | ConvertTo-Json -Depth 4 -Compress), (New-Object System.Text.UTF8Encoding $false))
    }
    catch { }
}

function Read-ActivityLog {
    if (-not (Test-Path -LiteralPath $historyFile)) { return }
    try {
        $data = (Get-Content -LiteralPath $historyFile -Raw -Encoding UTF8 | ConvertFrom-Json)
        $nowMinute = Get-NowMinute
        foreach ($p in $data.PSObject.Properties) {
            $row = @{}
            foreach ($q in $p.Value.PSObject.Properties) {
                $m = [long]$q.Name
                if ($m -gt ($nowMinute - $HistoryMinutes) -and $m -le $nowMinute) { $row[$m] = [string]$q.Value }
            }
            $script:History[[string]$p.Name] = $row
        }
    }
    catch { }
}

function Update-History {
    $minute = Get-NowMinute
    foreach ($role in $roles) {
        $k = $role.HistoryKey
        if (-not $script:History.ContainsKey($k)) { $script:History[$k] = @{} }
        $log = $script:History[$k]
        $st = Get-StatusOf $role.Name
        if (-not $log.ContainsKey($minute) -or (Get-StatusRank $st) -gt (Get-StatusRank ([string]$log[$minute]))) { $log[$minute] = $st }
        foreach ($old in @($log.Keys | Where-Object { $_ -le ($minute - $HistoryMinutes) })) { $log.Remove($old) }
    }
    if ($live -and $minute -ne $script:HistorySaved) { Save-ActivityLog; $script:HistorySaved = $minute }
}

function Get-LineCount($files) {
    $n = 0
    foreach ($f in $files) { try { $n += [System.IO.File]::ReadAllLines($f).Length } catch { } }
    return $n
}

function Get-Metric([string]$kind, [string]$dir) {
    switch ($kind) {
        'web' {
            $files = @(Get-ChildItem -LiteralPath (Join-Path $dir 'web') -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
            if ($files.Count -eq 0) { return [string]$L.metric.empty }
            return ($L.metric.web -f (Get-LineCount $files))
        }
        'app' {
            $files = @(Get-ChildItem -LiteralPath (Join-Path $dir 'app') -Filter *.py -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
            if ($files.Count -eq 0) { return [string]$L.metric.empty }
            return ($L.metric.app -f (Get-LineCount $files))
        }
        'tests' {
            $files = @(Get-ChildItem -LiteralPath (Join-Path $dir 'tests') -Filter *.py -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
            if ($files.Count -eq 0) { return [string]$L.metric.empty }
            $count = @(Select-String -LiteralPath $files -Pattern '^\s*def test_' -ErrorAction SilentlyContinue).Count
            return ($L.metric.tests -f $count)
        }
        'ledger' {
            $files = @(Get-ChildItem -LiteralPath (Join-Path $dir 'app') -Filter 'ledger*.py' -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
            if ($files.Count -eq 0) { return [string]$L.metric.empty }
            return ($L.metric.ledger -f (Get-LineCount $files))
        }
        'nas' {
            $doc = Join-Path $dir 'docs\nas-deploy.md'
            if (-not (Test-Path -LiteralPath $doc)) { return [string]$L.metric.empty }
            $extra = @(Get-ChildItem -LiteralPath (Join-Path $dir 'deploy') -File -Recurse -ErrorAction SilentlyContinue).Count
            return ($L.metric.nas -f (Get-LineCount @($doc)), $extra)
        }
    }
    return ''
}

function Update-Git {
    foreach ($role in $roles) {
        $dir = Join-Path $worktreeDir $role.Dir
        if (-not (Test-Path -LiteralPath $dir)) { $script:Git[$role.Name] = $null; continue }
        $info = @{ Hash = ''; Time = 0; Subject = ''; Ahead = 0; Dirty = 0; Metric = '' }
        $line = (& git -C $dir log -1 --format=%h%x09%ct%x09%s 2>$null | Select-Object -First 1)
        if ($line) {
            $parts = ([string]$line).Split([char]9, 3)
            if ($parts.Count -ge 3) { $info.Hash = $parts[0]; $info.Time = [long]$parts[1]; $info.Subject = $parts[2] }
        }
        $ahead = (& git -C $dir rev-list --count main..HEAD 2>$null | Select-Object -First 1)
        if ($ahead) { $info.Ahead = [int]$ahead }
        $info.Dirty = @(& git -C $dir status --porcelain --untracked-files=all 2>$null).Count
        $info.Metric = Get-Metric $role.Metric $dir
        $script:Git[$role.Name] = $info
    }
    $rows = New-Object System.Collections.Generic.List[object]
    # A commit already merged into main is shown as main, whichever branch the walk reached it from.
    $onMain = @{}
    foreach ($full in @(& git -C $repoDir rev-list -n 400 main 2>$null)) { $onMain[[string]$full] = $true }
    $log = @(& git -C $repoDir log --all --source --format=%H%x09%ct%x09%S%x09%s -n 10 2>$null)
    foreach ($line in $log) {
        $parts = ([string]$line).Split([char]9, 4)
        if ($parts.Count -lt 4) { continue }
        $ref = $parts[2] -replace '^refs/heads/', '' -replace '^work/', '' -replace '^codex-', ''
        if ($onMain.ContainsKey($parts[0])) { $ref = 'main' }
        $rows.Add(@{ Hash = $parts[0].Substring(0, 7); Time = [long]$parts[1]; Ref = $ref; Subject = $parts[3] })
    }
    $script:Commits = $rows
}

function Update-Progress {
    if (-not (Test-Path -LiteralPath $progressFile)) { $script:Progress = $null; return }
    try { $script:Progress = (Get-Content -LiteralPath $progressFile -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { }
}

function Get-RefColor([string]$ref) {
    switch ($ref) {
        'mobile' { return $col.Front }
        'server' { return $col.Back }
        'review' { return $col.Review }
        'nas'    { return $col.Nas }
        'ledger' { return $col.Nas }
        default  { return $col.Lead }
    }
}

function Get-RefLabel([string]$ref) {
    if ($L.refs.ContainsKey($ref)) { return [string]$L.refs[$ref] }
    return $ref
}

# ---------- drawing ----------

function Draw-Scene {
    $w = $script:W
    $h = $script:H

    # header
    Put-Box 0 0 $w 3 $col.Dim
    $diaColor = $col.Lead
    if (([Math]::Floor($script:Frame / 4) % 2) -eq 0) { $diaColor = $Bold + $col.White }
    Put 1 2 $g.Dia $diaColor
    $x = 4
    Put 1 $x $L.title ($Bold + $col.White)
    $x += (Get-TextWidth $L.title) + 1
    Put 1 $x $g.Mid $col.Dim
    Put 1 ($x + 2) $L.team $col.Lead
    # The total is added up once per agent poll; between polls the display runs on from the last poll
    # so the seconds tick evenly instead of jumping two or three at a time.
    $shownSeconds = $script:WorkSeconds
    $clockColor = $col.Gray
    if (Test-TeamWorking) {
        $clockColor = $col.White
        if ($null -ne $script:WorkTick) { $shownSeconds += [Math]::Min(((Get-Date) - $script:WorkTick).TotalSeconds, 60) }
    }
    if ($shownSeconds -lt $script:WorkShown) { $shownSeconds = $script:WorkShown }
    $script:WorkShown = $shownSeconds
    $clock = Format-Clock $shownSeconds
    PutRight 1 ($w - 3) $clock $clockColor
    $workedRight = $w - 3 - (Get-TextWidth $clock) - 1
    if (($workedRight - (Get-TextWidth $L.worked)) -gt ($x + 2 + (Get-TextWidth $L.team) + 1)) { PutRight 1 $workedRight $L.worked $col.Dim }

    if (-not $script:HerdrOk) { Put 4 2 $L.herdrDown $col.Block; return }

    # lead box
    $lw = 24
    $lx = [int][Math]::Floor(($w - $lw) / 2)
    $cx = $lx + [int][Math]::Floor($lw / 2)
    $leadStatus = Get-StatusOf '__lead'
    $leadStyle = Get-StatusStyle $leadStatus
    Put-Box 3 $lx $lw 4 $col.Lead
    Put 4 ($lx + 2) $L.lead ($Bold + $col.Lead)
    $leadAgent = 'codex'
    if ($script:Agents.ContainsKey('__lead')) { $leadAgent = [string]$script:Agents['__lead'].agent }
    Put 4 ($lx + 3 + (Get-TextWidth $L.lead)) $leadAgent $col.Gray
    PutRight 4 ($lx + $lw - 3) $LeadPane $col.Dim
    Put 5 ($lx + 2) $leadStyle.Icon $leadStyle.Color
    Put 5 ($lx + 4) $leadStyle.Word $leadStyle.Color
    PutRight 5 ($lx + $lw - 3) (Get-ElapsedOf '__lead') $col.Dim
    $stemColor = $col.Dim
    if ($leadStatus -eq 'working') { $stemColor = $col.Lead }
    Put 6 $cx $g.TD $stemColor

    # worker boxes
    $n = $roles.Count
    $gap = 1
    $bw = [int][Math]::Floor(($w - ($n - 1) * $gap) / $n)
    if ($bw -gt 18) { $bw = 18 }
    $total = $n * $bw + ($n - 1) * $gap
    $px = [int][Math]::Floor(($w - $total) / 2)
    $centers = @()
    for ($i = 0; $i -lt $n; $i++) { $centers += ($px + $i * ($bw + $gap) + [int][Math]::Floor($bw / 2)) }
    $busLeft = [Math]::Min($centers[0], $cx)
    $busRight = [Math]::Max($centers[$n - 1], $cx)
    Put 7 $busLeft ($g.H * ($busRight - $busLeft + 1)) $col.Dim

    # moving pulse from lead to each working agent
    for ($i = 0; $i -lt $n; $i++) {
        $role = $roles[$i]
        if ((Get-StatusOf $role.Name) -ne 'working') { continue }
        $len = [Math]::Abs($centers[$i] - $cx)
        $dir = 1
        if ($centers[$i] -lt $cx) { $dir = -1 }
        $pos = ($script:Frame + $i * 5) % ($len + 8)
        for ($t = 0; $t -lt 3; $t++) {
            $p = $pos - $t
            if ($p -ge 0 -and $p -le $len) {
                $pc = $role.Color
                if ($t -eq 0) { $pc = $Bold + $role.Color }
                Put 7 ($cx + $dir * $p) $g.Heavy $pc
            }
        }
    }
    for ($i = 0; $i -lt $n; $i++) {
        $role = $roles[$i]
        $st = Get-StatusOf $role.Name
        $jc = $col.Dim
        if ($st -eq 'working') { $jc = $role.Color }
        if ($st -eq 'blocked') { $jc = $col.Block }
        $j = $g.TD
        if ($i -eq 0 -and $centers[$i] -le $cx) { $j = $g.CL }
        if ($i -eq ($n - 1) -and $centers[$i] -ge $cx) { $j = $g.CR }
        Put 7 $centers[$i] $j $jc
    }
    $leadJoin = $g.TU
    if ($centers -contains $cx) { $leadJoin = $g.X }
    Put 7 $cx $leadJoin $stemColor

    for ($i = 0; $i -lt $n; $i++) {
        $role = $roles[$i]
        $bx = $px + $i * ($bw + $gap)
        $st = Get-StatusOf $role.Name
        $style = Get-StatusStyle $st
        $boxColor = $role.Color
        if ($st -eq 'offline') { $boxColor = $col.Dim }
        if ($st -eq 'blocked') { $boxColor = $col.Block }
        $inner = $bw - 3
        Put-Box 8 $bx $bw 5 $boxColor
        Put 8 $centers[$i] $g.TU $boxColor
        Put 9 ($bx + 2) (Fit $role.Label $inner) ($Bold + $role.Color)
        Put 10 ($bx + 2) $style.Icon $style.Color
        Put 10 ($bx + 4) (Fit $style.Word ($inner - 2)) $style.Color
        $pane = ''
        if ($script:Agents.ContainsKey($role.Name)) { $pane = [string]$script:Agents[$role.Name].pane_id }
        $elapsed = Get-ElapsedOf $role.Name
        Put 11 ($bx + 2) (Fit $elapsed $inner) $col.Gray
        if ($pane -and ((Get-TextWidth $pane) + (Get-TextWidth $elapsed) + 1) -le $inner) { PutRight 11 ($bx + $bw - 2) $pane $col.Dim }
    }

    # activity timeline: one square per minute, newest on the right
    $cells = $HistoryMinutes
    $labelW = 6
    $sx = 1 + $labelW + 1
    $gapEvery = 10
    $stripW = $cells + [int][Math]::Floor(($cells - 1) / $gapEvery)
    if (($sx + $stripW + 6) -gt $w) { $gapEvery = 0; $stripW = $cells }
    $ty = 13
    $nowMinute = Get-NowMinute
    Put $ty 1 (Fit ($L.timeline -f $cells) ($sx + $stripW - 2 - (Get-TextWidth $L.now))) ($Bold + $col.Gray)
    PutRight $ty ($sx + $stripW - 1) $L.now $col.Dim
    for ($i = 0; $i -lt $n; $i++) {
        $role = $roles[$i]
        $ry = $ty + 1 + $i
        Put $ry 1 (Fit $role.Label $labelW) ($Bold + $role.Color)
        $log = $null
        if ($script:History.ContainsKey($role.HistoryKey)) { $log = $script:History[$role.HistoryKey] }
        $worked = 0
        for ($k = 0; $k -lt $cells; $k++) {
            [long]$mk = $nowMinute - ($cells - 1) + $k
            $cc = $col.Faint
            if ($log -and $log.ContainsKey($mk)) {
                $cellStatus = [string]$log[$mk]
                $cc = Get-CellColor $cellStatus
                if ($cellStatus -eq 'working' -or $cellStatus -eq 'blocked') {
                    $worked++
                    if ($k -eq ($cells - 1) -and ([Math]::Floor($script:Frame / 3) % 2) -eq 0) { $cc = $Bold + $col.White }
                }
            }
            $gx = 0
            if ($gapEvery -gt 0) { $gx = [int][Math]::Floor($k / $gapEvery) }
            Put $ry ($sx + $k + $gx) $g.Sq $cc
        }
        $wc = $col.Dim
        if ($worked -gt 0) { $wc = $role.Color }
        PutRight $ry ($w - 1) ('{0}{1}' -f $worked, $L.units.m) $wc
    }
    # legend: what each square colour means
    $ly = $ty + 1 + $n
    $lx = 1
    foreach ($name in @('working', 'idle', 'done', 'blocked', 'offline')) {
        $word = [string]$L.status[$name]
        if (($lx + 2 + (Get-TextWidth $word)) -gt $w) { break }
        Put $ly $lx $g.Sq (Get-CellColor $name)
        Put $ly ($lx + 2) $word $col.Dim
        $lx += 2 + (Get-TextWidth $word) + 2
    }

    # agent cards: two lines each - the task with pending counts, then the latest commit
    $y = $ty + $n + 3
    $tasks = $null
    if ($script:Progress -and $script:Progress.tasks) { $tasks = $script:Progress.tasks }
    foreach ($role in $roles) {
        if (($y + 1) -ge $h) { break }
        $info = $script:Git[$role.Name]
        $task = $role.Name
        if ($tasks -and $tasks.PSObject.Properties[$role.Name]) { $task = [string]$tasks.PSObject.Properties[$role.Name].Value }
        $aheadText = ''
        $dirtyText = ''
        if ($null -ne $info) {
            if ($info.Ahead -gt 0) { $aheadText = ($L.ahead -f $info.Ahead) }
            if ($info.Dirty -gt 0) { $dirtyText = ($L.dirty -f $info.Dirty) }
        }
        $room = $w - 10
        $rightWidth = 0
        if ($aheadText) { $rightWidth += (Get-TextWidth $aheadText) + 1 }
        if ($dirtyText) { $rightWidth += (Get-TextWidth $dirtyText) + 1 }
        # the task text wins: drop the counts before cutting the task
        if ($rightWidth -gt 0 -and ((Get-TextWidth $task) + $rightWidth + 1) -gt $room) { $aheadText = ''; $dirtyText = ''; $rightWidth = 0 }
        Put $y 0 $g.Bar $role.Color
        Put $y 2 $role.Label ($Bold + $role.Color)
        Put $y 9 (Get-ShortText $task ($room - $rightWidth)) $col.Text
        $rx = $w - 1
        if ($dirtyText) { PutRight $y $rx $dirtyText $col.Work; $rx -= (Get-TextWidth $dirtyText) + 1 }
        if ($aheadText) { PutRight $y $rx $aheadText $col.Done }
        Put ($y + 1) 0 $g.Bar $role.Color
        if ($null -eq $info) {
            Put ($y + 1) 2 $L.noWorktree $col.Dim
        }
        elseif ($info.Hash) {
            $age = Format-Age $info.Time
            Put ($y + 1) 2 $info.Hash $col.Hash
            Put ($y + 1) (3 + $info.Hash.Length) (Get-ShortSubject $info.Subject ($w - 3 - $info.Hash.Length - (Get-TextWidth $age) - 2)) $col.Gray
            PutRight ($y + 1) ($w - 1) $age $col.Dim
        }
        $y += 2
    }

    # pipeline
    $y += 1
    if ($script:Progress -and ($y + 1) -lt $h) {
        Put $y 0 $L.pipeline ($Bold + $col.Gray)
        $nx = (Get-TextWidth $L.pipeline) + 2
        if ($script:Progress.note) { Put $y $nx (Get-ShortText ([string]$script:Progress.note) ($w - $nx)) $col.Text }
        $y += 1
        $x = 1
        foreach ($step in @($script:Progress.steps)) {
            $name = [string]$step.name
            $itemWidth = (Get-TextWidth $name) + 2
            if (($x + $itemWidth) -gt $w) { $y += 1; $x = 1 }
            if ($y -ge $h) { break }
            $icon = $g.Ring; $ic = $col.Dim; $nc = $col.Dim
            switch ([string]$step.state) {
                'done'  { $icon = $g.Check; $ic = $col.Done; $nc = $col.Text }
                'doing' { $icon = $spinner[$script:Frame % $spinner.Count]; $ic = $col.Work; $nc = ($Bold + $col.White) }
                'fail'  { $icon = '!'; $ic = $col.Block; $nc = $col.Block }
            }
            Put $y $x $icon $ic
            Put $y ($x + 2) $name $nc
            $x += $itemWidth + 2
        }
        $y += 2
    }

    # recent commits
    if (($y + 1) -lt ($h - 1)) {
        Put $y 0 $L.commits ($Bold + $col.Gray)
        $y += 1
        foreach ($c in $script:Commits) {
            if ($y -ge ($h - 1)) { break }
            $age = Format-Age $c.Time
            Put $y 1 $c.Hash $col.Hash
            Put $y 9 (Fit (Get-RefLabel $c.Ref) 6) (Get-RefColor $c.Ref)
            Put $y 16 (Get-ShortSubject $c.Subject ($w - 16 - (Get-TextWidth $age) - 2)) $col.Gray
            PutRight $y ($w - 1) $age $col.Dim
            $y += 1
        }
    }

    # footer
    $legend = ('{0} {1}  {2} {3}  {4} {5}  ! {6}' -f $spinner[0], $L.status.working, $g.Ring, $L.status.idle, $g.Check, $L.status.done, $L.status.blocked)
    Put ($h - 1) 1 $legend $col.Dim
    PutRight ($h - 1) ($w - 1) $L.quit $col.Dim
}

# ---------- main ----------

function Get-ViewSize {
    $w = $Width
    $h = $Height
    if ($w -le 0) { try { $w = [Console]::WindowWidth - 1 } catch { $w = 53 } }
    if ($h -le 0) { try { $h = [Console]::WindowHeight } catch { $h = 42 } }
    if ($w -lt 48) { $w = 48 }
    if ($h -lt 24) { $h = 24 }
    return @($w, $h)
}

try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
$live = (-not $Once)
Read-ActivityLog
Read-WorkTime
if ($live) { [Console]::Write("${E}[?1049h${E}[?25l${E}[2J") }
try {
    $lastAgents = [datetime]::MinValue
    $lastGit = [datetime]::MinValue
    $lastSize = ''
    while ($true) {
        $now = Get-Date
        if (($now - $lastAgents).TotalSeconds -ge $AgentSeconds) { Update-Agents; Update-History; Update-WorkTime; Update-Progress; $lastAgents = Get-Date }
        if (($now - $lastGit).TotalSeconds -ge $GitSeconds) { Update-Git; $lastGit = Get-Date }
        $size = Get-ViewSize
        New-Canvas $size[1] $size[0]
        Draw-Scene
        if ($live) {
            $lines = Get-CanvasLines $true
            $sb = New-Object System.Text.StringBuilder
            $sizeKey = ('{0}x{1}' -f $size[0], $size[1])
            if ($sizeKey -ne $lastSize) { [void]$sb.Append("${E}[2J"); $lastSize = $sizeKey }
            [void]$sb.Append("${E}[H")
            for ($i = 0; $i -lt $lines.Count; $i++) {
                [void]$sb.Append($lines[$i])
                [void]$sb.Append("${E}[K")
                if ($i -lt ($lines.Count - 1)) { [void]$sb.Append("`r`n") }
            }
            [Console]::Write($sb.ToString())
        }
        else {
            Get-CanvasLines (-not $Plain) | ForEach-Object { $_.TrimEnd() }
            break
        }
        $script:Frame++
        Start-Sleep -Milliseconds $FrameMs
    }
}
finally {
    if ($live) { Save-WorkTime; Save-ActivityLog; [Console]::Write("${E}[0m${E}[?25h${E}[?1049l") }
}
