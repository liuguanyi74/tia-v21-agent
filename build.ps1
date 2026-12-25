$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$api='D:\siemens\Portal V21\PublicAPI\V21\net48'
$sim='C:\Program Files (x86)\Common Files\Siemens\PLCSIMADV\API\8.0'
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /r:System.Security.dll /r:System.Web.Extensions.dll /platform:x64 /out:Loop.exe "/r:$api\Siemens.Engineering.Base.dll" "/r:$api\Siemens.Engineering.Step7.dll" "/r:$sim\Siemens.Simatic.Simulation.Runtime.Api.x64.dll" Loop.cs Engine.cs
exit $LASTEXITCODE
