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
    [ValidateSet('Auto', 'Both', 'Claude', 'Codex')]
    [string]$Team = 'Auto',
    [string]$RepoPath = '',
    [string]$StateDirectory = '',
    [string]$ConfigFile = '',
    [string]$AgentsFile = '',
    [int]$StaleSeconds = 300,
    [switch]$Offline,
    [switch]$Once,
    [switch]$Plain
)

$ErrorActionPreference = 'Continue'
$StaleSeconds = [Math]::Max(1, $StaleSeconds)
$AgentSeconds = [Math]::Max(1, $AgentSeconds)
$GitSeconds = [Math]::Max(1, $GitSeconds)
$FrameMs = [Math]::Max(50, $FrameMs)
$HistoryMinutes = [Math]::Max(1, $HistoryMinutes)
$repoDir = Split-Path -Parent $PSScriptRoot
if ($RepoPath) { $repoDir = [IO.Path]::GetFullPath($RepoPath) }
else {
    # A worktree uses the main checkout's operational state, never a new .team directory.
    $common = & git -C $repoDir rev-parse --git-common-dir 2>$null | Select-Object -First 1
    if ($LASTEXITCODE -eq 0 -and $common) {
        if (-not [IO.Path]::IsPathRooted($common)) { $common = Join-Path $repoDir $common }
        $repoDir = Split-Path -Parent ([IO.Path]::GetFullPath($common))
    }
}
$claudeWorktreeDir = Join-Path (Split-Path -Parent $repoDir) ((Split-Path -Leaf $repoDir) + '-worktrees')
$codexWorktreeDir = Join-Path (Split-Path -Parent $repoDir) (((Split-Path -Leaf $repoDir) -replace '-claude$', '') + '-codex-worktrees')
if (-not $StateDirectory) { $StateDirectory = Join-Path $repoDir '.team' }
if (-not $ConfigFile) { $ConfigFile = Join-Path $StateDirectory 'team_graph.config.json' }
$script:CanWriteState = (-not $Once -and -not $Plain)
$progressFile = Join-Path $StateDirectory 'progress.json'
$labelFile = Join-Path $PSScriptRoot 'team_graph.labels.json'
$historyFile = Join-Path $StateDirectory 'graph_history.json'
$worktimeFile = Join-Path $StateDirectory 'graph_worktime.json'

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

