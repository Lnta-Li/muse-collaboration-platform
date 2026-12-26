'use strict'
// Coalesce a title badge, message mount and task completion for the same account.
class AccountAlerts{
 constructor({show,focus,enabled}){
   this.show=show;this.focus=focus;this.enabled=enabled
   this.current=new Map()
 }
 receive(id,kind){
   if(!this.enabled(id))return
   const now=Date.now(),old=this.current.get(id)
   if(old&&now-old.at<6000)return
   this.dismiss(id)
   const entry={at:now}
   this.current.set(id,entry)
   const click=()=>{
     if(this.current.get(id)!==entry)return
     this.dismiss(id)
     this.focus(id)
   }
   try{entry.notification=this.show(id,kind,click)}catch{this.current.delete(id)}
 }
 dismiss(id){
   const entry=this.current.get(id)
   this.current.delete(id)
   try{entry?.notification?.close()}catch{}
 }
 clear(){for(const id of this.current.keys())this.dismiss(id)}
}
module.exports={AccountAlerts}
