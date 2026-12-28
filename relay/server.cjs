'use strict'
// 多AI协作平台 · 独立中继服务(零依赖,Node 18+)
// 控制端 POST /command -> 中继排队 -> 应用长轮询 GET /device/poll 取走执行
// -> 应用 POST /device/result 回传 -> 控制端拿到结果。
// 鉴权:设备令牌与控制令牌分离;服务端只存 SHA-256 哈希。
// 控制令牌分两种范围:
//   管理员令牌:可操作全部成员身份(环境变量 RELAY_CONTROLLER_TOKEN_SHA256,
//               在应用设置里重置后以令牌状态文件为准)。
//   成员令牌:每个成员一把,只能操作自己身份;命令指定其他 member 直接 403,
//             不指定 member 时自动落到该成员。哈希按成员存令牌状态文件。
// 令牌状态文件(RELAY_TOKENS_FILE,默认与 server.cjs 同目录 relay-tokens.json)
// 只存哈希,由应用经设备令牌鉴权的 /device/rotate-token 写入,重启不丢。
const http=require('node:http'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path')
const PORT=Number(process.env.RELAY_PORT||18767)
const HOST=process.env.RELAY_HOST||'127.0.0.1'
const sha256=s=>crypto.createHash('sha256').update(String(s)).digest('hex')
const DEVICE_HASH=(process.env.RELAY_DEVICE_TOKEN_SHA256||(process.env.RELAY_DEVICE_TOKEN?sha256(process.env.RELAY_DEVICE_TOKEN):'')).toLowerCase()
const ENV_ADMIN_HASH=(process.env.RELAY_CONTROLLER_TOKEN_SHA256||(process.env.RELAY_CONTROLLER_TOKEN?sha256(process.env.RELAY_CONTROLLER_TOKEN):'')).toLowerCase()
if(!DEVICE_HASH||!ENV_ADMIN_HASH){
  console.error('缺少令牌配置:请设置 RELAY_DEVICE_TOKEN_SHA256 与 RELAY_CONTROLLER_TOKEN_SHA256(或对应的明文 *_TOKEN)。见 README.md。')
  process.exit(1)
}
const TOKENS_FILE=process.env.RELAY_TOKENS_FILE||path.join(__dirname,'relay-tokens.json')
const isHash=s=>/^[0-9a-f]{64}$/.test(String(s||'').toLowerCase())
const cleanMember=s=>String(s||'').trim().toUpperCase().slice(0,32)
// 令牌状态:{adminHash?:string, members:{成员编号:哈希}};文件缺失/损坏时回退到环境变量。
let tokenState={members:{}}
try{
  const saved=JSON.parse(fs.readFileSync(TOKENS_FILE,'utf8'))
  if(saved&&typeof saved==='object'){
    if(isHash(saved.adminHash))tokenState.adminHash=String(saved.adminHash).toLowerCase()
    if(saved.members&&typeof saved.members==='object')
      for(const [code,hash] of Object.entries(saved.members))
        if(/^[A-Z0-9_-]{1,32}$/.test(cleanMember(code))&&isHash(hash))
          tokenState.members[cleanMember(code)]=String(hash).toLowerCase()
  }
}catch{}
// 可选:环境变量预置成员哈希 {"B":"<哈希>"};状态文件里已有的同成员优先。
try{
  const preset=JSON.parse(process.env.RELAY_MEMBER_TOKEN_HASHES||'{}')
  for(const [code,hash] of Object.entries(preset))
    if(isHash(hash)&&!tokenState.members[cleanMember(code)])
      tokenState.members[cleanMember(code)]=String(hash).toLowerCase()
}catch{}
function persistTokens(){
  const tmp=TOKENS_FILE+'.tmp'
  fs.writeFileSync(tmp,JSON.stringify(tokenState,null,2)+'\n',{mode:0o600})
  fs.renameSync(tmp,TOKENS_FILE)
}
const adminHash=()=>tokenState.adminHash||ENV_ADMIN_HASH
const devices=new Map() // deviceId -> {queue:[],waiters:[],lastSeen:0}
const pending=new Map() // commandId -> {resolve,timer,deviceId}
const deviceOf=id=>{
  if(!devices.has(id))devices.set(id,{queue:[],waiters:[],lastSeen:0})
  return devices.get(id)
}
function hashEq(raw,hash){
  if(!raw||!hash)return false
  const a=Buffer.from(sha256(raw)),b=Buffer.from(hash)
  return a.length===b.length&&crypto.timingSafeEqual(a,b)
}
const rawToken=req=>req.headers['x-relay-token']||String(req.headers.authorization||'').replace(/^Bearer\s+/i,'')
const deviceOk=req=>hashEq(rawToken(req),DEVICE_HASH)
// 返回控制令牌范围:{type:'admin'} | {type:'member',member:'B'} | null
function controlScope(req){
  const raw=rawToken(req)
  if(!raw)return null
  if(hashEq(raw,adminHash()))return {type:'admin'}
  for(const [code,hash] of Object.entries(tokenState.members))
    if(hashEq(raw,hash))return {type:'member',member:code}
  return null
}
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
      return reply(res,200,{ok:true,service:'collab-relay',devices:[...devices.entries()].map(([id,d])=>({id,online:Date.now()-d.lastSeen<40000,lastSeen:d.lastSeen||null}))})
    if(pathname.startsWith('/device/')&&pathname!=='/device/status'){
      if(!deviceOk(req))return reply(res,401,{ok:false,error:'unauthorized'})
      if(pathname==='/device/hello'){
        const d=await readBody(req).catch(()=>({}))
        const dev=deviceOf(String(d.deviceId||'default').slice(0,64))
        dev.lastSeen=Date.now()
        return reply(res,200,{ok:true})
      }
      // 应用在设置里生成/重置控制令牌后,只把新令牌的哈希同步到这里;
      // 令牌本体只存在应用本机加密配置里,服务器永远只存哈希。
      if(pathname==='/device/rotate-token'){
        if(req.method!=='POST')return reply(res,405,{ok:false,error:'method not allowed'})
        const d=await readBody(req)
        const hash=String(d.tokenHash||'').toLowerCase()
        if(!isHash(hash))return reply(res,400,{ok:false,error:'tokenHash must be sha256 hex'})
        if(d.scope==='admin'){
          tokenState.adminHash=hash
        }else if(d.scope==='member'){
          const code=cleanMember(d.member)
          if(!/^[A-Z0-9_-]{1,32}$/.test(code))return reply(res,400,{ok:false,error:'member code invalid'})
          tokenState.members[code]=hash
        }else return reply(res,400,{ok:false,error:'scope must be admin or member'})
        try{persistTokens()}catch(e){return reply(res,500,{ok:false,error:'persist failed: '+String(e.message||e)})}
        log('rotate-token',d.scope,d.scope==='member'?cleanMember(d.member):'')
        return reply(res,200,{ok:true,scope:d.scope,member:d.scope==='member'?cleanMember(d.member):undefined})
      }
      if(pathname==='/device/token-scopes'){
        return reply(res,200,{ok:true,admin:true,members:Object.keys(tokenState.members).sort()})
      }
      if(pathname==='/device/result'){
        const d=await readBody(req,16e6) // 截图 dataUrl 可达数 MB
        const p=pending.get(d.id)
        if(p){pending.delete(d.id);clearTimeout(p.timer);p.resolve(d.result??{ok:false,error:'empty result'})}
        return reply(res,200,{ok:true})
      }
      if(pathname==='/device/poll'){
        // GET /device/poll?device=<id>&wait=<秒>
        const id=String(url.searchParams.get('device')||'default').slice(0,64)
        const dev=deviceOf(id)
        dev.lastSeen=Date.now()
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
        dev.lastSeen=Date.now()
        if(res.writableEnded)return
        return reply(res,200,{ok:true,command})
      }
      return reply(res,404,{ok:false,error:'not found'})
    }
    if(pathname==='/command'||pathname==='/device/status'){
      const scope=controlScope(req)
      if(!scope)return reply(res,401,{ok:false,error:'unauthorized'})
      if(pathname==='/device/status'){
        const id=String(url.searchParams.get('device')||'default').slice(0,64)
        const dev=devices.get(id)
        return reply(res,200,{ok:true,device:id,online:!!dev&&Date.now()-dev.lastSeen<40000,lastSeen:dev?.lastSeen||null,queued:dev?dev.queue.length:0,scope})
      }
      if(req.method!=='POST')return reply(res,405,{ok:false,error:'method not allowed'})
      const d=await readBody(req)
      const deviceId=String(d.deviceId||d.device||'default').slice(0,64)
      const {deviceId:_a,device:_b,...command}=d
      if(!command.action)return reply(res,400,{ok:false,error:'action required'})
      // 成员令牌范围:只能操作自己身份。指定其他 member 直接拒绝;
      // 不指定时自动落到该成员。应用侧还会按解析出的成员编号再验一次。
      if(scope.type==='member'){
        if(command.member!=null&&String(command.member).trim()!==''&&cleanMember(command.member)!==scope.member)
          return reply(res,403,{ok:false,error:'forbidden: this token can only operate member '+scope.member,scope})
        command.member=scope.member
      }
      // timeoutMs(操作级)与 timeoutSec(中继级)冲突时提前报错,不让中继先超时、
      // 操作还在后台执行造成重复副作用
      const relaySec=Math.min(120,Math.max(5,Number(d.timeoutSec)||60))
      if(Number(command.timeoutMs)>0&&Number(command.timeoutMs)>relaySec*1000-5000)
        return reply(res,400,{ok:false,code:'invalid_params',layer:'relay',stage:'validate',retryable:false,
          error:'timeoutMs must be <= timeoutSec*1000-5000 (operation budget below relay budget)',
          expected:{examples:[{action:'state',timeoutMs:45000,timeoutSec:60}]}})
      const dev=deviceOf(deviceId)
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
      log('command',deviceId,scope.type==='member'?scope.member:'admin',command.action,result&&result.ok!==false?'ok':'fail')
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
