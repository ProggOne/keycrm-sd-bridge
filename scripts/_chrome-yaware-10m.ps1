Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ChromeY10 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint a, uint b, uint c, UIntPtr d);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(60);
    mouse_event(2, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(40);
    mouse_event(4, 0, 0, 0, UIntPtr.Zero);
  }
  public static void Wheel(int delta) {
    mouse_event(0x0800, 0, 0, (uint)delta, UIntPtr.Zero);
  }
  public static void Key(byte vk) {
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
  }
}
"@

function Focus-Bridge {
  $p = Get-Process chrome | Where-Object { $_.MainWindowTitle -like '*Bridge*' } | Select-Object -First 1
  if (-not $p) { throw 'Chrome Bridge window not found' }
  [ChromeY10]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
  [ChromeY10]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
  Start-Sleep -Milliseconds 280
  return $p
}

function Get-BridgeWin {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  foreach ($el in $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    $n = $el.Current.Name
    if ($n -and $n -like '*Bridge*' -and $n -like '*Chrome*') { return $el }
  }
  return $null
}

function Find-ByName($parent, $name) {
  $c = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::NameProperty,
    $name
  )
  return $parent.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $c)
}

function Click-El($el, $label) {
  if (-not $el) {
    Write-Output "$(Get-Date -Format HH:mm:ss) MISS $label"
    return $false
  }
  $r = $el.Current.BoundingRectangle
  if ($r.Width -le 0 -or $r.Height -le 0) {
    Write-Output "$(Get-Date -Format HH:mm:ss) NOBOUNDS $label"
    return $false
  }
  $x = [int]($r.X + $r.Width / 2)
  $y = [int]($r.Y + $r.Height / 2)
  [ChromeY10]::Click($x, $y)
  Write-Output "$(Get-Date -Format HH:mm:ss) CLICK $label ($x,$y)"
  return $true
}

function Go-Tab([string]$name) {
  Focus-Bridge | Out-Null
  $w = Get-BridgeWin
  if (-not $w) { Write-Output 'no win'; return }
  Click-El (Find-ByName $w $name) $name | Out-Null
}

function Scroll-Page([int]$delta) {
  Focus-Bridge | Out-Null
  $p = Get-Process chrome | Where-Object { $_.MainWindowTitle -like '*Bridge*' } | Select-Object -First 1
  $w = Get-BridgeWin
  if ($w) {
    $r = $w.Current.BoundingRectangle
    [ChromeY10]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) | Out-Null
  }
  [ChromeY10]::Wheel($delta)
}

function Toggle-FeatureCheckboxes([int]$count) {
  Focus-Bridge | Out-Null
  $w = Get-BridgeWin
  if (-not $w) { return }
  $checks = @($w.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    (New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::CheckBox
    ))
  ))
  $n = [Math]::Min($count, $checks.Count)
  for ($i = 0; $i -lt $n; $i++) {
    Focus-Bridge | Out-Null
    # re-fetch after each — page may reload
    $w = Get-BridgeWin
    $checks = @($w.FindAll(
      [System.Windows.Automation.TreeScope]::Descendants,
      (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::CheckBox
      ))
    ))
    if ($i -ge $checks.Count) { break }
    Click-El $checks[$i] "cb$i" | Out-Null
    Start-Sleep -Seconds 2.5
  }
}

