# Runs the WHOLE of a11y_copilot.ps1 off Windows, unlike the sibling tests, which extract single functions.
# What matters about this module is what it does to a box and what it tells Ansible: that it fails by name when
# an app survives, and reports `changed` false when there was nothing to remove. Both live in the script's
# top level, so the script itself is run, against a stand-in `Ansible.Basic.AnsibleModule` (the real one
# cannot load here, see TestHelpers.psm1) and a fake box whose Windows cmdlets are mocked.
BeforeAll {
    $script:ModulePath = "$PSScriptRoot/../../../../plugins/modules/a11y_copilot.ps1"

    if (-not ('Ansible.Basic.AnsibleModule' -as [type])) {
        Add-Type -TypeDefinition @'
namespace Ansible.Basic {
    // The real ExitJson and FailJson end the script, so these throw: nothing after them may run here either.
    public class ModuleExit : System.Exception { }
    public class AnsibleModule {
        public static AnsibleModule Next;
        public System.Collections.Hashtable Params = new System.Collections.Hashtable();
        public System.Collections.Hashtable Result = new System.Collections.Hashtable();
        public bool CheckMode;
        public string Failure;
        public static AnsibleModule Create(object[] args, System.Collections.IDictionary spec) { return Next; }
        public void ExitJson() { throw new ModuleExit(); }
        public void FailJson(string message) { Failure = message; throw new ModuleExit(); }
        public void FailJson(string message, object error) { FailJson(message); }
    }
}
'@
    }

    # Cmdlets that exist only on Windows. Declared so that Mock has something to replace.
    function script:Get-AppxPackage([switch]$AllUsers, $Name) { }
    function script:Get-AppxProvisionedPackage([switch]$Online) { }
    function script:Remove-AppxPackage([switch]$AllUsers, $Package) { }
    function script:Remove-AppxProvisionedPackage([switch]$Online, $PackageName) { }

    $script:CopilotDir = 'C:\Program Files (x86)\Microsoft\Copilot\Application'
    $script:HubDir = 'C:\Program Files\WindowsApps\Microsoft.MicrosoftOfficeHub_1_neutral__x'
    $script:UninstallString = "`"$script:CopilotDir\1.0\Installer\copilot_setup.exe`" --uninstall --system-level"

    # A box as A11-592 found them: the hub installed and provisioned, the Win32 Copilot installed, both running,
    # beside processes that are nobody's business.
    function script:New-Box {
        @{
            installed   = @(@{ Name = 'Microsoft.MicrosoftOfficeHub'; PackageFullName = 'Microsoft.MicrosoftOfficeHub_1'; InstallLocation = $script:HubDir })
            provisioned = @(@{ DisplayName = 'Microsoft.MicrosoftOfficeHub'; PackageName = 'Microsoft.MicrosoftOfficeHub_2' },
                @{ DisplayName = 'Microsoft.Paint'; PackageName = 'Microsoft.Paint_1' })
            desktopView = 'WOW6432Node'
            desktop     = @{ 'Microsoft Copilot' = @{ InstallLocation = $script:CopilotDir; UninstallString = $script:UninstallString } }
            processes   = @(
                @{ Id = 11; ProcessName = 'M365Copilot'; Path = "$script:HubDir\M365Copilot.exe" },
                @{ Id = 12; ProcessName = 'copilotapp'; Path = "$($script:CopilotDir.ToLower())\copilotapp.exe" },
                @{ Id = 13; ProcessName = 'msedge'; Path = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' },
                @{ Id = 14; ProcessName = 'neighbour'; Path = "$($script:CopilotDir)Helper\neighbour.exe" },
                @{ Id = 15; ProcessName = 'protected'; Path = $null })
        }
    }

    function script:Invoke-Module([switch]$CheckMode, [string[]]$Packages = @('Microsoft.Copilot', 'Microsoft.MicrosoftOfficeHub'),
        [string[]]$DesktopApps = @('Microsoft Copilot')) {
        $module = [Ansible.Basic.AnsibleModule]::new()
        $module.Params['packages'] = $Packages
        $module.Params['desktop_apps'] = $DesktopApps
        $module.CheckMode = [bool]$CheckMode
        [Ansible.Basic.AnsibleModule]::Next = $module
        # What Ansible's wrapper sets on the box, so a missing property fails here and not there.
        try { & { Set-StrictMode -Version 2.0; $ErrorActionPreference = 'Stop'; & $script:ModulePath } }
        catch {
            if ($_.Exception.GetBaseException() -isnot [Ansible.Basic.ModuleExit]) { throw }
        }
        return $module
    }
}

Describe 'a11y_copilot.ps1' {
    BeforeEach {
        $script:Box = New-Box
        $script:Uninstaller = @{ finishes = $true; removes = $true; exitCode = 19 }
        $script:Seen = @{ atFirstRemoval = $null }

        # The mocks are called from inside the module's script, where `$script:` means ITS scope, so they read
        # these two unscoped and find them up the call chain.
        # Without -AllUsers, SYSTEM sees only its own packages: none of these.
        Mock Get-AppxPackage { if ($AllUsers) { $Box.installed | Where-Object { $_.Name -eq $Name } | ForEach-Object { [pscustomobject]$_ } } }
        Mock Get-AppxProvisionedPackage { $Box.provisioned | ForEach-Object { [pscustomobject]$_ } }
        Mock Get-ItemProperty {
            $key = "$($LiteralPath[0])"
            $name = $key.Substring($key.LastIndexOf('\') + 1)
            $view = if ($key -like '*WOW6432Node*') { 'WOW6432Node' } else { 'native' }
            if ($Box.desktopView -eq $view -and $Box.desktop.ContainsKey($name)) { [pscustomobject]$Box.desktop[$name] }
        }
        Mock Get-Process { $Box.processes | ForEach-Object { [pscustomobject]$_ } }
        Mock Stop-Process { $Box.processes = @($Box.processes | Where-Object { $Id -notcontains $_.Id }) }
        Mock Wait-Process { }
        Mock Remove-AppxPackage {
            if ($null -eq $Seen.atFirstRemoval) { $Seen.atFirstRemoval = @($Box.processes | ForEach-Object { $_.Id }) }
            if ($AllUsers) { $Box.installed = @($Box.installed | Where-Object { $_.PackageFullName -ne $Package }) }
        }
        Mock Remove-AppxProvisionedPackage { $Box.provisioned = @($Box.provisioned | Where-Object { $_.PackageName -ne $PackageName }) }
        Mock Start-Process {
            if ($Uninstaller.removes) { $Box.desktop.Remove('Microsoft Copilot') }
            $process = [pscustomobject]@{ Id = 99; Handle = 1; ExitCode = $Uninstaller.exitCode }
            $process | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { param($ms) $Uninstaller.finishes } -PassThru
        }
    }

    It 'removes both kinds of app, stops their processes, and reads back clean' {
        $module = Invoke-Module
        $module.Failure | Should -BeNullOrEmpty
        $module.Result.changed | Should -BeTrue
        $module.Result.found | Should -Be @('appx:Microsoft.MicrosoftOfficeHub_1', 'provisioned:Microsoft.MicrosoftOfficeHub_2', 'desktop:Microsoft Copilot')
        $script:Box.installed | Should -BeNullOrEmpty
        $script:Box.provisioned.DisplayName | Should -Be 'Microsoft.Paint'
        $script:Box.desktop.Count | Should -Be 0
        $module.Result.notes | Should -Contain 'uninstalling Microsoft Copilot: exit code 19'
    }

    It 'stops the processes and waits for each to exit, before anything is removed' {
        $null = Invoke-Module
        $script:Seen.atFirstRemoval | Should -Be @(13, 14, 15)
        Should -Invoke Wait-Process -Times 2 -Exactly
    }

    It 'finds a Win32 install registered in the native view too' {
        $script:Box.desktopView = 'native'
        $module = Invoke-Module
        $module.Result.found | Should -Contain 'desktop:Microsoft Copilot'
        $script:Box.desktop.Count | Should -Be 0
    }

    It 'never stops what runs under a shared folder, whatever an uninstall key names (<Folder>)' -ForEach @(
        @{ Folder = 'C:\' }
        @{ Folder = 'C:\Program Files (x86)\Microsoft\' }
    ) {
        $script:Box.desktop['Microsoft Copilot'].InstallLocation = $Folder
        $module = Invoke-Module
        $module.Result.processes_stopped | Should -Be @('M365Copilot (11)')
        $script:Box.processes.Id | Should -Contain 13
    }

    It 'stops only the processes under the apps install folders, whatever their case' {
        $module = Invoke-Module
        $module.Result.processes_stopped | Should -Be @('M365Copilot (11)', 'copilotapp (12)')
        $script:Box.processes.Id | Should -Be @(13, 14, 15)
    }

    It 'runs the registered uninstaller with --force-uninstall, so it does not wait for a person' {
        $null = Invoke-Module
        Should -Invoke Start-Process -Times 1 -Exactly -ParameterFilter {
            $FilePath -eq "$script:CopilotDir\1.0\Installer\copilot_setup.exe" -and
            "$ArgumentList" -eq '--uninstall --system-level --force-uninstall'
        }
    }

    It 'reports changed false and finds nothing on a box already evicted' {
        $script:Box.installed = @()
        $script:Box.provisioned = @()
        $script:Box.desktop = @{}
        $module = Invoke-Module
        $module.Failure | Should -BeNullOrEmpty
        $module.Result.changed | Should -BeFalse
        $module.Result.found | Should -BeNullOrEmpty
        Should -Invoke Start-Process -Times 0 -Exactly
    }

    It 'writes nothing in check mode, and says what it would do' {
        $module = Invoke-Module -CheckMode
        $module.Result.changed | Should -BeTrue
        $module.Result.actions | Should -Contain 'remove:desktop:Microsoft Copilot'
        $module.Result.actions | Should -Contain 'stop:copilotapp (12)'
        Should -Invoke Stop-Process -Times 0 -Exactly
        Should -Invoke Remove-AppxPackage -Times 0 -Exactly
        Should -Invoke Remove-AppxProvisionedPackage -Times 0 -Exactly
        Should -Invoke Start-Process -Times 0 -Exactly
    }

    It 'fails naming a package that would not be removed, with the reason, and still removes the rest' {
        Mock Remove-AppxPackage { throw 'deployment failed with HRESULT 0x80073CFA' }
        $module = Invoke-Module
        $module.Failure | Should -Match 'still present after removal: appx:Microsoft.MicrosoftOfficeHub_1'
        $module.Failure | Should -Match '0x80073CFA'
        $script:Box.desktop.Count | Should -Be 0
    }

    It 'fails naming a Win32 install its uninstaller left behind' {
        $script:Uninstaller.removes = $false
        $module = Invoke-Module
        $module.Failure | Should -Match 'desktop:Microsoft Copilot'
    }

    It 'stops an uninstaller that does not finish, and fails' {
        $script:Uninstaller.finishes = $false
        $script:Uninstaller.removes = $false
        $module = Invoke-Module
        $module.Failure | Should -Match 'did not finish within 600 s'
        Should -Invoke Stop-Process -ParameterFilter { $Id -eq 99 }
    }

    It 'fails naming a process still running from a folder whose app is gone' {
        Mock Stop-Process { }
        $module = Invoke-Module
        $module.Failure | Should -Match 'process:copilotapp \(12\)'
    }

    It 'fails on an uninstall string it cannot read, and runs nothing for it' {
        $script:Box.desktop['Microsoft Copilot'].UninstallString = 'copilot_setup.exe --uninstall'
        $module = Invoke-Module
        $module.Failure | Should -Match 'not a quoted program'
        Should -Invoke Start-Process -Times 0 -Exactly
    }

    It 'survives an uninstall key that names no install folder' {
        $script:Box.desktop['Microsoft Copilot'] = @{ UninstallString = $script:UninstallString }
        $module = Invoke-Module
        $module.Failure | Should -BeNullOrEmpty
        $module.Result.processes_stopped | Should -Be @('M365Copilot (11)')
    }

    It 'refuses to report ok having been given no names (<Label>)' -ForEach @(
        @{ Label = 'packages'; Arguments = @{ Packages = @() } }
        @{ Label = 'desktop_apps'; Arguments = @{ DesktopApps = @() } }
    ) {
        $module = Invoke-Module @Arguments
        $module.Failure | Should -Match 'must both name something'
        Should -Invoke Start-Process -Times 0 -Exactly
    }
}
