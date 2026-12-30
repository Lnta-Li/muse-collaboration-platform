'use strict'
// 内置中继通道(应用侧):与本机桥等外部服务完全解耦,随应用安装/卸载。
// 配置(服务器地址/服务器令牌)经 safeStorage 加密存本机;未配置时关闭不报错。
// 浏览器控制不区分账户、不按成员发令牌:应用自动准备一枚内部控制凭据
// (供本机 controller 与旧安装兼容),但安装口令不再携带任何长期凭据:
// 点「复制安装口令」时应用以服务器令牌向中继申请一枚一次性配对码
// (10 分钟有效、单次使用、绑定本设备),口令只含中继地址+配对码+安装
// 说明;Muse 兑换配对码后由中继签发该次安装专属的控制凭据。中继版本
// 过旧不支持配对码时明确报错,绝不回退生成含长期凭据明文的旧口令。
// 旧版已发放的全部成员/成员令牌继续有效:成员令牌保留在加密配置与服务器
// 哈希表中,由中继与应用统一映射到同一控制范围(见 relay/server.cjs)。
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
// 安装口令:一条文本包含中继地址+一次性配对码+连接器/技能安装说明,
// 粘贴到 Muse 对话框发送即可安装使用,不需要再选成员或另外录入令牌。
// 口令内绝不包含长期控制凭据、服务器令牌或设备令牌:长期凭据只出现在
// 配对码兑换响应里,由 Muse 存入安全连接器存储,不回显到聊天。
// members 仅作身份目录供 Muse 认领自己的成员编号,不是让用户选择。
function buildInstallCommand({url,pairingCode,expiresInMinutes,members}){
  const host=(()=>{try{return new URL(url).host}catch{return ''}})()
  const minutes=Math.min(10,Math.max(1,Math.round(Number(expiresInMinutes)||10)))
  const roster=Array.isArray(members)&&members.length
    ?'\n- 可操作的成员身份:'+members.map(m=>m.code+(m.name?'('+m.name+')':'')).join('、')+'。默认操作你自己对应的成员身份,不确定时先问我。'
    :''
  return [
    '【安装浏览器控制技能】',
    '请把「多AI协作平台浏览器控制」安装为你的内置技能(自定义连接器),安装完成后直接使用,不要让我选择成员,也不要让我另外生成或填写令牌。',
    '',
    '安装信息:',
    '- 中继地址:'+url,
    '- 一次性配对码:'+pairingCode,
    '- 配对码在 '+minutes+' 分钟内有效、只能兑换一次,兑换成功后立即失效;它不是长期凭据,口令里也没有长期凭据。',
    '- 连接方式:POST '+url+'/command,请求头 x-relay-token 带兑换得到的浏览器控制凭据,Content-Type: application/json',
    '- 注册连接器时:provider 用 collab-browser-control,auth_scheme 用 api_key,placement 用 custom_header:x-relay-token,api_hosts 只填 '+host+'。',
    '',
    '安装步骤:',
    '1. 先兑换配对码(只兑换一次,不要重复提交同一配对码):POST '+url+'/pairing/redeem,Content-Type: application/json,请求体 {"code":"上面的配对码"},不需要任何鉴权请求头。成功响应里的 credential 字段就是这次安装专属的浏览器控制凭据。',
    '2. 按上面的连接器信息完成注册,凭据只保存在安全连接器存储里(已有同名连接器则更新其凭据),不要写进记忆、文件或聊天回复,也不要转发给任何人;兑换响应里的凭据不要在聊天里回显。',
    '3. 把下面的使用说明保存为这个技能的说明;之后需要操作内建浏览器时直接调用这个技能,不要改用云浏览器或 Chrome 扩展。',
    '4. 安装后先发一条 {"action":"help"} 验证连通(help 不需要成员),再告诉我安装结果。',
    '5. 若兑换返回配对码已过期/已使用/无效,不要反复重试,也不要让我填写长期凭据:请让我回应用设置重新点「复制安装口令」拿一条新口令再粘贴发送。',
    '',
    '使用说明:',
    '- 这是多AI协作平台应用的内建浏览器,每个成员身份的登录态互相隔离。用 JSON 体的 member 指定要操作哪个成员身份(填成员编号);不区分账户权限,同一凭据可操作各成员身份。不填 member 时无法确定身份,先问我或用我指定的成员。'+roster,
    '- 常用 action:help / open / newTab / goto / tabs / activateTab / closeTab / click / fill / type / keyboard / coordinateClick / scroll / state / upload / screenshot / setMode / stopBeforePublish。先发 help 可拿到完整参数契约与示例。',
    '- click/fill 按 selector 或 text/aria-label 定位(穿透 shadow DOM),走真实鼠标键盘输入,不要脚本注入赋值。截图结果带 coordinateMapping,按图点击时原样使用其中的 howToClick 参数,不要自己估算缩放。',
    '- upload 只允许 AI可访问文件白名单文件夹内的文件,白名单在应用设置「浏览器操控」里维护。',
    '- 发送/发布默认拦截,停在发送前等我确认;只有我明确授权发送时才传 allowSend:true。遇到人机验证不要自动点击或反复重试,停下来让我手动处理。',
    '- 不要填 deviceId,凭据会自动落到这台电脑。超时或结果不确定时先用 state/tabs 核对现状,不要盲目重试写操作。'
  ].join('\n')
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
  return {url,token,enabled:input?.enabled!==false,controlTokens}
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
  // 拼安装口令(仅主进程内使用,调用方直接写剪贴板,口令不进渲染进程):
  // 以服务器令牌向中继申请一次性配对码(10 分钟有效、单次使用、绑定本
  // 设备),口令只含中继地址+配对码+安装说明,绝不含长期控制凭据或
  // 服务器令牌。中继版本过旧(无配对码接口)时明确报错,不回退旧口令。
  async installCommand(members){
    if(!this.config)throw Error('请先保存中继服务器配置')
    // 内部控制凭据照常自动准备(本机 controller/旧安装兼容),但不进
    // 口令;准备失败不掩盖配对码申请的真实结果,以配对码接口为准。
    await this.ensureControlCredential().catch(()=>{})
    let res
    try{
      res=await fetch(this.config.url+'/device/pairing-code',{
        method:'POST',
        headers:{'content-type':'application/json','x-relay-token':this.config.token},
        body:JSON.stringify({}),
        signal:AbortSignal.timeout(10000)
      })
    }catch{
      throw Error('无法连接中继服务器生成一次性配对码，请确认服务器地址与网络后重试（未生成含长期凭据的口令）')
    }
    if(res.status===401)throw Error('服务器令牌不正确，无法生成一次性配对码，请检查中继服务器配置')
    if(res.status===404||res.status===405||res.status===501)
      throw Error('中继服务器版本过旧，尚不支持一次性配对码：请先更新服务器上的 relay/server.cjs 并重启中继，再重新复制安装口令。为安全起见，应用不会改发含长期凭据的旧口令。')
    if(res.status===429)throw Error('配对码生成太频繁，请稍等一会儿再复制安装口令')
    if(!res.ok)throw Error('中继服务器返回 '+res.status+'，一次性配对码生成失败，请稍后重试')
    const data=await res.json().catch(()=>null)
    const pairingCode=String(data?.code||'')
    if(!/^pair_[A-Za-z0-9_-]{40,}$/.test(pairingCode))
      throw Error('中继服务器返回的配对码格式异常，未生成安装口令，请更新中继后重试')
    const expiresInMinutes=Number(data.expiresInSec)>0
      ?Math.ceil(Number(data.expiresInSec)/60):10
    this.log({action:'relay-pairing-code',ok:true})
    return buildInstallCommand({url:this.config.url,pairingCode,expiresInMinutes,members})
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
module.exports={RelayClient,cleanConfig,cleanControlTokens,buildInstallCommand}
