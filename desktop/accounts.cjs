'use strict'
const {DatabaseSync}=require('node:sqlite')
const {randomUUID}=require('node:crypto')
const fs=require('node:fs'),path=require('node:path')
class Accounts{
  constructor(home){
    this.db=new DatabaseSync(path.join(home,'accounts-v2.sqlite3'))
    this.db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS accounts (
        uuid TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, partition TEXT UNIQUE NOT NULL,
        alias TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, snapshot TEXT NOT NULL DEFAULT '{}',
        avatar TEXT, lastActivity INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS migration(version INTEGER PRIMARY KEY);`)
    const cols=this.db.prepare('PRAGMA table_info(accounts)').all().map(c=>c.name)
    if(!cols.includes('fileWhitelist'))this.db.exec("ALTER TABLE accounts ADD COLUMN fileWhitelist TEXT NOT NULL DEFAULT '[]'")
    if(!cols.includes('pending'))this.db.exec("ALTER TABLE accounts ADD COLUMN pending INTEGER NOT NULL DEFAULT 0")
    if(!cols.includes('type'))this.db.exec("ALTER TABLE accounts ADD COLUMN type TEXT NOT NULL DEFAULT 'muse'")
    if(!this.db.prepare('SELECT 1 FROM migration WHERE version=1').get())this.importLegacy(home)
    // 备注名功能已取消:旧 alias 数据清掉,名称只来自 Muse 名字。
    this.db.exec("UPDATE accounts SET alias='' WHERE alias<>''")
  }
  importLegacy(home){
    const legacy=path.join(home,'manual.sqlite3'), file=path.join(home,'usage.json')
    let rows=[],usage={}
    if(fs.existsSync(legacy)){
      const old=new DatabaseSync(legacy,{readOnly:true})
      try{
        if(old.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='members'").get())
          rows=old.prepare('SELECT id,alias FROM members ORDER BY rowid').all()
      }finally{old.close()}
    }
    if(fs.existsSync(file))usage=JSON.parse(fs.readFileSync(file,'utf8'))
    if(!usage||typeof usage!=='object'||Array.isArray(usage))throw Error('Invalid snapshot')
    const codes=new Map(rows.map(m=>[m.id,'']))
    if(!codes.has('MAIN'))codes.set('MAIN','')
    if(!rows.length)codes.set('B','')
    for(const code of Object.keys(usage))if(!codes.has(code)&&/^[A-Z]$/.test(code))codes.set(code,'')
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const insert=this.db.prepare('INSERT INTO accounts(uuid,code,partition,alias,snapshot) VALUES(?,?,?,?,?)')
      for(const [code,label] of codes){
        if(!/^(MAIN|[A-Z])$/.test(code))throw Error('Unrecognized legacy partition')
        const data=usage[code]||{}
        insert.run(randomUUID(),code,'persist:workspace-'+code.toLowerCase(),label,JSON.stringify(data))
      }
      this.db.exec('INSERT INTO migration VALUES(1); COMMIT')
    }catch(e){this.db.exec('ROLLBACK');throw e}
  }
  list(){
    return this.db.prepare("SELECT uuid AS id,code,partition,hidden,snapshot,avatar,lastActivity,fileWhitelist,pending,type FROM accounts ORDER BY code='MAIN' DESC,rowid").all()
      .map(m=>({...m,main:m.code==='MAIN',snapshot:JSON.parse(m.snapshot),fileWhitelist:JSON.parse(m.fileWhitelist||'[]')}))
  }
  add(type='muse'){
    if(!['muse','chatgpt','gemini'].includes(type))throw Error('Invalid type')
    const all=this.list()
    if(all.filter(m=>!m.hidden).length>=10)throw Error('Limit')
    const id=randomUUID(),n=all.length
    const code=Array.from('BCDEFGHIJKLMNOPQRSTUVWXYZ').find(c=>!all.some(m=>m.code===c))||'M-'+(n+1)
    this.db.prepare('INSERT INTO accounts(uuid,code,partition,alias,pending,type) VALUES(?,?,?,?,1,?)')
      .run(id,code,'persist:workspace-'+id,'',type)
    return this.list().find(m=>m.id===id)
  }
  // Empty = never logged in: no identity in snapshot, no avatar/activity.
  // No remark name exists to mark a prepared account, so any such
  // non-main account is empty; logged-in accounts are never removed.
  isEmpty(m){
    if(m.main)return false
    const q=m.snapshot||{}
    return !(q.email||q.name||q.state==='已登录'||m.avatar||m.lastActivity||q.at)
  }
  removeEmpty(m){
    if(!this.isEmpty(m))return false
    this.db.prepare('DELETE FROM accounts WHERE uuid=?').run(m.id)
    return true
  }
  cleanupEmpty(){
    const removed=[]
    for(const m of this.list())if(!m.hidden&&this.removeEmpty(m))removed.push(m.id)
    return removed
  }
  setWhitelist(m,list){
    if(!Array.isArray(list)||list.length>50)throw Error('Invalid whitelist')
    const clean=[...new Set(list.map(x=>{if(typeof x!=='string'||!x.trim()||x.length>1024)throw Error('Invalid path');return x.trim()}))]
    this.db.prepare('UPDATE accounts SET fileWhitelist=? WHERE uuid=?').run(JSON.stringify(clean),m.id)
    m.fileWhitelist=clean;return clean
  }
  hide(m,hidden){
    if(m.main||(!hidden&&this.list().filter(m=>!m.hidden).length>=10))throw Error('Invalid')
    this.db.prepare('UPDATE accounts SET hidden=? WHERE uuid=?').run(+hidden,m.id)
    m.hidden=+hidden
  }
  activity(m,now){
    if(now-m.lastActivity<30000)return
    this.db.prepare('UPDATE accounts SET lastActivity=? WHERE uuid=?').run(now,m.id)
    m.lastActivity=now
  }
  save(m,q,avatar=m.avatar){
    if(m.pending&&(q.email||q.name||q.state==='已登录'||q.at)){
      this.db.prepare('UPDATE accounts SET pending=0 WHERE uuid=?').run(m.id);m.pending=0
    }
    const json=JSON.stringify(q),diff=avatar!==m.avatar
    if(!diff&&JSON.stringify(m.snapshot)===json)return false
    if(diff)this.db.prepare('UPDATE accounts SET snapshot=?,avatar=? WHERE uuid=?').run(json,avatar,m.id)
    else this.db.prepare('UPDATE accounts SET snapshot=? WHERE uuid=?').run(json,m.id)
    m.snapshot=q;m.avatar=avatar
    return true
  }
  close(){this.db.close()}
}
module.exports={Accounts}
