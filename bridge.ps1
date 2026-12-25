$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$tia = 'D:\siemens\Portal V21\PublicAPI\V21\net48\Siemens.Engineering.Base.dll'
$sim = 'C:\Program Files (x86)\Common Files\Siemens\PLCSIMADV\API\8.0\Siemens.Simatic.Simulation.Runtime.Api.x64.dll'
$script:owned = $null

function Get-TiaInfo {
    [void][Reflection.Assembly]::LoadFrom($tia)
    $processes = [Siemens.Engineering.TiaPortal]::GetProcesses()
    return @{ processes = @($processes | Select-Object Id,@{Name="ProjectPath";Expression={[string]$_.ProjectPath}}) }
}

function Close-TestInstance {
    $cpu = $script:owned
    if (!$cpu) { return }
    $name = $cpu.get_Name()
    if ($cpu.get_OperatingState().ToString() -eq 'Run') { $cpu.Stop(10000) }
    if ($cpu.get_OperatingState().ToString() -ne 'Off') { $cpu.PowerOff(20000) }
    $cpu.UnregisterInstance()
    $script:owned = $null
    return @{instance=$name; released=$true}
}

function Invoke-Simulation($action, $params) {
    [void][Reflection.Assembly]::LoadFrom($sim)
    $manager = [Siemens.Simatic.Simulation.Runtime.SimulationRuntimeManager]
    $items = $manager::get_RegisteredInstanceInfo()
    if ($null -eq $items -or !$manager::get_IsInitialized()) { throw 'Runtime unavailable' }
    $mode = $manager::get_NetworkMode().ToString()
    if ($action -eq 'sim_instances') {
        return @{ versionRaw=$manager::get_Version(); networkMode=$mode; instances=@($items | Select-Object ID,Name) }
    }
    if ($action -eq 'sim_create') {
        if ($script:owned) { throw 'Release current test instance first' }
        if ($mode -ne 'Softbus') { throw 'Local Softbus required' }
        $name = 'Agent_' + [guid]::NewGuid().ToString('N').Substring(0,12)
        if (Test-Path -LiteralPath (Join-Path $manager::get_DefaultStoragePath() $name)) { throw 'Storage already exists' }
        $script:owned = $manager::RegisterInstance([string]$name)
        return @{instance=$name; state=$script:owned.get_OperatingState().ToString(); storage=$script:owned.get_StoragePath()}
    }
    $name = [string]$params.instance
    if ($action -in 'sim_status','sim_read_bit') {
        if (@($items | Where-Object { $_.Name -ceq $name }).Count -ne 1) { throw 'Expected one registered local instance with this exact name' }
        $cpu = $manager::CreateInterface($name)
    } else {
        $cpu = $script:owned
        if (!$cpu -or $cpu.get_Name() -cne $name) { throw 'Only this session own test instance may be modified' }
        if ($action -eq 'sim_release') { return Close-TestInstance }
        if ($mode -ne 'Softbus' -and $action -notin 'sim_stop','sim_power_off') { throw 'Local Softbus required' }
    }
    $result = @{instance=$name}
    switch ($action) {
        'sim_status' { $result.id = $cpu.get_ID() }
        'sim_power_on' {
            $result.code = $cpu.PowerOn(30000).ToString()
            if ($result.code -ne 'OK') { throw $result.code }
        }
        'sim_run' { $cpu.Run(10000) }
        'sim_stop' { $cpu.Stop(10000) }
        'sim_power_off' { $cpu.PowerOff(20000) }
        {$_ -in 'sim_read_bit','sim_write_bit'} {
            if ($params.address -cnotmatch '^([IQM])([0-9]{1,5})\.([0-7])$') { throw 'Invalid address' }
            $region, $offset, $bit = $Matches[1], [uint32]$Matches[2], [byte]$Matches[3]
            $area = switch ($region) {
                I { $cpu.get_InputArea() }
                Q { $cpu.get_OutputArea() }
                M { $cpu.get_MarkerArea() }
            }
            $result.address = $params.address
            if ($action -eq 'sim_write_bit') {
                if ($region -eq 'Q' -or $params.value -isnot [bool]) { throw 'Expected boolean and I or M address' }
                $result.previous = $area.ReadBit($offset,$bit)
                $area.WriteBit($offset,$bit,$params.value)
                $result.requested = $params.value
            }
            $result.value = $area.ReadBit($offset,$bit)
            if ($action -eq 'sim_write_bit') { $result.matched = $result.value -eq $params.value }
        }
        default { throw 'Unknown tool' }
    }
    $result.state = $cpu.get_OperatingState().ToString()
    return $result
}

try {
    while ($null -ne ($line = [Console]::ReadLine())) {
        try {
            $request = $line | ConvertFrom-Json
            $result = switch ($request.name) {
                'tia_processes' { Get-TiaInfo }
                'doctor' {
                    $report = @{tiaDll=$tia; simDll=$sim}
                    try { $report.tia = Get-TiaInfo } catch { $report.tiaError = $_.Exception.GetBaseException().Message }
                    try { $report.sim = Invoke-Simulation 'sim_instances' @{} } catch { $report.simError = $_.Exception.GetBaseException().Message }
                    $report
                }
                default { Invoke-Simulation $request.name $request.arguments }
            }
        } catch {
            $result = @{error=$_.Exception.GetBaseException().Message}
            if ($script:owned) { $result.instance=$script:owned.get_Name() }
        }
        [Console]::WriteLine(($result | ConvertTo-Json -Depth 5 -Compress))
    }
} finally {
    try { $null = Close-TestInstance } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
}
