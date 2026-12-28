'use strict'
// 用法: node automation-cli.cjs '{"member":"B","action":"state"}'
// 或:   node automation-cli.cjs --file command.json
// 读取本机 automation.json(端口+令牌),仅回环调用平台自动化接口。
const fs=require('node:fs'),path=require('node:path'),http=require('node:http')
const home=process.env.LAB_HOME||path.join(process.env.LOCALAPPDATA,'MuseCollaborationLab','v1')
const info=JSON.parse(fs.readFileSync(path.join(home,'automation.json'),'utf8'))
const arg=process.argv[2]==='--file'?fs.readFileSync(process.argv[3],'utf8'):process.argv[2]
const body=Buffer.from(arg)
const req=http.request({host:'127.0.0.1',port:info.port,path:'/command',method:'POST',
  headers:{'content-type':'application/json','content-length':body.length,'x-automation-token':info.token}},res=>{
  let data='';res.on('data',c=>data+=c);res.on('end',()=>console.log(data))
})
req.on('error',e=>{console.error('automation unreachable:',e.message);process.exit(1)})
req.end(body)
