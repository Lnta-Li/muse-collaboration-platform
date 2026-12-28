'use strict'
// 内置中继通道(应用侧):与本机桥等外部服务完全解耦,随应用安装/卸载。
// 配置(地址/设备ID/设备令牌)经 safeStorage 加密存本机;未配置时关闭不报错。
// 控制令牌同样存加密配置:管理员令牌(全成员)+每成员一把(只操作自己身份)。
// 应用长轮询中继取命令,交给与本机接口共用的执行器,结果回传中继。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto')
const sha256=s=>crypto.createHash('sha256').update(String(s)).digest('hex')
const cleanMember=s=>String(s||'').trim().toUpperCase().slice(0,32)
const maskToken=t=>!t?'':(t.length>8?t.slice(0,4)+'••••••••'+t.slice(-4):'••••••••')
// 控制令牌集合清洗:{admin:'',members:{编号:令牌}};只保留合法编号与字符串令牌。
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
function cleanConfig(input,prev={}){
  const url=String(input?.url||'').trim().replace(/\/+$/,'')
  let parsed
  try{parsed=new URL(url)}catch{throw Error('服务器地址无效')}
  if(!/^https?:$/.test(parsed.protocol)||parsed.username||parsed.password)throw Error('服务器地址无效')
  const deviceId=String(input?.deviceId||'default').trim().slice(0,64)||'default'
  if(!/^[\w\-]+$/.test(deviceId))throw Error('设备名称只能用字母、数字、- 和 _')
  const token=typeof input?.token==='string'&&input.token?input.token:(prev.token||'')
  if(!token||token.length>512)throw Error('请填写设备令牌')
  // 保存地址/设备令牌时保留已有控制令牌,不被设置表单冲掉。
  const controlTokens=cleanControlTokens(input?.controlTokens||prev.controlTokens)
  return {url,deviceId,token,enabled:input?.enabled!==false,controlTokens}
}
class RelayClient{
  constructor(home,safe,{execute,log,controllerFile}){
    this.file=path.join(home,'relay-config.bin')
    this.importFile=path.join(home,'relay-import.json')
    // 管理员令牌的本机控制端配置文件(与 controller.cjs --config 同格式);
    // 首次启动从这里导入,重置管理员令牌后同步回写,保证已有通道不断。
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
    this.load()
    this.importPending()
    this.importController()
  }
  load(){
    try{
      if(!this.safe.isEncryptionAvailable()||!fs.existsSync(this.file))return
      const data=JSON.parse(this.safe.decryptString(fs.readFileSync(this.file)))
      if(data&&data.url&&data.token){
        data.controlTokens=cleanControlTokens(data.controlTokens)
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
  // 首次启动导入管理员令牌:加密配置里还没有、且本机 controller.json 存在、
  // 地址与当前配置一致时,自动导入。只在本机主进程内完成,不打印令牌。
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
  save(input){
    const config=cleanConfig(input,this.config||{})
    this.config=config
    this.persist()
    this.importController()
    this.restart()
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
    const tokens=c?.controlTokens||{admin:'',members:{}}
    return {
      configured:!!c,
      enabled:!!c&&c.enabled!==false,
      url:c?.url||'',
      deviceId:c?.deviceId||'default',
      hasToken:!!c?.token,
      connected:this.connected,
      lastError:this.lastError,
      lastSeen:this.lastSeen||null,
      // 只给掩码,令牌本体不进渲染进程;复制走主进程剪贴板。
      controlTokens:{
        admin:{has:!!tokens.admin,masked:maskToken(tokens.admin)},
        members:Object.fromEntries(Object.entries(tokens.members).map(([code,t])=>[code,{has:!!t,masked:maskToken(t)}]))
      }
    }
  }
  // 取令牌本体(仅主进程内使用,如写剪贴板);scope='admin' 或成员编号。
  getControlToken(scope){
    if(!this.config)throw Error('尚未配置中继服务器')
    const tokens=this.config.controlTokens
    const token=scope==='admin'?tokens.admin:tokens.members[cleanMember(scope)]
    if(!token)throw Error(scope==='admin'?'尚未导入管理员令牌':'该成员尚未生成令牌')
    return token
  }
  // 生成/重置控制令牌:本机生成新令牌,只把哈希同步到中继服务器,
  // 旧令牌随即失效。管理员令牌同步回写 controller.json,已有通道不断。
  async rotateControlToken(scope){
    if(!this.config)throw Error('尚未配置中继服务器')
    const isAdmin=scope==='admin'
    const code=isAdmin?'':cleanMember(scope)
    if(!isAdmin&&!/^[A-Z0-9_-]{1,32}$/.test(code))throw Error('成员编号无效')
    const token=crypto.randomBytes(32).toString('hex')
    const prev=JSON.parse(JSON.stringify(this.config.controlTokens))
    if(isAdmin)this.config.controlTokens.admin=token
    else this.config.controlTokens.members[code]=token
    this.persist()
    try{
      const res=await fetch(this.config.url+'/device/rotate-token',{
        method:'POST',
        headers:{'content-type':'application/json','x-relay-token':this.config.token},
        body:JSON.stringify({scope:isAdmin?'admin':'member',member:isAdmin?undefined:code,tokenHash:sha256(token)}),
        signal:AbortSignal.timeout(10000)
      })
      if(res.status===401)throw Error('设备令牌不正确')
      if(res.status===404)throw Error('中继服务器版本过旧,不支持重置令牌,请先更新服务器上的 relay/server.cjs')
      if(!res.ok)throw Error('服务器返回 '+res.status)
    }catch(e){
      // 同步失败回滚本机配置,旧令牌在服务器上仍然有效。
      this.config.controlTokens=prev
      try{this.persist()}catch{}
      throw e
    }
    if(isAdmin)this.writeControllerFile(token)
    this.log({action:'relay-rotate-token',scope:isAdmin?'admin':'member',member:code||undefined,ok:true})
    return this.state()
  }
  writeControllerFile(token){
    try{
      let data={}
      try{data=JSON.parse(fs.readFileSync(this.controllerFile,'utf8'))}catch{}
      data={...data,url:this.config.url,token,deviceId:this.config.deviceId}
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
      body:JSON.stringify({deviceId:config.deviceId}),
      signal:AbortSignal.timeout(10000)
    })
    if(res.status===401)throw Error('设备令牌不正确')
    if(!res.ok)throw Error('服务器返回 '+res.status)
    return {ok:true}
  }
  start(){this.restart()}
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
          body:JSON.stringify({deviceId:config.deviceId}),
          signal:ctrl.signal
        })
        if(hello.status===401)throw Error('设备令牌不正确')
        if(!hello.ok)throw Error('服务器返回 '+hello.status)
        if(gen!==this.generation)return
        this.connected=true;this.lastError='';this.lastSeen=Date.now()
        const res=await fetch(config.url+'/device/poll?device='+encodeURIComponent(config.deviceId)+'&wait=25',{
          headers:{'x-relay-token':config.token},
          signal:ctrl.signal
        })
        if(res.status===401)throw Error('设备令牌不正确')
        if(!res.ok)throw Error('服务器返回 '+res.status)
        const data=await res.json()
        if(gen!==this.generation)return
        this.connected=true
        this.lastError=''
        this.lastSeen=Date.now()
        backoff=1000
        if(data.command&&data.command.id){
          // 并发执行(上限 4):长写操作不堵住其他成员的 state/screenshot;
          // 写串行由执行器按成员队列保证。scope 由中继按令牌判定。
          if(!this._inFlight)this._inFlight=new Set()
          while(this._inFlight.size>=4)await Promise.race(this._inFlight)
          const task=(async()=>{
            const result=await this.execute(data.command.command||{},data.command.scope||{type:'admin'})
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
module.exports={RelayClient,cleanConfig,cleanControlTokens,maskToken}
