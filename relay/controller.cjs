'use strict'
// 控制端示例:经中继操作多AI协作平台内建浏览器。
// 用法:
//   RELAY_URL=https://relay.example.com RELAY_TOKEN=<控制令牌> RELAY_DEVICE=default \
//     node controller.cjs '{"member":"MAIN","action":"state"}'
//   node controller.cjs --config relay-controller.json '{"member":"MAIN","action":"tabs"}'
// 配置文件格式:{"url":"https://...","token":"<控制令牌>","deviceId":"default"}
const fs=require('node:fs')
async function main(){
  const args=process.argv.slice(2)
  let cfg={url:process.env.RELAY_URL,token:process.env.RELAY_TOKEN,deviceId:process.env.RELAY_DEVICE||'default'}
  if(args[0]==='--config'){
    cfg={...cfg,...JSON.parse(fs.readFileSync(args[1],'utf8'))}
    args.splice(0,2)
  }
  if(!cfg.url||!cfg.token){console.error('缺少 RELAY_URL / RELAY_TOKEN(或 --config 配置文件)');process.exit(2)}
  const command=JSON.parse(args[0]||'{}')
  const res=await fetch(cfg.url.replace(/\/+$/,'')+'/command',{
    method:'POST',
    headers:{'content-type':'application/json','x-relay-token':cfg.token},
    body:JSON.stringify({deviceId:cfg.deviceId||'default',...command})
  })
  console.log(await res.text())
  if(!res.ok)process.exit(1)
}
main().catch(e=>{console.error('relay unreachable:',e.message);process.exit(1)})
