# Live team graph for the Maemae Moa Claude team. Run inside a Herdr pane.
# Source is ASCII-only on purpose: Windows PowerShell 5.1 misreads UTF-8 files without a BOM.
param(
    [string]$LeadPane = 'w1:p1',
    [int]$FrameMs = 200,
    [int]$AgentSeconds = 2,
    [int]$GitSeconds = 6,
    [int]$HistorySeconds = 30,
    [int]$Width = 0,
    [int]$Height = 0,
    [switch]$Once,
    [switch]$Plain
)

$ErrorActionPreference = 'Continue'
$repoDir = Split-Path -Parent $PSScriptRoot
$worktreeDir = Join-Path (Split-Path -Parent $repoDir) ((Split-Path -Leaf $repoDir) + '-worktrees')
$progressFile = Join-Path $repoDir '.team\progress.json'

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
}
$g = @{
    TL = (Glyph 0x256D); TR = (Glyph 0x256E); BR = (Glyph 0x256F); BL = (Glyph 0x2570)
    H = (Glyph 0x2500); V = (Glyph 0x2502); TD = (Glyph 0x252C); TU = (Glyph 0x2534); X = (Glyph 0x253C)
    CL = (Glyph 0x250C); CR = (Glyph 0x2510); Heavy = (Glyph 0x2501)
    Ring = (Glyph 0x25CB); Dia = (Glyph 0x25C6); Check = (Glyph 0x2714); Half = (Glyph 0x25D0)
    Bar = (Glyph 0x258C); Mid = (Glyph 0x00B7); Up = (Glyph 0x2191); Full = (Glyph 0x2588); Shade = (Glyph 0x2591)
}
$spinner = @(0x280B, 0x2819, 0x2839, 0x2838, 0x283C, 0x2834, 0x2826, 0x2827, 0x2807, 0x280F | ForEach-Object { [string][char]$_ })

$roles = @(
    @{ Key = 'FRONT';  Name = 'claude-frontend'; Dir = 'mobile'; Branch = 'work/mobile'; Metric = 'web';   Color = $col.Front }
    @{ Key = 'BACK';   Name = 'claude-backend';  Dir = 'server'; Branch = 'work/server'; Metric = 'app';   Color = $col.Back }
    @{ Key = 'REVIEW'; Name = 'claude-reviewer'; Dir = 'review'; Branch = 'work/review'; Metric = 'tests'; Color = $col.Review }
    @{ Key = 'NAS';    Name = 'claude-nas';      Dir = 'nas';    Branch = 'work/nas';    Metric = 'nas';   Color = $col.Nas }
)

$script:Frame = 0
$script:HerdrOk = $true
$script:Agents = @{}
$script:State = @{}
$script:History = @{}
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
    if ($d -lt 60) { return ('{0}s' -f $d) }
    if ($d -lt 3600) { return ('{0}m' -f [Math]::Floor($d / 60)) }
    if ($d -lt 86400) { return ('{0}h' -f [Math]::Floor($d / 3600)) }
    return ('{0}d' -f [Math]::Floor($d / 86400))
}

function Format-Span([TimeSpan]$t) {
    if ($t.TotalSeconds -lt 60) { return ('{0}s' -f [int][Math]::Floor($t.TotalSeconds)) }
    if ($t.TotalMinutes -lt 60) { return ('{0}m' -f [int][Math]::Floor($t.TotalMinutes)) }
    return ('{0}h{1:00}m' -f [int][Math]::Floor($t.TotalHours), $t.Minutes)
}

