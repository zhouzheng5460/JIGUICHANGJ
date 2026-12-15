/** Verify: open-frame cage, door swing direction, frame-driven beams. */
import { chromium } from "playwright-core";
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://127.0.0.1:5200/";
const slots = Array.from({ length: 12 }, (_, i) => ({ id: `slot-${i+1}`, name:`板卡槽 ${i+1}`, position:{row:0,col:i}, width_fraction:1/12, height_units:1, mountKind:"bay" }));
const layout = {
  version:"26.9.0", name:"HD round3",
  racks:[{ id:"r1", name:"HD", height:74, width:19, width_mm:815, height_mm:2200,
    door_type:"double", desc_units:false, show_rear:true, form_factor:"hd", starting_unit:1,
    position:0, depth_mm:753,
    devices:[
      { id:"frame1", device_type:"hd-frame-12u-bay", position:6, face:"front", ports:[], auto_created:false },
      { id:"card1", device_type:"hd-card-16ch", position:0, face:"front", ports:[], container_id:"frame1", slot_id:"slot-1", auto_created:false },
      { id:"frame2", device_type:"hd-frame-12u-bay", position:6+12*6+2*6, face:"front", ports:[], auto_created:false },
    ]}],
  device_types:[
    { slug:"hd-frame-12u-bay", model:"HD 12U 板卡坞", u_height:12, category:"shelf", subdevice_role:"parent", is_full_depth:false, colour:"#4a7a8a", slots },
    { slug:"hd-card-16ch", model:"16 通道板卡", u_height:2, category:"other", subdevice_role:"child", is_full_depth:false, colour:"#3a6a8a", custom_fields:{hdLightCount:18} },
  ],
  settings:{display_mode:"label",show_labels_on_images:false},
  metadata:{id:"3f2504e0-4f89-11d3-9a0c-0305e82c3304",name:"HD round3",schema_version:"1.1"},
};
const ws={schemaVersion:2,activeId:"r3",openTabs:["r3"],library:{r3:{name:"HD round3",updatedAt:new Date().toISOString(),changesSinceExport:0,hasEverExported:false,lastExportedAt:null,writeFailed:false,storageMode:"browser"}}};
const browser=await chromium.launch({executablePath:EDGE,headless:true,args:["--no-sandbox"]});
const page=await browser.newPage({viewport:{width:1600,height:1000}});
page.setDefaultTimeout(3000);
const errors=[]; page.on("console",m=>{if(m.type()==="error")errors.push(m.text())}); page.on("pageerror",e=>errors.push("PAGEERROR: "+e.message));
await page.addInitScript(({ws,body})=>{localStorage.setItem("Rackula:workspace",JSON.stringify(ws));localStorage.setItem("Rackula:layout:r3",JSON.stringify({layout:body}))},{ws,body:layout});
await page.goto(URL,{waitUntil:"domcontentloaded",timeout:30000}); await page.waitForTimeout(1200);
const toggle=page.locator('button:has-text("3D"), [aria-label*="3D"]'); if(await toggle.count()){await toggle.first().click();await page.waitForTimeout(2200);}
const result=await page.evaluate(()=>{
  const c=window.__rack3d; if(!c) return {noController:true};
  const r=c.racks?.[0]; if(!r) return {noRack:true};
  let meshes=0; r.group.traverse(o=>{if(o.isMesh)meshes++});
  // door swing test: open all doors and read rotation signs
  const doors=r.doors??[];
  const before=doors.map(d=>d.pivot.rotation.y);
  doors.forEach(d=>{d.target=d.openAngle});
  return { meshes, doorCount:doors.length, doorOpenAngles:doors.map(d=>+d.openAngle.toFixed(2)), doorBefore:before.map(v=>+v.toFixed(2)), boardLights:r.boardLights?.size??0 };
});
console.log(JSON.stringify({...result,errors:errors.slice(0,8)},null,2));
await browser.close();