$roleTemplates = @(
    @{ Key = 'FRONT'; Suffix = 'frontend'; Dir = 'mobile'; Metric = 'web'; Color = $col.Front }
    @{ Key = 'BACK'; Suffix = 'backend'; Dir = 'server'; Metric = 'app'; Color = $col.Back }
    @{ Key = 'REVIEW'; Suffix = 'reviewer'; Dir = 'review'; Metric = 'tests'; Color = $col.Review }
    @{ Key = 'LEDGER'; Suffix = 'ledger'; Dir = 'ledger'; Metric = 'ledger'; Color = $col.Nas }
)
$roles = @()
foreach ($teamName in @('Claude', 'Codex')) {
    if ($Team -notin @('Auto', 'Both', $teamName)) { continue }
    foreach ($template in $roleTemplates) {
        $role = $template.Clone()
        $role.Team = $teamName
        $role.Name = $teamName.ToLowerInvariant() + '-' + $role.Suffix
        # Legacy keys are shared role history. Never assign them to either current team.
        $role.HistoryKey = 'team/' + $teamName + '/' + $role.Name
        $roles += $role
    }
}
# The eight per-team activity keys this graph owns, whatever -Team shows. Only these are trimmed to the last
# HistoryMinutes minutes; legacy shared role keys, unknown keys and unknown entries are saved back as read.
$teamHistoryKeys = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
foreach ($teamName in @('Claude', 'Codex')) {
    foreach ($template in $roleTemplates) { [void]$teamHistoryKeys.Add('team/' + $teamName + '/' + $teamName.ToLowerInvariant() + '-' + $template.Suffix) }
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
    bothTeam = 'CLAUDE + CODEX'; leadTask = 'Scope / assign / review / integrate'
    observed = 'obs'; assigned = 'task'; stale = 'fixed?'; noTask = 'not assigned'; noPhase = 'unassigned'
    noConfig = 'No config: assignments from progress only'; configError = 'Config invalid: keeping previous assignments'
    flow = 'IMPLEMENT -> CROSS REVIEW -> LEAD INTEGRATION'; legacy = 'Legacy shared roles: {0}; new team logs separate'
    observationNote = 'obs = observed agent signal, not task progress'; mismatch = 'expected'; noBranch = 'detached'
    persistenceError = 'State unreadable: preserving file; saving suspended'
    saveError = 'State save failed ({0}): retrying'
    signalTime = 'SIGNAL TIME'
    phases = @{ waiting = 'waiting'; implementing = 'implementing'; reviewing = 'reviewing'; integrating = 'integrating'; managing = 'managing'; done = 'done'; blocked = 'blocked'; working = 'working' }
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
$script:HistoryExtra = @{}
$script:HistorySaved = [long]0
$script:WorkSeconds = [double]0
$script:WorkTick = $null
$script:WorkSaved = [datetime]::MinValue
$script:WorkShown = [double]0
$script:Git = @{}
$script:Commits = @()
$script:Progress = $null
$script:Config = $null
$script:ConfigWarning = ''
$script:WorkDocument = $null
$script:WorkWritable = $true
$script:HistoryWritable = $true
$script:WorkDirty = $false
$script:PersistenceWarning = ''
$script:SaveFailed = @{}
$script:Worktrees = @()
$script:LeadName = 'codex-lead'
$script:LeadTask = $L.leadTask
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
    # Preserve the legacy wall-clock signal meaning, including the lead; never sum agent times.
    foreach ($key in (@('__lead') + @($roles | ForEach-Object { $_.Name }))) {
        if ((Get-StatusOf $key) -eq 'working') { return $true }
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
        try {
            $script:WorkDocument = Get-Content -LiteralPath $worktimeFile -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
            [double]$seconds = 0
            if ($null -eq $script:WorkDocument -or -not $script:WorkDocument.PSObject.Properties['seconds'] -or
                $script:WorkDocument.seconds -is [bool] -or
                -not [double]::TryParse([string]$script:WorkDocument.seconds, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$seconds) -or
                [double]::IsNaN($seconds) -or [double]::IsInfinity($seconds) -or $seconds -lt 0 -or $seconds -gt [long]::MaxValue) { throw 'Invalid work time' }
            $script:WorkSeconds = $seconds
            return
        } catch {
            $script:WorkWritable = $false
            $script:PersistenceWarning = $L.persistenceError
            return
        }
    }
    $script:WorkSeconds = Get-WorkEstimate
    $script:WorkDirty = $true
}

function Write-GraphState([string]$path, [string]$json) {
    if (-not $script:CanWriteState) { return }
    $tempPath = $path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    try {
        [IO.File]::WriteAllText($tempPath, $json, (New-Object System.Text.UTF8Encoding $false))
        # No backup file. Windows PowerShell 5.1 turns $null into "" for a string argument, and File.Replace then
        # throws on the empty backup path, so the real null must be passed as [NullString]::Value.
        if ([IO.File]::Exists($path)) { [IO.File]::Replace($tempPath, $path, [NullString]::Value) }
        else { [IO.File]::Move($tempPath, $path) }
    } finally { if ([IO.File]::Exists($tempPath)) { [IO.File]::Delete($tempPath) } }
}

# A failed save is shown in the footer (and on exit) until the same file saves again; it is never swallowed.
function Set-SaveResult([string]$path, [bool]$ok) {
    $name = Split-Path -Leaf $path
    if ($ok) { [void]$script:SaveFailed.Remove($name) } else { $script:SaveFailed[$name] = $true }
}

function Get-SaveWarning {
    if ($script:SaveFailed.Count -eq 0) { return '' }
    return ($L.saveError -f ((@($script:SaveFailed.Keys) | Sort-Object) -join ', '))
}

