'use strict'
// 多AI协作平台 · 独立中继服务(零依赖,Node 18+)
// 控制端 POST /command -> 中继排队 -> 应用长轮询 GET /device/poll 取走执行
// -> 应用 POST /device/result 回传 -> 控制端拿到结果。
// 鉴权:服务器令牌与浏览器控制凭据分离;服务端只存 SHA-256 哈希。
//
// 多台设备共用同一中继:每台设备使用专属服务器令牌,服务器按令牌识别设备
// (不需要设备标识),令牌哈希映射到内部设备记录。浏览器控制令牌按
// 「设备记录 + 范围」隔离:两台设备上同名的成员互不覆盖,浏览器控制令牌绑定
// 所属设备,命令指定其他 deviceId 直接 403,不指定则落到令牌所属
// 设备,指令仅发送至对应设备。
// 管理员设备:部署时创建的服务器令牌(RELAY_DEVICE_TOKEN_SHA256)即管理员设备
// 的令牌,迁移时标记 owner;旧版令牌状态文件({adminHash,members})首次
// 启动自动归到管理员设备名下,原有设备与浏览器控制令牌无需重新填写。服务器令牌
// 的创建/撤销/备注只走服务器内部管理接口(/internal/admin/tokens,独立后台
// 凭据 RELAY_INTERNAL_ADMIN_TOKEN_SHA256 + 本机直连 + 无转发头,Caddy 对外
// 404),公开 /device/admin/tokens 已关闭;撤销后该设备立即断开,其浏览器
// 控制令牌一并失效。tools 管理员后台在服务器侧调用内部接口。
// 浏览器控制不区分账户、不按成员发令牌:每台设备一枚内部控制凭据,由应用
// 自动准备(哈希经 /device/rotate-token 同步到 admin 槽位,供本机 controller
// 与旧安装兼容)。安装口令不再携带长期凭据:应用点「复制安装口令」时以
// 服务器令牌 POST /device/pairing-code 申请一枚一次性配对码(10 分钟
// 有效、单次使用、绑定该设备、服务端只存哈希、同一设备新码使旧码失效),
// 口令只含中继地址+配对码+安装说明;Muse POST /pairing/redeem 兑换后,
// 中继签发该次安装专属的控制凭据(哈希存设备记录 control.installs),
// 配对码立即失效,兑换接口按来源 IP 与全局双重限流。用户在应用设置里
// 复制口令粘贴到 Muse 对话框即可安装使用。旧版已发放的管理员/
// 成员令牌全部继续有效,统一映射为同一控制范围(可操作本设备各成员身份);
// 旧成员令牌仅保留缺省成员身份:命令不填 member 时仍落到原成员,填其他
// member 不再 403。令牌状态文件(RELAY_TOKENS_FILE,默认与 server.cjs 同
// 目录 relay-tokens.json)只存哈希,重启不丢;顶层 adminHash/members 仍
// 镜像管理员设备的控制凭据,回退旧版 server.cjs 时管理员通道照常。
const http=require('node:http'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path')
const PORT=Number(process.env.RELAY_PORT||18767)
const HOST=process.env.RELAY_HOST||'127.0.0.1'
const sha256=s=>crypto.createHash('sha256').update(String(s)).digest('hex')
const DEVICE_HASH=(process.env.RELAY_DEVICE_TOKEN_SHA256||(process.env.RELAY_DEVICE_TOKEN?sha256(process.env.RELAY_DEVICE_TOKEN):'')).toLowerCase()
const INTERNAL_ADMIN_HASH=(process.env.RELAY_INTERNAL_ADMIN_TOKEN_SHA256||'').toLowerCase()
const ENV_ADMIN_HASH=(process.env.RELAY_CONTROLLER_TOKEN_SHA256||(process.env.RELAY_CONTROLLER_TOKEN?sha256(process.env.RELAY_CONTROLLER_TOKEN):'')).toLowerCase()
if(!DEVICE_HASH||!ENV_ADMIN_HASH){
  console.error('缺少令牌配置:请设置 RELAY_DEVICE_TOKEN_SHA256 与 RELAY_CONTROLLER_TOKEN_SHA256(或对应的明文 *_TOKEN)。见 README.md。')
  process.exit(1)
}
const TOKENS_FILE=process.env.RELAY_TOKENS_FILE||path.join(__dirname,'relay-tokens.json')
const OWNER_ID='designer01' // 管理员设备内部记录 ID(不出现在界面上)
// 一次性配对码:默认 10 分钟有效(RELAY_PAIRING_TTL_MS 可调小,上限即
// 10 分钟,供验收用短 TTL 模拟过期);兑换限流默认每 IP 每分钟 10 次、
// 全局每分钟 60 次(RELAY_PAIRING_REDEEM_LIMIT_PER_MIN /
// RELAY_PAIRING_REDEEM_GLOBAL_LIMIT_PER_MIN 可调)。
const clampInt=(v,def,min,max)=>{const n=Math.floor(Number(v));return Number.isFinite(n)&&n>0?Math.min(max,Math.max(min,n)):def}
const PAIRING_TTL_MS=clampInt(process.env.RELAY_PAIRING_TTL_MS,600000,100,600000)
const PAIRING_REDEEM_LIMIT=clampInt(process.env.RELAY_PAIRING_REDEEM_LIMIT_PER_MIN,10,1,1000)
const PAIRING_REDEEM_GLOBAL_LIMIT=clampInt(process.env.RELAY_PAIRING_REDEEM_GLOBAL_LIMIT_PER_MIN,60,1,10000)
const PAIRING_CREATE_LIMIT=20 // 每设备每 10 分钟最多申请次数
const INSTALLS_MAX=50 // 每设备保留的配对安装凭据上限,超限淘汰最旧
const isHash=s=>/^[0-9a-f]{64}$/.test(String(s||'').toLowerCase())
const cleanMember=s=>String(s||'').trim().toUpperCase().slice(0,32)
const maskToken=t=>t.length>8?t.slice(0,4)+'••••••••'+t.slice(-4):'••••••••'
// 状态:{version:3,devices:{内部ID:{owner?,deviceTokenHash?,mask,
//   createdAt,lastSeen,control:{adminHash?,members:{成员:哈希}}}},
//   adminHash/members 为管理员浏览器控制令牌的旧版镜像}
let state={version:3,devices:{}}
function cleanControl(input){
  const out={members:{},installs:{}}
  if(!input||typeof input!=='object')return out
  if(isHash(input.adminHash))out.adminHash=String(input.adminHash).toLowerCase()
  if(input.members&&typeof input.members==='object')
    for(const [code,hash] of Object.entries(input.members))
      if(/^[A-Z0-9_-]{1,32}$/.test(cleanMember(code))&&isHash(hash))
        out.members[cleanMember(code)]=String(hash).toLowerCase()
  // 配对码兑换签发的 per-install 控制凭据:只存哈希+签发时间,按设备隔离;
  // 设备记录被撤销时随记录一并失效。旧版 server.cjs 不认识此字段,回退
  // 旧版会丢弃这些安装凭据(旧管理员/成员令牌不受影响)。
  if(input.installs&&typeof input.installs==='object')
    for(const [id,rec] of Object.entries(input.installs))
      if(/^[\w-]{1,64}$/.test(id)&&isHash(rec?.hash))
        out.installs[id]={hash:String(rec.hash).toLowerCase(),
          createdAt:Number(rec.createdAt)||null}
  return out
}
function cleanRecord(input){
  const rec={mask:String(input?.mask||'').slice(0,32),
    label:String(input?.label||'').trim().slice(0,60),
    createdAt:Number(input?.createdAt)||null,
    lastSeen:Number(input?.lastSeen)||0,
    control:cleanControl(input?.control||input)}
  if(input?.owner)rec.owner=true
  if(isHash(input?.deviceTokenHash))
    rec.deviceTokenHash=String(input.deviceTokenHash).toLowerCase()
  return rec
}
try{
  const saved=JSON.parse(fs.readFileSync(TOKENS_FILE,'utf8'))
  if(saved&&typeof saved==='object'){
    if(saved.devices&&typeof saved.devices==='object'){
      for(const [id,rec] of Object.entries(saved.devices))
        if(/^[\w-]{1,64}$/.test(id))state.devices[id]=cleanRecord(rec)
    }else if(saved.adminHash||saved.members){
      // 旧版状态:现有浏览器控制令牌整体归管理员设备(现有服务器令牌的管理员)
      state.devices[OWNER_ID]=cleanRecord({owner:true,control:saved})
    }
  }
}catch{}
if(!state.devices[OWNER_ID])
  state.devices[OWNER_ID]=cleanRecord({owner:true,control:{}})
state.devices[OWNER_ID].owner=true
// 可选:环境变量预置成员哈希 {"B":"<哈希>"};归管理员设备,状态文件已有优先。
try{
  const preset=JSON.parse(process.env.RELAY_MEMBER_TOKEN_HASHES||'{}')
  const owner=state.devices[OWNER_ID]
  for(const [code,hash] of Object.entries(preset))
    if(isHash(hash)&&!owner.control.members[cleanMember(code)])
      owner.control.members[cleanMember(code)]=String(hash).toLowerCase()
}catch{}
function persistState(){
  const owner=state.devices[OWNER_ID]
  const out={version:3,devices:state.devices,
    adminHash:owner?.control.adminHash,members:owner?.control.members||{}}
  if(!out.adminHash)delete out.adminHash
  const tmp=TOKENS_FILE+'.tmp'
  fs.writeFileSync(tmp,JSON.stringify(out,null,2)+'\n',{mode:0o600})
  fs.renameSync(tmp,TOKENS_FILE)
}
try{persistState()}catch(e){console.error('persist migrated state failed',e.message)}
const adminHashOf=(id,rec)=>rec.control.adminHash||(id===OWNER_ID?ENV_ADMIN_HASH:'')
const queues=new Map() // 内部ID -> {queue:[],waiters:[],lastSeen:0}
const pending=new Map() // commandId -> {resolve,timer,deviceId}
const queueOf=id=>{
  if(!queues.has(id))queues.set(id,{queue:[],waiters:[],lastSeen:0})
  return queues.get(id)
}
function hashEq(raw,hash){
  if(!raw||!hash)return false
  const a=Buffer.from(sha256(raw)),b=Buffer.from(hash)
  return a.length===b.length&&crypto.timingSafeEqual(a,b)
}
const rawToken=req=>req.headers['x-relay-token']||String(req.headers.authorization||'').replace(/^Bearer\s+/i,'')
// 按服务器令牌识别设备:其他服务器令牌查哈希映射,现有令牌(env 哈希)认管理员设备
function deviceAuth(req){
  const raw=rawToken(req)
  if(!raw)return null
  for(const [id,rec] of Object.entries(state.devices))
    if(rec.deviceTokenHash&&hashEq(raw,rec.deviceTokenHash))
      return {deviceId:id,record:rec,isOwner:!!rec.owner}
  if(hashEq(raw,DEVICE_HASH))
    return {deviceId:OWNER_ID,record:state.devices[OWNER_ID],isOwner:true}
  return null
}
function touchDevice(auth){
  const now=Date.now()
  queueOf(auth.deviceId).lastSeen=now
  const stale=now-(auth.record.lastSeen||0)>30000
  auth.record.lastSeen=now
  if(stale){try{persistState()}catch{}}
}
function tokenView(id,rec,selfId){
  const q=queues.get(id)
  const lastSeen=Math.max(rec.lastSeen||0,q?.lastSeen||0)||null
  return {id,mask:rec.mask||'',label:rec.label||'',owner:!!rec.owner,self:id===selfId,
    createdAt:rec.createdAt||null,
    online:!!lastSeen&&Date.now()-lastSeen<40000,lastSeen,
    control:!!adminHashOf(id,rec)||Object.keys(rec.control.members).length>0
      ||Object.keys(rec.control.installs||{}).length>0,
    controlAdmin:!!adminHashOf(id,rec),
    controlMembers:Object.keys(rec.control.members).sort(),
    controlInstalls:Object.keys(rec.control.installs||{}).length}
}
function dropDeviceQueue(id,reason){
  const dev=queues.get(id)
  if(dev){
    for(const w of dev.waiters){clearTimeout(w.timer);w.resolve(null)}
    dev.waiters=[];dev.queue=[]
  }
  for(const [cid,p] of [...pending.entries()])
    if(p.deviceId===id){pending.delete(cid);clearTimeout(p.timer)
      p.resolve({ok:false,code:'device_unavailable',layer:'relay',stage:'queued',
        error:reason,deviceId:id,retryable:false,mayHaveExecuted:false})}
}
// 返回浏览器控制范围:不区分账户,认出的任一控制凭据(单一凭据/旧管理员/
// 旧成员令牌)都映射为同一范围 {type:'admin',deviceId};旧成员令牌额外带
// legacyMember 作为缺省成员身份,保证旧安装不填 member 时行为不变。
function controlScope(req){
  const raw=rawToken(req)
  if(!raw)return null
  for(const [id,rec] of Object.entries(state.devices)) {
    if(hashEq(raw,adminHashOf(id,rec)))return {type:'admin',deviceId:id}
    for(const [code,hash] of Object.entries(rec.control.members))
      if(hashEq(raw,hash))return {type:'admin',deviceId:id,legacyMember:code}
    // 配对码兑换签发的安装凭据:与单一控制凭据同一范围,绑定所属设备
    for(const inst of Object.values(rec.control.installs||{}))
      if(hashEq(raw,inst.hash))return {type:'admin',deviceId:id}
  }
  return null
}
// 一次性配对码存内存(重启即失效,重新复制即可):哈希 -> {deviceId,
// expiresAt,createdAt}。明文只在签发响应里出现一次,服务端不落盘。
const pairingCodes=new Map()
function prunePairingCodes(now){
  for(const [hash,rec] of pairingCodes)
    if(rec.expiresAt<=now)pairingCodes.delete(hash)
}
function dropPairingCodes(deviceId){
  for(const [hash,rec] of pairingCodes)
    if(rec.deviceId===deviceId)pairingCodes.delete(hash)
}
// 滑动窗口限流:窗口内达到上限返回 true(且不计数),否则计数并放行。
const rateBuckets=new Map()
function rateLimited(key,limit,windowMs,now){
  let hits=(rateBuckets.get(key)||[]).filter(t=>now-t<windowMs)
  if(hits.length>=limit){rateBuckets.set(key,hits);return true}
  hits.push(now);rateBuckets.set(key,hits);return false
}
const clientKey=req=>String(req.headers['x-forwarded-for']||'').split(',')[0].trim().slice(0,64)
  ||String(req.socket.remoteAddress||'unknown')
function reply(res,code,obj){
  const body=JSON.stringify(obj)
  res.writeHead(code,{'content-type':'application/json','content-length':Buffer.byteLength(body)})
  res.end(body)
}
function readBody(req,limit=1e6){
  return new Promise((resolve,reject)=>{
    let body='',done=false
    req.on('data',c=>{if(done)return;body+=c
      if(body.length>limit){done=true;req.pause()
        reject(Object.assign(Error('body too large (limit '+limit+' bytes)'),{status:413,code:'too_large'}))}})
    req.on('end',()=>{if(done)return;done=true
      try{resolve(body?JSON.parse(body):{})}catch{reject(Object.assign(Error('bad json'),{status:400,code:'bad_json'}))}})
    req.on('error',e=>{if(!done){done=true;reject(e)}})
  })
}
const log=(...a)=>console.log(new Date().toISOString(),...a)
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://relay')
  const pathname=url.pathname.replace(/\/+$/,'')||'/'
  try{
    if(req.method==='GET'&&(pathname==='/'||pathname==='/health'))
      return reply(res,200,{ok:true,service:'collab-relay',pairingCode:true,
        devices:[...queues.entries()].map(([id,d])=>({id,
          online:Date.now()-d.lastSeen<40000,lastSeen:d.lastSeen||null}))})
    if(pathname.startsWith('/internal/')){
      // 仅服务器内部调用:本机直连、无 Caddy 转发头、独立后台凭据哈希比对。
      const ra=String(req.socket.remoteAddress||'')
      const loopback=ra==='127.0.0.1'||ra==='::1'||ra==='::ffff:127.0.0.1'
      const forwarded=!!(req.headers['x-forwarded-for']||req.headers['x-forwarded-host']||req.headers['forwarded'])
      if(!loopback||forwarded||!INTERNAL_ADMIN_HASH||!hashEq(req.headers['x-internal-admin-token']||'',INTERNAL_ADMIN_HASH))
        return reply(res,404,{ok:false,error:'not found'})
      if(pathname==='/internal/admin/tokens'&&req.method==='GET'){
        const tokens=Object.entries(state.devices)
          .map(([id,rec])=>tokenView(id,rec,OWNER_ID))
          .sort((a,b)=>(b.owner-a.owner)||((a.createdAt||0)-(b.createdAt||0)))
        return reply(res,200,{ok:true,tokens})
      }
      if(pathname==='/internal/admin/tokens'&&req.method==='POST'){
        const d=await readBody(req).catch(()=>({}))
        const label=String(d.label||'').trim().slice(0,60)
        const deviceToken=crypto.randomBytes(32).toString('hex')
        let id
        do{id='dev-'+crypto.randomBytes(6).toString('hex')}while(state.devices[id])
        state.devices[id]=cleanRecord({deviceTokenHash:sha256(deviceToken),
          mask:maskToken(deviceToken),label,createdAt:Date.now(),control:{}})
        try{persistState()}catch(e){delete state.devices[id]
          return reply(res,500,{ok:false,error:'persist failed: '+String(e.message||e)})}
        log('internal admin create server token',id)
        return reply(res,200,{ok:true,
          token:tokenView(id,state.devices[id],OWNER_ID),deviceToken})
      }
      const lm=pathname.match(/^\/internal\/admin\/tokens\/([\w-]+)\/label$/)
      if(lm&&req.method==='POST'){
        const rec=state.devices[lm[1]]
        if(!rec)return reply(res,404,{ok:false,code:'token_not_found',error:'server token not found'})
        const d=await readBody(req).catch(()=>({}))
        rec.label=String(d.label||'').trim().slice(0,60)
        try{persistState()}catch(e){
          return reply(res,500,{ok:false,error:'persist failed: '+String(e.message||e)})}
        return reply(res,200,{ok:true,token:tokenView(lm[1],rec,OWNER_ID)})
      }
      const rm=pathname.match(/^\/internal\/admin\/tokens\/([\w-]+)\/revoke$/)
      if(rm&&req.method==='POST'){
        const id=rm[1]
        if(!state.devices[id])
          return reply(res,404,{ok:false,code:'token_not_found',error:'server token not found'})
        if(id===OWNER_ID||state.devices[id].owner)
          return reply(res,400,{ok:false,code:'owner_protected',
            error:'the admin server token cannot be revoked'})
        await readBody(req).catch(()=>({}))
        delete state.devices[id]
        dropPairingCodes(id)
        dropDeviceQueue(id,'server token revoked')
        try{persistState()}catch(e){
          return reply(res,500,{ok:false,error:'persist failed: '+String(e.message||e)})}
        log('internal admin revoke server token',id)
        return reply(res,200,{ok:true,revoked:id})
      }
      return reply(res,404,{ok:false,error:'not found'})
    }
    if(pathname.startsWith('/device/')&&pathname!=='/device/status'){
      const auth=deviceAuth(req)
      if(!auth)return reply(res,401,{ok:false,error:'unauthorized'})
      if(pathname==='/device/hello'){
        await readBody(req).catch(()=>({}))
        touchDevice(auth)
        return reply(res,200,{ok:true,isOwner:auth.isOwner,pairingCode:true})
      }
      // 公开令牌管理接口已关闭:令牌管理只走 tools 管理员后台的内部接口。
      if(pathname==='/device/admin/tokens'||pathname.startsWith('/device/admin/tokens/'))
        return reply(res,404,{ok:false,error:'not found'})
      // 一次性配对码签发:应用以服务器令牌鉴权申请,绑定该设备,10 分钟
      // 有效、单次使用;同一设备申请新码使旧码立即失效(口令只带最新码)。
      // 服务端只存配对码哈希,明文只在本响应里返回给应用拼进口令。
      if(pathname==='/device/pairing-code'){
        if(req.method!=='POST')return reply(res,405,{ok:false,error:'method not allowed'})
        await readBody(req).catch(()=>({}))
        const now=Date.now()
        if(rateLimited('pairing-create:'+auth.deviceId,PAIRING_CREATE_LIMIT,600000,now))
          return reply(res,429,{ok:false,code:'pairing_rate_limited',retryable:true,
            error:'pairing code requested too often, try again later'})
        prunePairingCodes(now)
        dropPairingCodes(auth.deviceId)
        const code='pair_'+crypto.randomBytes(32).toString('base64url')
        const expiresAt=now+PAIRING_TTL_MS
        pairingCodes.set(sha256(code),{deviceId:auth.deviceId,expiresAt,createdAt:now})
        touchDevice(auth)
        log('pairing-code issued',auth.deviceId)
        return reply(res,200,{ok:true,code,expiresAt,
          expiresInSec:Math.round(PAIRING_TTL_MS/1000)})
      }
      // 应用自动准备单一控制凭据后,只把凭据哈希同步到这里(admin 槽位,
      // scope:'control' 为同义别名),按凭据所属设备记录存;凭据本体只存在
      // 应用本机加密配置里。旧版 scope:'member' 仍接受,保证旧应用可同步。
      if(pathname==='/device/rotate-token'){
        if(req.method!=='POST')return reply(res,405,{ok:false,error:'method not allowed'})
        const d=await readBody(req)
        const hash=String(d.tokenHash||'').toLowerCase()
        if(!isHash(hash))return reply(res,400,{ok:false,error:'tokenHash must be sha256 hex'})
        if(d.scope==='admin'||d.scope==='control'){
          auth.record.control.adminHash=hash
        }else if(d.scope==='member'){
          const code=cleanMember(d.member)
          if(!/^[A-Z0-9_-]{1,32}$/.test(code))return reply(res,400,{ok:false,error:'member code invalid'})
          auth.record.control.members[code]=hash
        }else return reply(res,400,{ok:false,error:'scope must be control, admin or member'})
        try{persistState()}catch(e){return reply(res,500,{ok:false,error:'persist failed: '+String(e.message||e)})}
        touchDevice(auth)
        log('rotate-token',auth.deviceId,d.scope,d.scope==='member'?cleanMember(d.member):'')
        return reply(res,200,{ok:true,scope:d.scope,member:d.scope==='member'?cleanMember(d.member):undefined})
      }
      if(pathname==='/device/token-scopes'){
        return reply(res,200,{ok:true,isOwner:auth.isOwner,control:true,admin:true,
          members:Object.keys(auth.record.control.members).sort()})
      }
      if(pathname==='/device/result'){
        const d=await readBody(req,16e6) // 截图 dataUrl 可达数 MB
        const p=pending.get(d.id)
        if(p&&p.deviceId!==auth.deviceId)
          return reply(res,403,{ok:false,code:'device_mismatch',
            error:'forbidden: this result belongs to another device'})
        if(p){pending.delete(d.id);clearTimeout(p.timer);p.resolve(d.result??{ok:false,error:'empty result'})}
        touchDevice(auth)
        return reply(res,200,{ok:true})
      }
      if(pathname==='/device/poll'){
        // GET /device/poll?wait=<秒>;按服务器令牌识别设备,不需要设备标识
        const dev=queueOf(auth.deviceId)
        touchDevice(auth)
        if(dev.queue.length){const item=dev.queue.shift();item.state='dispatched';item.dispatchedAt=Date.now()
          return reply(res,200,{ok:true,command:item})}
        const wait=Math.min(30,Math.max(1,Number(url.searchParams.get('wait'))||25))*1000
        const command=await new Promise(resolve=>{
          const waiter={resolve,timer:null}
          waiter.timer=setTimeout(()=>{
            dev.waiters=dev.waiters.filter(w=>w!==waiter)
            resolve(null)
          },wait)
          dev.waiters.push(waiter)
          req.on('close',()=>{
            clearTimeout(waiter.timer)
            dev.waiters=dev.waiters.filter(w=>w!==waiter)
            resolve(null)
          })
        })
        touchDevice(auth)
        if(res.writableEnded)return
        return reply(res,200,{ok:true,command})
      }
      return reply(res,404,{ok:false,error:'not found'})
    }
    // 一次性配对码兑换(无鉴权,凭码本身):成功即失效并签发该次安装专属
    // 的控制凭据(哈希存设备记录,明文只在本响应里出现一次);已用/错误
    // 一律 pairing_invalid,过期 pairing_expired。按来源 IP 与全局限流,
    // 防在线猜码;凭据绑定配对码所属设备,旧令牌不受影响。
    if(pathname==='/pairing/redeem'){
      if(req.method!=='POST')return reply(res,405,{ok:false,error:'method not allowed'})
      const d=await readBody(req,16384)
      const now=Date.now()
      if(rateLimited('pairing-redeem:'+clientKey(req),PAIRING_REDEEM_LIMIT,60000,now)
        ||rateLimited('pairing-redeem:global',PAIRING_REDEEM_GLOBAL_LIMIT,60000,now))
        return reply(res,429,{ok:false,code:'pairing_rate_limited',retryable:true,
          error:'too many pairing attempts, wait a minute and copy a fresh install command'})
      const code=String(d.code||d.pairingCode||'').trim()
      if(!/^pair_[A-Za-z0-9_-]{40,}$/.test(code))
        return reply(res,401,{ok:false,code:'pairing_invalid',
          error:'pairing code invalid or already used; copy a fresh install command from the app'})
      const hash=sha256(code),rec=pairingCodes.get(hash)
      if(!rec)return reply(res,401,{ok:false,code:'pairing_invalid',
        error:'pairing code invalid or already used; copy a fresh install command from the app'})
      pairingCodes.delete(hash) // 单次使用:无论后续成败,先失效
      if(rec.expiresAt<=now)
        return reply(res,410,{ok:false,code:'pairing_expired',
          error:'pairing code expired; copy a fresh install command from the app'})
      const device=state.devices[rec.deviceId]
      if(!device)return reply(res,401,{ok:false,code:'pairing_invalid',
        error:'pairing code invalid or already used; copy a fresh install command from the app'})
      const credential=crypto.randomBytes(32).toString('hex')
      let installId
      do{installId='inst-'+crypto.randomBytes(6).toString('hex')}
      while(device.control.installs[installId])
      device.control.installs[installId]={hash:sha256(credential),createdAt:now}
      const installs=Object.entries(device.control.installs)
        .sort((a,b)=>(a[1].createdAt||0)-(b[1].createdAt||0))
      while(installs.length>INSTALLS_MAX)
        delete device.control.installs[installs.shift()[0]]
      try{persistState()}catch(e){delete device.control.installs[installId]
        return reply(res,500,{ok:false,code:'persist_failed',retryable:true,
          error:'persist failed: '+String(e.message||e)+'; copy a fresh install command'})}
      log('pairing redeemed',rec.deviceId,installId)
      return reply(res,200,{ok:true,credential,installId,
        header:'x-relay-token',commandPath:'/command'})
    }
    if(pathname==='/command'||pathname==='/device/status'){
      const scope=controlScope(req)
      if(!scope)return reply(res,401,{ok:false,error:'unauthorized'})
      if(pathname==='/device/status'){
        const claimed=url.searchParams.get('device')
        if(claimed&&claimed!==scope.deviceId)
          return reply(res,403,{ok:false,code:'device_mismatch',
            error:'forbidden: this token belongs to another device',scope})
        const dev=queues.get(scope.deviceId)
        const rec=state.devices[scope.deviceId]
        const lastSeen=Math.max(rec?.lastSeen||0,dev?.lastSeen||0)||null
        return reply(res,200,{ok:true,device:scope.deviceId,
          online:!!lastSeen&&Date.now()-lastSeen<40000,lastSeen,
          queued:dev?dev.queue.length:0,scope})
      }
      if(req.method!=='POST')return reply(res,405,{ok:false,error:'method not allowed'})
      const d=await readBody(req)
      // 浏览器控制令牌绑死所属设备:指定其他 deviceId 直接 403,不指定落本设备
      const claimed=d.deviceId??d.device
      if(claimed!=null&&String(claimed).trim()!==''&&String(claimed).trim()!==scope.deviceId)
        return reply(res,403,{ok:false,code:'device_mismatch',
          error:'forbidden: this token can only operate its own device',scope})
      const deviceId=scope.deviceId
      const {deviceId:_a,device:_b,...command}=d
      if(!command.action)return reply(res,400,{ok:false,error:'action required'})
      // 不区分账户:任一控制凭据可操作各成员身份。旧成员令牌仅保留缺省
      // 成员身份,命令不填 member 时落到原成员,填其他 member 照常执行。
      if(scope.legacyMember&&(command.member==null||String(command.member).trim()===''))
        command.member=scope.legacyMember
      // timeoutMs(操作级)与 timeoutSec(中继级)冲突时提前报错,不让中继先超时、
      // 操作还在后台执行造成重复副作用
      const relaySec=Math.min(120,Math.max(5,Number(d.timeoutSec)||60))
      if(Number(command.timeoutMs)>0&&Number(command.timeoutMs)>relaySec*1000-5000)
        return reply(res,400,{ok:false,code:'invalid_params',layer:'relay',stage:'validate',retryable:false,
          error:'timeoutMs must be <= timeoutSec*1000-5000 (operation budget below relay budget)',
          expected:{examples:[{action:'state',timeoutMs:45000,timeoutSec:60}]}})
      const dev=queueOf(deviceId)
      const id=crypto.randomUUID()
      const item={id,command,scope,state:'queued',queuedAt:Date.now()}
      // 超时分层:操作级(应用内,默认45s) < 中继级(默认60s) < 控制端。
      // 超时错误说明卡在哪一层、命令是否已下发、能否重试,不再只报 device timeout。
      const timeoutMs=relaySec*1000
      const result=await new Promise(resolve=>{
        const timer=setTimeout(()=>{
          pending.delete(id)
          const wasQueued=dev.queue.some(q=>q.id===id)
          dev.queue=dev.queue.filter(q=>q.id!==id)
          resolve({ok:false,code:'timeout',layer:'relay',
            stage:wasQueued?'queued':'dispatched',
            error:wasQueued?'relay timeout: command never picked up (app offline or not polling)'
              :'relay timeout: command dispatched but no result yet (app busy or operation still running)',
            deviceId,timeoutMs,elapsedMs:Date.now()-item.queuedAt,
            retryable:wasQueued,mayHaveExecuted:!wasQueued,
            hint:wasQueued?'check /device/status; safe to retry once app is online'
              :'command may still be executing; do NOT blindly retry write operations, check state first'})
        },timeoutMs)
        pending.set(id,{resolve,timer,deviceId})
        const waiter=dev.waiters.shift()
        if(waiter){clearTimeout(waiter.timer);item.state='dispatched';item.dispatchedAt=Date.now();waiter.resolve(item)}
        else dev.queue.push(item)
      })
      log('command',deviceId,scope.legacyMember||'control',command.action,result&&result.ok!==false?'ok':'fail')
      return reply(res,200,result)
    }
    return reply(res,404,{ok:false,error:'not found'})
  }catch(e){
    if(res.writableEnded)return
    return reply(res,e.status||400,{ok:false,code:e.code||'bad_request',layer:'relay',
      retryable:false,error:String(e.message||e)})
  }
})
server.listen(PORT,HOST,()=>log('collab-relay listening on',HOST+':'+server.address().port))
