$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$selectionPath = Join-Path $PSScriptRoot 'ui-focus-selection.ps1'

function Assert-Equal($Actual, $Expected, [string]$Case) {
  if ($Actual -ne $Expected) { throw "$Case`: expected '$Expected', got '$Actual'." }
}

function Assert-Throws([scriptblock]$Action, [string]$Case) {
  try { & $Action } catch { return }
  throw "$Case`: expected an error."
}

function New-Node([string]$Name, [object[]]$Children = @()) {
  $node = [pscustomobject]@{ Name = $Name; Parent = $null; Children = @($Children) }
  foreach ($child in $Children) { $child.Parent = $node }
  return $node
}

function Get-Descendants($Node) {
  foreach ($child in $Node.Children) {
    $child
    Get-Descendants $child
  }
}

. $selectionPath

$base = 'Codex 回合已結束，請查看對話結果。'
$first = "$base（通知 1）"
$second = "$base（通知 2）"
$actionName = '切換至此 session terminal'
Assert-Equal (Get-NewNumberedNotificationName -BeforeNames @($first) -AfterNames @($first, $second) -BaseMessage $base) $second 'new toast'
Assert-Throws { Get-NewNumberedNotificationName -BeforeNames @($first) -AfterNames @($first, $second, "$base（通知 3）") -BaseMessage $base } 'ambiguous new toasts'
Assert-Throws { Get-NewNumberedNotificationName -BeforeNames @() -AfterNames @($base) -BaseMessage $base } 'unnumbered toast'

$actionOne = New-Node $actionName
$actionTwo = New-Node $actionName
$messageOne = New-Node $first
$messageTwo = New-Node $second
$toastOne = New-Node 'first toast' @($messageOne, $actionOne)
$toastTwo = New-Node 'second toast' @($messageTwo, $actionTwo)
$root = New-Node 'notification center' @($toastOne, $toastTwo)
$parentOf = { param($node) $node.Parent }
$descendantsOf = { param($node) Get-Descendants $node }
$nameOf = { param($node) $node.Name }
$selected = Find-ScopedNotificationAction -MessageElement $messageTwo -TargetName $second -BaseMessage $base -ActionName $actionName -GetParent $parentOf -GetDescendants $descendantsOf -GetName $nameOf
if (-not [object]::ReferenceEquals($selected, $actionTwo)) { throw 'The second toast action was not selected.' }

$sharedRoot = New-Node 'flat notification center' @($messageOne, $actionOne, $messageTwo, $actionTwo)
Assert-Throws {
  Find-ScopedNotificationAction -MessageElement $messageTwo -TargetName $second -BaseMessage $base -ActionName $actionName -GetParent $parentOf -GetDescendants $descendantsOf -GetName $nameOf
} 'ambiguous action scope'

Push-Location $env:TEMP
try {
  $result = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'ui-focus-acceptance.ps1') -ValidateOnly 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Validation failed outside the repository: $($result -join ' ')" }
  Assert-Equal (($result -join '').Trim()) 'PASS: UI acceptance paths and selectors are ready.' 'cwd-independent validation'
} finally { Pop-Location }

Write-Output 'PASS: numbered toast selection, scoped actions, ambiguity, and cwd-independent validation.'
