# Covers Get-NvdaState, the module's own detection of whether an NVDA install is present and intact.
# See TestHelpers.psm1 for why the AnsibleModule-dependent half of this file cannot run off Windows, and
# why this dot-sources the function from the real file's AST rather than a copy.
#
# The module's own comment names the exact incident this exists to catch: %TEMP% cleanup once deleted
# library.zip and left nvda.exe as a stub that launches and dies, "producing 'Timed out waiting for NVDA
# to be running' and no nvda.log at all" -- a healthy install is ~1700+ files, and anything under the
# threshold (or missing either of the two named payload files) is a corpse this function must NAME, not
# just refuse.
BeforeAll {
    Import-Module "$PSScriptRoot/TestHelpers.psm1" -Force
    $ModulePath = "$PSScriptRoot/../../../../plugins/modules/a11y_nvda.ps1"
    foreach ($name in 'Get-GuidepupNvdaAsset', 'Test-AssetHoldsVersion', 'Get-NvdaState', 'Register-KeptNvda') {
        . (Get-ModuleFunctionScriptBlock -Path $ModulePath -Name $name)
    }

    # A version folder as guidepup lays it, `nvda/all/<asset>/extracted`, holding the named files.
    function New-NvdaFolder($root, $asset, [string[]] $files) {
        $dir = Join-Path $root "nvda/all/$asset/extracted"
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        foreach ($file in $files) { 'x' | Out-File (Join-Path $dir $file) }
        return $dir
    }
}

Describe 'Get-NvdaState (a11y_nvda.ps1)' {
    BeforeEach {
        $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid())
        New-Item -ItemType Directory -Path $script:Root | Out-Null
        $script:Payload = @('nvda.exe', 'library.zip', 'nvda_slave.exe')
    }
    AfterEach {
        Remove-Item -LiteralPath $script:Root -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'reports ABSENT when no nvda.exe exists anywhere under the root' {
        $state = Get-NvdaState $script:Root '0.2.1-2001.3.2' 500
        $state.present | Should -BeFalse
        $state.reason | Should -Match 'no nvda\.exe'
    }

    It 'reports ABSENT for the wanted version when only an intact OLDER one is there, so it is installed' {
        New-NvdaFolder $script:Root '0.2.1-2001.1.1' $script:Payload | Out-Null

        (Get-NvdaState $script:Root '0.2.1-2001.3.2' 3).present | Should -BeFalse
    }

    It 'reports the wanted version folder, whichever side of it the other version sorts' {
        $old = New-NvdaFolder $script:Root '0.2.1-2001.1.1' $script:Payload
        $new = New-NvdaFolder $script:Root '0.2.1-2001.3.2' $script:Payload

        (Get-NvdaState $script:Root '0.2.1-2001.1.1' 3).dir | Should -Be $old
        (Get-NvdaState $script:Root '0.2.1-2001.3.2' 3).dir | Should -Be $new
    }

    It 'reports INTACT when file count meets the threshold and both payload files exist' {
        New-NvdaFolder $script:Root 'a' ($script:Payload + (1..7 | ForEach-Object { "extra$_.dat" })) | Out-Null

        $state = Get-NvdaState $script:Root 'a' 10
        $state.present | Should -BeTrue
        $state.intact | Should -BeTrue
        $state.missing | Should -BeNullOrEmpty
        $state.files | Should -Be 10
    }

    # Both named payload files are checked independently: removing only one of them cannot tell "checks both" from "checks one".
    It 'reports NOT intact and NAMES <Gone> when it alone is missing' -ForEach @(
        @{ Gone = 'library.zip'; Kept = 'nvda_slave.exe' }, @{ Gone = 'nvda_slave.exe'; Kept = 'library.zip' }) {
        New-NvdaFolder $script:Root 'a' (@('nvda.exe', $Kept) + (1..20 | ForEach-Object { "extra$_.dat" })) | Out-Null

        $state = Get-NvdaState $script:Root 'a' 10
        $state.intact | Should -BeFalse
        $state.missing | Should -Contain $Gone
        $state.missing | Should -Not -Contain $Kept
    }

    It 'reports NOT intact when the file count is under the threshold, even with both payload files present' {
        New-NvdaFolder $script:Root 'a' $script:Payload | Out-Null

        $state = Get-NvdaState $script:Root 'a' 500
        $state.intact | Should -BeFalse
        $state.missing | Should -BeNullOrEmpty
        $state.files | Should -BeLessThan 500
    }
}

