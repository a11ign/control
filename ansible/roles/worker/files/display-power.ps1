# Is this session's display on, and (with -Wake) turn it on (A11-993).
#
# A display that is off has Edge count every window as covered, so the next page is hidden from its first moment. A
# timeout of 0 keeps a lit display lit; one that is already off stays off until there is input.
#
# Runs in the box's desktop session (`tasks/run-interactive.yml`): session 0, where SSH lands, has no display to read.
# Without -Wake it sends no input, so a read cannot hide the fault it looks for.
#
# Exit 0: without -Wake, the state was read; with -Wake, the display is on. Anything else is exit 1.
[CmdletBinding()]
param([switch]$Wake)

$ErrorActionPreference = 'Stop'

# C# 5 only: Windows PowerShell 5.1 compiles this with the .NET Framework's compiler.
if (-not ('A11y.DisplayPower' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace A11y {
    public static class DisplayPower {
        private delegate uint Callback(IntPtr context, uint type, IntPtr setting);

        [StructLayout(LayoutKind.Sequential)]
        private struct Subscription { public Callback Callback; public IntPtr Context; }

        [StructLayout(LayoutKind.Sequential)]
        private struct MouseInput { public int Dx; public int Dy; public uint Data; public uint Flags; public uint Time; public IntPtr Extra; }

        [StructLayout(LayoutKind.Sequential)]
        private struct Input { public uint Type; public MouseInput Mouse; }

        [DllImport("powrprof.dll")]
        private static extern uint PowerSettingRegisterNotification(ref Guid setting, uint flags, ref Subscription recipient, out IntPtr registration);

        [DllImport("powrprof.dll")]
        private static extern uint PowerSettingUnregisterNotification(IntPtr registration);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint count, Input[] inputs, int size);

        private const uint DeviceNotifyCallback = 2;
        private const uint PowerSettingChange = 0x8013;
        // POWERBROADCAST_SETTING: a GUID, a DWORD length, then the value.
        private const int ValueOffset = 20;
        private const uint MouseMove = 1;

        // Windows sends a setting's current value as soon as it is registered for. -1: it sent none in time.
        public static int Read(Guid setting, int timeoutMs) {
            int value = -1;
            using (ManualResetEvent answered = new ManualResetEvent(false)) {
                Subscription recipient = new Subscription();
                recipient.Callback = delegate(IntPtr context, uint type, IntPtr data) {
                    if (type == PowerSettingChange) { value = Marshal.ReadInt32(data, ValueOffset); answered.Set(); }
                    return 0;
                };
                IntPtr registration;
                uint error = PowerSettingRegisterNotification(ref setting, DeviceNotifyCallback, ref recipient, out registration);
                if (error != 0) { throw new InvalidOperationException("PowerSettingRegisterNotification failed with " + error); }
                try { answered.WaitOne(timeoutMs); }
                finally {
                    PowerSettingUnregisterNotification(registration);
                    GC.KeepAlive(recipient.Callback);
                }
            }
            return value;
        }

        // One pixel there and one back: input, which is what turns a display on, that leaves the pointer where it was.
        public static void Nudge() {
            Input[] moves = new Input[2];
            moves[0].Mouse.Dx = 1;
            moves[0].Mouse.Flags = MouseMove;
            moves[1].Mouse.Dx = -1;
            moves[1].Mouse.Flags = MouseMove;
            if (SendInput(2, moves, Marshal.SizeOf(typeof(Input))) != 2) {
                throw new InvalidOperationException("SendInput failed with " + Marshal.GetLastWin32Error());
            }
        }
    }
}
'@
}

$SESSION_DISPLAY_STATUS = [Guid]'2b84c20e-ad23-4ddf-93db-05ffbd7efca5'
$CONSOLE_DISPLAY_STATE = [Guid]'6fe69556-704a-47a0-8f24-c28d936fda47'

# Never 'on' by default: no answer, a failed read and a value Windows does not define are all 'unreadable'.
function Get-DisplayState([Guid]$Setting) {
    try { $value = [A11y.DisplayPower]::Read($Setting, 5000) }
    catch { Write-Host "display read failed: $($_.Exception.Message)"; return 'unreadable' }
    switch ($value) { 0 { 'off' } 1 { 'on' } 2 { 'dimmed' } default { 'unreadable' } }
}

$session = Get-DisplayState $SESSION_DISPLAY_STATUS
if ($Wake) {
    Write-Host "display before the wake: $session"
    [A11y.DisplayPower]::Nudge()
    $deadline = (Get-Date).AddSeconds(10)
    do { $session = Get-DisplayState $SESSION_DISPLAY_STATUS } while ($session -ne 'on' -and (Get-Date) -lt $deadline)
}
# The session's value decides. The console's is printed beside it for the record.
Write-Host "display: session=$session console=$(Get-DisplayState $CONSOLE_DISPLAY_STATE)"

$passed = if ($Wake) { $session -eq 'on' } else { $session -ne 'unreadable' }
exit $(if ($passed) { 0 } else { 1 })
