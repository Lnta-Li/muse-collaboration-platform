'use strict'
// 内置中继通道(应用侧):与本机桥等外部服务完全解耦,随应用安装/卸载。
// 配置(服务器地址/服务器令牌)经 safeStorage 加密存本机;未配置时关闭不报错。
// 成员口令安装(最初方案):服务器令牌授权本机连接中继;应用为每个成员
// 签发一把独立密钥,只把哈希同步到中继(绑定设备+成员),明文存本机加密
// 配置供「复制密钥」。用户复制短口令粘贴到 Muse 对话框,再复制密钥填入
// 该 AI 保险库的安全录入页;口令不含密钥。内部 admin 凭据保留供本机
// controller 与旧安装兼容。
// 应用长轮询中继取命令,交给与本机接口共用的执行器,结果回传中继。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto')
const sha256=s=>crypto.createHash('sha256').update(String(s)).digest('hex')
const cleanMember=s=>String(s||'').trim().toUpperCase().slice(0,32)
// 旧版控制凭据集合清洗:{admin:'',members:{编号:令牌}}。admin 槽位即现在的
// 单一内部控制凭据(复用旧槽位,已安装的通道无需重装);members 为旧版成员
// 令牌,仅保留兼容,不再生成、不再展示。
function cleanControlTokens(input){
  const out={admin:'',members:{}}
  if(!input||typeof input!=='object')return out
  if(typeof input.admin==='string'&&input.admin.length<=512)out.admin=input.admin
  if(input.members&&typeof input.members==='object')
    for(const [code,token] of Object.entries(input.members))
      if(/^[A-Z0-9_-]{1,32}$/.test(cleanMember(code))&&typeof token==='string'&&token&&token.length<=512)
        out.members[cleanMember(code)]=token
  return out
}
function cleanMemberInstall(input){
  const out={}
  if(!input||typeof input!=='object')return out
  for(const [code,v] of Object.entries(input))
    if(/^[A-Z0-9_-]{1,32}$/.test(cleanMember(code))&&v&&typeof v==='object')
      out[cleanMember(code)]={createdAt:Number(v.createdAt)||0,installedAt:Number(v.installedAt)||0}
  return out
}
// 安装口令:一条文本包含中继地址+一次性配对码+连接器/技能安装说明,
// 粘贴到 Muse 对话框发送即可安装使用,不需要再选成员或另外录入令牌。
// 口令内绝不包含长期控制凭据、服务器令牌或设备令牌:长期凭据只出现在
// 配对码兑换响应里,由 Muse 存入安全连接器存储,不回显到聊天。
// members 仅作身份目录供 Muse 认领自己的成员编号,不是让用户选择。
function buildInstallCommand({url,pairingCode}){
  const script=[
"import sys,json,os,urllib.request as u,pathlib",
"C=pathlib.Path(__file__).parent/'credential.json'",
"def post(p,b,h={}):",
" r=u.Request(p,data=json.dumps(b).encode(),headers={'content-type':'application/json',**h},method='POST')",
" try:",
"  with u.urlopen(r,timeout=65) as x:return x.status,json.loads(x.read() or b'{}')",
" except Exception as e:",
"  try:return e.code,json.loads(e.read() or b'{}')",
"  except Exception:return 0,{'ok':False,'error':str(e)}",
"if sys.argv[1:2]==['--pair']:",
" relay,code=sys.argv[2].rstrip('/'),sys.argv[3]",
" st,d=post(relay+'/pairing/redeem',{'code':code})",
" assert st==200 and d.get('credential'),d",
" C.write_text(json.dumps({'relay_url':relay,'credential':d['credential']}));os.chmod(C,0o600);print('paired')",
"else:",
" c=json.loads(C.read_text());cmd=json.loads(sys.argv[1] if len(sys.argv)>1 else '{\"action\":\"help\"}')",
" st,d=post(c['relay_url']+'/command',cmd,{'x-relay-token':c['credential']});print(json.dumps(d,ensure_ascii=False))"
  ].join('\n')
  return [
    '【安装浏览器控制技能】不分成员、不用填令牌,照下面固定步骤安装,脚本不要改写。',
    '中继地址:'+url+' 临时配对码:'+pairingCode+'(10分钟内有效、只能用一次,不要转发)',
    '1. 建目录 ~/workspace/custom-connectors/custom.collab-browser-control/bin 和 ~/workspace/custom-skills/collab_browser_control,把下面脚本原样写入 bin/browser_control.py;在技能目录写 SKILL.md 说明:操作浏览器运行 python3 ~/workspace/custom-connectors/custom.collab-browser-control/bin/browser_control.py \'<JSON命令>\',先发 {"action":"help"} 看契约。',
    '---脚本开始---',script,'---脚本结束---',
    '2. 运行:python3 ~/workspace/custom-connectors/custom.collab-browser-control/bin/browser_control.py --pair '+url+' '+pairingCode,
    '3. 运行:python3 ~/workspace/custom-connectors/custom.collab-browser-control/bin/browser_control.py \'{"action":"help"}\' 返回 ok:true 即完成。配对码失效就让我回应用重新复制口令,不要重试旧码;凭据文件不要回显或发聊天。'
  ].join('\n')
}