Describe 'the wanted version against the checkout (a11y_nvda.ps1)' {
    BeforeEach {
        $script:Repo = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid())
        New-Item -ItemType Directory -Path (Join-Path $script:Repo 'node_modules/@guidepup/guidepup') -Force | Out-Null
    }
    AfterEach {
        Remove-Item -LiteralPath $script:Repo -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'reads the NVDA folder name from the checkout''s own guidepup manifest' {
        '{ "screenReaders": [ { "id": "orca", "assets": [ { "version": "9" } ] }, { "id": "nvda", "assets": [ { "version": "0.2.1-2001.3.2" } ] } ] }' |
            Out-File (Join-Path $script:Repo 'node_modules/@guidepup/guidepup/manifest.json')

        Get-GuidepupNvdaAsset $script:Repo | Should -Be '0.2.1-2001.3.2'
    }

    It 'has no answer where the dependencies were never installed' {
        Get-GuidepupNvdaAsset $script:Repo | Should -BeNullOrEmpty
    }

    It 'holds <Asset> to be NVDA <Version>: <Holds>' -ForEach @(
        @{ Asset = '0.2.1-2001.3.2'; Version = '2001.3.2'; Holds = $true },
        @{ Asset = '2001.3.2'; Version = '2001.3.2'; Holds = $true },
        @{ Asset = '0.2.1-2001.1.1'; Version = '2001.3.2'; Holds = $false },
        @{ Asset = '0.2.1-2001.3.2'; Version = '2001.3'; Holds = $false },
        @{ Asset = '0.2.1-2001.3.2'; Version = '3.2'; Holds = $false }) {
        Test-AssetHoldsVersion $Asset $Version | Should -Be $Holds
    }
}

Describe 'Register-KeptNvda (a11y_nvda.ps1): guidepup''s installer keeps the folders already cached' {
    BeforeEach {
        $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid())
        New-Item -ItemType Directory -Path $script:Root | Out-Null
    }
    AfterEach {
        Remove-Item -LiteralPath $script:Root -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'links a manifest naming every cached version, in the shape the installer validates, with no byte-order mark' {
        New-NvdaFolder $script:Root '0.2.1-2001.1.1' @('nvda.exe') | Out-Null
        New-NvdaFolder $script:Root '0.2.1-2001.3.2' @('nvda.exe') | Out-Null

        Register-KeptNvda $script:Root

        $link = Join-Path $script:Root '.links/a11y-kept-nvda'
        $manifestPath = Get-Content -LiteralPath $link -Raw
        $manifestPath | Should -Be (Join-Path $script:Root 'a11y-kept-nvda.json')
        foreach ($file in $link, $manifestPath) {
            [System.IO.File]::ReadAllBytes($file)[0] | Should -Not -Be 0xEF
        }
        $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        $manifest.version | Should -Be 1
        $nvda = $manifest.screenReaders[0]
        $nvda.id | Should -Be 'nvda'
        $nvda.defaultDownload | Should -BeFalse
        @($nvda.assets.version | Sort-Object) | Should -Be @('0.2.1-2001.1.1', '0.2.1-2001.3.2')
        foreach ($field in 'asset', 'repository', 'sha256') { $nvda.assets[0].$field | Should -Not -BeNullOrEmpty }
    }

    It 'keeps a single cached version as a LIST of assets, which the installer requires' {
        New-NvdaFolder $script:Root '0.2.1-2001.1.1' @('nvda.exe') | Out-Null

        Register-KeptNvda $script:Root

        Get-Content -LiteralPath (Join-Path $script:Root 'a11y-kept-nvda.json') -Raw | Should -Match '"assets":\s*\['
    }

    It 'writes nothing where nothing is cached' {
        Register-KeptNvda $script:Root

        Test-Path (Join-Path $script:Root '.links') | Should -BeFalse
    }
}