function Restore-FeatureDefaults {
  # first 3 ON, 4th (notes) OFF
  Focus-Bridge | Out-Null
  Go-Tab 'Налаштування'
  Start-Sleep -Seconds 2
  Focus-Bridge | Out-Null
  $w = Get-BridgeWin
  $checks = @($w.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    (New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::CheckBox
    ))
  ))
  for ($i = 0; $i -lt [Math]::Min(4, $checks.Count); $i++) {
    Focus-Bridge | Out-Null
    $w = Get-BridgeWin
    $checks = @($w.FindAll(
      [System.Windows.Automation.TreeScope]::Descendants,
      (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::CheckBox
      ))
    ))
    if ($i -ge $checks.Count) { break }
    $cb = $checks[$i]
    $tog = $null
    try { $tog = $cb.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern) } catch {}
    $isOn = $tog -and ($tog.Current.ToggleState.ToString() -eq 'On')
    $wantOn = $i -lt 3
    if ($wantOn -ne $isOn) {
      Click-El $cb "restore-cb$i" | Out-Null
      Start-Sleep -Seconds 2.5
    }
  }
}

$deadline = (Get-Date).AddMinutes(10)
$tabs = @('Мапінги', 'Налаштування', 'Товари', 'Журнал')
$round = 0
Write-Output "$(Get-Date -Format HH:mm:ss) start until $($deadline.ToString('HH:mm:ss'))"

while ((Get-Date) -lt $deadline) {
  $round++
  Write-Output "$(Get-Date -Format HH:mm:ss) === round $round ==="

  foreach ($t in $tabs) {
    if ((Get-Date) -ge $deadline) { break }
    Go-Tab $t
    Start-Sleep -Seconds 3
    Scroll-Page (-480)
    Start-Sleep -Seconds 2
    Scroll-Page 480
    Start-Sleep -Seconds 2
    $title = (Get-Process chrome | Where-Object { $_.MainWindowTitle -like '*Bridge*' } | Select-Object -First 1).MainWindowTitle
    Write-Output "$(Get-Date -Format HH:mm:ss) title=$title"
  }

  if ((Get-Date) -ge $deadline) { break }

  # Settings: flip a couple toggles for visible activity, then restore
  Go-Tab 'Налаштування'
  Start-Sleep -Seconds 2
  Toggle-FeatureCheckboxes 3
  Start-Sleep -Seconds 1
  Restore-FeatureDefaults

  if ((Get-Date) -ge $deadline) { break }

  # Source checkboxes (do not save — just click a few for motion, then leave)
  Focus-Bridge | Out-Null
  $w = Get-BridgeWin
  $checks = @($w.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    (New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::CheckBox
    ))
  ))
  # skip first 4 feature toggles; poke sources 5..10
  for ($i = 4; $i -lt [Math]::Min(11, $checks.Count); $i++) {
    if ((Get-Date) -ge $deadline) { break }
    Focus-Bridge | Out-Null
    $w = Get-BridgeWin
    $checks = @($w.FindAll(
      [System.Windows.Automation.TreeScope]::Descendants,
      (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::CheckBox
      ))
    ))
    if ($i -ge $checks.Count) { break }
    Click-El $checks[$i] "src$i" | Out-Null
    Start-Sleep -Seconds 1.5
    # click again to undo (don't Save)
    Focus-Bridge | Out-Null
    $w = Get-BridgeWin
    $checks = @($w.FindAll(
      [System.Windows.Automation.TreeScope]::Descendants,
      (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::CheckBox
      ))
    ))
    if ($i -lt $checks.Count) {
      Click-El $checks[$i] "src${i}-undo" | Out-Null
    }
    Start-Sleep -Seconds 1.5
  }

  # Journal / Products linger
  Go-Tab 'Журнал'
  Start-Sleep -Seconds 3
  Scroll-Page (-600)
  Start-Sleep -Seconds 3
  Scroll-Page (-600)
  Start-Sleep -Seconds 3
  Scroll-Page 900
  Start-Sleep -Seconds 2
  Go-Tab 'Товари'
  Start-Sleep -Seconds 3
  Scroll-Page (-500)
  Start-Sleep -Seconds 3
  Scroll-Page 500
  Start-Sleep -Seconds 2
}

# Leave settings tidy
Restore-FeatureDefaults
Go-Tab 'Налаштування'
Write-Output "$(Get-Date -Format HH:mm:ss) done rounds=$round"
