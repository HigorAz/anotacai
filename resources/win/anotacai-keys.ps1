# What dictation needs of Windows and Electron cannot do: holding one hotkey with its press AND its release, and
# typing a text into the app the owner is in. It is run by Windows' own PowerShell (signed by Microsoft), so the
# app ships no program of its own that would have to be signed. It speaks the lines of the macOS helper.
#
#   hotkey watch <virtual key> <modifiers>   one line {"down":true} on the press and {"down":false} on the release;
#                                            {"error":"register"} when another app holds the keys. Ends when its
#                                            input is closed.
#   paste                                    types the text on its input (never an argument: any process may read
#                                            those) through the clipboard and Ctrl+V, and puts back what the
#                                            clipboard held. One line of JSON says how it went.
#   check                                    says whether this script can run here at all.
#
# Nothing is written or logged, and nothing is read from the keyboard but this: after the hotkey itself was
# pressed, whether its one key is still down; and, before a paste, whether Control, Alt, Shift or Windows are
# still down. No other key is ever looked at.

$ErrorActionPreference = 'Stop'

function Say($value) {
  [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

# An organization may restrict PowerShell: then nothing here can work, and the app is told so.
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
  Say @{ error = 'restricted' }
  exit 3
}

try {
  Add-Type -Namespace Anotacai -Name Win -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)]
public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
[StructLayout(LayoutKind.Sequential)]
public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Sequential)]
public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Explicit)]
public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
[StructLayout(LayoutKind.Sequential)]
public struct INPUT { public uint type; public INPUTUNION u; }

