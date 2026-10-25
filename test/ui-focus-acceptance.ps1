[CmdletBinding(DefaultParameterSetName = 'Run')]
param(
  [Parameter(Mandatory = $true, ParameterSetName = 'Run')]
  [string]$WorkspacePath,
  [Parameter(Mandatory = $true, ParameterSetName = 'Run')]
  [ValidateRange(1, 2147483647)]
  [int]$CodeProcessId,
  [Parameter(ParameterSetName = 'Run')]
  [switch]$InvokeTerminalAction,
  [Parameter(ParameterSetName = 'Run')]
  [switch]$DoubleClickFromBackground,
  [Parameter(Mandatory = $true, ParameterSetName = 'Validate')]
  [switch]$ValidateOnly
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$bridge = Join-Path $projectRoot 'scripts\bridges\codex\notify-vscode.ps1'
$notificationModule = Join-Path $projectRoot 'source\notification.js'
$uiModule = Join-Path $projectRoot 'source\notification-ui.js'
$selectionPath = Join-Path $PSScriptRoot 'ui-focus-selection.ps1'
foreach ($required in @($bridge, $notificationModule, $uiModule, $selectionPath)) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "UI acceptance dependency is missing: $required" }
}
. $selectionPath

$messageBase64 = & node -e "const n=require(process.argv[1]);const e=n.parseCodexNotification({type:'agent-turn-complete','thread-id':'a','turn-id':'b'});process.stdout.write(Buffer.from(e.message,'utf8').toString('base64'))" $notificationModule
if ($LASTEXITCODE -ne 0) { throw 'Could not read the notification message from source.' }
$message = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($messageBase64 -join '').Trim()))
$targetLabelBase64 = & node -e "const ui=require(process.argv[1]);process.stdout.write(Buffer.from(ui.TERMINAL_ACTION,'utf8').toString('base64'))" $uiModule
if ($LASTEXITCODE -ne 0) { throw 'Could not read the terminal action from source.' }
$targetLabel = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($targetLabelBase64 -join '').Trim()))
if ($ValidateOnly) {
  $sample = "${message}（通知 1）"
  if ((Get-NewNumberedNotificationName -BeforeNames @() -AfterNames @($sample) -BaseMessage $message) -ne $sample) {
    throw 'The numbered notification selector did not accept the current source message.'
  }
  Write-Output 'PASS: UI acceptance paths and selectors are ready.'
  return
}

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CodexNotifierUiProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
}
'@

$window = Get-Process -Id $CodeProcessId -ErrorAction Stop
if ($window.ProcessName -ne 'Code' -or $window.MainWindowHandle -eq 0) {
  throw "Process $CodeProcessId is not a visible VS Code window."
}
if ($InvokeTerminalAction -or $DoubleClickFromBackground) {
  trap { [void][CodexNotifierUiProbe]::ShowWindow($window.MainWindowHandle, 9); throw }
  [void][CodexNotifierUiProbe]::ShowWindow($window.MainWindowHandle, 6)
  Start-Sleep -Milliseconds 300
  $before = [CodexNotifierUiProbe]::GetForegroundWindow()
  [uint32]$backgroundProcessId = 0
  [void][CodexNotifierUiProbe]::GetWindowThreadProcessId($before, [ref]$backgroundProcessId)
  if ($backgroundProcessId -eq $window.Id) { throw 'VS Code did not leave the foreground after minimizing.' }
} else {
  $before = [CodexNotifierUiProbe]::GetForegroundWindow()
}

$windowElements = @([System.Windows.Automation.AutomationElement]::RootElement.FindAll(
  [System.Windows.Automation.TreeScope]::Children,
  [System.Windows.Automation.Condition]::TrueCondition
) | Where-Object { $_.Current.ProcessId -eq $window.Id })
if ($windowElements.Count -ne 1) { throw "Expected one VS Code window for process $($window.Id); found $($windowElements.Count)." }
$windowElement = $windowElements[0]

