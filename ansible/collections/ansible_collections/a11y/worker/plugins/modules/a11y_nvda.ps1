#!powershell

# Install NVDA through guidepup, and refuse a gutted one.
#
# Run FROM the repo: the installer reads the LOCAL @guidepup/guidepup manifest.json to decide which NVDA
# build to fetch, so that is what keeps the screen reader and its driver in lockstep. It caches to
# %LOCALAPPDATA%\guidepup -- NOT %TEMP%, which Windows cleanup empties.
#
# The integrity assertion is the reason this is a module and not a shell call. %TEMP% cleanup once
# deleted library.zip and left nvda.exe as a STUB that launches and dies, producing "Timed out waiting
# for NVDA to be running" and no nvda.log at all. A healthy install is ~1700+ files; anything under 500
# is a corpse. Those thresholds and the two named payload files are the knowledge here.
#
# Idempotent: if the WANTED version is already present and intact it reports ok and installs nothing, which
# is what lets this run on every provision without paying for a download each time.
#
# THE VERSION IS JUDGED, NOT THE PRESENCE OF ANY NVDA (A11-813). A box holding an intact 2026.1.1 was told
# nothing was missing when the fleet moved, and the role then refused it for running the wrong NVDA.
# guidepup installs to `nvda\all\<its asset version>\extracted` (`0.2.1-2026.3.2`), so the folder judged is
# the one the checkout's own guidepup manifest names, which is the one guidepup will start.
#
# OTHER VERSIONS STAY, so a put-back needs no download. guidepup's installer does not leave them by itself:
# after installing it deletes every cached version that no registered manifest names. So before it runs, the
# folders already there are registered in a manifest of our own (`Register-KeptNvda`).

#AnsibleRequires -CSharpUtil Ansible.Basic

$spec = @{
    options = @{
        repo_path  = @{ type = 'path'; required = $true }
        version    = @{ type = 'str'; required = $true }
        cache_root = @{ type = 'path' }
        min_files  = @{ type = 'int'; default = 500 }
        force      = @{ type = 'bool'; default = $false }
    }
    supports_check_mode = $true
}
$module = [Ansible.Basic.AnsibleModule]::Create($args, $spec)

$cacheRoot = if ($module.Params.cache_root) { $module.Params.cache_root }
             elseif ($env:GUIDEPUP_SCREEN_READERS_PATH) { $env:GUIDEPUP_SCREEN_READERS_PATH }
             else { Join-Path $env:LOCALAPPDATA 'guidepup' }

# The folder name guidepup's manifest gives its NVDA (`0.2.1-2026.3.2`), or $null when the checkout holds no manifest yet.
function Get-GuidepupNvdaAsset($repoPath) {
    $manifest = Join-Path $repoPath 'node_modules/@guidepup/guidepup/manifest.json'
    if (-not (Test-Path -LiteralPath $manifest)) { return $null }
    $readers = (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).screenReaders
    $nvda = $readers | Where-Object { $_.id -eq 'nvda' } | Select-Object -First 1
    return [string]$nvda.assets[0].version
}

# Is the asset `0.2.1-2026.3.2` a build of NVDA `2026.3.2`?
function Test-AssetHoldsVersion($asset, $version) {
    return $asset -eq $version -or $asset.EndsWith("-$version")
}

function Get-NvdaState($root, $asset, $minFiles) {
    $folder = Join-Path $root "nvda/all/$asset"
    $exe = Get-ChildItem -LiteralPath $folder -Recurse -Filter 'nvda.exe' -ErrorAction SilentlyContinue |
           Sort-Object FullName | Select-Object -First 1
    if (-not $exe) { return @{ present = $false; reason = "no nvda.exe under $folder" } }
    $dir = Split-Path $exe.FullName
    $count = @(Get-ChildItem -LiteralPath $dir -Recurse -File -ErrorAction SilentlyContinue).Count
    $missing = @('library.zip', 'nvda_slave.exe') | Where-Object { -not (Test-Path (Join-Path $dir $_)) }
    return @{
        present = $true
        dir     = $dir
        files   = $count
        intact  = ($count -ge $minFiles -and $missing.Count -eq 0)
        missing = $missing
    }
}

