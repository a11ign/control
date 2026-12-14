#!powershell

# Evict the Copilot apps: the windows that took the foreground from the browser mid-capture (A11-592).
#
# A capture reads whatever holds the foreground. On fleet job fj-20261214T185227Z-1fbced two boxes read a
# "Copilot" and a "Microsoft 365 Copilot" window instead of the page. Read from the fleet on 2026-12-14, those
# are not one kind of thing, and which a box has differs:
#
#   - Microsoft.MicrosoftOfficeHub, an AppX package ("Microsoft 365 Copilot"), with a startup task at logon;
#   - Microsoft.Copilot, an AppX package, on some boxes;
#   - "Microsoft Copilot", a Win32 install under Program Files (x86), put there by the Edge updater, which
#     Get-AppxPackage does not see at all.
#
# So both kinds are removed. A policy would only stop one of them starting; absence is what holds, and it is
# READ BACK, because a removal that reported ok and removed nothing leaves the window where it was.

#AnsibleRequires -CSharpUtil Ansible.Basic

$spec = @{
    options = @{
        packages     = @{ type = 'list'; elements = 'str'; required = $true }
        desktop_apps = @{ type = 'list'; elements = 'str'; required = $true }
    }
    supports_check_mode = $true
}

$UNINSTALL_TIMEOUT_SECONDS = 600
$PROCESS_EXIT_TIMEOUT_SECONDS = 30
# `C:\a\b\c`: an install folder with fewer parts than this is a shared one, and everything under it is not the app's.
$SHALLOWEST_APP_FOLDER_PARTS = 4

# What is on the box, for the named apps only: AppX packages installed for any user, AppX packages provisioned
# for new users, and Win32 installs by the name of their uninstall registry key.
function Get-CopilotState($packages, $desktopApps) {
    $installed = @(foreach ($name in $packages) {
        Get-AppxPackage -AllUsers -Name $name | ForEach-Object {
            @{ id = $_.PackageFullName; location = $_.InstallLocation }
        }
    })
    $provisioned = @(Get-AppxProvisionedPackage -Online | Where-Object { $packages -contains $_.DisplayName } |
        ForEach-Object { @{ id = $_.PackageName } })
    $desktop = @(foreach ($name in $desktopApps) {
        foreach ($root in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
            'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall') {
            $entry = Get-ItemProperty -LiteralPath "$root\$name" -ErrorAction SilentlyContinue
            if ($entry) {
                # Select-Object, so a value the key lacks reads as null instead of throwing under strict mode.
                $values = $entry | Select-Object -Property InstallLocation, UninstallString
                @{ id = $name; location = $values.InstallLocation; uninstall = $values.UninstallString }
            }
        }
    })
    return @{ installed = $installed; provisioned = $provisioned; desktop = $desktop }
}

