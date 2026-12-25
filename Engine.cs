using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using Siemens.Engineering;
using Siemens.Engineering.SW;
using Siemens.Engineering.SW.Blocks;
using Siemens.Simatic.Simulation.Runtime;

// Node validates the project and snapshots all sources before the SDK is started.
public class Plan {
    public string name {get;set;}
    public string table {get;set;}
    public Block[] blocks {get;set;}
    public Dictionary<string,Signal> variables {get;set;}
    public Step[] tests {get;set;}
    public Dictionary<string,object>[] forbid {get;set;}
    public int intervalMs {get;set;}
    public class Block {
        public string name {get;set;}
        public string kind {get;set;}
        public string file {get;set;}
        public string instanceOf {get;set;}
    }
    public class Signal {
        public string address {get;set;}
        public string type {get;set;}
        public bool writable {get;set;}
        public bool tag {get;set;}
    }
    public class Step {
        public string name {get;set;}
        public Dictionary<string,object> set {get;set;}
        public Dictionary<string,object> expect {get;set;}
        public int timeoutMs {get;set;}
        public int stable {get;set;}
    }
}

partial class Loop {
    static Plan plan;
    static JavaScriptSerializer json=new JavaScriptSerializer {MaxJsonLength=16777216};
    static void RequireName(string value) {
        if(!System.Text.RegularExpressions.Regex.IsMatch(value,@"\A[A-Za-z_][A-Za-z0-9_]{0,63}\z"))
            throw new Exception("Invalid identifier "+value);
    }
    static void Import(PlcSoftware plc,string root) {
        string input=Path.Combine(root,"Input");
        if(plan.variables.Values.Any(v=>v.tag)) {
            var tags=plc.TagTableGroup.TagTables.Create(plan.table).Tags;
            foreach(var pair in plan.variables.Where(p=>p.Value.tag))
                tags.Create(pair.Key,pair.Value.type,pair.Value.address);
        }
        foreach(var b in plan.blocks) {
            RequireName(b.name);
            string ext=Path.GetExtension(b.file);
            if(b.file!=b.name+ext || !new[]{".s7dcl",".scl",".udt",".db"}.Contains(ext))
                throw new Exception("Invalid snapshot file");
            Console.WriteLine("Import "+b.file);
            if(ext==".s7dcl") {
                var imported=plc.BlockGroup.Blocks.ImportFromDocuments(new DirectoryInfo(input),b.name,ImportDocumentOptions.None);
                foreach(var message in imported.Messages) Console.WriteLine(message.Message);
                if(imported.State!=DocumentResultState.Success) throw new Exception("Import failed: "+b.name);
            } else {
                var src=plc.ExternalSourceGroup.ExternalSources.CreateFromFile(b.file,Path.Combine(input,b.file));
                src.GenerateBlocksFromSource();
            }
            if(b.kind=="UDT") {
                if(plc.TypeGroup.Types.Find(b.name)==null) throw new Exception("Missing type "+b.name);
                continue;
            }
            var block=plc.BlockGroup.Blocks.Find(b.name);
            if(block==null || block.GetType().Name!=b.kind) throw new Exception("Expected "+b.kind+" "+b.name);
            if(b.name=="Main" && (!(block is OB) || block.Number!=1)) throw new Exception("Expected Main OB1");
            if(b.kind=="InstanceDB" && ((InstanceDB)block).InstanceOfName!=b.instanceOf)
                throw new Exception("Unexpected instance type: "+b.name);
            if(b.kind=="OB" || b.kind=="FB" || b.kind=="FC") {
                var expected=ext==".s7dcl"?ProgrammingLanguage.LAD:ProgrammingLanguage.SCL;
                if(block.ProgrammingLanguage!=expected) throw new Exception("Unexpected language: "+b.name);
            }
        }
    }
    static void Export(PlcSoftware plc,string root) {
        string output=Path.Combine(root,"Export");
        Directory.CreateDirectory(output);
        foreach(var b in plan.blocks) {
            var file=new FileInfo(Path.Combine(output,b.name+".xml"));
            if(b.kind=="UDT") {
                plc.TypeGroup.Types.Find(b.name).Export(file,ExportOptions.WithDefaults);
                Console.WriteLine("TYPE "+b.name);
                continue;
            }
            var item=plc.BlockGroup.Blocks.Find(b.name);
            var instance=item as InstanceDB;
            Console.WriteLine("BLOCK "+json.Serialize(new {
                name=item.Name,type=item.GetType().Name,number=item.Number,language=item.ProgrammingLanguage.ToString(),
                instanceOf=instance==null?null:instance.InstanceOfName
            }));
            if(item.ProgrammingLanguage==ProgrammingLanguage.LAD) {
                var exported=item.ExportAsDocuments(new DirectoryInfo(output),b.name);
                if(exported.State!=DocumentResultState.Success) throw new Exception("LAD export failed: "+b.name);
            }
            item.Export(file,ExportOptions.WithDefaults);
        }
    }
    static IIOArea Area(IInstance cpu,char c) {
        if(c=='I') return cpu.InputArea;
        if(c=='Q') return cpu.OutputArea;
        if(c=='M') return cpu.MarkerArea;
        throw new Exception("Unknown area");
    }
    static object ReadSignal(IInstance cpu,Plan.Signal signal,Dictionary<string,byte> bytes) {
        string a=signal.address;
        if(!a.StartsWith("%")) {
            if(signal.type=="Bool") return cpu.ReadBool(a);
            if(signal.type=="Int") return cpu.ReadInt16(a);
            if(signal.type=="DInt") return cpu.ReadInt32(a);
            throw new Exception("Unsupported DB type "+signal.type);
        }
        string key=a.Split('.')[0];
        if(!bytes.ContainsKey(key)) bytes[key]=Area(cpu,a[1]).ReadByte(UInt32.Parse(key.Substring(2)));
        return (bytes[key] & (1<<Int32.Parse(a.Split('.')[1])))!=0;
    }
    static void ApplyInputs(IInstance cpu,Plan.Step step) {
        var bytes=new Dictionary<string,byte>();
        foreach(var p in step.set) {
            var signal=plan.variables[p.Key];
            string a=signal.address;
            if(!signal.writable || a.StartsWith("%Q")) throw new Exception("Read only "+p.Key);
            if(!a.StartsWith("%")) {
                if(signal.type=="Bool") cpu.WriteBool(a,(bool)p.Value);
                else if(signal.type=="Int") cpu.WriteInt16(a,Convert.ToInt16(p.Value));
                else if(signal.type=="DInt") cpu.WriteInt32(a,Convert.ToInt32(p.Value));
                else throw new Exception("Unsupported DB write");
                continue;
            }
            // Commit simultaneous starts in a single input-byte write.
            string key=a.Split('.')[0];
            ReadSignal(cpu,signal,bytes);
            int mask=1<<Int32.Parse(a.Split('.')[1]);
            bytes[key]=(byte)((bool)p.Value?bytes[key]|mask:bytes[key]&~mask);
        }
        foreach(var p in bytes) Area(cpu,p.Key[1]).WriteByte(UInt32.Parse(p.Key.Substring(2)),p.Value);
    }
    static bool Match(Dictionary<string,object> actual,Dictionary<string,object> expected) {
        return expected.All(p=>actual[p.Key].Equals(p.Value) ||
            (actual[p.Key] is short && Convert.ToInt32(actual[p.Key])==Convert.ToInt32(p.Value)));
    }
    static void ExecuteTests(IInstance cpu) {
        if(plan.variables.Values.Any(v=>!v.address.StartsWith("%"))) cpu.UpdateTagList(ETagListDetails.DB,true);
        foreach(var step in plan.tests) {
            Console.WriteLine("STEP "+step.name);
            ApplyInputs(cpu,step);
            var expected=new Dictionary<string,object>(step.set);
            foreach(var p in step.expect) expected[p.Key]=p.Value;
            var keys=expected.Keys.Concat(plan.forbid.SelectMany(f=>f.Keys)).Distinct().ToArray();
            var watch=System.Diagnostics.Stopwatch.StartNew();
            var actual=new Dictionary<string,object>();
            int consecutive=0;
            bool forbidden=false;
            while(watch.ElapsedMilliseconds<step.timeoutMs && consecutive<step.stable) {
                System.Threading.Thread.Sleep(plan.intervalMs);
                if(cpu.OperatingState!=EOperatingState.Run) throw new Exception("CPU left RUN");
                var bytes=new Dictionary<string,byte>();
                foreach(var key in keys) actual[key]=ReadSignal(cpu,plan.variables[key],bytes);
                forbidden=plan.forbid.Any(f=>Match(actual,f));
                if(forbidden || watch.ElapsedMilliseconds>step.timeoutMs) break;
                consecutive=Match(actual,expected)?consecutive+1:0;
            }
            bool passed=!forbidden && consecutive==step.stable;
            Console.WriteLine("RESULT "+json.Serialize(new {name=step.name,expected,actual,passed,forbidden,consecutive,elapsedMs=watch.ElapsedMilliseconds}));
            if(!passed) throw new Exception((forbidden?"Forbidden state: ":"Timeout: ")+step.name);
        }
    }
}