function Save-WorkTime {
    if (-not $script:CanWriteState -or -not $script:WorkWritable -or -not $script:WorkDirty) { return }
    # Stamp the attempt, not only success: a failing save is retried on the next 20-second turn, not every poll.
    $script:WorkSaved = Get-Date
    try {
        if ($null -eq $script:WorkDocument) { $script:WorkDocument = [pscustomobject]@{} }
        $script:WorkDocument | Add-Member -NotePropertyName seconds -NotePropertyValue ([long][Math]::Floor($script:WorkSeconds)) -Force
        $script:WorkDocument | Add-Member -NotePropertyName saved -NotePropertyValue (Get-Date).ToString('s') -Force
        $json = $script:WorkDocument | ConvertTo-Json -Depth 100 -Compress
        Write-GraphState $worktimeFile $json
        $script:WorkDirty = $false
        Set-SaveResult $worktimeFile $true
    }
    catch { Set-SaveResult $worktimeFile $false }
}

function Update-WorkTime {
    $now = Get-Date
    if ($null -ne $script:WorkTick) {
        $delta = ($now - $script:WorkTick).TotalSeconds
        # a long gap means the machine slept or the loop stalled: do not count it
        if ($delta -gt 0 -and $delta -lt 60 -and (Test-TeamWorking) -and $script:WorkWritable) { $script:WorkSeconds += $delta; $script:WorkDirty = $true }
    }
    $script:WorkTick = $now
    if ($live -and ($now - $script:WorkSaved).TotalSeconds -ge 20) { Save-WorkTime }
}

# ---------- data ----------

function Read-GraphConfig {
    $script:ConfigWarning = ''
    if (Test-Path -LiteralPath $ConfigFile) {
        try {
            $data = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
            if ($data.version -ne 1) { throw 'Unsupported config version' }
            $names = @{}
            foreach ($entry in @($data.agents)) {
                if ($entry.name -notmatch '^(claude|codex)-(frontend|backend|reviewer|ledger)$' -or $names.ContainsKey([string]$entry.name)) { throw 'Invalid or duplicate agent name' }
                $names[[string]$entry.name] = $true
            }
            $script:Config = $data
        } catch { $script:ConfigWarning = $L.configError }
    } else { $script:Config = $null; $script:ConfigWarning = $L.noConfig }
    $script:LeadName = 'codex-lead'
    $script:LeadTask = $L.leadTask
    if ($script:Config -and $script:Config.lead.name) { $script:LeadName = [string]$script:Config.lead.name }
    if ($script:Config -and $script:Config.lead.task) { $script:LeadTask = [string]$script:Config.lead.task }
    foreach ($role in $roles) {
        $role.Label = [string]$L.roles[$role.Key]
        $role.Assignment = $L.noPhase; $role.Phase = ''; $role.Task = $L.noTask
        $role.ExpectedBranch = ''; $role.RequestedPath = ''
        if ($script:Progress -and $script:Progress.tasks -and $script:Progress.tasks.PSObject.Properties[$role.Name]) { $role.Task = [string]$script:Progress.tasks.PSObject.Properties[$role.Name].Value }
        $entry = @($script:Config.agents | Where-Object { $_.name -eq $role.Name } | Select-Object -First 1)
        if ($entry.Count -gt 0) {
            if ($entry[0].role) { $role.Label = [string]$entry[0].role }
            if ($entry[0].assignment) { $role.Assignment = [string]$entry[0].assignment }
            if ($entry[0].phase) { $role.Phase = [string]$entry[0].phase }
            if ($entry[0].task) { $role.Task = [string]$entry[0].task }
            if ($entry[0].branch) { $role.ExpectedBranch = [string]$entry[0].branch }
            if ($entry[0].worktree) { $role.RequestedPath = [string]$entry[0].worktree }
        }
    }
}