# What a given state and process list call for. Touches nothing. `$alsoUnder` is where the apps WERE, so that
# the read-back can still name a process that outlived its app's registration.
function Get-CopilotPlan($state, $processes, $alsoUnder = @()) {
    $locations = @(@(@($state.installed) + @($state.desktop) | ForEach-Object { $_.location }) + @($alsoUnder) |
        ForEach-Object { "$_".TrimEnd('\') } |
        Where-Object { $_.Split('\').Count -ge $SHALLOWEST_APP_FOLDER_PARTS } | Select-Object -Unique)
    # By folder, never by executable name: the names differ between the builds and have changed before.
    $running = @($processes | Where-Object {
        $path = $_.Path
        $path -and @($locations | Where-Object { $path.StartsWith("$_\", [System.StringComparison]::OrdinalIgnoreCase) }).Count -gt 0
    })
    $found = @(
        @($state.installed) | ForEach-Object { "appx:$($_.id)" }
        @($state.provisioned) | ForEach-Object { "provisioned:$($_.id)" }
        @($state.desktop) | ForEach-Object { "desktop:$($_.id)" }
    )
    $runningNames = @($running | ForEach-Object { "$($_.ProcessName) ($($_.Id))" })
    $actions = @(
        $runningNames | ForEach-Object { "stop:$_" }
        $found | ForEach-Object { "remove:$_" }
    )
    return @{ found = $found; actions = $actions; running = $running; runningNames = $runningNames; locations = $locations }
}

# Chromium's own uninstaller, which is what the Copilot install registers. Without --force-uninstall it asks a
# person to confirm, in a session nobody is looking at, and never returns.
function Get-UninstallCommand($uninstallString) {
    if ("$uninstallString" -notmatch '^\s*"([^"]+)"\s*(.*)$') {
        throw "the uninstall string is not a quoted program and its arguments: '$uninstallString'"
    }
    return @{ program = $Matches[1]; arguments = "$($Matches[2]) --force-uninstall".Trim() }
}

function Invoke-Uninstaller($command, $timeoutSeconds) {
    $process = Start-Process -FilePath $command.program -ArgumentList $command.arguments -PassThru
    # Windows PowerShell leaves ExitCode empty unless the handle was taken while the process ran.
    $null = $process.Handle
    if (-not $process.WaitForExit($timeoutSeconds * 1000)) {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        throw "the uninstaller did not finish within $timeoutSeconds s and was stopped"
    }
    return $process.ExitCode
}

# Carry out the plan. A removal that fails is recorded and the others still run; the read-back decides.
function Invoke-CopilotRemoval($state, $running) {
    $notes = [System.Collections.Generic.List[string]]::new()
    foreach ($process in $running) {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        Wait-Process -Id $process.Id -Timeout $PROCESS_EXIT_TIMEOUT_SECONDS -ErrorAction SilentlyContinue
    }
    foreach ($app in $state.installed) {
        try { Remove-AppxPackage -AllUsers -Package $app.id -ErrorAction Stop }
        catch { $notes.Add("removing $($app.id): $($_.Exception.Message)") }
    }
    foreach ($app in $state.provisioned) {
        try { Remove-AppxProvisionedPackage -Online -PackageName $app.id -ErrorAction Stop | Out-Null }
        catch { $notes.Add("deprovisioning $($app.id): $($_.Exception.Message)") }
    }
    foreach ($app in $state.desktop) {
        try {
            $code = Invoke-Uninstaller (Get-UninstallCommand $app.uninstall) $UNINSTALL_TIMEOUT_SECONDS
            $notes.Add("uninstalling $($app.id): exit code $code")
        }
        catch { $notes.Add("uninstalling $($app.id): $($_.Exception.Message)") }
    }
    return $notes.ToArray()
}

# Read, decide, act, read again. `remaining` non-empty means the eviction did not hold.
function Invoke-CopilotEviction($packages, $desktopApps, $checkMode) {
    if (@($packages).Count -eq 0 -or @($desktopApps).Count -eq 0) {
        throw 'packages and desktop_apps must both name something: a run that looked for nothing would report ok'
    }
    $before = Get-CopilotState $packages $desktopApps
    $plan = Get-CopilotPlan $before (Get-Process)
    $result = @{ found = $plan.found; actions = $plan.actions; processes_stopped = $plan.runningNames; notes = @(); remaining = @() }
    if ($checkMode -or $plan.actions.Count -eq 0) { return $result }

    $result.notes = @(Invoke-CopilotRemoval $before $plan.running)
    $left = Get-CopilotPlan (Get-CopilotState $packages $desktopApps) (Get-Process) $plan.locations
    $result.remaining = @($left.found) + @($left.runningNames | ForEach-Object { "process:$_" })
    return $result
}

$module = [Ansible.Basic.AnsibleModule]::Create($args, $spec)

try {
    $result = Invoke-CopilotEviction $module.Params.packages $module.Params.desktop_apps $module.CheckMode
}
catch {
    $module.FailJson("Copilot eviction failed: $($_.Exception.Message)", $_)
}

$module.Result.changed = @($result.actions).Count -gt 0
$module.Result.found = @($result.found)
$module.Result.actions = @($result.actions)
$module.Result.processes_stopped = @($result.processes_stopped)
$module.Result.notes = @($result.notes)

if (@($result.remaining).Count -gt 0) {
    $module.FailJson("still present after removal: $($result.remaining -join ', '). $($result.notes -join '; ')")
}

$module.ExitJson()