$searchRoot = if ($DoubleClickFromBackground) { [System.Windows.Automation.AutomationElement]::RootElement } else { $windowElement }
$notificationPattern = '^' + [regex]::Escape($message) + '(?:（通知 [1-9][0-9]*）)?$'
function Get-VisibleNotificationElements {
  param($Root, [int]$ProcessId)
  $elements = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  @($elements | Where-Object {
    try { $_.Current.ProcessId -eq $ProcessId -and $_.Current.Name -match $notificationPattern }
    catch { $false }
  })
}
$beforeNames = @(Get-VisibleNotificationElements -Root $searchRoot -ProcessId $window.Id | ForEach-Object { $_.Current.Name })

$threadId = "focus-ui-$([guid]::NewGuid().ToString('N'))"
$turnId = 'double-click-focus'
$payload = @{
  type = 'agent-turn-complete'
  'thread-id' = $threadId
  'turn-id' = $turnId
  cwd = (Resolve-Path -LiteralPath $WorkspacePath).Path
  'last-assistant-message' = 'Synthetic UI acceptance payload; must not be stored.'
} | ConvertTo-Json -Compress
& $bridge $payload -SkipLegacyNotifier
if (-not $? -or ($LASTEXITCODE -and $LASTEXITCODE -ne 0)) { throw "The Codex notification bridge did not complete successfully: $LASTEXITCODE." }

$deadline = [DateTime]::UtcNow.AddSeconds(20)
$notification = $null
while (-not $notification -and [DateTime]::UtcNow -lt $deadline) {
  $visible = @(Get-VisibleNotificationElements -Root $searchRoot -ProcessId $window.Id)
  $targetName = Get-NewNumberedNotificationName -BeforeNames $beforeNames -AfterNames @($visible | ForEach-Object { $_.Current.Name }) -BaseMessage $message
  if ($targetName) {
    $matches = @($visible | Where-Object { $_.Current.Name -eq $targetName })
    if ($matches.Count -ne 1) { throw "The selected notification is not unique in VS Code process $($window.Id)." }
    $notification = $matches[0]
  }
  if (-not $notification) { Start-Sleep -Milliseconds 250 }
}
if (-not $notification) { throw 'The notification text was not found in the VS Code accessibility tree.' }

if ($InvokeTerminalAction) {
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $parentOf = { param($element) $walker.GetParent($element) }.GetNewClosure()
  $descendantsOf = { param($element) $element.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) }
  $nameOf = { param($element) $element.Current.Name }
  $targetAction = Find-ScopedNotificationAction -MessageElement $notification -TargetName $targetName -BaseMessage $message -ActionName $targetLabel -GetParent $parentOf -GetDescendants $descendantsOf -GetName $nameOf
  $pattern = $targetAction.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $pattern.Invoke()
} else {
  if ($DoubleClickFromBackground -and $notification.Current.IsOffscreen) {
    throw 'The notification body is offscreen while the VS Code window is minimized.'
  }
  $bounds = $notification.Current.BoundingRectangle
  if ($bounds.Width -le 1 -or $bounds.Height -le 1) { throw 'The notification text has no usable screen bounds.' }
  $x = [int]($bounds.Left + ($bounds.Width / 2))
  $y = [int]($bounds.Top + ($bounds.Height / 2))
  [void][CodexNotifierUiProbe]::SetCursorPos($x, $y)
  foreach ($click in 1..2) {
    [CodexNotifierUiProbe]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [CodexNotifierUiProbe]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    if ($click -eq 1) { Start-Sleep -Milliseconds 120 }
  }
}
Start-Sleep -Milliseconds 800
$after = [CodexNotifierUiProbe]::GetForegroundWindow()
[uint32]$foregroundProcessId = 0
[void][CodexNotifierUiProbe]::GetWindowThreadProcessId($after, [ref]$foregroundProcessId)

[pscustomobject]@{
  notificationFound = $true
  notificationName = $targetName
  interaction = if ($InvokeTerminalAction) { 'invoke-terminal-action' } elseif ($DoubleClickFromBackground) { "background-double-click-$x,$y" } else { "double-click-$x,$y" }
  foregroundBefore = $before.ToInt64()
  foregroundAfter = $after.ToInt64()
  foregroundProcessIdAfter = $foregroundProcessId
  targetCodeProcessId = $window.Id
  focusedTargetWindow = ($foregroundProcessId -eq $window.Id)
} | ConvertTo-Json -Compress

if ($foregroundProcessId -ne $window.Id) { throw 'The tested interaction did not focus the target VS Code window.' }
