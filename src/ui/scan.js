"use strict";
const SmartScan = (() => {
  const clean = s => s.trim().replace(/[’‘]/g,"'").replace(/\s+/g," ");
  const key = s => clean(s).normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();
  function amount(s) {
    const v = clean(s).replace(/ E$/,"");
    if (!/^(?:[1-9]\d{0,9}|[1-9]\d{0,2}(?: \d{3}){1,3})$/.test(v)) return null;
    const n = Number(v.replaceAll(" ",""));
    return n<=2147483647 ? n : null;
  }
  function parse({kind,reads,recipe=[]}) {
    const records=[];
    const col = i => reads.map(r=>clean(r[i]||""));
    const agree = values => values.find(v=>v && values.filter(x=>x===v).length>=2);
    const price = i => {
      const values=col(i).map(amount).filter(Boolean);
      return agree(values)||(values.length===1?values[0]:null);
    };
    function nameAt(values) {
      const match = agree(values.map(key));
      return values.find(v=>key(v)===match) || values.find(Boolean) || "";
    }
    const titles=recipe.map(v=>v.replace(/ "/g," l'"));
    const target=agree(titles.map(key))?nameAt(titles):"";
    function add(i,j,type,pack=1,extra={}) {
      const name=nameAt(col(i)), value=price(j);
      if(!name||!value||!pack||!/^\p{L}[\p{L}\p{M}\d '().-]{1,118}$/u.test(name))return;
      records.push({name,value,type,pack,stable:col(i).every(v=>key(v)===key(name))&&col(j).every(v=>amount(v)===value),...extra});
    }
    if(kind==="tip"){
      add(0,1,"mean");
      if(price(2)&&price(1)){
        const n=price(2)/price(1);
        if(Number.isInteger(n)&&n>1&&n<=99999)add(0,2,"estimateLot",n);
        else if(records.length) records[0].stable=false;
      }
    } else if(kind==="list"||kind==="sale"){
      for(let i=0;i<(kind==="sale"?10:8);i++){
        if(kind==="sale"){const pack=agree(col(20+i).map(amount));if(pack)add(i*2,i*2+1,"listing",pack)}
        else add(i*2,i*2+1,"mean");
      }
    } else if(kind==="detail"){
      add(0,1,"mean");
      const seen=new Set();
      for(let i=2;i<reads[0].length;i+=2){
        const n=agree(col(i).map(amount));
        if(![1,10,100,1000].includes(n)||seen.has(n))continue;
        seen.add(n);
        add(0,i+1,n===1?"unit":"lot",n,{stable:col(i).every(v=>amount(v)===n)&&col(i+1).every(v=>amount(v)===price(i+1))&&col(0).every(v=>key(v)===key(col(0)[0]))});
      }
    } else if(kind==="crush"){
      const coef=agree(col(1).map(v=>/^\d{1,4}([.,]\d{1,2})? ?%$/.test(v)?parseFloat(v.replace(",",".")):null));
      if(coef>=1&&coef<=4000&&price(2)&&price(3)){
        add(0,2,"destroyed",1,{coef});
        add(0,3,"runes",1,{coef});
      }
    }
    return {records,target,kind};
  }
  return {parse,key,amount};
})();
if(typeof module!=="undefined")module.exports=SmartScan;

function scanPrice(name,server,pack){
  const manual=lastPrices.get(priceKey(name,server));
  const lookup=priceKey(name,server);
  const recent=window.scanHistory?.filter(r=>priceKey(r.name,r.server)===lookup&&["mean","lot","unit"].includes(r.type))||[];
  const size=Number(pack||manual?.packSize||1);
  const latest=recent.find(r=>r.pack===size)||recent.find(r=>r.pack===1);
  const row=recent.find(r=>r.date===latest?.date&&r.pack===latest.pack&&r.type!=="mean")||latest;
  return row&&(!manual||manual.date<row.date)?{price:row.value,packSize:row.pack,date:row.date,type:row.type}:manual;
}

if(typeof document!=="undefined") (()=>{
  const {key,parse,amount}=SmartScan;
  const panel=$("scan-panel"),toast=$("scan-toast");
  const defaults={enabled:true,key:9,visual:true,sound:false,server:""};
  const labels={mean:"Moyenne",estimateLot:"Lot estimé",unit:"Achat unitaire",lot:"Lot HDV",listing:"En vente",destroyed:"Objets détruits",runes:"Runes estimées"};
  const prefs="vibetelier.scan.settings",db="vibetelier.scan.history";
  const load=(k,fallback)=>{try{return JSON.parse(localStorage.getItem(k))??fallback}catch{return fallback}};
  let options={...defaults,...load(prefs,{})}, undo=null, timeout;
  delete options.auto;
  window.scanHistory=load(db,[]);
  const catalogue=Promise.all(["catalogue.json","resources.json"].map(url=>fetch(url).then(r=>r.json()).catch(()=>[]))).then(groups=>{
    const names=new Map();
    for(const entry of groups.flat()){
      const id=key(entry.name);
      if(!names.has(id))names.set(id,[]);
      names.get(id).push(entry);
    }
    return names;
  });
  let equipment=new Map();
  catalogue.then(index=>equipment=index);

  const server=()=>($("craft").open?$("craft-server").value:options.server||activeServer).trim();
  const money=n=>number.format(n)+" K";
  const button=(title,fn)=>{const b=document.createElement("button");b.type="button";b.textContent=title;b.onclick=fn;return b};
  // A modal makes its siblings inert. Keep the actual native resize handle
  // inside the foreground dialog, including nested dialogs.
  const stack=[];
  const front=()=>stack.at(-1)||document.body;
  const syncLayer=()=>{
    const host=front(), grip=$("resize-grip");
    if(grip.parentNode!==host)host.append(grip);
    if(toast.parentNode!==host)host.append(toast);
  };
  const observer=new MutationObserver(changes=>{
    for(const {target:d} of changes){
      const i=stack.indexOf(d);
      if(i>=0)stack.splice(i,1);
      if(d.open)stack.push(d);
    }
    syncLayer();
  });
  document.querySelectorAll("dialog").forEach(d=>observer.observe(d,{attributes:true,attributeFilter:["open"]}));
  let motion;
  function show(text,action,fn,warn=false,record=null,frame=null,force=false){
    clearTimeout(timeout);
    motion?.cancel();
    if(!force&&!options.visual&&(!action||!warn)){toast.hidden=true;return}
    syncLayer();
    const art=document.createElement("span"),copy=document.createElement("span");
    art.className="loot-art";copy.className="loot-copy";
    const index=frame?.previews?.findIndex((_,i)=>frame.previews.length===1||
      frame.reads.some(read=>key(read[2*i]||"")===key(record?.name||"")));
    const preview=frame?.previews?.[index];
    if(record&&preview?.length===9216){
      const raw=atob(preview),canvas=document.createElement("canvas");
      canvas.width=canvas.height=48;
      const ctx=canvas.getContext("2d"),im=ctx.createImageData(48,48);
      for(let i=0,k=0;i<raw.length;i+=3,k+=4){
        im.data[k]=raw.charCodeAt(i);im.data[k+1]=raw.charCodeAt(i+1);im.data[k+2]=raw.charCodeAt(i+2);im.data[k+3]=255;
      }
      ctx.putImageData(im,0,0);art.append(canvas);
    }else if(record)setPicture(art,identify(record.name)?.icon||identify(record.name)?.picture,"◇");
    else art.textContent=warn?"!":"✓";
    const title=document.createElement("strong");
    title.textContent=record?.name||text;copy.append(title);
    if(record){
      const price=document.createElement("span");
      price.textContent=money(record.value)+(warn?" · À vérifier":"");
      copy.append(price);
    }
    toast.replaceChildren(art,copy);
    if(action){
      const b=button("",fn);
      b.innerHTML='<svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.5"/><path d="'+(warn?"M10 6v5m0 3h.01":"M6.5 10l2.4 2.5 4.7-5")+'"/></svg>';
      b.title=action;b.setAttribute("aria-label",action);toast.append(b);
    }
    toast.classList.toggle("warn",warn);
    toast.hidden=false;
    const animate=!matchMedia("(prefers-reduced-motion: reduce)").matches;
    if(animate)motion=toast.animate([{opacity:0,transform:"translateY(6px) scale(.98)"},{opacity:1,transform:"none"}],{duration:145,easing:"ease-out"});
    timeout=setTimeout(()=>{
      if(!animate){toast.hidden=true;return}
      motion=toast.animate([{opacity:1},{opacity:0,transform:"translateY(-3px)"}],{duration:170});
      motion.onfinish=()=>toast.hidden=true;
    },warn?3600:2200);
  }
  function failed(reason,force=false){
    show(reason,null,null,true,null,null,force);
    if(options.sound)window.playScanSound?.(false);
  }
  function flash(el){
    el.classList.remove("scan-lit");void el.offsetWidth;el.classList.add("scan-lit");
  }
  function configure(){
    for(const k of Object.keys(defaults)){
      const el=$("scan-"+k),bool=typeof defaults[k]==="boolean";
      el[bool?"checked":"value"]=options[k];
      el.onchange=()=>{
        options[k]=bool?el.checked:k==="key"?Number(el.value):el.value.trim();
        localStorage.setItem(prefs,JSON.stringify(options));
        if(k==="key"||k==="enabled")configure();
        if(k==="server"){
          if(!editId&&!ingredients.length&&!craftDraft&&!$("cost").value&&!$("gain").value){
            activeServer=options.server;localStorage.setItem("vibetelier.server",activeServer);storeDraft();window.refreshScanMean();
          }
          renderLog()}
      };
    }
    const keyLabel = $("scan-key").selectedOptions[0]?.textContent || "";
    $("scan-help").textContent = options.enabled
      ? "Dans Dofus, affiche un prix ou un bilan puis appuie sur " + keyLabel + ". Le test ne modifie aucun prix."
      : "Scan désactivé. Tu peux tester la lecture dans Dofus sans enregistrer de prix.";
    $("scan-conflict").textContent="";
    send("scan-config",{key:options.enabled?options.key:0});
  }
  for(const k of [9,...Array.from({length:11},(_,i)=>112+i)])$("scan-key").add(new Option(k===9?"Tab":"F"+(k-111),k));
  $("scan-reset").onclick=()=>{options={...defaults,directFillVersion:1};localStorage.removeItem(prefs);configure();renderLog();$("scan-server").value=server();$("scan-conflict").textContent="Réglages rétablis. Prix conservés."};
  $("scan-test").onclick=()=>{panel.close();show("Reviens dans Dofus • test dans 3 s",null,null,false,null,null,true);send("scan-test")};
  $("scan-close").onclick=()=>panel.close();
  $("scan-open").onclick=open;
  function open(){
    $("scan-server").value=server();$("scan-server").disabled=$("craft").open;
    toast.hidden=true;
    renderLog();
    if(!panel.open)panel.showModal();
  }
  const matchesName=(a,b)=>key(a)===key(b);
  function identify(name){
    const hits=equipment.get(key(name))||[];
    if(hits.length===1)return {...hits[0],gear:!!hits[0].icon,known:true};
    if(hits.length>1)return null;
    const ingredient=recipe?.find(v=>matchesName(v.name,name));
    const prior=window.scanHistory.find(v=>matchesName(v.name,name)&&v.verified);
    const itemId=ingredient?.itemId||prior?.itemId;
    return {name:ingredient?.name||prior?.name||name,itemId:itemId||"local:"+key(name),known:!!itemId||!!ingredient};
  }
  const same=(a,b)=>a.type===b.type&&a.pack===b.pack&&matchesName(a.name,b.name)&&matchesName(a.server,b.server);
  function renderLog(){
    const log=$("scan-log");log.replaceChildren();
    if(undo)log.append(button("Annuler le dernier scan",undo));
    for(const row of window.scanHistory.filter(r=>matchesName(r.server,server())).slice(0,100)){
      const line=document.createElement("p");
      line.textContent=row.name+" · "+labels[row.type]+" ×"+row.pack+" · "+money(row.value)+" · "+fullDate.format(row.date)+" · "+row.source+(row.verified===false?" · À vérifier ":" ");
      if(["unit","lot","mean"].includes(row.type))line.append(button("Restaurer",()=>save([{...row,source:"Manuel"}],"restore","")));
      log.append(line);
    }
    if(!log.childElementCount)log.textContent="Aucun prix pour ce serveur.";
  }
  window.refreshScanMean=()=>{
    const el=$("scan-mean");
    const r=window.scanHistory.find(v=>v.type==="mean"&&matchesName(v.name,$("item").value)&&matchesName(v.server,activeServer));
    el.hidden=!r;el.textContent=r?"Prix moyen en jeu · "+money(r.value)+(r.verified===false?" · À vérifier":""):"";
  };
  const scanned=new WeakMap();
  document.addEventListener("input",e=>scanned.delete(e.target),true);
  function updateFields(rows,kind,target){
    const first=rows[0],changes=[];
    let applied;
    function matchingPrice(name,pack){
      const matches=rows.filter(r=>matchesName(r.name,name)&&r.pack===Number(pack));
      return matches.find(r=>["unit","lot"].includes(r.type))||matches.find(r=>r.type==="mean");
    }
    if(!editId&&!pending&&!activeServer&&!$("item").value&&!$("gain").value&&!$("cost").value&&!$("craft").open)activeServer=first.server;
    const set=(el,v)=>{
      if(el.value===String(v))return;
      changes.push([el,el.value,String(v),scanned.get(el),el.closest(".ingredient-row")?.dataset.priceDate,el.title]);el.value=v;scanned.set(el,el.value);flash(el);
    };
    const gear=target?identify(target):["tip","crush"].includes(kind)?identify(first.name):null;
    if(!editId&&!pending&&!$("craft").open&&matchesName(first.server,activeServer)){
      if(gear?.gear&&(!$("item").value.trim()||selected?.itemId&&selected.itemId!==gear.itemId&&!$("cost").value)&&!$("gain").value&&!$("coefficient").value&&!ingredients.length&&!craftDraft){
        selected={name:gear.name,itemId:gear.itemId,icon:safeIcon(gear.icon)};
        $("item").value=selected.name;resetRecipe();requestRecipe();flash($("item"));
      }
      if(kind==="crush"&&matchesName(first.name,$("item").value)&&saleIsEstimated()&&!$("received").value&&itemCount===1){
        const coef=$("coefficient"),gain=$("gain");
        const editable=el=>!el.value||scanned.get(el)===el.value;
        if(editable(coef)||Number(coef.value.replace(",","."))===first.coef){
          if(editable(coef))set(coef,String(first.coef).replace(".",","));
          if(editable(gain))set(gain,rows.find(r=>r.type==="runes").value);
        }
      }
      renderItemField();renderProfit();storeDraft();
    }
    if(!editId&&!pending&&$("craft").open&&matchesName(first.server,$("craft-server").value)){
      const lines=ingredientRows();
      const blanks=lines.filter(row=>{const [n,,p]=row.querySelectorAll("input");return !n.value.trim()&&!p.value});
      if(["detail","tip"].includes(kind)&&!identify(first.name)?.gear&&blanks.length===1&&
        !lines.some(row=>matchesName(row.querySelector("input").value,first.name))){
        set(blanks[0].querySelector("input"),first.name);
      }
      for(const row of lines){
        const [name,,price,pack]=row.querySelectorAll("input");
        if(!rows.some(r=>matchesName(name.value,r.name)))continue;
        const v=scanPrice(name.value,first.server,pack.value);
        if(!v||v.date!==first.date||Number(pack.value)!==v.packSize)continue;
        applied??=matchingPrice(name.value,pack.value);
        set(price,v.price);updatePriceHint(row,v.date);
      }
      if(changes.length){calculateCraft();rememberCraft()}
    }
    // Saved sessions are snapshots. Refresh only the current working copies.
    if(!editId&&!pending){
      function refresh(lines){
        let changed=false;
        const updated=lines.map(line=>{
          const pack=Number(line.packSize||1);
          if(!line.name)return line;
          const value=matchingPrice(line.name,pack);
          if(!value)return line;
          applied??=value;
          changed=true;
          return {...line,unitPrice:value.value,priceDate:value.date};
        });
        return changed?updated:null;
      }
      if(!$("craft").open&&craftDraft?.lines&&matchesName(craftDraft.server||"",first.server)){
        const updated=refresh(craftDraft.lines);
        if(updated)craftDraft={...craftDraft,lines:updated};
      }
      if(matchesName(activeServer,first.server)&&ingredients.length){
        const updated=refresh(ingredients);
        if(updated){
          const total=ingredientCost(updated,itemCount);
          if(total!==null){
            ingredients=updated;$("cost").value=String(total);flash($("cost"));renderProfit();
          }
        }
      }
      storeDraft();
    }
    window.refreshScanMean();
    if(!$("scan-mean").hidden)flash($("scan-mean"));
    return {changes,applied};
  }
  function persist(history){
    try{localStorage.setItem(db,JSON.stringify(history));window.scanHistory=history;return true}
    catch{show("Stockage indisponible • aucun prix modifié",null,null,true);return false}
  }
  function save(records,kind,target,frame=null){
    const date=Math.max(Date.now(),(window.scanHistory[0]?.date||0)+1),before=window.scanHistory,form=structuredClone(draft());
    const rows=records.map(r=>({...r,date,verified:r.verified!==false,itemId:identify(r.name)?.itemId??r.itemId??"local:"+key(r.name)}));
    if(rows.some(r=>!r.itemId)){failed("Objet ambigu");return}
    const first=rows[0];
    if(!persist([...rows,...before]))return;

    const {changes,applied}=updateFields(rows,kind,target),after=JSON.stringify(draft());
    undo=()=>{
      if(!persist(before))return;
      const intact=JSON.stringify(draft())===after;
      for(const [el,v,next,prev,estimate,title]of changes)if(el.isConnected&&el.value===next){
        el.value=v;el.title=title;

        if(prev!==undefined)scanned.set(el,prev);else scanned.delete(el);if(el.closest("#ingredients"))updatePriceHint(el.closest("#ingredients > *"),estimate)}
      if(intact){
        if(!$("craft").open)fillForm(form);
        else{ingredients=form.ingredients;$("cost").value=form.cost;renderProfit()}
        storeDraft();
      }
      if($("craft").open){calculateCraft();rememberCraft()}
      window.refreshScanMean();undo=null;renderLog();show("Mise à jour annulée");
    };
    const shown=applied||rows.find(r=>r.type==="unit"||r.type==="runes")||first;
    show("", "Annuler",undo,!shown.verified,shown,frame);
    if(panel.open)renderLog();
    if(options.sound)window.playScanSound?.(shown.verified);
  }
  async function receiveScan(m){
    if(m.action==="scan-key"){$("scan-conflict").textContent=m.conflict?"Touche déjà réservée sous Windows. Choisis une autre touche.":"";return}
    if(m.action==="scanning"){return}
    if(m.action!=="scan"||(!options.enabled&&!m.test))return;
    if(m.error){
      failed(m.error.startsWith("Aucune zone")?"Affiche un prix dans Dofus et réessaie.":m.error.startsWith("Bilan de")?"Brise un seul type d’objet à la fois.":m.error,m.test);
      return
    }
    equipment=await catalogue;
    const data=parse(m),s=server();
    if(m.test){
      const sample=data.records[0];
      show("Test · "+(sample?sample.name+" · "+money(sample.value):data.target||"Affiche le prix en entier."),null,null,!sample&&!data.target,null,null,true);return
    }
    if(!data.records.length&&!(data.kind==="recipe"&&identify(data.target)?.gear)){failed("Prix illisible");return}
    if(!data.records.length){
      if(!editId&&!$("item").value&&!$("craft").open&&!$("cost").value&&!$("gain").value){
        const item=identify(data.target);selected={itemId:item.itemId,name:item.name,icon:safeIcon(item.icon)};$("item").value=item.name;resetRecipe();renderItemField();requestRecipe();storeDraft();
      }
      show(data.target);return
    }
    const incomplete=data.kind==="detail"&&data.records.length!==m.reads[0].length/2;
    // Resolve OCR variants only when the catalogue has one exact candidate.
    if(data.kind==="tip"&&!data.records[0].stable){
      const hits=new Map();
      for(const [name] of m.reads){
        const item=identify(name);
        if(item?.known)hits.set(item.itemId,item);
      }
      if(hits.size===1&&data.records.length===2&&data.records[0].value*data.records[1].pack===data.records[1].value){
        for(const [i,r] of data.records.entries()){
          r.name=[...hits.values()][0].name;
          r.stable=m.reads.every(col=>amount(col[i+1])===r.value);
        }
      }
    }
    for(const r of data.records){
      let reliable=r.stable;
      const item=identify(r.name);
      const current=ingredients.find(line=>matchesName(line.name,r.name)&&line.packSize===r.pack);
      if(current&&matchesName(activeServer,s)&&(r.value>current.unitPrice*3||current.unitPrice>r.value*3)&&current.unitPrice)reliable=false;
      r.source="OCR";r.server=s;
      const old=window.scanHistory.find(v=>v.verified!==false&&same(v,r));
      if(old&&item?.itemId&&typeof old.itemId==="number"&&old.itemId!==item.itemId)reliable=false;
      const manual=lastPrices.get(priceKey(r.name,s));
      if($("craft").open){
        for(const row of ingredientRows()){
          const [name,,field,pack]=row.querySelectorAll("input");
          const value=numericValue(field);
          if(matchesName(name.value,r.name)&&Number(pack.value)===r.pack&&value&&(value>3*r.value||r.value>3*value))reliable=false;
        }
      }
      if(manual&&manual.packSize===r.pack&&(manual.price>3*r.value||r.value>3*manual.price))reliable=false;
      if(!r.stable||!(item?.gear||item?.known)||old&&(r.value>old.value*3||old.value>r.value*3)||r.value>100000000)reliable=false;
      if(item)r.name=item.name;
      r.verified=reliable&&!incomplete;

    }
    if(data.target&&!identify(data.target)?.gear)data.target="";
    if(data.kind==="crush"&&data.records.some(r=>!r.verified))data.records.forEach(r=>r.verified=false);
    save(data.records,data.kind,data.target,m);
  }
  window.receiveSmartScan=receiveScan;
  configure();window.refreshScanMean();
})();