# Tell guidepup's installer that every NVDA already cached is still wanted, by the means it reads: a file under `.links`
# holding the path of a manifest. Written WITHOUT a byte-order mark: the installer reads both files as they are, and a
# mark makes the path name no file, so it would drop the link and delete the folders.
function Register-KeptNvda($root) {
    $assets = @(Get-ChildItem -LiteralPath (Join-Path $root 'nvda/all') -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        @{ version = $_.Name; asset = 'kept'; repository = 'kept'; sha256 = 'kept' }
    })
    if ($assets.Count -eq 0) { return }
    $manifest = @{ version = 1; screenReaders = @(
        @{ id = 'nvda'; name = 'NVDA'; platforms = @('win32'); defaultDownload = $false; assets = $assets }
    ) }
    $manifestPath = Join-Path $root 'a11y-kept-nvda.json'
    $links = Join-Path $root '.links'
    New-Item -ItemType Directory -Path $links -Force | Out-Null
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($manifestPath, (ConvertTo-Json $manifest -Depth 6), $utf8)
    [System.IO.File]::WriteAllText((Join-Path $links 'a11y-kept-nvda'), $manifestPath, $utf8)
}

$asset = Get-GuidepupNvdaAsset $module.Params.repo_path
if (-not $asset) {
    # A dry run on a box whose dependencies were never installed has no manifest to read: it would install.
    if (-not $module.CheckMode) {
        $module.FailJson("no @guidepup/guidepup manifest under $($module.Params.repo_path): install the dependencies first")
    }
    $module.Result.changed = $true
    $module.ExitJson()
}
if (-not (Test-AssetHoldsVersion $asset $module.Params.version)) {
    $module.FailJson("the checkout's guidepup brings NVDA $asset, not the wanted $($module.Params.version): " +
        "the checkout is not the release that was meant")
}

$before = Get-NvdaState $cacheRoot $asset $module.Params.min_files
$needsInstall = $module.Params.force -or -not $before.present -or -not $before.intact

$module.Result.installed_before = $before.present
$module.Result.intact_before = [bool]$before.intact

if (-not $needsInstall) {
    $module.Result.changed = $false
    $module.Result.path = $before.dir
    $module.Result.files = $before.files
    $module.ExitJson()
}

if ($module.CheckMode) {
    $module.Result.changed = $true
    $module.Result.path = $before.dir
    $module.ExitJson()
}

# npx.cmd, not npx.ps1 -- the .ps1 shim is blocked by execution policy on a default Windows install.
$npx = Join-Path $env:ProgramFiles 'nodejs\npx.cmd'
if (-not (Test-Path $npx)) { $npx = 'npx.cmd' }
Register-KeptNvda $cacheRoot
$previous = Get-Location
Set-Location -LiteralPath $module.Params.repo_path
try {
    $output = & $npx --yes '@guidepup/setup' install nvda 2>&1
    $code = $LASTEXITCODE
} finally { Set-Location $previous }

if ($code -ne 0) {
    $module.FailJson("guidepup install nvda failed (exit $code): $(($output | Select-Object -Last 6) -join ' | ')")
}

$after = Get-NvdaState $cacheRoot $asset $module.Params.min_files
if (-not $after.present) {
    $module.FailJson("guidepup reported success but there is $($after.reason)")
}
if (-not $after.intact) {
    $module.FailJson("NVDA at $($after.dir) looks GUTTED: $($after.files) files (expect ~1700+, minimum " +
        "$($module.Params.min_files))$(if ($after.missing) { ", missing: $($after.missing -join ', ')" }). " +
        "It would launch and die with no nvda.log. Delete it and re-run.")
}

$module.Result.changed = $true
$module.Result.path = $after.dir
$module.Result.files = $after.files
$module.ExitJson()