function Get-StatusStyle([string]$status) {
    switch ($status) {
        'working' { return @{ Icon = $spinner[$script:Frame % $spinner.Count]; Word = 'working'; Color = $col.Work } }
        'idle'    { return @{ Icon = $g.Ring; Word = 'idle'; Color = $col.Gray } }
        'done'    { return @{ Icon = $g.Check; Word = 'done'; Color = $col.Done } }
        'blocked' {
            $c = $col.Block
            if (([Math]::Floor($script:Frame / 3) % 2) -eq 0) { $c = $Bold + $col.Block }
            return @{ Icon = '!'; Word = 'BLOCKED'; Color = $c }
        }
        'offline' { return @{ Icon = $g.Mid; Word = 'offline'; Color = $col.Dim } }
        default   { return @{ Icon = '?'; Word = $status; Color = $col.Gray } }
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

# ---------- data ----------

function Update-Agents {
    $list = $null
    try {
        $raw = (& herdr agent list 2>$null | Out-String)
        $list = ($raw | ConvertFrom-Json).result.agents
        $script:HerdrOk = $true
    }
    catch { $script:HerdrOk = $false; return }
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

function Update-History {
    foreach ($role in $roles) {
        $k = $role.Name
        if (-not $script:History.ContainsKey($k)) { $script:History[$k] = New-Object System.Collections.Generic.List[string] }
        $script:History[$k].Add((Get-StatusOf $k))
        while ($script:History[$k].Count -gt 40) { $script:History[$k].RemoveAt(0) }
    }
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
            if ($files.Count -eq 0) { return 'web -' }
            return ('web {0:N0} ln' -f (Get-LineCount $files))
        }
        'app' {
            $files = @(Get-ChildItem -LiteralPath (Join-Path $dir 'app') -Filter *.py -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
            if ($files.Count -eq 0) { return 'app -' }
            return ('app {0:N0} ln' -f (Get-LineCount $files))
        }
        'tests' {
            $files = @(Get-ChildItem -LiteralPath (Join-Path $dir 'tests') -Filter *.py -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
            if ($files.Count -eq 0) { return 'tests -' }
            $count = @(Select-String -LiteralPath $files -Pattern '^\s*def test_' -ErrorAction SilentlyContinue).Count
            return ('tests {0:N0}' -f $count)
        }
        'nas' {
            $doc = Join-Path $dir 'docs\nas-deploy.md'
            if (-not (Test-Path -LiteralPath $doc)) { return 'plan -' }
            $extra = @(Get-ChildItem -LiteralPath (Join-Path $dir 'deploy') -File -Recurse -ErrorAction SilentlyContinue).Count
            return ('plan {0:N0} ln +{1}' -f (Get-LineCount @($doc)), $extra)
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
        $info.Dirty = @(& git -C $dir status --porcelain 2>$null).Count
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
        $ref = $parts[2] -replace '^refs/heads/', '' -replace '^work/', ''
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
        default  { return $col.Lead }
    }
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
    Put 1 4 'MAEMAE MOA' ($Bold + $col.White)
    Put 1 15 $g.Mid $col.Dim
    Put 1 17 'CLAUDE TEAM' $col.Lead
    PutRight 1 ($w - 3) (Get-Date -Format 'HH:mm:ss') $col.Gray

    if (-not $script:HerdrOk) { Put 4 2 'herdr not reachable - retrying' $col.Block; return }

    # lead box
    $lw = 24
    $lx = [int][Math]::Floor(($w - $lw) / 2)
    $cx = $lx + [int][Math]::Floor($lw / 2)
    $leadStatus = Get-StatusOf '__lead'
    $leadStyle = Get-StatusStyle $leadStatus
    Put-Box 3 $lx $lw 4 $col.Lead
    Put 4 ($lx + 2) 'LEAD' ($Bold + $col.Lead)
    Put 4 ($lx + 7) 'claude' $col.Gray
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
        Put-Box 8 $bx $bw 6 $boxColor
        $jc = $boxColor
        Put 8 $centers[$i] $g.TU $jc
        Put 9 ($bx + 2) (Fit $role.Key $inner) ($Bold + $role.Color)
        Put 10 ($bx + 2) $style.Icon $style.Color
        Put 10 ($bx + 4) (Fit $style.Word ($inner - 2)) $style.Color
        $pane = ''
        if ($script:Agents.ContainsKey($role.Name)) { $pane = [string]$script:Agents[$role.Name].pane_id }
        $elapsed = Get-ElapsedOf $role.Name
        Put 11 ($bx + 2) (Fit $elapsed $inner) $col.Gray
        if ($pane -and ((Get-TextWidth $pane) + $elapsed.Length + 1) -le $inner) { PutRight 11 ($bx + $bw - 2) $pane $col.Dim }
        # activity strip: one cell per history sample, newest on the right
        if ($script:History.ContainsKey($role.Name)) {
            $hist = $script:History[$role.Name]
            for ($k = 0; $k -lt $inner; $k++) {
                $idx = $hist.Count - $inner + $k
                $cell = $g.Mid
                $cc = $col.Dim
                if ($idx -ge 0) {
                    switch ($hist[$idx]) {
                        'working' { $cell = $g.Full; $cc = $col.Work }
                        'blocked' { $cell = $g.Full; $cc = $col.Block }
                        'done'    { $cell = $g.Full; $cc = $col.Done }
                        'idle'    { $cell = $g.Shade; $cc = $col.Gray }
                        default   { $cell = $g.Mid; $cc = $col.Dim }
                    }
                }
                Put 12 ($bx + 2 + $k) $cell $cc
            }
        }
    }

    # agent cards
    $y = 15
    $tasks = $null
    if ($script:Progress -and $script:Progress.tasks) { $tasks = $script:Progress.tasks }
    foreach ($role in $roles) {
        if (($y + 2) -ge $h) { break }
        $st = Get-StatusOf $role.Name
        $style = Get-StatusStyle $st
        $info = $script:Git[$role.Name]
        $right = ('{0} {1} {2}' -f $style.Icon, $style.Word, (Get-ElapsedOf $role.Name)).TrimEnd()
        $task = $role.Name
        if ($tasks -and $tasks.PSObject.Properties[$role.Name]) { $task = [string]$tasks.PSObject.Properties[$role.Name].Value }
        Put $y 0 $g.Bar $role.Color
        Put $y 2 $role.Key ($Bold + $role.Color)
        Put $y 9 (Fit $task ($w - 9 - (Get-TextWidth $right) - 2)) $col.Text
        PutRight $y ($w - 1) $right $style.Color
        Put ($y + 1) 0 $g.Bar $role.Color
        Put ($y + 2) 0 $g.Bar $role.Color
        if ($null -eq $info) {
            Put ($y + 1) 2 'worktree not created' $col.Dim
        }
        else {
            $x = 2
            Put ($y + 1) $x $role.Branch $col.Gray
            $x += $role.Branch.Length + 1
            if ($info.Ahead -gt 0) {
                $s = $g.Up + [string]$info.Ahead
                Put ($y + 1) $x $s $col.Done
                $x += $s.Length + 1
            }
            if ($info.Dirty -gt 0) {
                $s = '~' + [string]$info.Dirty
                Put ($y + 1) $x $s $col.Work
                $x += $s.Length + 1
            }
            PutRight ($y + 1) ($w - 1) $info.Metric $col.Text
            if ($info.Hash) {
                $age = Format-Age $info.Time
                Put ($y + 2) 2 $info.Hash $col.Hash
                Put ($y + 2) (3 + $info.Hash.Length) (Fit $info.Subject ($w - 3 - $info.Hash.Length - $age.Length - 2)) $col.Gray
                PutRight ($y + 2) ($w - 1) $age $col.Dim
            }
        }
        $y += 3
    }

    # pipeline
    $y += 1
    if ($script:Progress -and ($y + 1) -lt $h) {
        Put $y 0 'PIPELINE' ($Bold + $col.Gray)
        if ($script:Progress.note) { Put $y 10 (Fit ([string]$script:Progress.note) ($w - 10)) $col.Text }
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
        Put $y 0 'COMMITS' ($Bold + $col.Gray)
        $y += 1
        foreach ($c in $script:Commits) {
            if ($y -ge ($h - 1)) { break }
            $age = Format-Age $c.Time
            Put $y 1 $c.Hash $col.Hash
            Put $y 9 (Fit $c.Ref 6) (Get-RefColor $c.Ref)
            Put $y 16 (Fit $c.Subject ($w - 16 - $age.Length - 2)) $col.Gray
            PutRight $y ($w - 1) $age $col.Dim
            $y += 1
        }
    }

    # footer
    $legend = ('{0} working  {1} idle  {2} done  ! blocked' -f $spinner[0], $g.Ring, $g.Check)
    Put ($h - 1) 1 $legend $col.Dim
    PutRight ($h - 1) ($w - 1) 'Ctrl+C' $col.Dim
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
if ($live) { [Console]::Write("${E}[?1049h${E}[?25l${E}[2J") }
try {
    $lastAgents = [datetime]::MinValue
    $lastGit = [datetime]::MinValue
    $lastHistory = [datetime]::MinValue
    $lastSize = ''
    while ($true) {
        $now = Get-Date
        if (($now - $lastAgents).TotalSeconds -ge $AgentSeconds) { Update-Agents; Update-Progress; $lastAgents = Get-Date }
        if (($now - $lastHistory).TotalSeconds -ge $HistorySeconds) { Update-History; $lastHistory = Get-Date }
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
    if ($live) { [Console]::Write("${E}[0m${E}[?25h${E}[?1049l") }
}