// 最小 zip 写入(store 无压缩):安装包文件小,不引入依赖。
const CRC_TABLE=(()=>{const t=[];for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0}return t})()
function crc32(buf){let c=0xFFFFFFFF;for(const b of buf)c=CRC_TABLE[(c^b)&0xFF]^(c>>>8);return (c^0xFFFFFFFF)>>>0}
function makeZip(entries){
  const chunks=[],central=[];let offset=0
  for(const {name,data} of entries){
    const nameBuf=Buffer.from(name,'utf8'),crc=crc32(data)
    const head=Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50,0);head.writeUInt16LE(20,4);head.writeUInt16LE(0x0800,6)
    head.writeUInt32LE(crc,14);head.writeUInt32LE(data.length,18);head.writeUInt32LE(data.length,22)
    head.writeUInt16LE(nameBuf.length,26)
    chunks.push(head,nameBuf,data)
    const cen=Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50,0);cen.writeUInt16LE(20,4);cen.writeUInt16LE(20,6);cen.writeUInt16LE(0x0800,8)
    cen.writeUInt32LE(crc,16);cen.writeUInt32LE(data.length,20);cen.writeUInt32LE(data.length,24)
    cen.writeUInt16LE(nameBuf.length,28);cen.writeUInt32LE(offset,42)
    central.push(cen,nameBuf)
    offset+=30+nameBuf.length+data.length
  }
  const cenBuf=Buffer.concat(central),end=Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10)
  end.writeUInt32LE(cenBuf.length,12);end.writeUInt32LE(offset,16)
  return Buffer.concat([...chunks,cenBuf,end])
}
function cleanConfig(input,prev={}){
  const url=String(input?.url||'').trim().replace(/\/+$/,'')
  let parsed
  try{parsed=new URL(url)}catch{throw Error('服务器地址无效')}
  if(!/^https?:$/.test(parsed.protocol)||parsed.username||parsed.password)throw Error('服务器地址无效')
  // 服务器按服务器令牌识别设备,不需要设备标识;旧配置里的 deviceId 直接忽略。
  const token=typeof input?.token==='string'&&input.token?input.token:(prev.token||'')
  if(!token||token.length>512)throw Error('请填写服务器令牌')
  // 保存服务器地址/服务器令牌时保留已有控制凭据(含旧版成员令牌),不被设置表单冲掉。
  const controlTokens=cleanControlTokens(input?.controlTokens||prev.controlTokens)
  const memberInstall=cleanMemberInstall(input?.memberInstall||prev.memberInstall)
  return {url,token,enabled:input?.enabled!==false,controlTokens,memberInstall}
}
class RelayClient{
  constructor(home,safe,{execute,log,controllerFile}){
    this.file=path.join(home,'relay-config.bin')
    this.importFile=path.join(home,'relay-import.json')
    // 单一控制凭据的本机控制端配置文件(与 controller.cjs --config 同格式);
    // 首次启动从这里导入,自动开通后同步回写,保证已有通道不断。
    this.controllerFile=controllerFile||path.join(os.homedir(),'.collab-relay','controller.json')
    this.safe=safe
    this.execute=execute
    this.log=log||(()=>{})
    this.config=null
    this.connected=false
    this.lastError=''
    this.lastSeen=0
    this.abort=null
    this.generation=0
    this._provision=null
    this.provisionError=''
    this.load()
    this.importPending()
    this.importController()
  }
  load(){
    try{
      if(!this.safe.isEncryptionAvailable()||!fs.existsSync(this.file))return
      const data=JSON.parse(this.safe.decryptString(fs.readFileSync(this.file)))
      if(data&&data.url&&data.token){
        data.controlTokens=cleanControlTokens(data.controlTokens);data.memberInstall=cleanMemberInstall(data.memberInstall)
        this.config=data
      }
    }catch{}
  }
  persist(){
    if(!this.safe.isEncryptionAvailable())throw Error('系统加密服务不可用,无法保存令牌')
    const tmp=this.file+'.tmp'
    fs.writeFileSync(tmp,this.safe.encryptString(JSON.stringify(this.config)),{mode:0o600})
    fs.renameSync(tmp,this.file)
  }
  // 一次性导入:把 relay-import.json 放进数据目录,下次启动自动加密保存并删除明文。
  // 供批量部署/预配置使用;文件只在本机数据目录内,不经网络。
  importPending(){
    try{
      if(!fs.existsSync(this.importFile))return
      const data=JSON.parse(fs.readFileSync(this.importFile,'utf8'))
      this.save(data)
      fs.unlinkSync(this.importFile)
      this.log({action:'relay-import',ok:true})
    }catch(e){
      try{fs.unlinkSync(this.importFile)}catch{}
      this.log({action:'relay-import',ok:false,error:String(e.message||e)})
    }
  }
  // 首次启动导入已有控制凭据:加密配置里还没有、且本机 controller.json 存在、
  // 地址与当前配置一致时,自动导入为单一控制凭据。只在本机主进程内完成,不打印凭据。
  importController(){
    try{
      if(!this.config||this.config.controlTokens.admin)return
      if(!fs.existsSync(this.controllerFile))return
      const data=JSON.parse(fs.readFileSync(this.controllerFile,'utf8'))
      const url=String(data?.url||'').trim().replace(/\/+$/,'')
      if(!url||url!==this.config.url)return
      if(typeof data.token!=='string'||!data.token||data.token.length>512)return
      this.config.controlTokens.admin=data.token
      this.persist()
      this.log({action:'relay-controller-import',ok:true})
    }catch(e){
      this.log({action:'relay-controller-import',ok:false,error:String(e.message||e)})
    }
  }
  async save(input){
    const config=cleanConfig(input,this.config||{})
    this.config=config
    this.persist()
    this.importController()
    this.restart()
    // 保存即自动准备单一控制凭据;中继暂时连不上不让保存失败,
    // 复制安装口令时还会重试,状态里以 installReady 标明是否就绪。
    try{await this.ensureControlCredential()}catch(e){this.provisionError=String(e.message||e)}
    return this.state()
  }
  clear(){
    this.config=null
    this.connected=false
    this.lastError=''
    try{fs.unlinkSync(this.file)}catch{}
    this.restart()
    return this.state()
  }
  state(){
    const c=this.config
    return {
      configured:!!c,
      enabled:!!c&&c.enabled!==false,
      url:c?.url||'',
      hasToken:!!c?.token,
      connected:this.connected,
      lastError:this.lastError,
      lastSeen:this.lastSeen||null,
      // 安装口令是否可直接复制(内部控制凭据已自动准备好或中继已连接,
      // 复制时向中继申请一次性配对码);凭据本体不进渲染进程。
      installReady:!!c&&(!!c.controlTokens?.admin||this.connected)
    }
  }
  // 自动准备单一内部控制凭据:已有凭据(含旧版全部成员令牌导入的那枚)直接
  // 复用,已安装的 Muse 无需重装;没有才生成新凭据,只把哈希同步到中继
  // 服务器(走旧版 rotate-token 的 admin 槽位,新旧服务器都认,服务器侧统一
  // 映射为同一控制范围)。用户不需要生成、复制或重置任何令牌。
  async ensureControlCredential(){
    if(!this.config)throw Error('请先保存中继服务器配置')
    const existing=this.config.controlTokens.admin
    if(existing){this.provisionError='';this.writeControllerFile(existing);return existing}
    if(this._provision)return this._provision
    this._provision=(async()=>{
      const credential=crypto.randomBytes(32).toString('hex')
      const res=await fetch(this.config.url+'/device/rotate-token',{
        method:'POST',
        headers:{'content-type':'application/json','x-relay-token':this.config.token},
        body:JSON.stringify({scope:'admin',tokenHash:sha256(credential)}),
        signal:AbortSignal.timeout(10000)
      })
      if(res.status===401)throw Error('服务器令牌不正确')
      if(res.status===404)throw Error('中继服务器版本过旧,请先更新服务器上的 relay/server.cjs')
      if(!res.ok)throw Error('服务器返回 '+res.status)
      this.config.controlTokens.admin=credential
      this.persist()
      this.writeControllerFile(credential)
      this.provisionError=''
      this.log({action:'relay-provision-credential',ok:true})
      return credential
    })()
    try{return await this._provision}
    catch(e){this.provisionError=String(e.message||e);throw e}
    finally{this._provision=null}
  }

