'use strict'
const fs=require('node:fs'),path=require('node:path')
const {randomBytes}=require('node:crypto')
function credentials(login,password){
  if(typeof login!=='string'||!login.trim()||login.length>320||typeof password!=='string'||!password||password.length>1024||/[\r\n\0]/.test(login+password))throw Error()
  return {login:login.trim(),password}
}
// No master password: credentials are encrypted only with Electron
// safeStorage (Windows DPAPI, bound to the current Windows user).
class Vault{
  constructor(home,safe){
    this.safe=safe
    this.file=path.join(home,'vault-v2.bin')
    this.data=null
    // Retire the old master-password vault: rename it aside untouched,
    // never read it again. Runs once on startup after the upgrade.
    const legacy=path.join(home,'vault-v1.bin')
    if(fs.existsSync(legacy)){
      let backup=legacy+'.bak-20261223-取消密码前'
      if(fs.existsSync(backup))backup=legacy+'.bak-'+Date.now()
      try{fs.renameSync(legacy,backup)}catch{}
    }
  }
  load(){
    if(this.data)return this.data
    if(!this.safe.isEncryptionAvailable())throw Error()
    if(!fs.existsSync(this.file))return this.data={version:2,items:{},sites:{},never:{}}
    const data=JSON.parse(this.safe.decryptString(fs.readFileSync(this.file)))
    if(data.version!==2||typeof data.items!=='object'||!data.items)throw Error()
    data.sites=data.sites||{};data.never=data.never||{};return this.data=data
  }
  state(){
    let saved=[]
    try{saved=Object.keys(this.load().items)}catch{}
    return {available:this.safe.isEncryptionAvailable(),saved}
  }
  commit(data){
    const tmp=this.file+'.'+randomBytes(8).toString('hex')+'.tmp'
    const ciphertext=this.safe.encryptString(JSON.stringify(data))
    fs.writeFileSync(tmp,ciphertext,{flag:'wx',mode:0o600,flush:true})
    fs.renameSync(tmp,this.file)
    this.data=data
  }
  save(id,input){
    const item=credentials(input.login,input.password)
    const data=this.load()
    this.commit({...data,version:2,items:{...data.items,[id]:item}})
  }
  remove(id){
    const data=this.load()
    const items={...data.items}
    delete items[id]
    this.commit({...data,version:2,items})
  }
  loginHint(id){
    return this.load().items[id]?.login||''
  }
  // Sites hold one credential per (origin, login); older vaults stored a
  // single object per origin, read both shapes.
  siteAccounts(id,origin){
    const entry=this.load().sites[id]?.[origin]
    if(!entry)return []
    return Array.isArray(entry)?entry:[entry]
  }
  siteList(id){
    const sites=this.load().sites[id]||{}
    return Object.entries(sites).flatMap(([origin,entry])=>
      (Array.isArray(entry)?entry:[entry]).map(c=>({origin,login:c.login,updated:c.updated||0})))
  }
  siteGet(id,origin,login){
    const list=this.siteAccounts(id,origin)
    return (login?list.find(c=>c.login===login):list[0])||null
  }
  siteNever(id,origin){return (this.load().never[id]||[]).includes(origin)}
  siteSave(id,origin,input){
    const item=credentials(input.login,input.password),data=this.load()
    const mine={...(data.sites[id]||{})}
    const list=(Array.isArray(mine[origin])?mine[origin]:mine[origin]?[mine[origin]]:[])
      .filter(c=>c.login!==item.login)
    mine[origin]=[{...item,updated:Date.now()},...list]
    const never={...data.never,[id]:(data.never[id]||[]).filter(x=>x!==origin)}
    this.commit({...data,version:2,sites:{...data.sites,[id]:mine},never})
  }
  siteRemove(id,origin,login){
    const data=this.load(),mine={...(data.sites[id]||{})}
    const list=(Array.isArray(mine[origin])?mine[origin]:mine[origin]?[mine[origin]]:[])
      .filter(c=>login&&c.login!==login)
    if(list.length)mine[origin]=list;else delete mine[origin]
    this.commit({...data,version:2,sites:{...data.sites,[id]:mine}})
  }
  siteSetNever(id,origin){
    const data=this.load()
    const never={...data.never,[id]:[...new Set([...(data.never[id]||[]),origin])]}
    this.commit({...data,version:2,never})
  }
  use(id){
    const c=this.load().items[id]
    if(!c)throw Error()
    return credentials(c.login,c.password)
  }
}
module.exports={Vault,credentials}
