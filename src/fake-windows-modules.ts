/**
 * Stand-ins for the Windows modules a play uses, for the tests that run a play's real PowerShell on this machine: `win_powershell` runs the task's own
 * script under `pwsh`. The hooks on `Stop-Process` and on the look for held files are `own-nvda-play.test.ts`'s; a test that sets none meets none.
 */
export const WIN_POWERSHELL_STUB = `from ansible.module_utils.basic import AnsibleModule
import json, os, subprocess

WRAPPER = r'''
$ErrorActionPreference = 'Stop'
$given = [Console]::In.ReadToEnd() | ConvertFrom-Json
$Ansible = [pscustomobject]@{ Changed = $true; Failed = $false }
$params = @{}
if ($given.parameters) { foreach ($p in $given.parameters.PSObject.Properties) { $params[$p.Name] = $p.Value } }
# A helper that ends with its parent, made to happen every time: the PID the fixture named ends after the task listed it and before the task's first stop.
function Stop-Process {
  $named = Join-Path $env:HOME 'exit-before-stop'
  if (Test-Path -LiteralPath $named) {
    $leaving = [Diagnostics.Process]::GetProcessById([int](Get-Content -LiteralPath $named))
    $leaving.Kill()
    if (-not $leaving.WaitForExit(30000)) { throw "the process the test named does not end" }
    Remove-Item -LiteralPath $named
  }
  Microsoft.PowerShell.Management\\Stop-Process @args
}
$output = @(& ([scriptblock]::Create($given.script)) @params)
ConvertTo-Json -Depth 6 -Compress @{ output = $output; changed = $Ansible.Changed; failed = $Ansible.Failed }
'''

def main():
    m = AnsibleModule(argument_spec=dict(script=dict(type='str'), parameters=dict(type='dict')))
    if "'ReadWrite', 'None'" in m.params['script'] and os.path.exists(os.path.join(os.environ['HOME'], 'fail-the-look')):
        m.fail_json(msg='the look for held files failed')
    # A holder that lets go: it is ended a few seconds after the first look for held files has begun.
    letting_go = os.path.join(os.environ['HOME'], 'let-go-soon')
    if "'ReadWrite', 'None'" in m.params['script'] and os.path.exists(letting_go):
        with open(letting_go) as named:
            pid = int(named.read())
        os.remove(letting_go)
        subprocess.Popen(['sh', '-c', 'sleep 4; kill %d' % pid], start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    p = subprocess.run(['pwsh', '-NoProfile', '-NonInteractive', '-Command', WRAPPER], input=json.dumps(m.params), capture_output=True, text=True)
    if p.returncode != 0:
        m.fail_json(msg=p.stderr)
    result = json.loads(p.stdout.splitlines()[-1])
    if result.pop('failed'):
        m.fail_json(msg=str(result['output']))
    m.exit_json(**result)

main()
`;
