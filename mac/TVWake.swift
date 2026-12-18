import Foundation
import CoreBluetooth
import Darwin

// Only handles one user-selected television. No network interfaces, connections or pairing.
umask(0o077)
let root=Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("tv-wake-local")
let mode=CommandLine.arguments.dropFirst().first ?? ""
guard ["learn","wake"].contains(mode) else {exit(2)}
let logFile=root.appendingPathComponent(mode+".txt")
let profile=root.appendingPathComponent("television.json")
let targetPath=root.appendingPathComponent("target")
let address=try String(contentsOf:targetPath,encoding:.utf8).trimmingCharacters(in:.whitespacesAndNewlines)
guard address.count == 12 && address.allSatisfy({$0.isHexDigit}) else {exit(2)}
let mac=Data(stride(from:0,to:12,by:2).map{UInt8(address.dropFirst($0).prefix(2),radix:16)!})
let prefix=mac.prefix(4)
let rev=Data(prefix.reversed())
func matches(_ data:Data)->Bool {
    data.count==16 && (data.range(of:prefix) != nil || data.range(of:rev) != nil)
}
struct Target:Codable,Equatable {
    let name:String
    let service:Data
    var valid:Bool {
        name.utf8.count==2 && matches(service)
    }
}
FileManager.default.createFile(atPath:logFile.path,contents:nil,attributes:[.posixPermissions:0o600])
let out=try FileHandle(forWritingTo:logFile)
func log(_ s:String){out.write(Data((String(Int(Date().timeIntervalSince1970))+" "+s+"\n").utf8))}
let launched=Date()
final class Wake:NSObject,CBCentralManagerDelegate,CBPeripheralManagerDelegate {
    var scan:CBCentralManager?
    var radio:CBPeripheralManager?
    var target:Target?
    var standby=false
    var observed=0
    var broadcastID:CBUUID?
    var requested=false
    var names=[UUID:String]()
    var services=[UUID:Data]()
    var calls=0
    var filtered=0
    var uuidCount=0
    var shapes=Set<String>()
    var activity:NSObjectProtocol?
    func run() throws {
        activity=ProcessInfo.processInfo.beginActivity(options:[.userInitiatedAllowingIdleSystemSleep],reason:"Mi TV wake check")
        log("starting "+mode)
        if mode=="learn" {
            guard !FileManager.default.fileExists(atPath:profile.path) else {log("existing profile preserved");exit(3)}
            scan=CBCentralManager(delegate:self,queue:.main,options:[CBCentralManagerOptionShowPowerAlertKey:false])
        } else {
            let saved=try JSONDecoder().decode(Target.self,from:Data(contentsOf:profile))
            guard saved.valid else{log("profile does not match television");exit(3)}
            target=saved
            radio=CBPeripheralManager(delegate:self,queue:.main,options:[CBPeripheralManagerOptionShowPowerAlertKey:false])
        }
        if mode=="learn" {
            Timer.scheduledTimer(withTimeInterval:10,repeats:true){ _ in
                log("callbacks=\(self.calls) uuid128=\(self.uuidCount) prefix=\(self.filtered) matching=\(self.observed)")
            }
        }
        Timer.scheduledTimer(withTimeInterval:1,repeats:true){ _ in
            if FileManager.default.fileExists(atPath:root.appendingPathComponent("stop").path) {self.finish("stopped",1)}
            if Date().timeIntervalSince(launched) > (mode=="learn" ? 300 : 30) {self.finish("timeout",1)}
        }
    }
    func finish(_ message:String,_ code:Int32) -> Never {
        if scan?.isScanning==true {scan?.stopScan()}
        if radio?.isAdvertising==true {radio?.stopAdvertising()}
        log(message)
        exit(code)
    }
    func centralManagerDidUpdateState(_ central:CBCentralManager){
        log("central state=\(central.state.rawValue)")
        if central.state == .poweredOn {
            central.scanForPeripherals(withServices:nil,options:[CBCentralManagerScanOptionAllowDuplicatesKey:true])
            log("listening")
        } else if central.state == .unauthorized || central.state == .unsupported {finish("unavailable",1)}
    }
    func centralManager(_ central:CBCentralManager,didDiscover p:CBPeripheral,advertisementData a:[String:Any],rssi signal:NSNumber){
        calls+=1
        if !standby,let vendor=a[CBAdvertisementDataManufacturerDataKey] as? Data,
           vendor.range(of:mac) != nil || vendor.range(of:Data(mac.reversed())) != nil {
            standby=true; log("television standby beacon seen")
        }
        let key=p.identifier
        let name=a[CBAdvertisementDataLocalNameKey] as? String ?? ""
        if name.utf8.count==2 {names[key]=name}
        let ids=a[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []
        let relevant=ids.filter{matches($0.data)}
        if ids.contains(where:{$0.data.count==16}) || name.utf8.count==2 {
            uuidCount+=1
            let shape="nameBytes=\(name.utf8.count) ascii=\(name.utf8.allSatisfy{$0<128}) printable=\(name.utf8.allSatisfy{32...126 ~= $0}) services=\(ids.map{$0.data.count}) prefix=\(!relevant.isEmpty)"
            if shapes.insert(shape).inserted {log(shape+" signal=\(signal)")}
        }
        guard relevant.count<=1 else{return}
        if let service=relevant.first {
            filtered+=1
            services[key]=Data(Array(service.data))
        }
        guard let service=services[key], let short=names[key], !relevant.isEmpty || name.utf8.count==2 else{return}
        let detected=Target(name:short,service:service)
        guard detected.valid else{if observed==0 {log("invalid service format")};return}
        if let first=target, detected != first {finish("ambiguous identifiers, no profile written",1)}
        target=detected
        observed+=1
        if observed==1 {log("matched service with television prefix")}
        if observed>=5 {
            do {
                try JSONEncoder().encode(detected).write(to:profile,options:.withoutOverwriting)
                guard chmod(profile.path,0o600)==0 else {finish("permission error",1)}
                finish("five matching observations, saved short name and service only",0)
            } catch {finish("could not save profile",1)}
        }
    }
    func peripheralManagerDidUpdateState(_ peripheral:CBPeripheralManager){
        log("peripheral state=\(peripheral.state.rawValue)")
        if peripheral.state == .poweredOn,let item=target,!requested {
            requested=true
            let id = CBUUID(data:Data(Array(item.service)))
            broadcastID=id
            guard id.data==item.service else {finish("service mismatch",1)}
            peripheral.startAdvertising([CBAdvertisementDataLocalNameKey:item.name,CBAdvertisementDataServiceUUIDsKey:[id]])
        } else if peripheral.state == .unauthorized || peripheral.state == .unsupported {finish("unavailable",1)}
    }
    func peripheralManagerDidStartAdvertising(_ peripheral:CBPeripheralManager,error:Error?) {
        guard error==nil else {finish("advertising failed",1)}
        log("advertising")
        DispatchQueue.main.asyncAfter(deadline:.now()+14){self.finish("advertising stopped",0)}
    }
}
let app=Wake()
do {try app.run()} catch {log("startup failed");exit(1)}
RunLoop.main.run()