function Test-StaleSignal([string]$key) {
    if (-not $script:State.ContainsKey($key)) { return $false }
    $state = $script:State[$key]
    return ($state.Status -in @('working', 'blocked') -and ((Get-Date) - $state.Since).TotalSeconds -ge $StaleSeconds)
}

function Update-Agents {
    $list = $null
    try {
        if ($AgentsFile) { $raw = Get-Content -LiteralPath $AgentsFile -Raw -Encoding UTF8 -ErrorAction Stop }
        elseif ($Offline) { throw 'Offline preview' }
        else { $raw = (& herdr agent list 2>$null | Out-String); if ($LASTEXITCODE -ne 0) { throw 'Herdr unavailable' } }
        $data = $raw | ConvertFrom-Json -ErrorAction Stop
        if ($data.result) { $list = @($data.result.agents) }
        elseif ($data.agents) { $list = @($data.agents) }
        else { $list = @($data) }
        $script:HerdrOk = $true
    }
    catch { $script:HerdrOk = $false; $list = @() }
    $map = @{}
    foreach ($a in $list) {
        if ($a.name) { $map[[string]$a.name] = $a }
        if ($a.name -eq $script:LeadName) { $map['__lead'] = $a }
    }
    if (-not $map.ContainsKey('__lead')) { foreach ($a in $list) { if ($a.pane_id -eq $LeadPane) { $map['__lead'] = $a; break } } }
    $script:Agents = $map
    $keys = @('__lead') + @($roles | ForEach-Object { $_.Name })
    foreach ($k in $keys) {
        $st = 'offline'
        if (-not $script:HerdrOk) { $st = 'unknown' }
        if ($map.ContainsKey($k)) { $st = [string]$map[$k].agent_status }
        if ($st -notin @('working', 'idle', 'done', 'blocked', 'offline', 'unknown')) { $st = 'unknown' }
        $signal = ''
        if ($map.ContainsKey($k)) { $signal = [string]$map[$k].state_change_seq }
        if (-not $script:State.ContainsKey($k) -or $script:State[$k].Status -ne $st -or $script:State[$k].Signal -ne $signal) {
            $script:State[$k] = @{ Status = $st; Since = (Get-Date); Signal = $signal }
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
    if (-not $script:CanWriteState -or -not $script:HistoryWritable) { return }
    try {
        $out = $script:HistoryExtra.Clone()
        foreach ($k in $script:History.Keys) {
            $row = @{}
            foreach ($m in $script:History[$k].Keys) { $row[[string]$m] = $script:History[$k][$m] }
            $out[[string]$k] = $row
        }
        Write-GraphState $historyFile ($out | ConvertTo-Json -Depth 100 -Compress)
        Set-SaveResult $historyFile $true
    }
    catch { Set-SaveResult $historyFile $false }
}

function Read-ActivityLog {
    if (-not (Test-Path -LiteralPath $historyFile)) { return }
    try {
        $data = Get-Content -LiteralPath $historyFile -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if ($null -eq $data -or $data -isnot [System.Management.Automation.PSCustomObject]) { throw 'Invalid history' }
        foreach ($p in $data.PSObject.Properties) {
            if ($null -eq $p.Value -or $p.Value -isnot [System.Management.Automation.PSCustomObject]) {
                $script:HistoryExtra[$p.Name] = $p.Value
                continue
            }
            $row = @{}
            foreach ($q in $p.Value.PSObject.Properties) {
                $row[[string]$q.Name] = $q.Value
            }
            $script:History[[string]$p.Name] = $row
        }
    }
    catch { $script:HistoryWritable = $false; $script:PersistenceWarning = $L.persistenceError }
}

function Update-History {
    $minute = Get-NowMinute
    foreach ($role in $roles) {
        $k = $role.HistoryKey
        if (-not $script:History.ContainsKey($k)) { $script:History[$k] = @{} }
        $log = $script:History[$k]
        $st = Get-StatusOf $role.Name
        $minuteKey = [string]$minute
        if (-not $log.ContainsKey($minuteKey) -or (Get-StatusRank $st) -gt (Get-StatusRank ([string]$log[$minuteKey]))) { $log[$minuteKey] = $st }
    }
    # Trim only the eight new team keys to the last HistoryMinutes minutes. An entry is dropped only when its key is
    # a plain minute number at or before the cutoff; legacy/unknown keys and non-minute entries stay untouched.
    $cutoff = $minute - $HistoryMinutes
    foreach ($k in @($script:History.Keys)) {
        if (-not $teamHistoryKeys.Contains([string]$k)) { continue }
        $log = $script:History[$k]
        foreach ($entry in @($log.Keys)) {
            [long]$m = 0
            if ([long]::TryParse([string]$entry, [Globalization.NumberStyles]::None, [Globalization.CultureInfo]::InvariantCulture, [ref]$m) -and $m -le $cutoff) { $log.Remove($entry) }
        }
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

function Read-Worktrees {
    $script:Worktrees = @()
    $entry = $null
    foreach ($line in @(& git -C $repoDir worktree list --porcelain 2>$null)) {
        if ($line -like 'worktree *') {
            if ($entry) { $script:Worktrees += $entry }
            $entry = @{ Path = [IO.Path]::GetFullPath($line.Substring(9)); Branch = $L.noBranch }
        } elseif ($entry -and $line -like 'branch refs/heads/*') { $entry.Branch = $line.Substring(18) }
    }
    if ($entry) { $script:Worktrees += $entry }
}

function Find-RoleWorktree($role) {
    if ($role.RequestedPath) {
        try {
            $path = [IO.Path]::GetFullPath($role.RequestedPath)
            return ($script:Worktrees | Where-Object { $_.Path -eq $path } | Select-Object -First 1)
        } catch { return $null }
    }
    $baseDir = $claudeWorktreeDir
    if ($role.Team -eq 'Codex') { $baseDir = $codexWorktreeDir }
    $path = [IO.Path]::GetFullPath((Join-Path $baseDir $role.Dir))
    $found = $script:Worktrees | Where-Object { $_.Path -eq $path } | Select-Object -First 1
    if ($found) { return $found }
    if ($role.ExpectedBranch) { return ($script:Worktrees | Where-Object { $_.Branch -eq $role.ExpectedBranch } | Select-Object -First 1) }
    return $null
}

function Update-Git {
    Read-Worktrees
    foreach ($role in $roles) {
        $tree = Find-RoleWorktree $role
        if (-not $tree) { $script:Git[$role.Name] = $null; continue }
        $dir = $tree.Path
        $info = @{ Hash = ''; Time = 0; Subject = ''; Ahead = 0; Dirty = 0; Metric = ''; Path = $dir; Branch = $tree.Branch; ExpectedBranch = $role.ExpectedBranch }
        $line = (& git -C $dir log -1 --format=%h%x09%ct%x09%s 2>$null | Select-Object -First 1)
        if ($line) {
            $parts = ([string]$line).Split([char]9, 3)
            if ($parts.Count -ge 3) { $info.Hash = $parts[0]; $info.Time = [long]$parts[1]; $info.Subject = $parts[2] }
        }
        $ahead = (& git -C $dir rev-list --count main..HEAD 2>$null | Select-Object -First 1)
        if ($ahead) { $info.Ahead = [int]$ahead }
        $info.Dirty = @(& git --no-optional-locks -C $dir status --porcelain --untracked-files=all 2>$null).Count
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
        $ref = $parts[2] -replace '^refs/heads/', ''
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

function Get-AgentCaption([string]$name) {
    $role = $roles | Where-Object { $_.Name -eq $name } | Select-Object -First 1
    if ($role) { return ($role.Team + '/' + $role.Label) }
    if ($name -eq $script:LeadName -or $name -eq 'lead') { return $L.lead }
    return $name
}

function Draw-AgentCard($role, [int]$row, [int]$left, [int]$width, [int]$lineCount) {
    $st = Get-StatusOf $role.Name
    $style = Get-StatusStyle $st
    $signal = $style.Word
    if (Test-StaleSignal $role.Name) { $signal += '/' + $L.stale }
    $signal = $L.observed + ':' + $signal
    $phase = $role.Assignment
    if ($role.Phase -and $L.phases.ContainsKey($role.Phase)) { $phase += '/' + $L.phases[$role.Phase] }
    $heading = $role.Label + ' [' + $phase + ']'
    $room = $width - (Get-TextWidth $signal) - 3
    if ($lineCount -eq 1) { $heading = $role.Label + '/' + $role.Assignment + ': ' + $role.Task }
    Put $row $left $g.Bar $role.Color
    Put $row ($left + 2) (Get-ShortText $heading $room) ($Bold + $role.Color)
    PutRight $row ($left + $width - 1) $signal $style.Color
    if ($lineCount -eq 1) { return }
    Put ($row + 1) ($left + 2) (Get-ShortText ($L.assigned + ': ' + $role.Task) ($width - 2)) $col.Text
    if ($lineCount -lt 3) { return }
    $info = $script:Git[$role.Name]
    if ($null -eq $info) { Put ($row + 2) ($left + 2) (Fit $L.noWorktree ($width - 2)) $col.Dim; return }
    $branch = $info.Branch
    $tail = ' @' + (Split-Path -Leaf $info.Path) + ' ' + $info.Hash
    if ($info.Ahead -gt 0) { $tail += ' +' + $info.Ahead }
    if ($info.Dirty -gt 0) { $tail += ' ~' + $info.Dirty }
    Put ($row + 2) ($left + 2) (Get-ShortText ($branch + $tail) ($width - 2)) $col.Gray
    if ($lineCount -gt 3) {
        $detail = $info.Path
        if ($role.ExpectedBranch -and $role.ExpectedBranch -ne $info.Branch) { $detail = $L.mismatch + ': ' + $role.ExpectedBranch + ' | ' + $detail }
        Put ($row + 3) ($left + 2) (Get-ShortText $detail ($width - 2)) $col.Dim
    }
}

function Draw-Scene {
    $w = $script:W; $h = $script:H
    $teams = @($roles | ForEach-Object { $_.Team } | Select-Object -Unique)
    $teamTitle = $L.bothTeam
    if ($teams.Count -eq 1) {
        $teamTitle = $L.team
        if ($teams[0] -eq 'Codex') { $teamTitle = $L.codexTeam }
    }
    $clock = Format-Clock $script:WorkSeconds
    if (-not $script:WorkWritable) { $clock = '--:--:--' }
    $clock = $L.signalTime + ' ' + $clock
    $heading = $L.title + ' | ' + $teamTitle
    Put 0 0 (Get-ShortText $heading ($w - (Get-TextWidth $clock) - 2)) ($Bold + $col.White)
    PutRight 0 ($w - 1) $clock $col.Gray
    $leadStyle = Get-StatusStyle (Get-StatusOf '__lead')
    $pane = $LeadPane
    if ($script:Agents.ContainsKey('__lead')) { $pane = [string]$script:Agents['__lead'].pane_id }
    $leadSignal = $L.observed + ':' + $leadStyle.Word
    if (Test-StaleSignal '__lead') { $leadSignal += '/' + $L.stale }
    Put 1 0 (Get-ShortText ($L.lead + ' ' + $script:LeadName + ' ' + $pane) ($w - (Get-TextWidth $leadSignal) - 1)) $col.Lead
    PutRight 1 ($w - 1) $leadSignal $leadStyle.Color
    Put 2 0 (Get-ShortText $script:LeadTask $w) $col.Text
    Put 3 0 (Get-ShortText $L.flow $w) ($Bold + $col.Lead)
    $y = 4
    $flows = @($script:Config.flows | Where-Object { $_ })
    $maxFlows = 3
    if ($h -lt 34) { $maxFlows = 1 }
    if ($flows.Count -gt 0) {
        $shownFlows = @($flows | Select-Object -First $maxFlows)
        # Flows that do not fit are counted on the last shown line (+N), like the pipeline steps.
        $hiddenFlows = $flows.Count - $shownFlows.Count
        for ($flowIndex = 0; $flowIndex -lt $shownFlows.Count; $flowIndex++) {
            $flow = $shownFlows[$flowIndex]
            $state = [string]$flow.stage
            if ($L.phases.ContainsKey($state)) { $state = $L.phases[$state] }
            $text = [string]$flow.id + ': ' + (Get-AgentCaption ([string]$flow.implementer)) + ' > ' + (Get-AgentCaption ([string]$flow.reviewer)) + ' > ' + $L.lead
            $right = '[' + $state + ']'
            if ($hiddenFlows -gt 0 -and $flowIndex -eq ($shownFlows.Count - 1)) { $right += ' +' + $hiddenFlows }
            Put $y 0 (Get-ShortText $text ($w - (Get-TextWidth $right) - 1)) $col.Gray
            PutRight $y ($w - 1) $right $col.Text
            $y++
        }
    } else {
        $text = $script:ConfigWarning
        if (-not $text) { $text = $L.noConfig }
        Put $y 0 (Get-ShortText $text $w) $col.Gray
        $y++
    }
    # Readability at 57x40: each of eight agents gets assignment, task, actual branch/worktree.
    $linesPerAgent = 3
    if ($h -lt 34) { $linesPerAgent = 2 }
    if ($h -lt 24) { $linesPerAgent = 1 }
    $twoColumns = ($teams.Count -eq 2 -and $w -ge 110)
    if ($twoColumns -and $h -ge 40) { $linesPerAgent = 4 }
    $teamStart = $y
    $teamEnds = @()
    for ($teamIndex = 0; $teamIndex -lt $teams.Count; $teamIndex++) {
        $left = 0; $width = $w
        if ($twoColumns) { $width = [int][Math]::Floor(($w - 3) / 2); $left = $teamIndex * ($width + 3); $y = $teamStart }
        $teamLabel = $L.team
        if ($teams[$teamIndex] -eq 'Codex') { $teamLabel = $L.codexTeam }
        Put $y $left ($g.CL + $g.H + ' ' + $teamLabel + ' (4)') ($Bold + $col.Lead)
        $y++
        foreach ($role in @($roles | Where-Object { $_.Team -eq $teams[$teamIndex] })) {
            Draw-AgentCard $role $y $left $width $linesPerAgent
            $y += $linesPerAgent
        }
        $teamEnds += $y
    }
    if ($twoColumns) { $y = ($teamEnds | Measure-Object -Maximum).Maximum }
    if ($script:Progress -and $y -lt ($h - 2)) {
        $text = $L.pipeline
        if ($script:Progress.note) { $text += ': ' + [string]$script:Progress.note }
        Put $y 0 (Get-ShortText $text $w) ($Bold + $col.Gray); $y++
        $allSteps = @($script:Progress.steps | Where-Object { $_ })
        $orderedSteps = @($allSteps | Where-Object { $_.state -eq 'fail' }) + @($allSteps | Where-Object { $_.state -eq 'doing' }) + @($allSteps | Where-Object { $_.state -notin @('fail', 'doing') })
        $steps = @()
        foreach ($step in $orderedSteps) {
            if (-not $step) { continue }
            $mark = $g.Ring
            if ($step.state -eq 'done') { $mark = $g.Check }
            elseif ($step.state -eq 'doing') { $mark = $spinner[$script:Frame % $spinner.Count] }
            elseif ($step.state -eq 'fail') { $mark = '!' }
            $steps += $mark + ' ' + [string]$step.name
        }
        if ($steps.Count -gt 0 -and $y -lt ($h - 2)) {
            $shown = @()
            foreach ($stepText in $steps) {
                $remaining = $steps.Count - $shown.Count - 1
                $suffix = ''
                if ($remaining -gt 0) { $suffix = ' +' + $remaining }
                $candidate = (@($shown) + @($stepText)) -join ' > '
                if ((Get-TextWidth ($candidate + $suffix)) -gt $w) { break }
                $shown += $stepText
            }
            if ($shown.Count -eq 0) { $shown = @((Get-ShortText $steps[0] ($w - 6))) }
            $remaining = $steps.Count - $shown.Count
            $text = $shown -join ' > '
            if ($remaining -gt 0) { $text += ' +' + $remaining }
            Put $y 0 (Fit $text $w) $col.Gray; $y++
        }
    }
    $legacyKeys = @($script:History.Keys | Where-Object { $_ -notlike 'team/*' })
    if ($y -lt ($h - 1)) { Put $y 0 (Get-ShortText ($L.legacy -f $legacyKeys.Count) $w) $col.Dim; $y++ }
    # Show new observed team activity only when space permits; legacy shared history stays untouched.
    if (($h - $y - 1) -ge ($roles.Count + 4)) {
        Put $y 0 (Get-ShortText ($L.timeline -f $HistoryMinutes) $w) $col.Gray; $y++
        $cells = [Math]::Min($HistoryMinutes, $w - 24)
        foreach ($role in $roles) {
            Put $y 0 (Fit ($role.Team + '/' + $role.Label) 20) $role.Color
            $log = $script:History[$role.HistoryKey]
            for ($i = 0; $i -lt $cells; $i++) {
                $minute = (Get-NowMinute) - $cells + $i + 1
                $color = $col.Faint
                if ($log -and $log.ContainsKey([string]$minute)) { $color = Get-CellColor ([string]$log[[string]$minute]) }
                Put $y (22 + $i) $g.Sq $color
            }
            $y++
        }
    }
    if ($y -lt ($h - 2)) {
        Put $y 0 $L.commits ($Bold + $col.Gray); $y++
        foreach ($commit in $script:Commits) {
            if ($y -ge ($h - 1)) { break }
            $text = $commit.Hash + ' ' + (Get-RefLabel $commit.Ref) + ' ' + $commit.Subject
            Put $y 0 (Get-ShortText $text $w) $col.Gray
            $y++
        }
    }
    $footer = $L.observationNote
    if (-not $script:HerdrOk) { $footer = $L.herdrDown }
    elseif ($script:ConfigWarning -and $flows.Count -gt 0) { $footer = $script:ConfigWarning }
    $footerColor = $col.Dim
    $warnings = @(@((Get-SaveWarning), $script:PersistenceWarning) | Where-Object { $_ })
    if ($warnings.Count -gt 0) { $footer = $warnings -join ' | '; $footerColor = $col.Block }
    Put ($h - 1) 0 (Fit $footer $w) $footerColor
}

# ---------- main ----------

function Get-ViewSize {
    $w = $Width
    $h = $Height
    if ($w -le 0) { try { $w = [Console]::WindowWidth - 1 } catch { $w = 53 } }
    if ($h -le 0) { try { $h = [Console]::WindowHeight } catch { $h = 42 } }
    if ($w -lt 32) { $w = 32 }
    if ($h -lt 18) { $h = 18 }
    return @($w, $h)
}

try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
$live = $script:CanWriteState
Read-ActivityLog
Read-WorkTime
if ($live) { [Console]::Write("${E}[?1049h${E}[?25l${E}[2J") }
try {
    $lastAgents = [datetime]::MinValue
    $lastGit = [datetime]::MinValue
    $lastSize = ''
    while ($true) {
        $now = Get-Date
        if (($now - $lastAgents).TotalSeconds -ge $AgentSeconds) { Update-Progress; Read-GraphConfig; Update-Agents; Update-History; Update-WorkTime; $lastAgents = Get-Date }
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
    if ($live) {
        Save-WorkTime; Save-ActivityLog
        [Console]::Write("${E}[0m${E}[?25h${E}[?1049l")
        # The alternate screen is gone after exit, so a save that is still failing is repeated on stderr.
        $saveWarning = Get-SaveWarning
        if ($saveWarning) { [Console]::Error.WriteLine($saveWarning) }
    }
}
