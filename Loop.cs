using System;
using System.Linq;
using System.IO;
using System.Reflection;
using System.Threading;
using Siemens.Engineering;
using Siemens.Engineering.HW;
using Siemens.Engineering.HW.Features;

using Siemens.Engineering.SW;
using Siemens.Engineering.SW.Blocks;
using Siemens.Engineering.Compiler;
using Siemens.Engineering.Download;
using Siemens.Engineering.Download.Configurations;
using Siemens.Simatic.Simulation.Runtime;

partial class Loop {
    static string api = @"D:\siemens\Portal V21\PublicAPI\V21\net48";
    static string sim = @"C:\Program Files (x86)\Common Files\Siemens\PLCSIMADV\API\8.0";
    static bool selected;
    static System.Security.SecureString key=new System.Security.SecureString();
    static void Configure(DownloadConfiguration config) {
        Console.WriteLine("Download option {0}",config.GetType().Name);

        if (config is TargetForSoftware) {
            ((TargetForSoftware)config).CurrentSelection=TargetForSoftwareSelections.PlcSimulationAdvanced;
            selected=true;
        }
        if (config is OverwriteOnMemoryCard) throw new Exception("Non-empty memory card refused");
    }
    static void Report(CompilerResultMessage msg) {
        Console.WriteLine("{0} {1}",msg.State,msg.Description);
        foreach(var child in msg.Messages) Report(child);
    }
    static void Report(DownloadResultMessage msg) {
        Console.WriteLine("{0} {1}",msg.State,msg.Message);
        foreach(var child in msg.Messages) Report(child);
    }
    static void Build(string root, string card) {
        Console.WriteLine("Starting TIA Portal V21");
        using(var portal=new TiaPortal(TiaPortalMode.WithoutUserInterface)) {
            Directory.CreateDirectory(root);
            Console.WriteLine("Root {0}",root);
            var project=portal.Projects.Create(new DirectoryInfo(root),plan.name);
            Console.WriteLine("Project {0}",project.Path);
            var device=project.Devices.CreateWithItem("OrderNumber:6ES7 511-1AL03-0AB0/V3.0","PLC_1","Station");
            var cpu=device.DeviceItems.First(x=>x.GetService<SoftwareContainer>()!=null);
            var rack=device.DeviceItems[0];

            int slot=2;
            foreach(string order in new[]{"6ES7 521-1BH10-0AA0","6ES7 522-1BH10-0AA0"}) {
                string module="Module_"+slot;
                string id="OrderNumber:"+order+"/V1.0";
                Console.WriteLine("Slot {0}: {1}",slot,id);
                rack.PlugNew(id,module,slot);
                slot++;
            }
            var secret=cpu.GetService<PlcMasterSecretConfigurator>();
            if(secret==null) throw new Exception("Missing PLC configuration service");
            Console.WriteLine("Protection {0}",secret.MasterSecretConfiguration);
            var password="Gate!9a"+Guid.NewGuid().ToString("N").Substring(0,16);
            foreach(char ch in password) key.AppendChar(ch);
            key.MakeReadOnly();
            File.WriteAllBytes(Path.Combine(root,"test-key.dpapi"),System.Security.Cryptography.ProtectedData.Protect(
                System.Text.Encoding.UTF8.GetBytes(password),null,System.Security.Cryptography.DataProtectionScope.CurrentUser));
            secret.Unprotect();
            var access=cpu.GetService<PlcAccessLevelProvider>();
            access.SetPassword(PlcProtectionAccessLevel.FullAccess,key);
            Console.WriteLine("Protection {0}",secret.MasterSecretConfiguration);
            var plc=(PlcSoftware)cpu.GetService<SoftwareContainer>().Software;
            var settings=project.GetService<PlcSimulationSettingsProvider>();
            if(settings==null) throw new Exception("No project simulation service");
            settings.IsSimulationDuringBlockCompilationEnabled=true;
            var main=plc.BlockGroup.Blocks.Find("Main");
            if(main!=null) main.Delete();
            Import(plc,root);
            var result=device.GetService<ICompilable>().Compile();
            foreach(var msg in result.Messages) Report(msg);
            Console.WriteLine("Compile {0} errors={1} warnings={2}",result.State,result.ErrorCount,result.WarningCount);
            project.Save();
            if(result.ErrorCount!=0 || result.State==CompilerResultState.Error) throw new Exception("Compile failed");
            Export(plc,root);
            if(compileOnly) { project.Close(); return; }
            var provider=cpu.GetService<DownloadProvider>();
            if(provider==null) throw new Exception("Missing CPU DownloadProvider");
            Directory.CreateDirectory(card); var dl=provider.Download(new DirectoryInfo(card),Configure);
            foreach(var msg in dl.Messages) Report(msg);
            Console.WriteLine("Download {0} errors={1}",dl.State,dl.ErrorCount);
            if(dl.ErrorCount!=0 || dl.State==DownloadResultState.Error || !selected ||
                !Directory.Exists(Path.Combine(card,"SIMATIC.S7S","OMSSTORE"))) throw new Exception("Simulation card not verified");
            project.Save();
            project.Close();
        }
    }
    static void CopyTree(DirectoryInfo source, string target) {
        if((source.Attributes & FileAttributes.ReparsePoint)!=0) throw new IOException("Unexpected link");
        Directory.CreateDirectory(target);
        foreach(var file in source.GetFiles()) {
            if((file.Attributes & FileAttributes.ReparsePoint)!=0) throw new IOException("Unexpected link");
            file.CopyTo(Path.Combine(target,file.Name),false);
        }
        foreach(var dir in source.GetDirectories()) CopyTree(dir,Path.Combine(target,dir.Name));
    }
    static void RequireLocal() {
        if(SimulationRuntimeManager.NetworkMode!=ENetworkMode.Softbus)
            throw new Exception("Requires local Softbus. Network settings unchanged.");
    }
    static bool compileOnly;
    static void Test(string card) {
        RequireLocal();
        string name="Test_"+Guid.NewGuid().ToString("N").Substring(0,12);
        string storage=Path.Combine(SimulationRuntimeManager.DefaultStoragePath,name);
        if(Directory.Exists(storage)) throw new IOException("Storage already exists");
        var cpu=SimulationRuntimeManager.RegisterInstance(ECPUType.CPU1511,name);
        try {
            if(!String.Equals(cpu.StoragePath.TrimEnd('\\'),storage,StringComparison.OrdinalIgnoreCase) ||
                cpu.OperatingState!=EOperatingState.Off) throw new Exception("Unexpected simulation storage or state");
            Console.WriteLine("Softbus {0} storage={1}",name,storage);
            if(card!=null) {
                CopyTree(new DirectoryInfo(card),Path.Combine(storage,"SIMATIC_MC"));
            }
            RequireLocal();
            var code=cpu.PowerOn(120000);
            Console.WriteLine("PowerOn {0} {1}",code,cpu.OperatingState);
            if(code!=ERuntimeErrorCode.OK) throw new Exception(code.ToString());
            if(card==null) {
                if(cpu.OperatingState!=EOperatingState.Stop) throw new Exception("Expected empty CPU in STOP");
                foreach(bool value in new[]{true,false}) {
                    cpu.InputArea.WriteBit(0,0,value);
                    if(cpu.InputArea.ReadBit(0,0)!=value) throw new Exception("Input mismatch");
                }
                Console.WriteLine("PROBE ONLY: I0.0 readback OK, no PLC program tested");
                return;
            }
            Console.WriteLine("CPU {0} {1} {2} {3}",cpu.CPUType,cpu.ArticleNumber,cpu.ControllerName,cpu.LicenseStatus);
            if(cpu.ControllerName!="PLC_1") throw new Exception("Expected PLC_1 on virtual card");
            Thread.Sleep(2000);
            if(cpu.OperatingState!=EOperatingState.Run) cpu.Run(15000);
            if(cpu.OperatingState!=EOperatingState.Run) throw new Exception("RUN failed");
            Console.WriteLine("RUN verified");
            ExecuteTests(cpu);
            cpu.Stop(10000);
            if(cpu.OperatingState!=EOperatingState.Stop) throw new Exception("STOP failed");
            Console.WriteLine("STOP verified");
        } catch(Exception e) {
            Console.Error.WriteLine("Test failed: {0}",e);
            throw;
        } finally {
            try {
                Console.WriteLine("Cleanup state {0}",cpu.OperatingState);
                if(cpu.OperatingState!=EOperatingState.Off) cpu.PowerOff(30000);
                if(cpu.OperatingState!=EOperatingState.Off) throw new Exception("Power off failed");
                Console.WriteLine("OFF verified");
            } finally {
                cpu.UnregisterInstance();
                Console.WriteLine("Unregistered {0}",name);
            }
        }
    }
    static int Main(string[] args) {
        Console.OutputEncoding=new System.Text.UTF8Encoding(false);
        AppDomain.CurrentDomain.AssemblyResolve+=(sender,resolve)=>{
            string file=new AssemblyName(resolve.Name).Name+".dll";
            foreach(var folder in new[]{api,sim}) {
                string path=Path.Combine(folder,file);
                if(File.Exists(path)) return Assembly.LoadFrom(path);
            }
            return null;
        };
        try {
            if(args.Length==1 && args[0]=="--probe") {Test(null);return 0;}
            if(args.Length!=2 || (args[0]!="--run" && args[0]!="--compile") ||
                !System.Text.RegularExpressions.Regex.IsMatch(args[1],@"\A[a-f0-9]{32}\z"))
                throw new Exception("Use node tia.mjs project_run <file.json>");
            compileOnly=args[0]=="--compile";
            var root=Path.GetFullPath(Path.Combine("runs",args[1]));
            plan=json.Deserialize<Plan>(File.ReadAllText(Path.Combine(root,"plan.json")));
            RequireName(plan.name);
            var card=Path.Combine(root,"Card");
            Build(root,card);
            if(!compileOnly) Test(card);
            Console.WriteLine(compileOnly?"PROJECT_COMPILED":"PROJECT_PASS");
            return 0;
        } catch(Exception e) {Console.Error.WriteLine(e); return 1;}
    }
}
