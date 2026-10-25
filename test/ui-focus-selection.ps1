function Get-NewNumberedNotificationName {
  param(
    [string[]]$BeforeNames,
    [string[]]$AfterNames,
    [Parameter(Mandatory = $true)][string]$BaseMessage
  )

  $pattern = '^' + [regex]::Escape($BaseMessage) + '（通知 [1-9][0-9]*）$'
  if (@($AfterNames | Where-Object { $_ -eq $BaseMessage }).Count -gt 0) {
    throw 'An unnumbered completion notification was found.'
  }
  $before = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  foreach ($name in $BeforeNames) { [void]$before.Add($name) }
  $newNames = @($AfterNames | Where-Object { $_ -match $pattern -and -not $before.Contains($_) } | Select-Object -Unique)
  if ($newNames.Count -gt 1) { throw 'Multiple new completion notifications were found.' }
  if ($newNames.Count -eq 1) { return $newNames[0] }
  return $null
}

function Find-ScopedNotificationAction {
  param(
    [Parameter(Mandatory = $true)]$MessageElement,
    [Parameter(Mandatory = $true)][string]$TargetName,
    [Parameter(Mandatory = $true)][string]$BaseMessage,
    [Parameter(Mandatory = $true)][string]$ActionName,
    [Parameter(Mandatory = $true)][scriptblock]$GetParent,
    [Parameter(Mandatory = $true)][scriptblock]$GetDescendants,
    [Parameter(Mandatory = $true)][scriptblock]$GetName
  )

  $pattern = '^' + [regex]::Escape($BaseMessage) + '（通知 [1-9][0-9]*）$'
  $ancestor = & $GetParent $MessageElement
  while ($null -ne $ancestor) {
    $descendants = @(& $GetDescendants $ancestor)
    $messageNames = @($descendants | ForEach-Object { & $GetName $_ } | Where-Object { $_ -match $pattern })
    if ($messageNames.Count -eq 1 -and $messageNames[0] -eq $TargetName) {
      $actions = @($descendants | Where-Object { (& $GetName $_) -eq $ActionName })
      if ($actions.Count -eq 1) { return $actions[0] }
      if ($actions.Count -gt 1) { throw 'Multiple actions belong to the selected notification.' }
    }
    $ancestor = & $GetParent $ancestor
  }
  throw 'Could not uniquely associate an action with the selected notification.'
}
