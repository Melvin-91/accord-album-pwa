// Shared Accord interaction primitives. Keep this source identical in Album and Scout.
export function suiteFeedback(element,message,state="info"){
 if(!element)return;
 element.classList.add("suite-feedback");
 element.dataset.feedbackState=state;
 element.classList.toggle("error",state==="error");
 element.setAttribute("role",state==="error"?"alert":"status");
 element.setAttribute("aria-live",state==="error"?"assertive":"polite");
 element.textContent=String(message??"");
 element.hidden=!element.textContent;
}
export function suiteSyncState(element,state){
 if(!element)return;
 const labels={local:"Sul dispositivo",pending:"Da sincronizzare",working:"Sincronizzazione…",ready:"Sincronizzato",offline:"Offline",error:"Da verificare",unconfigured:"Da collegare",monitor:"Monitor attivo",operation:"Operazione in corso…",done:"Operazione completata"};
 element.dataset.syncState=state;
 element.textContent=labels[state]||labels.local;
 element.setAttribute("role","status");
 element.setAttribute("aria-live","polite");
}
// Each modal owns one layer of dimming. Keep underlying dialogs open and restore their backdrop on close.
const coveredDialogs=new WeakMap();
function showSuiteModal(dialog,doc){
 const parents=[...doc.querySelectorAll("dialog[open]")].filter(d=>d!==dialog);
 for(const parent of parents){coveredDialogs.set(parent,(coveredDialogs.get(parent)||0)+1);parent.dataset.suiteCovered="true"}
 const restore=()=>{for(const parent of parents){const count=(coveredDialogs.get(parent)||1)-1;if(count>0)coveredDialogs.set(parent,count);else{coveredDialogs.delete(parent);delete parent.dataset.suiteCovered}}};
 dialog.addEventListener("close",restore,{once:true});
 try{dialog.showModal()}catch(error){dialog.removeEventListener("close",restore);restore();throw error}
}
export function suiteInformation(title,content,{document:doc=document,dialog=null,returnFocus=doc.activeElement}={}){
 const owned=!dialog;if(!dialog)dialog=doc.createElement("dialog");
 if(dialog.open)throw Error("Finestra già aperta.");
 dialog.classList.remove("suite-confirm");dialog.classList.add("suite-panel","suite-information");
 dialog.setAttribute("aria-label",title);
 const heading=doc.createElement("div");heading.className="dialog-heading";
 const label=doc.createElement("h2");label.textContent=title;
 const close=doc.createElement("button");close.type="button";close.setAttribute("aria-label","Chiudi");close.dataset.commandIcon="close";
 close.addEventListener("click",()=>dialog.close());
 heading.append(label,close);
 const body=doc.createElement("div");body.className="suite-panel-body";body.append(...content);
 dialog.replaceChildren(heading,body);if(owned)doc.body.append(dialog);
 return new Promise((resolve,reject)=>{
  const finish=()=>{if(owned)dialog.remove();resolve();doc.defaultView?.requestAnimationFrame(()=>{if(returnFocus?.isConnected&&!returnFocus.disabled&&(!doc.querySelector("dialog[open]")||returnFocus.closest("dialog[open]")))returnFocus.focus({preventScroll:true})})};
  dialog.addEventListener("close",finish,{once:true});
  try{showSuiteModal(dialog,doc)}catch(error){dialog.removeEventListener("close",finish);if(owned)dialog.remove();reject(error)}
 });
}
export function suiteConfirm(message,{title="Conferma operazione",accept="Conferma",cancel="Annulla",document:doc=document}={}){
 return new Promise(resolve=>{
  const dialog=doc.createElement("dialog");dialog.className="suite-confirm";
  const heading=doc.createElement("h2");heading.textContent=title;dialog.setAttribute("aria-label",title);
  const body=doc.createElement("p");body.textContent=message;
  const footer=doc.createElement("form");footer.method="dialog";footer.className="suite-confirm-actions";
  for(const [value,label] of [["cancel",cancel],["accept",accept]]){
   const b=doc.createElement("button");b.type="submit";b.value=value;b.textContent=label;b.className=value==="cancel"?"secondary":"primary-action";b.dataset.commandIcon=value==="cancel"?"close":"check";if(value==="cancel")b.autofocus=true;footer.append(b);
  }
  dialog.append(heading,body,footer);doc.body.append(dialog);dialog.returnValue="cancel";
  dialog.addEventListener("close",()=>{const accepted=dialog.returnValue==="accept";dialog.remove();resolve(accepted)},{once:true});
  try{showSuiteModal(dialog,doc)}catch{dialog.remove();resolve(false)}
 });
}
export function installSuiteUpdate({button,notice=button,script,scope,activation,busy=()=>false,validate=()=>{},feedback=()=>{},runtime=window,timeout=15000}){
 const doc=runtime.document,nav=runtime.navigator,sw=nav.serviceWorker;
 if(!button||!sw)return;
 let reg,dialog,phase="idle",timer,listener,checking=false,attemptController,attempted=false;
 const status=doc.createElement("span");status.className="suite-update-sr";status.setAttribute("role","status");status.setAttribute("aria-live","polite");button.after(status);
 const lateActivation=()=>attempted&&sw.controller&&sw.controller!==attemptController;
 const ready=()=>{const available=Boolean(reg?.waiting&&sw.controller)||Boolean(lateActivation());if(available){notice.hidden=false;status.textContent="Nuova versione disponibile";}else if(phase==="idle"){notice.hidden=true;status.textContent="";}};
 const cleanup=()=>{if(timer)runtime.clearTimeout(timer);timer=null;if(listener)sw.removeEventListener("controllerchange",listener);listener=null;};
 const display=(state,text)=>{
  phase=state;
  if(!dialog){dialog=doc.createElement("dialog");dialog.className="suite-confirm suite-update-dialog";dialog.setAttribute("aria-label","Aggiorna app");doc.body.append(dialog);dialog.addEventListener("cancel",e=>{if(phase==="working")e.preventDefault()});dialog.addEventListener("close",()=>{if(phase!=="working"){phase="idle";dialog.remove();dialog=null;}});}
  dialog.replaceChildren();dialog.dataset.updateState=state;
  const title=doc.createElement("h2");title.textContent=state==="working"?"Aggiornamento in corso":state==="error"?"Aggiornamento non completato":"Aggiorna app";
  const body=doc.createElement("p");suiteFeedback(body,text,state==="error"?"error":state==="working"?"working":"info");
  const footer=doc.createElement("div");footer.className="suite-confirm-actions";
  const add=(name,label,fn,secondary=false)=>{const b=doc.createElement("button");b.type="button";b.dataset.updateAction=name;b.dataset.commandIcon=name==="cancel"?"clock":state==="error"?"retry":"sync";b.textContent=label;b.className=secondary?"secondary":"primary-action";b.onclick=fn;footer.append(b);};
  if(state!=="working"){add("cancel","Più tardi",()=>dialog.close(),true);add("apply",state==="error"?"Riprova":"Aggiorna ora",apply);}
  dialog.append(title,body,footer);if(!dialog.open)showSuiteModal(dialog,doc);
 };
 function restart(){cleanup();try{runtime.sessionStorage.setItem("accord-suite:update-restarted","1")}catch{}runtime.location.reload()}
 const fail=message=>{cleanup();button.disabled=false;display("error",message);};
 async function apply(){
  if(phase==="working")return;
  if(busy()||[...doc.querySelectorAll("dialog[open]")].some(d=>d!==dialog)){fail("Attendi la conclusione dell’operazione prima di aggiornare.");return}
  try{validate()}catch{fail("Non è possibile aggiornare ora. Chiudi e riapri l’app, poi riprova.");return}
  if(nav.onLine===false){fail("Connessione assente. Ricollegati a Internet e riprova.");return}
  if(lateActivation()){restart();return}
  if(!reg?.waiting){fail("La nuova versione non è ancora pronta. Riprova tra poco.");void check();return}
  display("working","Preparazione della nuova versione. Non chiudere l’app.");button.disabled=true;
  attempted=true;attemptController=sw.controller;
  listener=restart;
  sw.addEventListener("controllerchange",listener,{once:true});
  timer=runtime.setTimeout(()=>fail("L’aggiornamento richiede più tempo del previsto. Riprova oppure riapri l’app."),timeout);
  try{reg.waiting.postMessage({type:activation})}catch{fail("Impossibile aggiornare. Riprova.")}
 }
 const check=async()=>{if(!reg||doc.hidden||checking||phase==="working")return;checking=true;try{ready();await reg.update();ready()}catch{if(!reg.waiting)status.textContent="Controllo aggiornamenti non disponibile."}finally{checking=false}};
 button.addEventListener("click",()=>{if(phase==="working")return;if(busy()){feedback("Attendi la conclusione dell’operazione prima di aggiornare.","info");return}if(!reg?.waiting&&!lateActivation()){void check();return}display("confirm","I dati salvati restano. Le modifiche non ancora salvate verranno perse.")});
 sw.register(script,{...(scope?{scope}:{}),updateViaCache:"none"}).then(r=>{reg=r;const watch=worker=>worker?.addEventListener("statechange",ready);watch(reg.installing);reg.addEventListener("updatefound",()=>watch(reg.installing));ready();void check();for(const event of ["pageshow","focus","online"])runtime.addEventListener(event,check);doc.addEventListener("visibilitychange",check);runtime.setInterval(check,60000);try{if(runtime.sessionStorage.getItem("accord-suite:update-restarted")==="1"){runtime.sessionStorage.removeItem("accord-suite:update-restarted");feedback("App aggiornata.","success")}}catch{}}).catch(()=>feedback("Controllo aggiornamenti non disponibile. Riprova riaprendo l’app.","error"));
}
