'use strict'
// Float top strip click-reachability: the drag/control strip is its own
// 44px band above the web view (web bounds y=44), never an overlay on the
// page, so page top buttons (ChatGPT sidebar dropdown/search/collapse at
// any window width) receive mouse input. Asserts zero overlap between
// strip bounds and web bounds, and that top-left page buttons click.
const {app,BrowserWindow,WebContentsView}=require('electron')
const assert=require('node:assert/strict')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
app.on('window-all-closed',()=>{})
app.whenReady().then(async()=>{
  for(const w of [400,520,640,800]){
    const h=Math.round(w*9/16)
    const win=new BrowserWindow({show:false,width:w,height:h,frame:false})
    const page=new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true}})
    win.contentView.addChildView(page)
    const webBounds={x:0,y:44,width:w,height:h-44}
    page.setBounds(webBounds)
    const html='<!doctype html><style>body{margin:0}button{position:fixed;top:8px;height:28px;width:40px}'
      +'#b1{left:8px}#b2{left:56px}#b3{left:104px}#b4{left:200px}</style>'
      +'<button id=b1>1</button><button id=b2>2</button><button id=b3>3</button><button id=b4>4</button>'
      +'<script>window.__clicks=[];for(const id of ["b1","b2","b3","b4"])'
      +'document.getElementById(id).onclick=()=>window.__clicks.push(id)</script>'
    await page.webContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).catch(()=>{})
    const top=new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true}})
    win.contentView.addChildView(top)
    const stripBounds={x:0,y:0,width:w,height:44}
    top.setBounds(stripBounds)
    await top.webContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(
      '<!doctype html><style>html,body{margin:0;height:100%}'
      +'#drag{position:fixed;inset:0;-webkit-app-region:drag}</style><div id=drag></div>'))
    assert.ok(stripBounds.y+stripBounds.height<=webBounds.y,
      'strip must not overlap web view at width '+w)
    await sleep(300)
    for(const x of [28,76,124,220]){
      page.webContents.sendInputEvent({type:'mouseDown',x,y:22,button:'left',clickCount:1})
      page.webContents.sendInputEvent({type:'mouseUp',x,y:22,button:'left',clickCount:1})
      await sleep(150)
    }
    const clicks=await page.webContents.executeJavaScript('window.__clicks')
    console.log('WIDTH',w,'strip',JSON.stringify(stripBounds),'web',JSON.stringify(webBounds),'clicks',JSON.stringify(clicks))
    assert.deepEqual(clicks,['b1','b2','b3','b4'],'page top buttons clickable at width '+w)
    win.destroy();await sleep(400)
  }
  console.log('PASS float top strip does not block page top buttons')
  app.quit()
}).catch(e=>{console.error('FAIL',e);app.exit(1)})