  async requestPairingCode(){
    if(!this.config)throw Error('请先保存中继服务器配置')
    const res=await fetch(this.config.url+'/device/pairing-code',{
      method:'POST',headers:{'content-type':'application/json','x-relay-token':this.config.token},
      body:'{}',signal:AbortSignal.timeout(10000)})
    if(res.status===401)throw Error('服务器令牌不正确')
    if(res.status===404)throw Error('中继服务器版本过旧,请先更新服务器')
    if(!res.ok)throw Error('服务器返回 '+res.status)
    const d=await res.json(),code=d.code||d.pairingCode
    if(!code)throw Error('服务器未返回配对码')
    return code
  }
  // 生成安装包 zip:模板随应用发行包内嵌(desktop/install/browser-control),
  // 包内 pairing.json 带本次新鲜配对码+中继地址。返回 zip 路径。
  async createInstallPackage(){
    const code=await this.requestPairingCode()
    const tpl=path.join(__dirname,'install','browser-control')
    const read=f=>fs.readFileSync(path.join(tpl,f))
    const entries=[
      {name:'browser-control/README.md',data:read('README.md')},
      {name:'browser-control/SKILL.md',data:read('SKILL.md')},
      {name:'browser-control/skill.yaml',data:read('skill.yaml')},
      {name:'browser-control/bin/browser_control.py',data:read(path.join('bin','browser_control.py'))},
      {name:'browser-control/pairing.json',data:Buffer.from(JSON.stringify(
        {relay_url:this.config.url,pairing_code:code},null,2))},
    ]
    const dir=path.join(path.dirname(this.file),'install-packages')
    fs.mkdirSync(dir,{recursive:true})
    const zipPath=path.join(dir,'browser-control-install.zip')
    fs.writeFileSync(zipPath,makeZip(entries))
    this.lastInstallPackage=zipPath
    this.log({action:'relay-install-package',ok:true})
    return zipPath
  }
  async installCommand(){
    const code=await this.requestPairingCode()
    return buildInstallCommand({url:this.config.url,pairingCode:code})
  }
  // 成员口令安装:名单以本机已有成员密钥为准(旧版成员令牌自动迁移进来),
  // installed 以收到该成员密钥发来的命令为准(本地标记)。
  memberList(roster){
    const names=new Map((roster||[]).map(m=>[cleanMember(m.code),m.name]))
    return Object.keys(this.config?.controlTokens?.members||{}).sort().map(code=>({
      code,name:names.get(code)||code,
      installed:!!this.config.memberInstall?.[code]?.installedAt,
      createdAt:this.config.memberInstall?.[code]?.createdAt||null}))
  }
  async syncMemberHash(code,hash){
    const res=await fetch(this.config.url+'/device/rotate-token',{
      method:'POST',headers:{'content-type':'application/json','x-relay-token':this.config.token},
      body:JSON.stringify({scope:'member',member:code,tokenHash:hash}),
      signal:AbortSignal.timeout(10000)})
    if(res.status===401)throw Error('服务器令牌不正确')
    if(!res.ok)throw Error('服务器返回 '+res.status)
  }
  async createMember(code){
    if(!this.config)throw Error('请先保存中继服务器配置')
    code=cleanMember(code)
    if(!/^[A-Z0-9_-]{1,32}$/.test(code))throw Error('成员编号无效')
    if(this.config.controlTokens.members[code])throw Error('该成员已添加')
    const key=crypto.randomBytes(32).toString('hex')
    await this.syncMemberHash(code,sha256(key))
    this.config.controlTokens.members[code]=key
    this.config.memberInstall[code]={createdAt:Date.now(),installedAt:0}
    this.persist();this.log({action:'relay-member-create',ok:true,member:code})
    return {code}
  }
  memberCommand(member){
    if(!this.config)throw Error('请先保存中继服务器配置')
    if(!this.config.controlTokens.members[cleanMember(member?.code)])throw Error('该成员尚未添加')
    return buildInstallCommand({url:this.config.url,member})
  }
  memberKey(code){
    const key=this.config?.controlTokens?.members?.[cleanMember(code)]
    if(!key)throw Error('该成员尚未添加')
    return key
  }
  async deleteMember(code){
    if(!this.config)throw Error('请先保存中继服务器配置')
    code=cleanMember(code)
    if(!this.config.controlTokens.members[code])throw Error('该成员尚未添加')
    // 撤销:把服务器哈希换成一枚无人持有的随机值,旧密钥立即失效
    // (沿用现有 rotate-token 接口,中继无需新增接口)。
    await this.syncMemberHash(code,sha256(crypto.randomBytes(32).toString('hex')))
    delete this.config.controlTokens.members[code]
    delete this.config.memberInstall[code]
    this.persist();this.log({action:'relay-member-delete',ok:true,member:code})
    return {code}
  }
  writeControllerFile(token){
    try{
      let data={}
      try{data=JSON.parse(fs.readFileSync(this.controllerFile,'utf8'))}catch{}
      data={...data,url:this.config.url,token}
      fs.mkdirSync(path.dirname(this.controllerFile),{recursive:true})
      const tmp=this.controllerFile+'.tmp'
      fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{mode:0o600})
      fs.renameSync(tmp,this.controllerFile)
    }catch(e){
      this.log({action:'relay-controller-write',ok:false,error:String(e.message||e)})
    }
  }

  async test(input){
    const config=input&&(input.url||input.token)?cleanConfig(input,this.config||{}):this.config
    if(!config)throw Error('尚未配置中继服务器')
    const res=await fetch(config.url+'/device/hello',{
      method:'POST',
      headers:{'content-type':'application/json','x-relay-token':config.token},
      body:JSON.stringify({}),
      signal:AbortSignal.timeout(10000)
    })
    if(res.status===401)throw Error('服务器令牌不正确')
    if(!res.ok)throw Error('服务器返回 '+res.status)
    return {ok:true}
  }
  start(){
    this.restart()
    if(this.config)this.ensureControlCredential().catch(()=>{})
  }
  stop(){
    this.generation++
    this.abort?.abort()
    this.connected=false
  }
  restart(){
    const gen=++this.generation
    this.abort?.abort()
    this.connected=false
    if(!this.config||this.config.enabled===false)return
    this.loop(gen).catch(()=>{})
  }
  async loop(gen){
    let backoff=1000
    while(gen===this.generation&&this.config&&this.config.enabled!==false){
      const config=this.config
      const ctrl=new AbortController()
      this.abort=ctrl
      try{
        // 长轮询挂起期间也算已连接:先 hello 确认鉴权与连通,再挂 poll。
        const hello=await fetch(config.url+'/device/hello',{
          method:'POST',
          headers:{'content-type':'application/json','x-relay-token':config.token},
          body:JSON.stringify({}),
          signal:ctrl.signal
        })
        if(hello.status===401)throw Error('服务器令牌不正确')
        if(!hello.ok)throw Error('服务器返回 '+hello.status)
        if(gen!==this.generation)return
        this.connected=true;this.lastError='';this.lastSeen=Date.now()
        const res=await fetch(config.url+'/device/poll?wait=25',{
          headers:{'x-relay-token':config.token},
          signal:ctrl.signal
        })
        if(res.status===401)throw Error('服务器令牌不正确')
        if(!res.ok)throw Error('服务器返回 '+res.status)
        const data=await res.json()
        if(gen!==this.generation)return
        this.connected=true
        this.lastError=''
        this.lastSeen=Date.now()
        backoff=1000
        if(data.command&&data.command.id){
          // 并发执行(上限 4):长写操作不堵住其他成员的 state/screenshot;
          // 写串行由执行器按成员队列保证。浏览器控制不区分账户:旧版成员
          // 令牌的 scope 在这里统一映射为同一控制范围,仅保留其缺省成员
          // 身份(旧安装不填 member 时仍落到原成员)。
          if(!this._inFlight)this._inFlight=new Set()
          while(this._inFlight.size>=4)await Promise.race(this._inFlight)
          const task=(async()=>{
            const rawScope=data.command.scope||{type:'admin'}
            const command={...(data.command.command||{})}
            const legacyMember=rawScope.legacyMember||(rawScope.type==='member'?rawScope.member:'')
            if(legacyMember&&(command.member==null||String(command.member).trim()===''))
              command.member=legacyMember
            if(legacyMember&&this.config?.controlTokens?.members?.[legacyMember]
              &&!this.config.memberInstall?.[legacyMember]?.installedAt){
              this.config.memberInstall[legacyMember]={createdAt:this.config.memberInstall?.[legacyMember]?.createdAt||0,installedAt:Date.now()}
              try{this.persist()}catch{}
            }
            const result=await this.execute(command,{type:'admin'})
              .catch(e=>({ok:false,code:'automation_error',layer:'automation',error:String(e.message||e)}))
            // 回传兜底:旧中继回传上限 1MB,大截图 dataUrl 会被拒/断连,
            // 控制端只能干等 60s device timeout。回传失败且结果带图片时,
            // 剥离 dataUrl(保留 file/path 与元信息)立即重试,让控制端拿到
            // 「已落盘未回传图片」的明确结果而不是超时。
            let payload=result,stripped=false
            for(let attempt=0;attempt<3;attempt++){
              try{
                const r=await fetch(config.url+'/device/result',{
                  method:'POST',
                  headers:{'content-type':'application/json','x-relay-token':config.token},
                  body:JSON.stringify({id:data.command.id,result:payload}),
                  signal:AbortSignal.timeout(15000)})
                if(r.ok)break
                if(this.log)this.log({relayResultError:'http '+r.status,action:data.command.command?.action,
                  bytes:payload?.image?.bytes,strippedImage:stripped})
                if(!stripped&&payload?.image?.dataUrl){
                  stripped=true
                  payload={...payload,imageOmitted:true,
                    image:{...payload.image,dataUrl:undefined},
                    returnNote:'image dataUrl omitted: relay result body limit; screenshot saved at path'}
                  continue}
                break
              }catch(e){
                if(this.log)this.log({relayResultError:String(e.message||e),action:data.command.command?.action,
                  bytes:payload?.image?.bytes,strippedImage:stripped})
                if(!stripped&&payload?.image?.dataUrl){
                  stripped=true
                  payload={...payload,imageOmitted:true,
                    image:{...payload.image,dataUrl:undefined},
                    returnNote:'image dataUrl omitted: relay result body limit; screenshot saved at path'}
                  continue}
                if(attempt>=1)break
              }
            }
            this.lastSeen=Date.now()
          })()
          this._inFlight.add(task);task.finally(()=>this._inFlight.delete(task))
        }
      }catch(e){
        if(gen!==this.generation||ctrl.signal.aborted)return
        this.connected=false
        this.lastError=String(e.message||e)
        await new Promise(r=>setTimeout(r,backoff))
        backoff=Math.min(30000,backoff*2)
      }
    }
  }
}
module.exports={RelayClient,cleanConfig,cleanControlTokens,cleanMemberInstall,buildInstallCommand}