[DllImport("user32.dll", SetLastError = true)] public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint vk);
[DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr hWnd, int id);
[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
[DllImport("user32.dll")] public static extern bool PeekMessage(out MSG msg, IntPtr hWnd, uint min, uint max, uint remove);
[DllImport("user32.dll")] public static extern uint MsgWaitForMultipleObjectsEx(uint count, IntPtr[] handles, uint ms, uint wakeMask, uint flags);
[DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
[DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
[DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
[DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
[DllImport("advapi32.dll", SetLastError = true)] public static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int length, out int returned);
'@
} catch {
  Say @{ error = 'restricted' }
  exit 3
}

$Win = [Anotacai.Win]
$WM_HOTKEY = 0x0312
$MOD_NOREPEAT = 0x4000

# ---- hotkey watch ----

function Watch-Hotkey([uint32]$vk, [uint32]$modifiers) {
  # On this thread, with no window: its presses come to this thread's own messages.
  if (-not $Win::RegisterHotKey([IntPtr]::Zero, 1, ($modifiers -bor $MOD_NOREPEAT), $vk)) {
    Say @{ error = 'register' }
    exit 2
  }
  # The app closes the input when the hotkey is no longer wanted. Read apart, so that it never holds the loop.
  $input = [Console]::OpenStandardInput()
  $buffer = New-Object byte[] 16
  $read = $input.ReadAsync($buffer, 0, $buffer.Length)
  $down = $false
  $msg = New-Object 'Anotacai.Win+MSG'
  try {
    while ($true) {
      while ($Win::PeekMessage([ref]$msg, [IntPtr]::Zero, $WM_HOTKEY, $WM_HOTKEY, 1)) {
        if (-not $down) {
          $down = $true
          Say @{ down = $true }
        }
      }
      if ($down) {
        # Only now, and only this key: is it still held?
        if (($Win::GetAsyncKeyState([int]$vk) -band 0x8000) -eq 0) {
          $down = $false
          Say @{ down = $false }
        } else {
          Start-Sleep -Milliseconds 10
        }
      } else {
        # Sleeps until a message comes, and looks at the input four times a second.
        [void]$Win::MsgWaitForMultipleObjectsEx(0, $null, 250, 0x04FF, 0)
      }
      if ($read.IsCompleted) {
        if ($read.IsFaulted -or $read.Result -le 0) { break }
        $read = $input.ReadAsync($buffer, 0, $buffer.Length)
      }
    }
  } finally {
    [void]$Win::UnregisterHotKey([IntPtr]::Zero, 1)
  }
}

# ---- paste ----

# The most text one paste takes: a long dictation is far shorter.
$PasteLimit = 20000
$EXCLUDE = 'ExcludeClipboardContentFromMonitorProcessing'

function Test-Elevated([IntPtr]$process) {
  $token = [IntPtr]::Zero
  # TOKEN_QUERY
  if (-not $Win::OpenProcessToken($process, 0x0008, [ref]$token)) { return $null }
  try {
    $value = 0
    $returned = 0
    # TokenElevation
    if (-not $Win::GetTokenInformation($token, 20, [ref]$value, 4, [ref]$returned)) { return $null }
    return $value -ne 0
  } finally {
    [void]$Win::CloseHandle($token)
  }
}

# Windows drops keys sent to a window that runs as administrator from an app that does not, and says nothing.
# True when the window in front is such a one, or cannot be told.
function Test-FrontRefuses {
  $me = [Diagnostics.Process]::GetCurrentProcess()
  if ((Test-Elevated $me.Handle) -eq $true) { return $false }
  $window = $Win::GetForegroundWindow()
  if ($window -eq [IntPtr]::Zero) { return $false }
  $id = 0
  [void]$Win::GetWindowThreadProcessId($window, [ref]$id)
  # PROCESS_QUERY_LIMITED_INFORMATION
  $process = $Win::OpenProcess(0x1000, $false, $id)
  if ($process -eq [IntPtr]::Zero) { return $true }
  try {
    return (Test-Elevated $process) -ne $false
  } finally {
    [void]$Win::CloseHandle($process)
  }
}

function New-Flag {
  return New-Object IO.MemoryStream (, [BitConverter]::GetBytes([int]0))
}

# The text alone on the clipboard, marked to stay out of the clipboard history and the cloud clipboard.
function Set-Text([string]$text) {
  $data = New-Object Windows.Forms.DataObject
  $data.SetData([Windows.Forms.DataFormats]::UnicodeText, $text)
  $data.SetData($EXCLUDE, (New-Flag))
  $data.SetData('CanIncludeInClipboardHistory', (New-Flag))
  $data.SetData('CanUploadToCloudClipboard', (New-Flag))
  [Windows.Forms.Clipboard]::SetDataObject($data, $true, 5, 50)
  return $Win::GetClipboardSequenceNumber()
}

# What the clipboard holds of the kinds that can be put back: text, formatted text, files and a picture.
# Nothing when it holds what a password manager marked as not to be kept.
function Get-Saved {
  $old = [Windows.Forms.Clipboard]::GetDataObject()
  if ($null -eq $old) { return $null }
  if ($old.GetDataPresent($EXCLUDE) -or $old.GetDataPresent('Clipboard Viewer Ignore')) { return $null }
  $keep = New-Object Windows.Forms.DataObject
  $any = $false
  foreach ($format in 'UnicodeText', 'Rich Text Format', 'HTML Format', 'FileDrop', 'Bitmap') {
    if (-not $old.GetDataPresent($format, $false)) { continue }
    $value = $old.GetData($format, $false)
    if ($null -eq $value) { continue }
    $keep.SetData($format, $value)
    $any = $true
  }
  if ($any) { return $keep }
  return $null
}

# Waits up to a second for the owner to let go of the modifiers (the hotkey's own): held, they would make our
# Ctrl+V another chord.
function Wait-Modifiers {
  for ($i = 0; $i -lt 100; $i++) {
    $held = $false
    foreach ($vk in 0x10, 0x11, 0x12, 0x5B, 0x5C) {
      if (($Win::GetAsyncKeyState($vk) -band 0x8000) -ne 0) { $held = $true }
    }
    if (-not $held) { return }
    Start-Sleep -Milliseconds 10
  }
}

function Send-Paste {
  $steps = @(@(0x11, 0), @(0x56, 0), @(0x56, 2), @(0x11, 2))
  $inputs = New-Object 'Anotacai.Win+INPUT[]' 4
  for ($i = 0; $i -lt 4; $i++) {
    $one = New-Object 'Anotacai.Win+INPUT'
    $one.type = 1
    $one.u.ki.wVk = [uint16]$steps[$i][0]
    $one.u.ki.dwFlags = [uint32]$steps[$i][1]
    $inputs[$i] = $one
  }
  $size = [Runtime.InteropServices.Marshal]::SizeOf([type]'Anotacai.Win+INPUT')
  return $Win::SendInput(4, $inputs, $size)
}

function Paste-Text {
  $stdin = [Console]::OpenStandardInput()
  $bytes = New-Object IO.MemoryStream
  $stdin.CopyTo($bytes)
  if ($bytes.Length -eq 0 -or $bytes.Length -gt $PasteLimit * 4) {
    Say @{ pasted = $false; reason = 'bad-text' }
    return
  }
  $text = (New-Object Text.UTF8Encoding $false, $true).GetString($bytes.ToArray())
  if ($text.Length -gt $PasteLimit -or $text.IndexOf([char]0) -ge 0) {
    Say @{ pasted = $false; reason = 'bad-text' }
    return
  }
  Add-Type -AssemblyName System.Windows.Forms
  if (Test-FrontRefuses) {
    [void](Set-Text $text)
    Say @{ pasted = $false; reason = 'elevated'; onClipboard = $true }
    return
  }
  $saved = Get-Saved
  $ours = Set-Text $text
  Wait-Modifiers
  if ((Send-Paste) -ne 4) {
    # Windows took none of the keys: the text stays on the clipboard for the owner to paste.
    Say @{ pasted = $false; reason = 'elevated'; onClipboard = $true }
    return
  }
  # The app reads the clipboard when it takes the paste; 0.3 s is what it is given before ours goes.
  Start-Sleep -Milliseconds 300
  $restored = $false
  # Only while the clipboard still holds what we put there: something copied in between is never replaced.
  if ($Win::GetClipboardSequenceNumber() -eq $ours) {
    if ($null -ne $saved) {
      [Windows.Forms.Clipboard]::SetDataObject($saved, $true, 5, 50)
      $restored = $true
    } else {
      [Windows.Forms.Clipboard]::Clear()
    }
  }
  Say @{ pasted = $true; restored = $restored }
}

# ---- what was asked ----

try {
  if ($args.Count -eq 4 -and $args[0] -eq 'hotkey' -and $args[1] -eq 'watch') {
    $vk = [uint32]0
    $modifiers = [uint32]0
    $ok = [uint32]::TryParse([string]$args[2], [ref]$vk) -and [uint32]::TryParse([string]$args[3], [ref]$modifiers)
    if (-not $ok -or $vk -lt 1 -or $vk -gt 254 -or $modifiers -gt 15) {
      Say @{ error = 'bad-arguments' }
      exit 64
    }
    Watch-Hotkey $vk $modifiers
  } elseif ($args.Count -eq 1 -and $args[0] -eq 'paste') {
    Paste-Text
  } elseif ($args.Count -eq 1 -and $args[0] -eq 'check') {
    Say @{ ok = $true }
  } else {
    Say @{ error = 'unknown-command' }
    exit 64
  }
} catch {
  # Never the words of the error: they may hold what was on the clipboard.
  Say @{ error = 'failed' }
  exit 1
}
