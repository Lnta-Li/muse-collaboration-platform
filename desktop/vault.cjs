'use strict'
const fs=require('node:fs'),path=require('node:path')
const {randomBytes,scrypt,createCipheriv,createDecipheriv}=require('node:crypto')
const derive=require('node:util').promisify(scrypt)
const bytes=s=>Buffer.from(s,'base64')
const text=b=>b.toString('base64')
function credentials(login,password){
  if(typeof login!=='string'||!login.trim()||login.length>320||typeof password!=='string'||!password||password.length>1024||/[\r\n\0]/.test(login+password))throw Error()
  return {login:login.trim(),password}
}
class Vault{
  constructor(home,safe){
    this.safe=safe
    this.file=path.join(home,'vault-v1.bin')
    this.key=null;this.data=null;this.epoch=0
  }
  state(){
    return {exists:fs.existsSync(this.file),available:this.safe.isEncryptionAvailable(),
      unlocked:!!this.key,saved:this.key?Object.keys(this.data.items):[]}
  }
  lock(){
    this.epoch++
    clearTimeout(this.timer)
    this.key?.fill(0)
    this.key=null;this.data=null
  }
  touch(){
    clearTimeout(this.timer)
    this.timer=setTimeout(()=>{this.lock();this.onLock?.()},5*60000)
    this.timer.unref()
  }
  encrypt(id,value){
    const iv=randomBytes(12)
    const enc=createCipheriv('aes-256-gcm',this.key,iv)
    enc.setAAD(Buffer.from('MuseVault/1/'+id))
    const raw=Buffer.from(JSON.stringify(value))
    try{return text(Buffer.concat([iv,enc.update(raw),enc.final(),enc.getAuthTag()]))}
    finally{raw.fill(0)}
  }
  decrypt(id,blob){
    const b=bytes(blob)
    const dec=createDecipheriv('aes-256-gcm',this.key,b.subarray(0,12))
    dec.setAAD(Buffer.from('MuseVault/1/'+id));dec.setAuthTag(b.subarray(-16))
    const raw=Buffer.concat([dec.update(b.subarray(12,-16)),dec.final()])
    try{return JSON.parse(raw.toString('utf8'))}finally{raw.fill(0)}
  }
  commit(data){
    const tmp=this.file+'.'+randomBytes(8).toString('hex')+'.tmp'
    const ciphertext=this.safe.encryptString(JSON.stringify(data))
    fs.writeFileSync(tmp,ciphertext,{flag:'wx',mode:0o600,flush:true})
    fs.renameSync(tmp,this.file)
    this.data=data
  }
  async unlock(master,create){
    if(this.busy||this.key||!this.safe.isEncryptionAvailable()||typeof master!=='string'||master.length<12||master.length>256||create===fs.existsSync(this.file))throw Error()
    const epoch=this.epoch
    this.busy=true
    try{
      const data=create?{salt:text(randomBytes(16)),items:{}}:JSON.parse(this.safe.decryptString(fs.readFileSync(this.file)))
      const key=await derive(master,bytes(data.salt),32,{N:131072,r:8,p:1,maxmem:192*1024*1024})
      if(epoch!==this.epoch){key.fill(0);throw Error()}
      this.key=key
      if(create){
        data.guard=this.encrypt('check','v1')
        this.commit(data)
      }else{
        if(this.decrypt('check',data.guard)!=='v1')throw Error()
        this.data=data
      }
      this.touch()
    }catch{this.lock();throw Error('Vault locked')}
    finally{this.busy=false}
  }
  save(id,input){
    if(!this.key)throw Error()
    const item=this.encrypt(id,credentials(input.login,input.password))
    this.commit({...this.data,items:{...this.data.items,[id]:item}})
    this.touch()
  }
  remove(id){
    if(!this.key)throw Error()
    const items={...this.data.items}
    delete items[id]
    this.commit({...this.data,items})
    this.touch()
  }
  use(id){
    if(!this.key)throw Error()
    const c=this.decrypt(id,this.data.items[id])
    this.touch()
    return credentials(c.login,c.password)
  }
}
module.exports={Vault,credentials}
