// 在独立 DOM 中挂载生产包，不连接真实 PC 或发送业务数据。
import { createRequire } from 'node:module'
const { JSDOM } = createRequire(import.meta.url)(process.env.JSDOM_PATH || 'jsdom')
import {readdirSync} from 'node:fs'
import assert from 'node:assert/strict'
const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {url:'http://localhost/?mode=app&api=http://localhost:8090',pretendToBeVisual:true})
const w=dom.window
for (const key of ['NodeFilter','Text','DocumentFragment','EventTarget','CustomEvent','SVGSVGElement','HTMLButtonElement','HTMLFormElement','XMLSerializer','window','localStorage','Event','document','navigator','Node','HTMLElement','HTMLCanvasElement','customElements','MutationObserver','Element','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','location','CSS','Image','SVGElement','HTMLVideoElement','HTMLImageElement','DOMParser','DOMRect','HTMLInputElement','Document','ShadowRoot','HTMLDialogElement']) Object.defineProperty(globalThis,key,{value:w[key],configurable:true})
Object.defineProperty(w,'crypto',{value:globalThis.crypto})
w.matchMedia=globalThis.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}})
globalThis.ResizeObserver=w.ResizeObserver=globalThis.IntersectionObserver=w.IntersectionObserver=class {observe(){}disconnect(){}unobserve(){}}
w.HTMLCanvasElement.prototype.getContext=()=>null
w.HTMLElement.prototype.scrollIntoView=()=>{}
w.Element.prototype.getAnimations=()=>[]
w.Element.prototype.animate=()=>({finished:Promise.resolve(),cancel(){},play(){}})
w.HTMLElement.prototype.showPopover=()=>{}
w.HTMLElement.prototype.hidePopover=()=>{}
const proto=Object.getPrototypeOf(document.createElement('dialog'))
proto.showModal=function(){this.setAttribute('open','')}
proto.close=function(){this.removeAttribute('open')}
let stream,acks=0
const device='owner-test'
localStorage.setItem('cl_proto_device_id_v32',device)
let decision
const choices=[]
w.EventSource=globalThis.EventSource=class extends w.EventTarget{constructor(){super();stream=this}close(){}}
globalThis.fetch=w.fetch=async (url,options)=>{
 const s=String(url)
 if(s.endsWith('/ack')){
   const request=JSON.parse(options.body)
   if(!request.chosen_option){acks++;throw Error('offline')}
   assert.equal(request.device_id,device)
   assert.equal(request.task_id,decision.id)
   choices.push(request.chosen_option)
   return {ok:true,status:200,json:async()=>({ok:true,dispatch:{...decision,active:request.chosen_option==='transfer',driver_ack:{action:request.action},chosen_option:request.chosen_option}})}
 }
 return {ok:true,status:200,json:async()=>({ok:true,upstream_backend:true,items:[],dispatch:null})}
}
const js=readdirSync('.tmp/cl-apk/dist/assets').find(f=>f.endsWith('.js'))
const wait=(ms=110)=>new Promise(r=>setTimeout(r,ms))
const body=()=>document.body.textContent
const buttons=()=>Array.from(document.querySelectorAll('button'))
const click=async text=>{
 const btn=buttons().find(b=>b.textContent.trim()===text||b.getAttribute('aria-label')===text)
 assert.ok(btn,'找不到按钮 '+text+' '+buttons().map(b=>b.textContent.trim()).join('|'))
 btn.click();await wait()
}
const frame=(data,type='dispatch.pushed')=>stream.dispatchEvent(new w.MessageEvent(type,{data:JSON.stringify({data})}))
const route={ticket_ref:'T1',dispatch_kind:'REROUTE',active:true,from_station:'甲站',to_station:'乙站',reason:'请改道',bay_id:'D12',save_min:7,voucher_yuan:0,spatial_snapshot:{station_name:'乙站',gcj02:[113.836,34.03]}}
const popup=()=>document.querySelector('dialog[open]')
try {
 await import('../.tmp/cl-apk/dist/assets/'+js)
 await wait(500)
 await click('离线演练')
 const guest = buttons().filter(b=>b.textContent.trim()==='车主').at(-1)
 guest.click()
 await wait(450)
 assert.ok(stream,body())
 frame({dispatch:route});await wait();assert.ok(!popup())
 decision={...route,id:101,dispatch_kind:'ARRIVAL_DECISION',target_device_id:device,reason:'设备故障',
  decision_payload:{recommended:'transfer',stay:{wait:14,fastest:[]},transfer:{name:'乙站',drive:5,wait:0,total:5,idle:1,released:1,guided:0,background:0.6,net:1.4,queue:0,risk:'medium'},notice:'模型估算'}}
 frame({...decision,target_device_id:'other'});await wait();assert.ok(!popup())
 for(const [id,label] of [[101,'留在本站等待'],[102,'稍后再看'],[103,'前往推荐站']]){
   decision={...decision,id}
   frame({dispatch:decision});await wait()
   assert.match(popup().textContent,/14 分钟/)
   assert.match(popup().textContent,/1.4 枪/)
   await click(label)
   assert.ok(!popup())
 }
 assert.deepEqual(choices,['stay','dismissed','transfer'])
 assert.match(body(),/导航到推荐站/)
 await click('返回上一页')
 frame({...route,ticket_ref:'T2',dispatch_kind:'OFFPEAK',voucher_yuan:12,reason:'今晚优惠',from_station:'何能超充'});await wait()
 assert.match(popup().textContent,/¥12 充电券/)
 assert.doesNotMatch(popup().textContent,/乙站/)
 await click('查看优惠')
 assert.match(body(),/滑动领取优惠/)
 await click('忽略');assert.equal(acks,1);assert.match(body(),/今晚优惠/)
 await click('返回上一页')
 const reminder={...route,ticket_ref:'T3',dispatch_kind:'RECOMMEND',voucher_yuan:5,reason:'请及时挪车',from_station:'许昌大酒店'}
 frame(reminder);await wait();assert.doesNotMatch(popup().textContent,/充电券|乙站/)
 await click('定位提醒站');assert.match(body(),/许昌大酒店 · D12 枪/)
 await click('返回上一页')
 frame({...reminder,from_station:'未知站',ticket_ref:'T4',spatial_snapshot:{}});await wait()
 await click('查看详情');assert.match(body(),/在高德搜索站名/)
 await click('返回上一页')
 const msg={...reminder,ticket_ref:'T5'}
 frame(msg);await wait();window.__clHandleBack();await wait()
 assert.ok(!popup());frame(msg);await wait();assert.ok(!popup())
 frame({...msg,active:false},'dispatch.updated');await wait();assert.ok(!popup())
 console.log('PASS dispatch: nested, flat, target, zero, coupon, reminder, search, duplicate, return, withdrawal, failed reply')
 assert.equal(acks,1)
 console.log('PASS 定向决策、三类回执、转站地图、历史改道停发、优惠与提醒')
 process.exit(0)
} catch(e) {console.error(e.message,body().slice(0,320),e.stack?.split('\n').slice(-3));process.exit(1)}
