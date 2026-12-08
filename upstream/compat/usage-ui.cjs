// Shared local usage views. Values and model labels are inserted as text.
module.exports = function createUsageDashboard({root,language,setMarkup,hostLabel='Antigravity',guideDismissed=false,onDismissGuide,onLanguage,onRefresh,onScope,embedded=false,showHeaderTabs=!embedded,onTabChange=null,themeHost=null,getBounds=null}) {
  setMarkup||=(target,markup)=>{
    const fragment=document.createDocumentFragment(),stack=[fragment];let offset=0;
    const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0'};
    const decode=s=>s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(m,k)=>k[0]==='#'?String.fromCodePoint(parseInt(k.slice(k[1]?.toLowerCase()==='x'?2:1),k[1]?.toLowerCase()==='x'?16:10)):entities[k.toLowerCase()]||m);
    for(let match,token=/<\/?([a-z][\w-]*)(\s[^<>]*?)?\s*\/?\s*>/gi;(match=token.exec(markup));offset=token.lastIndex){
      if(match.index>offset)stack.at(-1).append(document.createTextNode(decode(markup.slice(offset,match.index))));
      const tag=match[1].toLowerCase();
      if(match[0][1]==='/'){if(stack.length>1&&stack.at(-1).localName===tag)stack.pop();continue;}
      const parent=stack.at(-1),isSvg=tag==='svg'||parent.namespaceURI==='http://www.w3.org/2000/svg';
      const el=isSvg?document.createElementNS('http://www.w3.org/2000/svg',tag):document.createElement(tag);
      for(let a,attr=/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g;(a=attr.exec(match[2]||''));){
        if(a[1]==='/'||/^on/i.test(a[1]))continue;
        el.setAttribute(a[1],decode(a[2]??a[3]??a[4]??''));
      }
      parent.append(el);
      if(!/\/\s*>$/.test(match[0])&&tag!=='input')stack.push(el);
    }
    if(offset<markup.length)fragment.append(document.createTextNode(decode(markup.slice(offset))));
    target.replaceChildren(fragment);
  };
  // usage-chart-helpers:start -- pure date-range & label-thinning helpers (unit-tested via marker extraction)
// Pure chart helpers shared by the Usage by model view and unit tests.
const usageChartHelpers=(()=>{
  const addDays=(date,days)=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
  const weekStart=date=>addDays(date,-((new Date(date+'T00:00:00Z').getUTCDay()+6)%7));
  const addMonths=(date,shift)=>{const d=new Date(date.slice(0,7)+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+shift);return d.toISOString().slice(0,10);};
  const isDay=s=>/^\d{4}-\d{2}-\d{2}$/.test(s);
  // Pixel-aware X-axis thinning: find the smallest step k so kept labels
  // (every k-th with collision guard before the last, plus always the last)
  // fit into `available` px.
  const thinXLabels=(widths,available)=>{
    if(!Array.isArray(widths)||!widths.length)return[];
    const budget=Math.max(0,Number(available)||0);
    const total=widths.reduce((a,b)=>a+(Number(b)||0),0);
    if(total<=budget)return widths.map(()=>true);
    const last=widths.length-1;
    for(let k=2;;k++){
      const minGap=Math.max(2,Math.ceil(k/2));
      const keep=widths.map((_,i)=>i===last||(i%k===0&&last-i>=minGap));
      let sum=0;
      for(let i=0;i<widths.length;i++)if(keep[i])sum+=Number(widths[i])||0;
      if(sum<=budget||k>=widths.length)return keep;
    }
  };
  const presetRange=(preset,today)=>{
    if(!isDay(today))return null;
    if(preset==='7d'||preset==='30d'||preset==='90d'){const n=Number(preset.slice(0,-1));return{from:addDays(today,-(n-1)),to:today};}
    if(preset==='thisMonth'){const from=today.slice(0,7)+'-01';return{from,to:today};}
    if(preset==='lastMonth'){const from=addMonths(today,-1),last=addDays(addMonths(from,1),-1);return{from,to:last};}
    return null;
  };
  const clampRange=(range,firstDate,today)=>{
    if(!range||!isDay(range.from||'')||!isDay(range.to||''))return null;
    let from=range.from,to=range.to;
    if(isDay(firstDate||'')&&from<firstDate)from=firstDate;
    if(isDay(today||'')&&to>today)to=today;
    if(from>to)return null;
    return{from,to};
  };
  const chartBuckets=(range,period)=>{
    const out=[];
    if(!range||range.from>range.to)return out;
    const{from,to}=range;
    if(period==='day'){for(let d=from;d<=to;d=addDays(d,1))out.push({from:d,to:d});return out;}
    if(period==='week'){for(let s=weekStart(from);s<=to;s=addDays(s,7))out.push({from:s<from?from:s,to:addDays(s,6)>to?to:addDays(s,6)});return out;}
    for(let m=from.slice(0,7)+'-01';m<=to;m=addMonths(m,1))out.push({from:m<from?from:m,to:add(addMonths(m,1),-1)>to?to:add(addMonths(m,1),-1)});
    return out;
    function add(date,days){return addDays(date,days);}
  };
  const summarizeTooltipModels=(entries,activeModel=null,limit=6)=>{
    const list=Array.isArray(entries)?entries:[];
    if(list.length<=limit+1)return{visible:list,restCount:0,restTotal:0};
    let visible=list.slice(0,limit);
    if(activeModel&&!visible.some(([m])=>m===activeModel)){
      const found=list.find(([m])=>m===activeModel);
      if(found)visible=[...list.slice(0,Math.max(0,limit-1)),found];
    }
    const kept=new Set(visible.map(([m])=>m));
    let restCount=0,restTotal=0;
    for(const [m,r]of list){
      if(!kept.has(m)){restCount++;restTotal+=Number(r?.total)||0;}
    }
    return{visible,restCount,restTotal};
  };
  const placeTooltip=(target,tip,bounds,{gap=10,pad=8,labelGap=20}={})=>{
    const clamp=(v,lo,hi)=>lo>hi?lo:Math.max(lo,Math.min(hi,v));
    const minL=bounds.left+pad,maxL=bounds.right-tip.width-pad;
    const minT=bounds.top+pad,maxT=bounds.bottom-tip.height-pad;
    const spaceRight=bounds.right-target.right-pad;
    const spaceLeft=target.left-bounds.left-pad;
    const centeredTop=clamp(target.top+(target.height-tip.height)/2,minT,maxT);
    if(spaceRight>=tip.width+gap)return{left:target.right+gap,top:centeredTop,side:'right',fits:true,maxVertical:0};
    if(spaceLeft>=tip.width+gap)return{left:target.left-tip.width-gap,top:centeredTop,side:'left',fits:true,maxVertical:0};
    const centeredLeft=clamp(target.left+target.width/2-tip.width/2,minL,maxL);
    const spaceAbove=target.top-bounds.top-pad;
    const belowWithLabel=target.bottom+labelGap;
    const spaceBelowWithLabel=bounds.bottom-belowWithLabel-pad;
    const spaceBelow=bounds.bottom-target.bottom-pad;
    if(spaceAbove>=tip.height+gap)return{left:centeredLeft,top:target.top-tip.height-gap,side:'top',fits:true,maxVertical:0};
    if(spaceBelowWithLabel>=tip.height+gap)return{left:centeredLeft,top:belowWithLabel+gap,side:'bottom',fits:true,maxVertical:0};
    if(spaceBelow>=tip.height+gap)return{left:centeredLeft,top:target.bottom+gap,side:'bottom',fits:true,maxVertical:0};
    const maxVertical=Math.max(0,Math.max(spaceAbove,spaceBelowWithLabel,spaceBelow)-gap);
    if(spaceBelow>spaceAbove&&spaceBelow>=tip.height*0.5)return{left:centeredLeft,top:clamp(target.bottom+gap,minT,maxT),side:'bottom',fits:false,maxVertical};
    return{left:centeredLeft,top:clamp(target.top-tip.height-gap,minT,maxT),side:'top',fits:false,maxVertical};
  };
  const buildSmoothBezierPath=(points,baselineY)=>{
    const list=Array.isArray(points)?points.filter(p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)):[];
    if(!list.length)return{linePath:'',areaPath:'',peak:null};
    const fmt=n=>Number(n.toFixed(2));
    let peak=null;
    for(let i=0;i<list.length;i++){
      const v=Number(list[i].value)||0;
      if(v>0&&(!peak||v>peak.value))peak={index:i,x:list[i].x,y:list[i].y,value:v,label:list[i].label||''};
    }
    if(list.length===1){
      const p=list[0],x1=Math.max(0,p.x-8),x2=p.x+8;
      const linePath=`M ${fmt(x1)} ${fmt(p.y)} L ${fmt(x2)} ${fmt(p.y)}`;
      const areaPath=`${linePath} L ${fmt(x2)} ${fmt(baselineY)} L ${fmt(x1)} ${fmt(baselineY)} Z`;
      return{linePath,areaPath,peak};
    }
    let d=`M ${fmt(list[0].x)} ${fmt(list[0].y)}`;
    for(let i=0;i<list.length-1;i++){
      const p0=list[Math.max(0,i-1)],p1=list[i],p2=list[i+1],p3=list[Math.min(list.length-1,i+2)];
      const minY=Math.min(p1.y,p2.y),maxY=Math.max(p1.y,p2.y);
      const clampY=y=>Math.max(minY,Math.min(maxY,y));
      const cp1x=p1.x+(p2.x-p0.x)/6,cp1y=clampY(p1.y+(p2.y-p0.y)/6);
      const cp2x=p2.x-(p3.x-p1.x)/6,cp2y=clampY(p2.y-(p3.y-p1.y)/6);
      d+=` C ${fmt(cp1x)} ${fmt(cp1y)}, ${fmt(cp2x)} ${fmt(cp2y)}, ${fmt(p2.x)} ${fmt(p2.y)}`;
    }
    const first=list[0],last=list.at(-1);
    const areaPath=`${d} L ${fmt(last.x)} ${fmt(baselineY)} L ${fmt(first.x)} ${fmt(baselineY)} Z`;
    return{linePath:d,areaPath,peak};
  };
  return{addDays,weekStart,addMonths,thinXLabels,presetRange,clampRange,chartBuckets,summarizeTooltipModels,placeTooltip,buildSmoothBezierPath};
})();
  // usage-chart-helpers:end
  // usage-model-tiers:start -- pure tier-merging helpers (unit-tested via marker extraction)
const usageTierHelpers=(()=>{
  const TIER_SUFFIX_RE=/\s*\((n|xhigh|extra-high|extrahigh|extra|high|medium|low|max|thinking|tiered)\)$/i;
  const TIER_MERGE_KEYS=['total','requests','uncached','cacheRead','cacheWrite','output'];
  function baseModelName(name){
    const s=String(name??'').trim();
    const m=s.match(TIER_SUFFIX_RE);
    if(!m)return s;
    const base=s.slice(0,m.index).trimEnd();
    return base||s;
  }
  function tierLabel(canon){
    const m=String(canon??'').match(TIER_SUFFIX_RE);
    if(!m)return String(canon??'');
    const v=m[1].toLowerCase();
    return v==='xhigh'?'XHigh':v==='n'?'N':v[0].toUpperCase()+v.slice(1);
  }
  function mergeModelTiers(rawModels,toCanon,toBase){
    const merged={};let changed=false;
    for(const [rawModel,r]of Object.entries(rawModels||{})){
      const canon=toCanon(rawModel),base=toBase(canon);
      if(base!==rawModel||Object.hasOwn(merged,base))changed=true;
      if(!Object.hasOwn(merged,base)){
        Object.defineProperty(merged,base,{value:{total:0,requests:0,uncached:0,cacheRead:0,cacheWrite:0,output:0,tiers:null},enumerable:true,writable:true,configurable:true});
      }
      const target=merged[base];
      for(const key of TIER_MERGE_KEYS)target[key]+=Number(r?.[key])||0;
      if(base!==canon){
        target.tiers||(target.tiers={});
        const label=tierLabel(canon),tier=target.tiers[label]||(target.tiers[label]={total:0,requests:0,uncached:0,cacheRead:0,cacheWrite:0,output:0});
        for(const key of TIER_MERGE_KEYS)tier[key]+=Number(r?.[key])||0;
      }
    }
    return {merged,changed};
  }
  return{TIER_SUFFIX_RE,TIER_MERGE_KEYS,baseModelName,tierLabel,mergeModelTiers};
})();
const {baseModelName,mergeModelTiers}=usageTierHelpers;
  // usage-model-tiers:end
  let dialog=null,backdrop=null,surface=null,shell=document.createElement('div');
  if(!embedded){
    dialog=document.createElement('dialog');dialog.id='usage-dashboard';dialog.setAttribute('popover','manual');dialog.setAttribute('aria-modal','true');dialog.setAttribute('aria-label',language.language==='zh-TW'?'用量統計':language.language==='zh-CN'?'用量统计':'Token usage');
    dialog.style.cssText='width:min(1040px,calc(100vw - 40px));max-width:none;height:min(840px,calc(100dvh - 40px));max-height:none;box-sizing:border-box;overflow:hidden;visibility:visible;pointer-events:auto;padding:0;border:1px solid var(--pulse-border);border-radius:14px;background:var(--pulse-background);color:var(--pulse-foreground);box-shadow:0 16px 60px var(--pulse-shadow);';
    shell.style.height='100%';dialog.append(shell);root.append(dialog);
    backdrop=document.createElement('style');backdrop.textContent='#usage-dashboard{position:fixed;inset:0;margin:auto}#usage-dashboard::backdrop{background:rgba(0,0,0,.48);pointer-events:auto}:host([data-pulse-theme="light"]) #usage-dashboard::backdrop{background:rgba(15,23,42,.2)}';root.append(backdrop);
    surface=dialog;
  }else{
    surface=document.createElement('div');surface.id='usage-embed';surface.className='usage-embed';
    surface.style.cssText='width:100%;display:block;';
    shell.dataset.embedded='true';
    shell.style.cssText='width:100%;display:block;';
    surface.append(shell);root.append(surface);
  }
  const view=shell.attachShadow({mode:'open'});
  const isActive=()=>!disposed&&(embedded?surface.isConnected&&!root.hidden:dialog.open);
  const themeTarget=()=>themeHost||root.host||surface;
  const cssText=`
    :host{display:block;height:100%;color:var(--pulse-foreground);font:13px/1.5 var(--pulse-font,-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif);font-variant-numeric:tabular-nums}
    *{box-sizing:border-box}button,select{font:inherit;color:inherit}button{cursor:pointer}button,select{border:1px solid var(--pulse-border);background:transparent;border-radius:7px}button{transition:background 140ms ease,transform 120ms cubic-bezier(.23,1,.32,1)}button:active{transform:scale(.97)}button:focus-visible,select:focus-visible{outline:2px solid var(--pulse-accent);outline-offset:3px}button[disabled]{opacity:.35;cursor:default}
    .page{height:100%;display:flex;flex-direction:column;overflow:hidden;background:var(--pulse-background)}
    .page-head{flex:none;padding:16px 24px 0;background:var(--pulse-background);z-index:3}
    .page-body{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;margin-right:4px;padding:0 14px 14px 24px;overflow-y:auto;overflow-x:hidden;scrollbar-gutter:stable}.page-body>*{flex:none}
    .page-body::-webkit-scrollbar,.heat-wrap::-webkit-scrollbar,.chart-wrap::-webkit-scrollbar,.table-wrap::-webkit-scrollbar,.legend::-webkit-scrollbar,.year-menu::-webkit-scrollbar,.tip::-webkit-scrollbar{width:6px;height:6px}
    .page-body::-webkit-scrollbar-button,.heat-wrap::-webkit-scrollbar-button,.chart-wrap::-webkit-scrollbar-button,.table-wrap::-webkit-scrollbar-button,.legend::-webkit-scrollbar-button,.year-menu::-webkit-scrollbar-button,.tip::-webkit-scrollbar-button{display:none;width:0;height:0}
    .page-body::-webkit-scrollbar-track,.heat-wrap::-webkit-scrollbar-track,.chart-wrap::-webkit-scrollbar-track,.table-wrap::-webkit-scrollbar-track,.legend::-webkit-scrollbar-track,.year-menu::-webkit-scrollbar-track,.tip::-webkit-scrollbar-track{background:transparent;margin:6px 0}
    .page-body::-webkit-scrollbar-thumb,.heat-wrap::-webkit-scrollbar-thumb,.chart-wrap::-webkit-scrollbar-thumb,.table-wrap::-webkit-scrollbar-thumb,.legend::-webkit-scrollbar-thumb,.year-menu::-webkit-scrollbar-thumb,.tip::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--pulse-muted) 28%,transparent);border-radius:999px}
    .page-body::-webkit-scrollbar-thumb:hover,.heat-wrap::-webkit-scrollbar-thumb:hover,.chart-wrap::-webkit-scrollbar-thumb:hover,.table-wrap::-webkit-scrollbar-thumb:hover,.legend::-webkit-scrollbar-thumb:hover,.year-menu::-webkit-scrollbar-thumb:hover,.tip::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--pulse-muted) 48%,transparent)}
    .top{display:flex;justify-content:space-between;gap:20px;align-items:flex-start}h1{font-size:19px;letter-spacing:-.4px;line-height:1.25;margin:0 0 3px;font-weight:600}.sub{font-size:12px;color:var(--pulse-muted)}.actions{display:flex;gap:8px;align-items:center}.actions button{display:grid;place-items:center;flex:0 0 32px;width:32px;height:32px;padding:0;line-height:1;border-radius:8px;color:var(--pulse-muted)}.actions button:hover{background:var(--pulse-hover);color:var(--pulse-foreground)}.actions svg{display:block;width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}.locale-label{display:block;min-width:16px;height:16px;line-height:16px;text-align:center;font-size:11px}.live-dot{display:inline-block;width:5px;height:5px;background:var(--pulse-success);border-radius:50%;margin-right:6px}
    .tabs-bar{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;border-bottom:1px solid var(--pulse-separator);margin:10px 0 0}.tabs{display:flex;gap:22px;border-bottom:0;margin:0}.tabs button{border:0;border-radius:0;background:transparent;color:var(--pulse-muted);padding:0 2px 10px;position:relative;font-size:13px}.tabs button[aria-selected=true]{color:var(--pulse-foreground);font-weight:600}.tabs button[aria-selected=true]:after{content:'';position:absolute;height:2px;background:var(--pulse-accent);bottom:-1px;left:0;right:0}
    .totals{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-bottom:1px solid var(--pulse-separator);padding:11px 0;margin-bottom:14px}.metric{padding:0 18px}.metric:first-child{padding-left:0}.metric:last-child{padding-right:0}.metric+.metric{border-left:1px solid var(--pulse-separator)}.metric label{color:var(--pulse-muted);font-size:11px}.value{font-size:20px;letter-spacing:-.6px;line-height:1.2;margin:2px 0 0;font-weight:600}.unit{font-size:11px;color:var(--pulse-muted);margin-left:5px;font-weight:400;letter-spacing:0}
    section[hidden]{display:none}.section-head{display:flex;align-items:center;justify-content:space-between;gap:15px;margin:0 0 10px}h2{font-size:14px;font-weight:600;letter-spacing:-.2px;margin:0}.detail-heading{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 10px}.muted{font-size:11px;color:var(--pulse-muted)}.seg{display:flex;padding:3px;background:var(--pulse-hover);border-radius:8px;gap:2px}.seg button{border:0;padding:4px 12px;border-radius:5px;font-size:11px;color:var(--pulse-muted);transition:color 120ms ease,transform 120ms cubic-bezier(.23,1,.32,1)}.seg button[aria-pressed=true]{background:var(--pulse-card);color:var(--pulse-foreground);font-weight:600;box-shadow:0 1px 3px var(--pulse-shadow)}select{padding:4px 8px;font-size:11px;background:var(--pulse-background)}
    .scope-seg{position:relative;display:inline-grid;grid-template-columns:1fr 1fr;padding:3px;border:1px solid var(--pulse-border);background:var(--pulse-hover);border-radius:9px;gap:0;margin-bottom:6px;flex:none;isolation:isolate}#scope-controls[hidden]{display:none}.scope-thumb{position:absolute;top:3px;bottom:3px;left:3px;width:calc(50% - 3px);border-radius:6px;background:var(--pulse-card);border:1px solid color-mix(in srgb,var(--pulse-accent) 35%,var(--pulse-border));box-shadow:0 1px 3px var(--pulse-shadow);transition:transform 190ms cubic-bezier(.23,1,.32,1);pointer-events:none;z-index:0}.scope-seg[data-active-scope=account] .scope-thumb{transform:translateX(100%)}.scope-seg button{position:relative;z-index:1;background:transparent!important;box-shadow:none!important;padding:4px 12px;font-weight:500;transition:color 150ms ease}.scope-seg button[aria-pressed=true]{color:var(--pulse-foreground);font-weight:600}.page[data-scope-loading=true] .totals,.page[data-scope-loading=true] #overview,.page[data-scope-loading=true] #details{opacity:.62;transition:opacity 120ms ease}
    .heat-wrap{overflow-x:auto;padding:3px 3px 7px}.calendar{min-width:680px}.months{display:grid;margin-left:35px;font-size:11px;color:var(--pulse-muted);margin-bottom:7px}.months span{white-space:nowrap}.heat-row{display:flex;gap:9px}.weekdays{display:grid;grid-template-rows:repeat(7,1fr);width:26px;flex:none;font-size:11px;color:var(--pulse-muted)}.heat{display:grid;grid-auto-flow:column;grid-template-rows:repeat(7,1fr);gap:3px;width:100%}.heat button{border:1px solid color-mix(in srgb,var(--pulse-separator) 85%,transparent);border-radius:3px;padding:0;min-width:0;aspect-ratio:1;background:var(--pulse-control);outline-offset:1px}.heat button[data-level="1"],.swatch[data-level="1"]{background:color-mix(in srgb,var(--pulse-accent) 28%,var(--pulse-control));border-color:transparent}.heat button[data-level="2"],.swatch[data-level="2"]{background:color-mix(in srgb,var(--pulse-accent) 52%,var(--pulse-control));border-color:transparent}.heat button[data-level="3"],.swatch[data-level="3"]{background:color-mix(in srgb,var(--pulse-accent) 76%,var(--pulse-control));border-color:transparent}.heat button[data-level="4"],.swatch[data-level="4"]{background:var(--pulse-accent);border-color:transparent}.heat button.future{opacity:.3;cursor:default}.heat.week{grid-template-columns:repeat(26,minmax(0,1fr))!important;grid-template-rows:repeat(2,1fr);grid-auto-flow:row}.week button{max-height:28px;aspect-ratio:1}.heat-footer{display:flex;justify-content:space-between;align-items:center;gap:16px;margin:8px 0 16px;font-size:11px;color:var(--pulse-muted)}.scale{display:flex;align-items:center;gap:4px}.swatch{width:11px;height:11px;border-radius:3px;border:1px solid color-mix(in srgb,var(--pulse-separator) 85%,transparent);background:var(--pulse-control)}.selected{padding:12px 0 0;border-top:1px solid var(--pulse-separator);display:flex;justify-content:space-between;gap:16px;align-items:center}.selected button{border:0;color:var(--pulse-accent);font-size:12px;font-weight:550;padding:5px 8px}.selected button:hover{background:var(--pulse-hover)}.selected .title{font-weight:550;margin-bottom:2px}.selected strong{font-weight:550}
    .dot{width:7px;height:7px;border-radius:50%;display:inline-block;flex:none;background:var(--model-color)}
    .chart-controls{display:flex;gap:8px 10px;align-items:center;flex-wrap:wrap;justify-content:flex-end}.range{display:flex;align-items:center;gap:10px}.range button{height:26px;width:26px;border:0}.range strong{font-size:12px;font-weight:500;min-width:106px;text-align:center}.legend-wrap{display:flex;align-items:flex-start;gap:6px;margin:0 0 6px}.legend{flex:1;min-width:0;display:flex;flex-wrap:wrap;gap:4px 6px;margin:0;padding:0}.legend.is-folded{max-height:44px;overflow:hidden}.legend button{box-sizing:border-box;height:20px;display:inline-flex;align-items:center;gap:5px;padding:0 7px;border:1px solid color-mix(in srgb,var(--pulse-separator) 90%,transparent);border-radius:999px;background:color-mix(in srgb,var(--pulse-card,var(--pulse-background)) 82%,var(--pulse-control));font-size:11px;line-height:18px;color:var(--pulse-label);transition:background-color 120ms ease,border-color 120ms ease,opacity 120ms ease}.legend button:hover,.legend button[aria-pressed=true]{color:var(--pulse-foreground);border-color:var(--pulse-border)}.legend button:hover{background:var(--pulse-hover)}.legend button[aria-pressed=false]{opacity:.42;background:transparent;text-decoration:line-through}.legend-toggle{box-sizing:border-box;height:20px;flex:none;display:inline-flex;align-items:center;padding:0 8px;border:1px solid color-mix(in srgb,var(--pulse-separator) 85%,transparent);border-radius:999px;background:transparent;color:var(--pulse-accent);font-size:10px;line-height:18px}.legend-toggle[hidden]{display:none}
    .chart-wrap{overflow-x:auto;border-bottom:1px solid var(--pulse-separator);padding:6px 0 7px;margin-bottom:7px}.chart{height:168px;display:flex;gap:16px;min-width:650px}.axis{width:42px;flex:none;position:relative;font-size:11px;color:var(--pulse-muted)}.axis span{position:absolute;right:0;transform:translateY(50%)}.plot{position:relative;flex:1;display:flex;align-items:stretch;gap:5px;padding:0 1px}.grid-line{position:absolute;left:0;right:0;border-top:1px dashed color-mix(in srgb,var(--pulse-separator) 80%,transparent);opacity:.55;pointer-events:none}.grid-line:first-child{border-top-style:solid;opacity:.85}.bar-column{position:relative;flex:1;min-width:0;display:flex;align-items:flex-end;border:0;border-radius:4px;background:transparent;padding:0;margin-bottom:18px;transition:background-color 120ms ease}.bar-column:hover,.bar-column:focus-visible{background:color-mix(in srgb,var(--pulse-hover) 52%,transparent)}.bar-column:active{transform:none}.stack{display:flex;flex-direction:column-reverse;width:62%;max-width:30px;margin-inline:auto;gap:0;pointer-events:none;border-radius:4px 4px 0 0;overflow:hidden;transition:filter 140ms ease}.bar-column:hover .stack{filter:brightness(1.06)}.bar-segment{display:block;flex:none;width:100%;min-height:0;border-radius:0;pointer-events:auto;background:var(--model-color);transition:opacity 140ms ease}.plot[data-highlight] .bar-segment:not([data-highlight=true]){opacity:.24}.x-label{position:absolute;top:calc(100% + 5px);left:50%;transform:translateX(-50%);font-size:11px;color:var(--pulse-muted);white-space:nowrap}.empty-bar{height:1px;width:100%;background:var(--pulse-track);border-radius:2px;opacity:.35}.chart-empty{position:absolute;left:0;right:0;top:40%;text-align:center;color:var(--pulse-muted);font-size:12px;pointer-events:none}.range-picker{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.range-dropdown{position:relative;flex:none}.range-trigger{min-width:88px;height:26px;padding:0 8px 0 10px;gap:8px;border-radius:7px;border:1px solid var(--pulse-border);background:var(--pulse-card,var(--pulse-control));color:var(--pulse-foreground);font-size:11px;font-weight:500;box-shadow:0 1px 2px color-mix(in srgb,var(--pulse-shadow) 45%,transparent)}.range-trigger:hover,.range-trigger[aria-expanded=true]{background:var(--pulse-hover);border-color:color-mix(in srgb,var(--pulse-accent) 42%,var(--pulse-border))}.range-trigger:focus-visible,.tier-merge-btn:focus-visible,.range-picker input[type=date]:focus-visible{outline:2px solid color-mix(in srgb,var(--pulse-accent) 65%,transparent);outline-offset:1px}.range-menu{width:142px;padding:4px;border-radius:10px;transform-origin:top left}.range-menu .year-option{padding:6px 9px;font-size:11.5px;gap:12px}.range-picker input[type=date]{height:26px;min-width:116px;padding:0 8px;border:1px solid var(--pulse-border);border-radius:7px;background:var(--pulse-card,var(--pulse-control));color:var(--pulse-foreground);color-scheme:var(--pulse-scheme);font:inherit;font-size:11px;font-variant-numeric:tabular-nums;box-shadow:0 1px 2px color-mix(in srgb,var(--pulse-shadow) 45%,transparent)}.range-picker input[type=date][hidden]{display:none}.tier-merge-btn{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border:1px solid var(--pulse-border);border-radius:7px;background:var(--pulse-card,var(--pulse-control));color:var(--pulse-muted);font:inherit;font-size:11px;font-weight:500;white-space:nowrap;box-shadow:0 1px 2px color-mix(in srgb,var(--pulse-shadow) 45%,transparent)}.tier-merge-btn::before{content:'';width:5px;height:5px;border-radius:50%;background:var(--pulse-dot);flex:none;transition:background-color 140ms ease}.tier-merge-btn:hover{color:var(--pulse-foreground);background:var(--pulse-hover)}.tier-merge-btn[aria-pressed=true]{border-color:color-mix(in srgb,var(--pulse-accent) 38%,var(--pulse-border));background:color-mix(in srgb,var(--pulse-accent) 9%,var(--pulse-card,var(--pulse-background)));color:var(--pulse-accent);font-weight:550}.tier-merge-btn[aria-pressed=true]::before{background:var(--pulse-accent)}.chart-summary{font-size:11px;color:var(--pulse-muted);margin:0}.chart-summary strong{color:var(--pulse-foreground);font-weight:500}
    .table-wrap{overflow:visible}.table{width:100%;border-collapse:collapse;text-align:right;font-size:11px;white-space:nowrap}.table th{font-weight:500;color:var(--pulse-muted);padding:6px 10px;border-bottom:0;position:sticky;top:0;z-index:2;background:var(--pulse-background);box-shadow:inset 0 -1px 0 var(--pulse-separator)}.table td{padding:7px 10px;border-bottom:1px solid var(--pulse-separator)}.table td:nth-child(2){font-weight:550}.table tbody tr:hover td{background:color-mix(in srgb,var(--pulse-hover) 55%,transparent)}.table th:first-child,.table td:first-child{text-align:left;padding-left:0}.table td:first-child span{margin-right:7px}.table td:first-child .tier-pill{margin-left:6px;margin-right:0;padding:1px 6px;border-radius:999px;background:var(--pulse-control);border:1px solid color-mix(in srgb,var(--pulse-separator) 90%,transparent);font-size:10px;font-weight:500;color:var(--pulse-muted);vertical-align:middle}.table tr:last-child td{border-bottom:0}
    .pool-strip{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px}.pool-strip[hidden]{display:none}.pool-pill{flex:1 1 150px;display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:7px 10px;border:1px solid var(--pulse-separator);border-radius:8px;background:color-mix(in srgb,var(--pulse-hover) 40%,transparent);font-size:11px}.pool-pill-name{font-weight:550;color:var(--pulse-label)}.pool-pill-val{font-variant-numeric:tabular-nums;color:var(--pulse-foreground);font-weight:600}.pool-pill-meta{margin-left:5px;color:var(--pulse-muted);font-weight:400}
    .footer{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-top:auto;padding-top:14px;font-size:11px;color:var(--pulse-muted)}.alert{color:var(--pulse-warning);margin-top:12px;font-size:11px}.tip{position:fixed;z-index:20;max-width:280px;padding:12px 14px;border:1px solid var(--pulse-border);border-radius:9px;background:var(--pulse-menu);box-shadow:0 8px 30px var(--pulse-shadow);color:var(--pulse-foreground);font-size:11px;pointer-events:none}.tip[hidden]{display:none}.tip .tip-title{font-size:11px;color:var(--pulse-muted);margin-bottom:5px}.tip strong{font-size:16px;font-weight:550}.tip-model{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-top:5px;padding:3px 0}.tip-model.dimmed{opacity:.5}.tip-model.active{font-weight:600}.tip-model .dot{margin-right:6px}.tip-tiers{padding-left:13px;margin-top:-1px;margin-bottom:2px;font-size:10px;color:var(--pulse-muted)}.tip-other{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:6px;padding-top:6px;border-top:1px solid var(--pulse-separator);color:var(--pulse-muted)}.model-share{font-size:11px;color:var(--pulse-muted);margin-left:9px}.usage-waiting{display:grid;place-items:center;min-height:260px;color:var(--pulse-muted);font-size:12px}.usage-waiting[hidden]{display:none}
    .year-picker{position:relative;flex:none}.year-trigger{display:flex;align-items:center;justify-content:space-between;gap:14px;min-width:76px;height:30px;padding:0 10px;background:var(--pulse-control);color:var(--pulse-foreground);font-size:11px;border-radius:8px}.year-trigger:hover,.year-trigger[aria-expanded=true]{background:var(--pulse-hover)}.year-chevron{width:12px;height:12px;fill:none;stroke:var(--pulse-muted);stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;transition:transform 160ms cubic-bezier(.23,1,.32,1)}.year-trigger[aria-expanded=true] .year-chevron{transform:rotate(180deg)}
    .year-menu{position:fixed;inset:auto;margin:0;padding:5px;width:112px;max-height:232px;overflow-y:auto;border:1px solid var(--pulse-border);border-radius:10px;background:var(--pulse-menu);color:var(--pulse-foreground);box-shadow:0 8px 26px var(--pulse-shadow);transform-origin:top right;opacity:1;transform:scale(1);transition:opacity 140ms ease,transform 160ms cubic-bezier(.23,1,.32,1)}.year-menu::backdrop{background:transparent;pointer-events:none}.year-option{width:100%;border:0;border-radius:6px;padding:7px 9px;display:flex;align-items:center;justify-content:space-between;gap:18px;font-size:12px;text-align:left;background:transparent;color:var(--pulse-foreground);font-variant-numeric:tabular-nums}.year-option:hover,.year-option:focus-visible{background:var(--pulse-hover)}.year-option[aria-selected=true]{background:color-mix(in srgb,var(--pulse-accent) 12%,var(--pulse-menu))}.year-check{color:var(--pulse-accent);width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;opacity:0}.year-option[aria-selected=true] .year-check{opacity:1}
    .usage-intro{margin:12px 0 0;padding:12px 14px;border:1px solid var(--pulse-separator);border-radius:10px;background:color-mix(in srgb,var(--pulse-hover) 45%,transparent)}.usage-intro[hidden]{display:none}
    .intro-heading{display:flex;align-items:center;gap:8px;margin-bottom:6px}.intro-heading h2{font-size:13px;font-weight:600;margin:0}.intro-mark{display:flex;color:var(--pulse-accent)}.intro-mark svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}
    .intro-copy{display:grid;gap:3px;color:var(--pulse-muted);font-size:12px;line-height:1.55}.intro-copy p{margin:0;font-size:12px}.intro-bottom{display:flex;justify-content:flex-end;align-items:center;gap:14px;margin-top:10px}.intro-bottom span{margin-right:auto;color:var(--pulse-warning);font-size:11px}
    #usage-intro-done{padding:5px 12px;min-height:28px;border:1px solid var(--pulse-border);border-radius:6px;background:var(--pulse-control);color:var(--pulse-foreground);font:inherit;font-size:11px;font-weight:550;cursor:pointer;transition:background-color 140ms ease,transform 120ms ease}#usage-intro-done:hover{background:var(--pulse-hover)}#usage-intro-done:active{transform:scale(.98)}#usage-intro-done:disabled{opacity:.55;cursor:wait}
    @starting-style{.year-menu:popover-open{opacity:0;transform:scale(.97)}}
    @media(max-width:650px){.page-head{padding:14px 16px 0}.page-body{margin-right:2px;padding:0 8px 14px 16px}.tabs-bar{flex-wrap:wrap;gap:8px}.totals{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 0}.metric:first-child{padding-left:0}.metric:nth-child(odd){padding-left:0}.metric:nth-child(3){border-left:0}.value{font-size:19px}.section-head{align-items:flex-start;flex-wrap:wrap}.chart-controls{width:100%;justify-content:space-between}.table-wrap{overflow-x:auto}.footer{align-items:flex-start;flex-direction:column;gap:5px}.selected{align-items:flex-start}.chart{gap:8px}}
    @media(max-width:520px){.intro-bottom{align-items:flex-start}.intro-bottom span{line-height:1.5}}
    @media(prefers-reduced-motion:reduce){button,.year-menu,.year-chevron,.scope-thumb,.totals,#overview,#details{transition:none}button:active{transform:none}}
    .usage-embed{width:100%}
    :host([data-embedded="true"]){height:auto;min-height:0}
    .page.embedded{height:auto;min-height:0;overflow:visible;display:flex;flex-direction:column;background:transparent;border-radius:0}
    .page.embedded .page-head{padding:8px 12px 6px;background:transparent;border-bottom:1px solid var(--pulse-separator)}
    .page.embedded .top{align-items:center;gap:8px;min-height:22px}
    .page.embedded .top h1,.page.embedded #locale,.page.embedded #close{display:none}
    .page.embedded .tabs-bar{margin-top:6px;border-bottom:0;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
    .page.embedded .tabs-bar[data-hide-tabs="true"]{margin-top:4px;justify-content:flex-start}
    .page.embedded .tabs-bar[data-hide-tabs="true"] .tabs{display:none}
    .page.embedded .scope-seg{margin-bottom:0}
    .page.embedded .page-body{flex:none;min-height:auto;overflow:visible;padding:8px 12px 14px;margin-right:0;scrollbar-gutter:auto}
    .page.embedded .totals{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 0;padding:8px 0 10px;margin-bottom:10px}
    .page.embedded .metric{padding:0 10px}
    .page.embedded .metric:first-child,.page.embedded .metric:nth-child(odd){padding-left:0}
    .page.embedded .metric:nth-child(3){border-left:0}
    .page.embedded .value{font-size:18px}
    .page.embedded .section-head{align-items:flex-start;flex-wrap:wrap;gap:8px}
    .page.embedded .chart-controls{width:100%;justify-content:space-between;flex-wrap:wrap;gap:6px}
    .page.embedded .heat-wrap{overflow:hidden;padding:2px 2px 6px}
    .page.embedded .calendar{min-width:0;width:100%}
    .page.embedded .months{margin-left:24px;font-size:10px;margin-bottom:5px;min-width:0}
    .page.embedded .weekdays{width:18px;font-size:10px;text-align:right;align-items:center}
    .page.embedded .heat-row{gap:6px}
    .page.embedded .heat{gap:2px}
    .page.embedded .heat.week{grid-template-columns:repeat(var(--heat-week-cols,13),minmax(0,1fr))!important;grid-template-rows:repeat(2,1fr)}
    .page.embedded .week button{max-height:24px}
    .page.embedded .legend-wrap{flex-direction:column;gap:4px}
    .page.embedded .chart{min-width:0;width:100%;gap:6px}
    .page.embedded .plot{gap:2px;padding:0 10px}
    .page.embedded .plot.is-dense{gap:1.5px;padding:0 4px}
    .page.embedded .plot.is-dense .stack{width:84%;border-radius:2px 2px 0 0}
    .page.embedded .chart:has(.chart-empty){min-width:0}
    .page.embedded .table-wrap{overflow:visible}
    .page.embedded .table-wrap.has-x-overflow{overflow-x:auto}
    .page.embedded .table th{top:var(--panel-sticky-height,0px)}
    .page.embedded .table-wrap.has-x-overflow .table th{position:static}
    :host([data-embedded="true"]) .tip{z-index:10;padding:8px 10px;overflow:hidden;overflow-wrap:anywhere}
    :host([data-embedded="true"]) .tip-model{gap:8px;margin-top:2px;padding:2px 0}
    :host([data-embedded="true"]) .tip-other{gap:8px;margin-top:4px;padding-top:4px}
    .page.embedded .selected{flex-wrap:wrap;gap:8px;align-items:center}
    .page.embedded .footer{flex-wrap:wrap;gap:4px 12px;padding-top:10px}
    .details-subbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 10px;margin:4px 0 3px}
    .ratio-strip{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;padding:3px 8px;border-radius:7px;border:1px solid var(--pulse-separator);background:color-mix(in srgb,var(--pulse-control) 42%,transparent);min-width:0}.ratio-strip[hidden]{display:none}
    .ratio-bar{flex:0 0 88px;display:flex;height:5px;border-radius:999px;overflow:hidden;background:var(--pulse-track);gap:1.5px}.ratio-bar i{display:block;height:100%;min-width:0;border-radius:999px;transition:width 220ms cubic-bezier(.23,1,.32,1)}
    .ratio-seg-uncached{background:var(--pulse-warning)}.ratio-seg-cache{background:var(--pulse-accent)}.ratio-seg-output{background:var(--pulse-success)}
    .ratio-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:10.5px;line-height:1.25;color:var(--pulse-muted);font-variant-numeric:tabular-nums}.ratio-item{display:inline-flex;align-items:center;gap:4px}.ratio-item strong{color:var(--pulse-foreground);font-weight:600}.ratio-dot{width:6px;height:6px;border-radius:2px;flex:none}
    .curve-stage{position:relative;width:100%;height:168px;flex:1 1 100%}.curve-svg{display:block;width:100%;height:150px;overflow:visible}.curve-area{fill:url(#usage-curve-grad)}.curve-line{fill:none;stroke:var(--pulse-accent);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}.curve-peak-dot{fill:var(--pulse-card,var(--pulse-background));stroke:var(--pulse-accent);stroke-width:2}.curve-peak-badge{position:absolute;transform:translate(-50%,-100%);padding:2px 6px;border-radius:999px;background:color-mix(in srgb,var(--pulse-accent) 16%,var(--pulse-card,var(--pulse-background)));border:1px solid color-mix(in srgb,var(--pulse-accent) 42%,var(--pulse-border));color:var(--pulse-foreground);font-size:10px;font-weight:600;white-space:nowrap;pointer-events:none;font-variant-numeric:tabular-nums}
    .curve-hits{position:absolute;inset:0 0 18px 0;display:flex;align-items:stretch}.curve-hit{position:relative;flex:1 1 0;min-width:0;border:0;padding:0;margin:0;background:transparent;cursor:pointer}.curve-hit:hover::after,.curve-hit:focus-visible::after{content:'';position:absolute;left:50%;top:0;bottom:0;width:1px;background:color-mix(in srgb,var(--pulse-accent) 45%,transparent);pointer-events:none}.curve-hit-dot{position:absolute;left:50%;width:7px;height:7px;border-radius:50%;transform:translate(-50%,-50%) scale(.75);background:var(--pulse-accent);border:1.5px solid var(--pulse-card,var(--pulse-background));opacity:0;transition:opacity 120ms ease,transform 120ms ease;pointer-events:none}.curve-hit:hover .curve-hit-dot,.curve-hit:focus-visible .curve-hit-dot{opacity:1;transform:translate(-50%,-50%) scale(1)}.curve-x-labels{position:absolute;left:0;right:0;bottom:0;height:18px;display:flex;align-items:flex-end}.curve-x-slot{flex:1 1 0;min-width:0;text-align:center;font-size:10px;color:var(--pulse-muted);white-space:nowrap;overflow:hidden}
    .curve-heat-hint{margin-left:auto;padding:2px 8px;border:1px solid color-mix(in srgb,var(--pulse-accent) 40%,var(--pulse-border));border-radius:999px;background:color-mix(in srgb,var(--pulse-accent) 10%,var(--pulse-control));color:var(--pulse-accent);font-size:10.5px;line-height:16px}.curve-heat-hint[hidden]{display:none}
    .table-toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:auto;font-size:10.5px;color:var(--pulse-muted)}.table-toolbar[hidden]{display:none}.table-sort-seg{display:inline-flex;gap:2px;padding:1.5px;border-radius:6px;background:var(--pulse-control)}.table-sort-seg button{border:0;background:transparent;color:var(--pulse-muted);font-size:10px;padding:1.5px 6px;border-radius:4px;line-height:15px}.table-sort-seg button[aria-pressed=true]{background:var(--pulse-card);color:var(--pulse-foreground);font-weight:600;box-shadow:0 1px 2px var(--pulse-shadow)}
  `;
  let cssAdopted=false;
  if(typeof CSSStyleSheet==='function'&&'adoptedStyleSheets' in view){
    try{const sheet=new CSSStyleSheet();sheet.replaceSync(cssText);view.adoptedStyleSheets=[sheet];cssAdopted=true;}catch{}
  }
  if(!cssAdopted){const css=document.createElement('style');css.textContent=cssText;view.append(css);}
  const page=document.createElement('div');page.className=embedded?'page embedded':'page';
  setMarkup(page,`<div class="page-head"><header class="top"><div><h1 id="title"></h1><div class="sub"><span class="live-dot"></span><span id="subtitle"></span></div></div><div class="actions"><button id="locale" type="button" aria-label="Language"><span id="locale-label" class="locale-label">中</span></button><button id="refresh" type="button" aria-label="Refresh"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 7a5 5 0 1 0-1.3 4.4M13 3v4H9"/></svg></button><button id="close" type="button" aria-label="Close"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button></div></header><div class="tabs-bar"${showHeaderTabs?'':' data-hide-tabs="true"'}><nav class="tabs" role="tablist"><button id="overview-tab" role="tab" aria-controls="overview"></button><button id="details-tab" role="tab" aria-controls="details"></button></nav><div class="seg scope-seg" id="scope-controls" role="group" hidden><i class="scope-thumb" aria-hidden="true"></i><button type="button" data-usage-scope="local"></button><button type="button" data-usage-scope="account"></button></div></div></div><div class="page-body" id="page-body"><div class="totals" id="totals"></div><section id="usage-waiting" class="usage-waiting" role="status" hidden></section><section id="overview" role="tabpanel"><div class="section-head"><div><h2 id="activity-title"></h2><div class="muted" id="heat-sub"></div></div><div class="chart-controls"><div class="seg" id="heat-controls"><button data-heat="day"></button><button data-heat="week"></button></div><div class="year-picker"><button id="year" type="button" class="year-trigger" aria-label="Year" aria-haspopup="listbox" aria-controls="year-menu" aria-expanded="false"><span id="year-label"></span><svg class="year-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button><div id="year-menu" class="year-menu" role="listbox" aria-label="Year" popover="manual"></div></div></div></div><div class="heat-wrap"><div class="calendar"><div class="months" id="months"></div><div class="heat-row"><div class="weekdays" id="weekdays"></div><div class="heat" id="heat"></div></div></div></div><div class="heat-footer"><span id="heat-summary"></span><div class="scale"><span id="less"></span><i class="swatch"></i><i class="swatch" data-level="1"></i><i class="swatch" data-level="2"></i><i class="swatch" data-level="3"></i><i class="swatch" data-level="4"></i><span id="more"></span></div></div><div class="selected"><div><div class="title" id="selection-title"></div><span class="muted" id="selection-value"></span></div><button id="selection-details"></button></div></section><section id="details" role="tabpanel" hidden><div class="section-head"><h2 id="detail-title"></h2><div class="chart-controls"><div class="range"><button id="previous" aria-label="Previous">‹</button><strong id="range-label"></strong><button id="next" aria-label="Next">›</button></div><div class="seg" id="period-controls"><button data-period="day"></button><button data-period="week"></button><button data-period="month"></button></div><div class="seg" id="chart-mode-toggle" role="group"><button type="button" data-chart-mode="bars" aria-pressed="true"></button><button type="button" data-chart-mode="curve" aria-pressed="false"></button></div><div class="range-picker"><div class="range-dropdown"><button id="range-preset" type="button" class="year-trigger range-trigger" aria-label="Date range" aria-haspopup="listbox" aria-controls="range-menu" aria-expanded="false"><span id="range-preset-label"></span><svg class="year-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button><div id="range-menu" class="year-menu range-menu" role="listbox" aria-label="Date range" popover="manual"></div></div><input type="date" id="range-from" aria-label="Start date" hidden /><input type="date" id="range-to" aria-label="End date" hidden /><button type="button" id="tier-merge-toggle" class="tier-merge-btn" aria-pressed="true"></button></div></div></div><div class="legend-wrap" id="legend-wrap"><div class="legend" id="legend"></div><button type="button" class="legend-toggle" id="legend-toggle" hidden></button><button type="button" class="curve-heat-hint" id="curve-heat-hint" hidden></button></div><div class="chart-wrap"><div class="chart"><div class="axis" id="axis"></div><div class="plot" id="plot"></div></div></div><div class="pool-strip" id="pool-strip" hidden></div><div class="details-subbar"><div class="ratio-strip" id="ratio-strip" hidden><div class="ratio-bar" aria-hidden="true"><i class="ratio-seg-uncached" id="ratio-seg-uncached"></i><i class="ratio-seg-cache" id="ratio-seg-cache"></i><i class="ratio-seg-output" id="ratio-seg-output"></i></div><div class="ratio-meta" id="ratio-meta"></div></div><div class="table-toolbar" id="table-toolbar" hidden><span id="table-sort-label"></span><div class="table-sort-seg" id="table-sort-seg" role="group"><button type="button" data-table-sort="total" aria-pressed="true"></button><button type="button" data-table-sort="hit" aria-pressed="false"></button><button type="button" data-table-sort="output" aria-pressed="false"></button><button type="button" data-table-sort="requests" aria-pressed="false"></button></div></div></div><div class="table-wrap"><table class="table"><thead><tr id="table-head"></tr></thead><tbody id="table-body"></tbody></table></div></section><div class="alert" id="alert" hidden></div><footer class="footer"><span id="coverage"></span><span id="timezone"></span></footer></div><div class="tip" id="tip" role="status" hidden></div>`);view.append(page);
  const intro=document.createElement('section');intro.id='usage-intro';intro.className='usage-intro';intro.hidden=true;intro.setAttribute('aria-labelledby','usage-intro-title');
  setMarkup(intro,'<div class="intro-heading"><span class="intro-mark" aria-hidden="true"><svg viewBox="0 0 16 16"><ellipse cx="8" cy="4" rx="5" ry="2"/><path d="M3 4v8c0 2 10 2 10 0V4M3 8c0 2 10 2 10 0"/></svg></span><h2 id="usage-intro-title"></h2></div><div class="intro-copy"><p id="usage-intro-history"></p><p id="usage-intro-scope"></p><p id="usage-intro-storage"></p></div><div class="intro-bottom"><span id="usage-intro-error" role="status"></span><button id="usage-intro-done" type="button"></button></div>');
  page.querySelector('#totals').before(intro);
  const $=id=>view.getElementById(id),text=(id,value)=>{if($(id).textContent!==value)$(id).textContent=value;};
  const patchText=(el,val)=>{const s=String(val??'');if(el&&el.textContent!==s)el.textContent=s;};
  const patchAttr=(el,name,val)=>{if(!el)return;if(val===null||val===undefined){if(el.hasAttribute(name))el.removeAttribute(name);}else{const s=String(val);if(el.getAttribute(name)!==s)el.setAttribute(name,s);}};
  const patchKeyed=(parent,items,getKey,createEl,updateEl)=>{
    if(!parent)return;
    const existing=new Map();
    for(const child of [...parent.children]){
      const k=child.dataset?.patchKey;
      if(k!==undefined)existing.set(k,child);else if(typeof child.remove==='function')child.remove();
    }
    const canInsert=typeof parent.insertBefore==='function';
    const kept=new Set(),ordered=[];
    items.forEach((item,idx)=>{
      const key=String(getKey(item,idx));
      kept.add(key);
      let el=existing.get(key);
      if(!el){el=createEl(item,idx);if(el.dataset)el.dataset.patchKey=key;}
      updateEl(el,item,idx);
      ordered.push(el);
      if(canInsert){
        const currentAtIdx=parent.children[idx];
        if(currentAtIdx!==el)parent.insertBefore(el,currentAtIdx||null);
      }
    });
    if(canInsert){
      for(const [k,el]of existing)if(!kept.has(k)&&typeof el.remove==='function')el.remove();
    }else if(typeof parent.replaceChildren==='function'){
      parent.replaceChildren(...ordered);
    }
  };
  let value=null,tab='overview',heatMode='day',period='day',chartMode='bars',tableSort='total',year=null,anchor=null,selected=null,disabledModels=new Set(),legendExpanded=false,lastKey='',busy=false,opener=null;
  let disposed=false,refreshMotion=null,refreshDelay=null,finishRefresh=null,accountKey=null,tipTarget=null,tipModel=null,tipHideTimer=null,pendingScrollHeat=embedded,pendingScrollChart=embedded;
  const scopeCache=new Map();let pendingScope=null,scopeLoading=false,scopeAnimations=[];
  function animateScopeChange(){
    for(const anim of scopeAnimations)anim.cancel();scopeAnimations=[];
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    for(const el of [$('subtitle'),$('totals'),$(tab==='overview'?'overview':'details'),$('usage-waiting')]){
      if(!el||el.hidden)continue;
      scopeAnimations.push(el.animate([{opacity:.45,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}],{duration:180,easing:'cubic-bezier(0.23,1,0.32,1)'}));
    }
  }
  const zh=()=>language.language==='zh-CN'||language.language==='zh-TW',tw=()=>language.language==='zh-TW',w=(cn,en,twText)=>(tw()&&twText!==undefined)?twText:(zh()?cn:en);
  let guideSaving=false,guideError=false,guideSignature=null;
  const replayGuide=window.__agPulseUsageGuidePreview===true;
  function renderGuide(){
    const signature=language.language+'|'+themeSignature();
    if(replayGuide&&signature!==guideSignature){guideDismissed=false;guideError=false;}
    guideSignature=signature;intro.hidden=guideDismissed;
    text('usage-intro-title',w('先了解你的用量统计','About your token usage','先了解您的用量統計'));
    text('usage-intro-history',w('自动汇总本机 Antigravity 可读取的本地历史对话，再持续记录新请求（默认统计本机全部流经流量，也可切换查看当前账号）；已删除或缺失的历史可能无法补齐。','Available local conversations are imported automatically and new requests are recorded continuously (defaulting to all local Antigravity traffic, with an option to filter by the current account). Deleted or missing history may leave gaps.','自動彙總本機 Antigravity 可讀取的本機歷史對話，並持續記錄新請求（預設統計本機全部流經流量，亦可切換檢視目前帳號）；已刪除或缺失的記錄可能無法補齊。'));
    text('usage-intro-scope',w('统计仅代表本机已记录的 Token 用量，不是账户账单；天、周、月均按 UTC+8 划分。','Totals cover usage recorded on this device, not account billing. Days, weeks and months use UTC+8.','統計僅代表本機已記錄的 Token 用量，非帳號帳單；日、週、月均按 UTC+8 劃分。'));
    text('usage-intro-storage',w('只在本地保存时间、模型和用量，不保存对话正文。删除对话不会扣除已记录的用量。','Only times, models and usage counters are saved locally, never conversation text. Deleting a chat does not subtract usage already recorded.','僅於本機儲存時間、模型與用量，不儲存對話內文。刪除對話不會扣減已記錄的用量。'));
    text('usage-intro-done',guideSaving?w('保存中…','Saving…','儲存中…'):w('知道了','Got it','我知道了'));
    text('usage-intro-error',guideError?w('未能保存，请再试一次。','Could not save. Please try again.','未能儲存，請再試一次。'):'' );
    $('usage-intro-done').disabled=guideSaving;$('usage-intro-done').setAttribute('aria-busy',String(guideSaving));
  }
  function dismissGuide(){
    if(disposed)return;const focused=view.activeElement===$('usage-intro-done');guideDismissed=true;renderGuide();
    if(focused&&(embedded||dialog?.open))$('overview-tab').focus({preventScroll:true});
  }
  $('usage-intro-done').addEventListener('click',async()=>{
    if(guideSaving||disposed)return;guideSaving=true;guideError=false;renderGuide();
    try{await onDismissGuide();dismissGuide();}catch{if(!disposed)guideError=true;}
    finally{guideSaving=false;if(!disposed)renderGuide();}
  });
  const full=n=>Number(n||0).toLocaleString(language.language==='en'?'en-US':language.language);
  const compact=n=>{n=Number(n||0);for(const [base,suffix,nextBase,nextSuffix]of [[1e12,'T',0,''],[1e9,'B',1e12,'T'],[1e6,'M',1e9,'B'],[1e3,'K',1e6,'M']])if(n>=base){const scaled=n/base,rounded=Number(scaled.toFixed(1));return nextBase&&rounded*base>=nextBase?`1${nextSuffix}`:`${rounded}${suffix}`;}return full(n);};
  const add=(date,days)=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
  const week=date=>{const d=new Date(date+'T00:00:00Z');return add(date,-((d.getUTCDay()+6)%7));};
  const month=(date,shift)=>{const d=new Date(date.slice(0,7)+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+shift);return d.toISOString().slice(0,10);};
  const modelAliases=new Map([
    ['model_placeholder_m318','Gemini 3.8 Flash (High)'],
    ['model_placeholder_m319','Gemini 3.8 Flash (Medium)'],
    ['model_placeholder_m320','Gemini 3.8 Flash (Low)'],
    ['model_placeholder_m532','Gemini 4 Neon (High)'],
    ['model_placeholder_m533','Gemini 4 Neon (Medium)'],
    ['model_placeholder_m534','Gemini 4 Neon (Low)'],
    ['model_placeholder_m535','Gemini 4 Neon (XHigh)'],
    ['model_placeholder_m427','Gemini 4 Carbon (High)'],
    ['model_placeholder_m437','Gemini 4 Carbon (Medium)'],
    ['model_placeholder_m438','Gemini 4 Carbon (Low)'],
    ['model_placeholder_m417','Gemini 4 Argon (High)'],
    ['model_placeholder_m418','Gemini 4 Argon (Medium)'],
    ['model_placeholder_m419','Gemini 4 Argon (Low)'],
    ['model_placeholder_m525','Gemini 4 Hydrogen (High)'],
    ['model_placeholder_m526','Gemini 4 Hydrogen (Medium)'],
    ['model_placeholder_m527','Gemini 4 Hydrogen (Low)'],
    ['model_placeholder_m528','Gemini 4 Hydrogen (XHigh)'],
    ['model_placeholder_m537','Orchestrator (Neon)'],
    ['gemini-pro-orchestrator-neon','Orchestrator (Neon)'],
    ['model_placeholder_m667','Orchestrator (Carbon)'],
    ['gemini-pro-orchestrator','Orchestrator (Carbon)'],
    ['model_placeholder_m681','Orchestrator (Argon)'],
    ['gemini-pro-orchestrator-argon','Orchestrator (Argon)'],
    ['model_placeholder_m669','Gemini 4 Hydrogen (Orchestrator)'],
    ['gemini-flash-worker-agy','Gemini 4 Hydrogen (Orchestrator)'],
    ['model_placeholder_m18','Gemini 2.5 Pro'],
    ['model_placeholder_m148','Gemini 2.5 Pro'],
    ['model_placeholder_m50','Gemini 2.5 Flash'],
    ['model_placeholder_m198','Gemini 2.5 Flash'],
    ['model_placeholder_m35','Claude Sonnet 4.6 (Thinking)'],
    ['model_placeholder_m26','Claude Opus 4.6 (Thinking)'],
    ['model_placeholder_m405','Claude Sonnet 5.5 (High)'],
    ['model_openai_gpt_oss_120b_medium','GPT-OSS 120B (Medium)'],
    ['model_google_gemini_internal_byom','Gemini (Internal BYOM)'],
    ['gemini-pro-orchestrator-g1-pro','Orchestrator (Argon)'],
  ]);
  const EFFORT='n|xhigh|extra-high|extrahigh|extra|high|medium|low|max|thinking|orchestrator';
  const capWord=s=>s[0].toUpperCase()+s.slice(1);
  const effortLabel=effort=>{if(!effort||effort==='n')return '';const v=effort.toLowerCase();return v==='xhigh'||v==='extra'||v==='extra-high'||v==='extrahigh'?' (XHigh)':` (${capWord(v)})`;};
  const perplexityName=slug=>{
    const trimmed=slug.replace(/@(?:default|\d{8})(?=$|[-_\s()])/gi,'').trim();
    if(!trimmed)return null;
    const norm=trimmed.toLowerCase().replace(/(\d)[._-](\d)/g,'$1.$2').replace(/[\s()_]+/g,'-').replace(/-+$/,'');
    const effortMatch=norm.match(new RegExp(`^(.+?)-(?:(${EFFORT}))$`));
    const base=effortMatch?effortMatch[1]:norm,effort=effortMatch?effortLabel(effortMatch[2]):'';
    const words=base.split('-').filter(Boolean).map(p=>/^\d+(?:\.\d+)?$/.test(p)?p:capWord(p));
    return words.length?`Perplexity ${words.join(' ')}${effort}`:null;
  };
  const modelName=model=>{
    if(typeof model!=='string')return 'Unknown';
    const name=model.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,120);
    if(!name)return 'Unknown';
    const stripped=name.replace(/^word\//i,'');
    const aliased=modelAliases.get(stripped.toLowerCase())||null;
    const candidate=aliased||stripped;
    if(/^perplexity\//i.test(candidate)){const p=perplexityName(candidate.slice(11));if(p)return p;}
    const norm=candidate.toLowerCase().replace(/@(?:default|\d{8})(?=$|[-_\s()])/g,'').replace(/(\d)[._-](\d)/g,'$1.$2').replace(/[\s()_]+/g,'-').replace(/-+$/,'');
    let m=norm.match(/^gemini-3\.8-flash(?:-(n|high|medium|low|tiered))?$/);
    if(m)return 'Gemini 3.8 Flash'+effortLabel(m[1]);
    m=norm.match(/^gemini-2\.5-(pro|flash)(?:-(n|high|medium|low))?$/);
    if(m)return `Gemini 2.5 ${capWord(m[1])}`+effortLabel(m[2]);
    m=norm.match(new RegExp(`^gemini-4-(hydrogen|argon|carbon|neon)(?:-(trial))?(?:-(${EFFORT}))?(?:-(trial))?$`));
    if(m){const trial=m[2]||m[4]?' (Trial)':'';return `Gemini 4 ${capWord(m[1])}`+effortLabel(m[3])+trial;}
    m=norm.match(new RegExp(`^orchestrator-(argon|carbon|neon)(?:-(${EFFORT}))?$`));
    if(m)return `Orchestrator (${capWord(m[1])})`+effortLabel(m[2]);
    m=norm.match(new RegExp(`^claude-(sonnet|opus|haiku)-(4\\.5|4\\.6|4\\.7|4\\.8|5\\.5)(?:-\\d{8})?(?:-(${EFFORT}))?(?:-\\d{8})?$`));
    if(m)return `Claude ${capWord(m[1])} ${m[2]}`+effortLabel(m[3]);
    m=norm.match(new RegExp(`^model-claude-(4\\.5|4\\.6|4\\.7|4\\.8|5\\.5)-(sonnet|opus|haiku)(?:-\\d{8})?(?:-(${EFFORT}))?$`));
    if(m)return `Claude ${capWord(m[2])} ${m[1]}`+effortLabel(m[3]);
    m=norm.match(new RegExp(`^model-claude-(3|3\\.5|3\\.7|4)-(sonnet|opus|haiku)(?:-\\d{8})?(?:-(${EFFORT}))?$`));
    if(m)return `Claude ${capWord(m[2])} ${m[1]}`+effortLabel(m[3]);
    m=norm.match(/^gpt-oss-120b(?:-(high|medium|low))?$/);
    if(m)return 'GPT-OSS 120B'+effortLabel(m[1]);
    m=norm.match(new RegExp(`^gpt-6\\.1-sol(?:-(${EFFORT}))?$`));
    if(m)return 'GPT-6.1 Sol'+effortLabel(m[1]);
    m=norm.match(new RegExp(`^gpt-6-astra(?:-(${EFFORT}))?$`));
    if(m)return 'GPT-6 Astra'+effortLabel(m[1]);
    if(aliased)return aliased;
    if(/^(?:gemini|claude|gpt)-/i.test(candidate))return candidate.replace(/-n$/,'').replace(/^gemini-/i,'Gemini ').replace(/^claude-/i,'Claude ').replace(/^gpt-/i,'GPT ').replace(/-/g,' ');
    return name;
  };
  const modelPool=raw=>{
    const s=String(raw||'')+' '+modelName(String(raw||''));
    if(/(?:^|[^a-z0-9])(?:local|byok|byom|ollama|lm[-_]?studio|vllm|llama[-_.]?cpp|llamacpp)(?:$|[^a-z0-9])/i.test(s))return 'local';
    if(/claude|sonnet|opus|haiku|anthropic|gpt|openai|perplexity|fable/i.test(s)||/(?:^|[^a-z0-9])o[134](?:$|[^a-z0-9])/i.test(s)||/^3p(?:$|[-_])/i.test(String(raw||'')))return '3p';
    if(/gemini|hydrogen|carbon|argon|neon|orchestrator/i.test(s))return 'gemini';
    return 'other';
  };
  function normalizeUsageData(data,merge=mergeTiers){
    if(!data||!Array.isArray(data.days))return data;
    const toBase=merge?baseModelName:name=>name;
    let changed=false;
    const modelSet=new Set();
    for(const m of Array.isArray(data.models)?data.models:[]){
      const canon=toBase(modelName(String(m||'')));
      if(canon!==m)changed=true;
      if(canon)modelSet.add(canon);
    }
    const days=data.days.map(day=>{
      if(!day||!day.models||typeof day.models!=='object')return day;
      const {merged,changed:dayChanged}=mergeModelTiers(day.models,modelName,toBase);
      if(dayChanged)changed=true;
      for(const base of Object.keys(merged))modelSet.add(base);
      return dayChanged?{...day,models:merged}:day;
    });
    const models=[...modelSet];
    const sameModels=Array.isArray(data.models)&&data.models.length===models.length&&models.every((m,i)=>m===data.models[i]);
    if(!changed&&sameModels)return data;
    return {...data,days,models};
  }
  const themeSignature=()=>{const t=themeTarget(),s=getComputedStyle(t);return [s.getPropertyValue('--pulse-accent'),s.getPropertyValue('--pulse-background'),s.getPropertyValue('--pulse-font'),t.dataset?.pulseTheme].join('|');};
  let paletteKey='',modelColors=new Map();
  const colorCanvas=document.createElement('canvas');colorCanvas.width=colorCanvas.height=1;
  const colorContext=colorCanvas.getContext('2d',{willReadFrequently:true});
  const rgb=css=>{colorContext.clearRect(0,0,1,1);colorContext.fillStyle='#000';colorContext.fillStyle=css;colorContext.fillRect(0,0,1,1);return [...colorContext.getImageData(0,0,1,1).data].slice(0,3);};
  const luminance=a=>a.reduce((sum,v,i)=>{v/=255;return sum+(v<=.04045?v/12.92:((v+.055)/1.055)**2.4)*[.2126,.7152,.0722][i];},0);
  const contrast=(a,b)=>(Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);
  const hsl=a=>{const [r,g,b]=a.map(v=>v/255),hi=Math.max(r,g,b),lo=Math.min(r,g,b),d=hi-lo,l=(hi+lo)/2;return [d?((hi===r?(g-b)/d+(g<b?6:0):hi===g?(b-r)/d+2:(r-g)/d+4)*60):0,d?d/(1-Math.abs(2*l-1)):0,l];};
  const fromHsl=(h,s,l)=>{const a=s*Math.min(l,1-l),f=n=>{const k=(n+h/30)%12;return Math.round(255*(l-a*Math.max(-1,Math.min(k-3,9-k,1))));};return [f(0),f(8),f(4)];};
  const lightPalette=[[59,109,224],[16,155,147],[124,92,230],[224,93,68],[22,163,116],[217,70,143],[2,132,199],[217,115,22],[168,85,247],[100,116,139],[79,70,229],[217,61,92]];
  const darkPalette=[[108,155,255],[56,201,190],[165,139,255],[242,132,108],[74,208,155],[239,123,179],[82,182,240],[240,165,74],[196,139,249],[148,163,184],[129,140,248],[240,112,137]];
  const hueDist=(a,b)=>Math.abs(((a-b+540)%360)-180);
  function syncPalette(){
    const totalsByModel=new Map();
    for(const day of value?.days||[])for(const [m,r]of Object.entries(day?.models||{}))totalsByModel.set(m,(totalsByModel.get(m)||0)+(Number(r?.total)||0));
    const models=[...(value?.models||[])].sort((a,b)=>(totalsByModel.get(b)||0)-(totalsByModel.get(a)||0)||a.localeCompare(b));
    const key=themeSignature()+'|'+models.join('|');if(key===paletteKey)return;paletteKey=key;modelColors.clear();
    const style=getComputedStyle(themeTarget()),base=rgb(style.getPropertyValue('--pulse-accent').trim()||'#85a8ff'),background=rgb(style.getPropertyValue('--pulse-background').trim()||'#1c1d1f'),[h,s]=hsl(base);
    const dark=luminance(background)<.35,end=contrast([255,255,255],background)>contrast([0,0,0],background)?1:0;
    const curated=dark?darkPalette:lightPalette;
    let entries=curated;
    if(s>=.08&&hueDist(h,222)>15){
      const primaryColor=fromHsl(h,Math.max(.45,Math.min(.72,s)),dark?.68:.46);
      entries=[primaryColor,...curated.filter(c=>hueDist(hsl(c)[0],h)>22)];
    }
    models.forEach((model,i)=>{
      let c;
      if(s<.08){
        c=fromHsl(h,.06,dark?(.58+(i%5)*.06):(.28+(i%5)*.06));
      }else{
        c=[...entries[i%entries.length]];
        const cycle=Math.floor(i/entries.length);
        if(cycle>0){const [ch,cs,cl]=hsl(c),delta=(cycle%2===1?1:-1)*Math.min(.14,Math.ceil(cycle/2)*.07);c=fromHsl(ch,cs,Math.max(.18,Math.min(.86,cl+delta)));}
      }
      // Chart marks (including small legend dots) need contrast on the actual
      // custom background, rather than relying solely on dark/light labels.
      if(contrast(c,background)<3){
        let [ch,cs,cl]=hsl(c);
        for(let step=0;contrast(c,background)<3&&step<100;step++){cl=Math.max(0,Math.min(1,cl+(end?.008:-.008)));c=fromHsl(ch,cs,cl);}
      }
      modelColors.set(model,'rgb('+c.join(' ')+')');
    });
  }
  const color=model=>modelColors.get(model)||'var(--pulse-accent)';
  const totals=(from,to,filter=false)=>{
    const models={};for(const day of value?.days||[])if(day.date>=from&&day.date<=to)for(const [model,r]of Object.entries(day.models)){
      if(filter&&disabledModels.has(model))continue;
      models[model]||={total:0,requests:0,uncached:0,cacheRead:0,cacheWrite:0,output:0,tiers:null};
      for(const [key,v]of Object.entries(r)){
        if(key==='tiers'){
          if(v&&typeof v==='object'){models[model].tiers||(models[model].tiers={});for(const [tier,tr]of Object.entries(v)){const dst=models[model].tiers[tier]||(models[model].tiers[tier]={total:0,requests:0,uncached:0,cacheRead:0,cacheWrite:0,output:0});for(const k of Object.keys(dst))dst[k]+=Number(tr?.[k])||0;}}
          continue;
        }
        models[model][key]+=Number(v)||0;
      }
    }
    return {from,to,models,total:Object.values(models).reduce((n,r)=>n+r.total,0),requests:Object.values(models).reduce((n,r)=>n+r.requests,0)};
  };
  const node=(tag,className,content)=>{const n=document.createElement(tag);if(className)n.className=className;if(content!==undefined)n.textContent=content;return n;};
  const tierEntries=(r,stdLabel)=>{
    const raw=Object.entries(r?.tiers||{}).filter(([,tr])=>(tr?.total||0)>0);
    if(!raw.length)return[];
    const tierSum=raw.reduce((n,[,tr])=>n+(tr.total||0),0);
    if((r?.total||0)>tierSum)raw.push([stdLabel,{total:r.total-tierSum}]);
    return raw.sort((a,b)=>b[1].total-a[1].total);
  };
  const visibleBounds=()=>{
    const rect=surface.getBoundingClientRect();
    if(!embedded)return rect;
    const stickyH=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--panel-sticky-height'))||0;
    const {clientWidth,clientHeight}=document.documentElement;
    const left=Math.max(0,rect.left),right=Math.min(clientWidth,rect.right);
    const top=Math.max(stickyH,rect.top),bottom=Math.min(clientHeight,rect.bottom);
    return {left,right:Math.max(left,right),top,bottom:Math.max(top,bottom)};
  };
  const hideTip=()=>{clearTimeout(tipHideTimer);tipHideTimer=null;const tip=$('tip');tip.hidden=true;tip.style.pointerEvents='';tip.style.overscrollBehavior='';tipTarget=null;tipModel=null;highlightModel(null);};
  const scheduleHideTip=()=>{clearTimeout(tipHideTimer);tipHideTimer=setTimeout(hideTip,100);};
  $('tip').tabIndex=-1;
  $('tip').addEventListener('pointerenter',()=>{clearTimeout(tipHideTimer);tipHideTimer=null;});
  $('tip').addEventListener('pointerleave',event=>{
    if(event.relatedTarget&&tipTarget?.contains?.(event.relatedTarget))return;
    hideTip();
  });
  $('tip').addEventListener('focusout',event=>{
    if(event.relatedTarget&&($('tip').contains(event.relatedTarget)||tipTarget?.contains?.(event.relatedTarget)))return;
    hideTip();
  });
  function tooltip(bucket,target,activeModel=null){
    clearTimeout(tipHideTimer);tipHideTimer=null;
    if(!$('tip').hidden&&tipTarget===target&&tipModel===activeModel)return;tipTarget=target;tipModel=activeModel;
    highlightModel(activeModel);
    const tip=$('tip');tip.replaceChildren(node('div','tip-title',bucket.from===bucket.to?bucket.from:bucket.from+' – '+bucket.to),node('strong','',full(bucket.total)+' Token'),node('div','muted',w(`${bucket.requests} 次请求`,`${bucket.requests} requests`,`${bucket.requests} 次請求`)));
    const sorted=Object.entries(bucket.models).sort((a,b)=>b[1].total-a[1].total);
    const {visible,restCount,restTotal}=usageChartHelpers.summarizeTooltipModels(sorted,activeModel,6);
    for(const [model,r]of visible){
      const row=node('div','tip-model'+(activeModel?(activeModel===model?' active':' dimmed'):'')),label=node('span',''),dot=node('i','dot'),amount=node('span','',compact(r.total));dot.style.setProperty('--model-color',color(model));label.append(dot,document.createTextNode(modelName(model)));amount.append(node('span','model-share',bucket.total?(r.total/bucket.total*100).toFixed(1)+'%':'0%'));row.append(label,amount);tip.append(row);
      const tiers=tierEntries(r,w('标准','Standard','標準'));
      if(tiers.length>1&&(activeModel?activeModel===model:sorted.length<=3)){
        const tierLine=tiers.map(([tier,tr])=>`${tier} ${compact(tr.total)}`).join(' · ');
        tip.append(node('div','tip-tiers',tierLine));
      }
    }
    if(restCount>0){
      const other=node('div','tip-other'),otherAmount=node('span','',compact(restTotal));
      otherAmount.append(node('span','model-share',bucket.total?(restTotal/bucket.total*100).toFixed(1)+'%':'0%'));
      other.append(node('span','',w(`其余 ${restCount} 个模型`,`Other ${restCount} models`,`其餘 ${restCount} 個模型`)),otherAmount);
      tip.append(other);
    }
    const rect=target.getBoundingClientRect(),bounds=visibleBounds();
    const availH=bounds.bottom-bounds.top,availW=bounds.right-bounds.left;
    if(embedded&&(rect.bottom<=bounds.top||rect.top>=bounds.bottom||availH<56)){
      hideTip();return;
    }
    tip.style.maxWidth=Math.min(280,Math.max(0,availW-16))+'px';
    tip.style.maxHeight=Math.max(56,availH-16)+'px';
    tip.style.overflowY='auto';
    tip.style.left='0px';tip.style.top='0px';tip.scrollTop=0;
    tip.hidden=false;
    const placeOpts={labelGap:target.classList.contains('bar-column')?20:0};
    let r=tip.getBoundingClientRect();
    let pos=usageChartHelpers.placeTooltip(rect,r,bounds,placeOpts);
    if(pos.fits===false&&pos.maxVertical>=120){
      tip.style.maxHeight=Math.max(56,Math.floor(pos.maxVertical)-1)+'px';
      r=tip.getBoundingClientRect();
      pos=usageChartHelpers.placeTooltip(rect,r,bounds,placeOpts);
    }
    const scrollable=tip.scrollHeight>tip.clientHeight+1;
    tip.style.pointerEvents=scrollable?'auto':'none';
    tip.style.overscrollBehavior=scrollable?'contain':'';
    tip.style.left=Math.round(pos.left)+'px';
    tip.style.top=Math.round(pos.top)+'px';
  }
  const bindBucket=(button,bucket)=>{
    button.setAttribute('aria-label',(bucket.from===bucket.to?bucket.from:bucket.from+' – '+bucket.to)+': '+full(bucket.total)+' Token');
    button.addEventListener('pointerenter',()=>tooltip(bucket,button));
    button.addEventListener('pointerleave',event=>{
      if(event.relatedTarget&&$('tip').contains(event.relatedTarget))return;
      if($('tip').style.pointerEvents==='auto')scheduleHideTip();
      else hideTip();
    });
    button.addEventListener('focus',()=>tooltip(bucket,button));
    button.addEventListener('blur',event=>{if(event.relatedTarget&&$('tip').contains(event.relatedTarget))return;hideTip();});
    button.addEventListener('pointermove',event=>{const model=event.target.closest?.('.bar-segment')?.dataset.model||null;tooltip(bucket,button,model);});
    button.addEventListener('click',()=>{selected=bucket;anchor=bucket.from;showSelection();});
  };
  const safeToday=d=>(typeof d?.today==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d.today))?d.today:new Date().toISOString().slice(0,10);
  const syncDateState=d=>{
    const todayStr=safeToday(d);
    if(accountKey&&accountKey!==d?.accountKey){selected=null;disabledModels.clear();year=todayStr.slice(0,4);anchor=todayStr;}
    else{year||=todayStr.slice(0,4);anchor||=todayStr;}
    accountKey=d?.accountKey||null;
    return todayStr;
  };
  function showSelection(){const tStr=safeToday(value),bucket=selected||totals(tStr,tStr);text('selection-title',bucket.from===bucket.to?bucket.from:bucket.from+' – '+bucket.to);text('selection-value',full(bucket.total)+' Token · '+w(`${bucket.requests} 次请求`,`${bucket.requests} requests`,`${bucket.requests} 次請求`));}
  let renderedHeatCols=0;
  const embeddedHeatWindow=()=>{
    const wrap=view.querySelector('.heat-wrap'),wrapW=wrap?.clientWidth||0,baseW=wrapW>=80?wrapW-24:Math.max(180,(surface.clientWidth||380)-50);
    return Math.max(12,Math.min(20,Math.floor(baseW/19)));
  };
  function renderHeat(){
    if(!value)return;
    const todayStr=syncDateState(value);
    const yearStart=year+'-01-01',yearStartWeek=week(yearStart),end=year+'-12-31',totalWeeks=Math.floor((Date.parse(end)-Date.parse(yearStartWeek))/604800000)+1;
    let start=yearStartWeek,weeks=totalWeeks;
    const wrapEl=view.querySelector('.heat-wrap');
    if(embedded){
      const windowWeeks=heatMode==='week'?26:embeddedHeatWindow();
      const targetAnchor=year<todayStr.slice(0,4)?week(end):year>todayStr.slice(0,4)?add(yearStartWeek,(windowWeeks-1)*7):week(todayStr);
      const endCol=targetAnchor<yearStartWeek?yearStartWeek:(targetAnchor>week(end)?week(end):targetAnchor);
      const startOffset=Math.max(0,Math.floor((Date.parse(endCol)-Date.parse(yearStartWeek))/604800000)-windowWeeks+1);
      start=add(yearStartWeek,startOffset*7);weeks=Math.min(windowWeeks,totalWeeks-startOffset);
    }
    renderedHeatCols=(wrapEl?.clientWidth||0)>=80?weeks:0;
    $('heat').replaceChildren();$('months').replaceChildren();$('weekdays').replaceChildren();$('heat').className='heat'+(heatMode==='week'?' week':'');
    $('heat').style.gridTemplateColumns=`repeat(${weeks},minmax(0,1fr))`;
    if(heatMode==='week'){const wCols=Math.ceil(weeks/2);$('heat').style.setProperty('--heat-week-cols',String(wCols));$('heat').style.setProperty('grid-template-columns',`repeat(${wCols},minmax(0,1fr))`,'important');}
    const buckets=[];for(let i=0;i<(heatMode==='day'?weeks*7:weeks);i++){
      const date=add(start,heatMode==='day'?i:i*7),to=heatMode==='day'?date:add(date,6);
      buckets.push(heatMode==='day'?totals(date,date):totals(date<yearStart?yearStart:date,to>end?end:to));
    }
    const max=Math.max(1,...buckets.map(b=>b.total));
    for(const bucket of buckets){
      const button=node('button','');button.type='button';const future=bucket.from>todayStr||bucket.to<yearStart||bucket.from>end;
      button.dataset.level=bucket.total<=0?'0':String(Math.min(4,Math.max(1,Math.ceil(Math.sqrt(Math.min(1,bucket.total/max))*4))));if(future){button.className='future';button.disabled=true;}
      if(!future){
        bindBucket(button,bucket);
      }
      button.tabIndex=-1;$('heat').append(button);
    }
    const usable=[...$('heat').children].filter(b=>!b.disabled),lastActive=[...$('heat').children].reverse().find(b=>!b.disabled&&b.dataset.level!=='0');
    if(usable.length)(lastActive||usable.at(-1)).tabIndex=0;
    if(heatMode==='day'){
      $('months').style.gridTemplateColumns=`repeat(${weeks},minmax(0,1fr))`;
      let lastMonth=-1,lastCol=-3;
      for(let c=0;c<weeks;c++){
        let colMonth=-1;
        for(let r=0;r<7;r++){
          const day=add(start,c*7+r);if(day<yearStart||day>end)continue;
          const m=Number(day.slice(5,7));
          if(day.endsWith('-01')){colMonth=m;break;}
          if(colMonth===-1)colMonth=m;
        }
        if(colMonth!==-1&&colMonth!==lastMonth){
          lastMonth=colMonth;
          if(c-lastCol>=2&&(weeks<4||c<=weeks-2)){
            const label=node('span','',zh()?colMonth+'月':['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][colMonth-1]);
            label.style.gridColumn=String(c+1);label.style.gridRow='1';$('months').append(label);lastCol=c;
          }
        }
      }
      for(let i=0;i<7;i++)$('weekdays').append(node('span','',i%2===0?(zh()?['一','','三','','五','','日'][i]:['M','','W','','F','','S'][i]):''));
    }
    text('heat-sub',heatMode==='day'?(embedded?w(`每格代表一天 · 近 ${weeks} 周`,`Each square is one day · last ${weeks}w`,`每格代表一天 · 近 ${weeks} 週`):w('每格代表一天','Each square is one day','每格代表一天')):(embedded?w(`每格代表一周 · 近 ${weeks} 周`,`Each square is one week · last ${weeks}w`,`每格代表一週 · 近 ${weeks} 週`):w('每格代表一周 · 周一开始','Each square is one week · starts Monday','每格代表一週 · 週一開始')));
    const annual=totals(yearStart,end);text('heat-summary',w(`${year} 年 · ${full(annual.total)} Token`,`${year} · ${full(annual.total)} tokens`,`${year} 年 · ${full(annual.total)} Token`));
    for(const b of view.querySelectorAll('[data-heat]'))b.setAttribute('aria-pressed',String(b.dataset.heat===heatMode));showSelection();
    if(pendingScrollHeat){pendingScrollHeat=false;const wrap=view.querySelector('.heat-wrap');const align=()=>{if(!disposed&&wrap&&wrap.scrollWidth>wrap.clientWidth)wrap.scrollLeft=Math.max(0,wrap.scrollWidth-wrap.clientWidth);};align();requestAnimationFrame(align);}
  }
  function highlightModel(model){
    if(model)$('plot').dataset.highlight=model;else delete $('plot').dataset.highlight;
    for(const bar of $('plot').querySelectorAll('.bar-segment')){if(model&&bar.dataset.model===model)bar.dataset.highlight='true';else delete bar.dataset.highlight;}
  }
  const chartSummary=node('div','chart-summary');$('detail-title').after(chartSummary);
  const chartHeading=node('div','detail-heading');$('detail-title').before(chartHeading);chartHeading.append($('detail-title'),chartSummary);
  function monthAxisLabel(ym,index,endYear,compactWidth){
    const [y,m]=ym.split('-').map(Number),yy=String(y).slice(2);
    const showYear=m===1||String(y)!==endYear||(index===0&&!compactWidth);
    if(zh())return showYear?`${yy}年${m}月`:`${m}月`;
    const names=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return showYear?`${names[m-1]} '${yy}`:names[m-1];
  }
  let rangePreset='default',customFrom='',customTo='',customAnchor=null,lastRenderedRange=null,mergeTiers=true;
  const h=usageChartHelpers;
  const selectRangePreset=next=>{
    if(!next)return;
    if(next==='custom'&&(!customFrom||!customTo)){
      const today=safeToday(value),firstDate=value?.firstDate&&value.firstDate<=today?value.firstDate:null;
      const seed=lastRenderedRange||h.clampRange(h.presetRange('30d',today),firstDate,today)||{from:today,to:today};
      customFrom=seed.from;customTo=seed.to;
    }
    rangePreset=next;customAnchor=null;closeRange();renderChart();
  };
  const syncRangePicker=()=>{
    const options=[['default',w('默认窗口','Default window','預設視窗')],['7d',w('近 7 天','Last 7 days','近 7 天')],['30d',w('近 30 天','Last 30 days','近 30 天')],['90d',w('近 90 天','Last 90 days','近 90 天')],['thisMonth',w('本月','This month','本月')],['lastMonth',w('上月','Last month','上月')],['custom',w('自定义','Custom','自訂')]];
    const trigger=$('range-preset'),menu=$('range-menu');
    if(menu.children.length!==options.length){
      menu.replaceChildren(...options.map(([v,l])=>{
        const option=node('button','year-option');option.type='button';option.dataset.preset=v;option.setAttribute('role','option');option.tabIndex=-1;
        setMarkup(option,'<span></span><svg class="year-check" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>');
        option.firstElementChild.textContent=l;
        option.addEventListener('click',()=>selectRangePreset(option.dataset.preset));
        return option;
      }));
    }
    let activeLabel=options[0][1];
    options.forEach(([v,l],idx)=>{
      const option=menu.children[idx];if(!option)return;
      if(option.dataset.preset!==v)option.dataset.preset=v;
      if(option.firstElementChild.textContent!==l)option.firstElementChild.textContent=l;
      const selectedPreset=v===rangePreset;if(selectedPreset)activeLabel=l;
      option.setAttribute('aria-selected',String(selectedPreset));
    });
    text('range-preset-label',activeLabel);
    if(trigger.dataset.value!==rangePreset)trigger.dataset.value=rangePreset;
    trigger.setAttribute('aria-label',w('时间范围','Date range','時間範圍')+' · '+activeLabel);
    menu.setAttribute('aria-label',w('时间范围','Date range','時間範圍'));
    $('range-from').setAttribute('aria-label',w('开始日期','Start date','開始日期'));
    $('range-to').setAttribute('aria-label',w('结束日期','End date','結束日期'));
    $('range-from').hidden=rangePreset!=='custom';$('range-to').hidden=rangePreset!=='custom';
    if($('range-from').value!==customFrom)$('range-from').value=customFrom;
    if($('range-to').value!==customTo)$('range-to').value=customTo;
    const tierBtn=$('tier-merge-toggle');
    if(tierBtn){
      const lbl=w('合并档位','Merge tiers','合併檔位');
      if(tierBtn.textContent!==lbl)tierBtn.textContent=lbl;
      tierBtn.setAttribute('aria-pressed',String(mergeTiers));
      tierBtn.title=mergeTiers?w('当前按基础模型合并思考档位，点击展开各档位','Thinking tiers are merged by base model; click to split by tier','目前依基礎模型合併思考檔位，點擊展開各檔位'):w('当前按思考档位分别统计，点击合并同模型档位','Showing each thinking tier separately; click to merge by base model','目前依思考檔位分別統計，點擊合併同模型檔位');
    }
  };
  function renderChart(){
    if(!value)return;syncPalette();hideTip();syncRangePicker();
    const todayStr=syncDateState(value);
    const weekCount=embedded?8:12,monthCount=embedded?6:12;
    const buckets=[];
    const firstDate=value.firstDate&&value.firstDate<=todayStr?value.firstDate:null;
    const base=rangePreset==='custom'?{from:customFrom,to:customTo}:rangePreset!=='default'?h.presetRange(rangePreset,customAnchor||todayStr):null;
    const range=base?h.clampRange(base,firstDate,todayStr):null;
    if(range){
      for(const b of h.chartBuckets(range,period))buckets.push(totals(b.from,b.to,true));
      text('range-label',range.from+' – '+range.to);
      $('next').disabled=range.to>=todayStr;
    }else if(rangePreset!=='default'){
      $('next').disabled=true;
    }else{
    if(period==='day'){const start=month(anchor,0),end=add(month(anchor,1),-1);for(let date=start;date<=end;date=add(date,1))buckets.push(totals(date,date,true));text('range-label',start.slice(0,7));}
    else if(period==='week'){const start=add(week(anchor),-(weekCount-1)*7);for(let i=0;i<weekCount;i++){const from=add(start,i*7);buckets.push(totals(from,add(from,6),true));}text('range-label',start.slice(5)+' – '+add(week(anchor),6).slice(5));}
    else{for(let i=-(monthCount-1);i<=0;i++){const from=month(anchor,i);buckets.push(totals(from,add(month(from,1),-1),true));}text('range-label',buckets[0].from.slice(0,7)+' – '+month(anchor,0).slice(0,7));}
    $('next').disabled=period==='week'?week(anchor)>=week(todayStr):anchor.slice(0,7)>=todayStr.slice(0,7);
    }
    if(!buckets.length){
      lastRenderedRange=null;
      $('legend').replaceChildren();
      $('axis').replaceChildren();$('plot').replaceChildren();$('plot').append(node('div','chart-empty',w('所选区间无效或暂无用量','Invalid or empty date range','所選區間無效或無用量')));
      if($('legend-toggle'))$('legend-toggle').hidden=true;
      if($('curve-heat-hint'))$('curve-heat-hint').hidden=true;
      if($('ratio-strip'))$('ratio-strip').hidden=true;
      if($('pool-strip')){$('pool-strip').replaceChildren();$('pool-strip').hidden=true;}
      if($('table-toolbar'))$('table-toolbar').hidden=true;
      $('table-head').replaceChildren();$('table-body').replaceChildren();chartSummary.replaceChildren();
      return;
    }
    lastRenderedRange={from:buckets[0].from,to:buckets.at(-1).to>todayStr?todayStr:buckets.at(-1).to};
    const spanDays=Math.round((Date.parse(buckets.at(-1).to)-Date.parse(buckets[0].from))/86400000)+1;
    const heatHint=$('curve-heat-hint');
    if(heatHint){
      const showHint=chartMode==='curve'&&spanDays>90;
      heatHint.hidden=!showHint;
      if(showHint)patchText(heatHint,w('跨度 >90 天 · 切日历热力图','>90d span · Calendar heatmap','跨度 >90 天 · 切日曆熱力圖'));
    }
    const periodAll=totals(buckets[0].from,buckets.at(-1).to,false);
    const periodModels=value.models.filter(m=>(periodAll.models[m]?.total||0)>0||disabledModels.has(m)).sort((a,b)=>(periodAll.models[b]?.total||0)-(periodAll.models[a]?.total||0)||modelName(a).localeCompare(modelName(b)));
    patchKeyed($('legend'),periodModels,m=>m,()=>{
      const button=node('button',''),dot=node('i','dot'),lbl=document.createElement('span');
      button.type='button';button.append(dot,lbl);
      button.addEventListener('click',()=>{const m=button.dataset.model;if(!m)return;if(disabledModels.has(m))disabledModels.delete(m);else disabledModels.add(m);renderChart();});
      button.addEventListener('pointerenter',()=>{const m=button.dataset.model;highlightModel(!m||disabledModels.has(m)?null:m);});
      button.addEventListener('pointerleave',()=>highlightModel(null));
      return button;
    },(button,model)=>{
      button.dataset.model=model;
      button.firstChild.style.setProperty('--model-color',color(model));
      patchText(button.lastChild,modelName(model));
      patchAttr(button,'aria-pressed',String(!disabledModels.has(model)));
    });
    const toggleBtn=$('legend-toggle'),legendBtns=[...$('legend').querySelectorAll('button')],baseTop=legendBtns[0]?.offsetTop??0;
    let overflowCount=0;
    if($('legend').clientWidth>0&&legendBtns.length){
      if(toggleBtn)toggleBtn.hidden=true;
      overflowCount=legendBtns.filter(b=>b.offsetTop-baseTop>=44).length;
      if(overflowCount>0&&toggleBtn){toggleBtn.hidden=false;const nextBase=legendBtns[0]?.offsetTop??baseTop;overflowCount=legendBtns.filter(b=>b.offsetTop-nextBase>=44).length;}
    }else overflowCount=Math.max(0,periodModels.length-(embedded?6:8));
    const canFoldLegend=overflowCount>0;
    $('legend').classList.toggle('is-folded',canFoldLegend&&!legendExpanded);
    if(toggleBtn){if(canFoldLegend){toggleBtn.hidden=false;toggleBtn.setAttribute('aria-expanded',String(legendExpanded));toggleBtn.textContent=legendExpanded?w('收起图例','Show less','收起圖例'):w(`展开全部 (+${overflowCount})`,`+${overflowCount} more`,`展開全部 (+${overflowCount})`);}else toggleBtn.hidden=true;}
    const max=Math.max(1,...buckets.map(b=>b.total)),ceiling=max>1?Math.ceil(max/(10**Math.floor(Math.log10(max))))*10**Math.floor(Math.log10(max)):1;
    patchKeyed($('axis'),[0,1,2,3,4],i=>i,()=>node('span',''),(label,i)=>{
      patchText(label,compact(ceiling*i/4));
      label.style.bottom=(18+150*i/4)+'px';
    });
    $('plot').replaceChildren();$('plot').classList.toggle('is-dense',embedded&&buckets.length>14&&chartMode==='bars');
    for(let i=0;i<=4;i++){const line=node('i','grid-line');line.style.bottom=(18+150*i/4)+'px';$('plot').append(line);}
    const surfW=surface.clientWidth||0,dayStep=embedded&&surfW>0?(surfW<300?7:surfW<360?5:3):3,weekStep=embedded&&surfW>0?(surfW<300?3:surfW<360?2:1):1,monthStep=embedded&&surfW>0&&surfW<300?2:1,compactMonth=embedded&&surfW>0&&surfW<320,endYear=buckets.at(-1).from.slice(0,4);
    const keepLabel=(i,step)=>step<=1||(i===buckets.length-1||(i%step===0&&buckets.length-1-i>=Math.ceil(step/2)));
    const crossMonthDay=period==='day'&&(rangePreset!=='default'||buckets[0].from.slice(0,7)!==buckets.at(-1).from.slice(0,7)||!buckets[0].from.endsWith('-01'));
    const xLabelText=(bucket,i)=>period==='day'?(crossMonthDay?bucket.from.slice(5):String(i+1)):period==='week'?bucket.from.slice(5):monthAxisLabel(bucket.from.slice(0,7),i,endYear,compactMonth);
    let adaptiveThin=null;
    if(buckets.length>1&&(period==='month'||crossMonthDay||rangePreset!=='default')){
      const est=buckets.map((b,i)=>xLabelText(b,i).length*7+8);
      adaptiveThin=h.thinXLabels(est,Math.max(160,Math.round((surfW||520)*0.8)));
    }
    if(chartMode==='curve'&&buckets.some(b=>b.total>0)){
      const W=560,H=150,padTop=14;
      const stage=node('div','curve-stage');
      const svgNS='http://www.w3.org/2000/svg';
      const svg=document.createElementNS(svgNS,'svg');
      svg.setAttribute('class','curve-svg');svg.setAttribute('viewBox',`0 0 ${W} ${H}`);svg.setAttribute('preserveAspectRatio','none');svg.setAttribute('aria-hidden','true');
      const defs=document.createElementNS(svgNS,'defs');
      const grad=document.createElementNS(svgNS,'linearGradient');
      grad.setAttribute('id','usage-curve-grad');grad.setAttribute('x1','0');grad.setAttribute('y1','0');grad.setAttribute('x2','0');grad.setAttribute('y2','1');
      const s1=document.createElementNS(svgNS,'stop');s1.setAttribute('offset','0%');s1.setAttribute('stop-color','var(--pulse-accent)');s1.setAttribute('stop-opacity','0.30');
      const s2=document.createElementNS(svgNS,'stop');s2.setAttribute('offset','100%');s2.setAttribute('stop-color','var(--pulse-accent)');s2.setAttribute('stop-opacity','0.02');
      grad.append(s1,s2);defs.append(grad);svg.append(defs);
      const pts=buckets.map((b,i)=>{
        const x=buckets.length===1?W/2:((i+0.5)/buckets.length)*W;
        const y=H-((b.total||0)/ceiling)*(H-padTop);
        return{x,y,value:b.total||0,label:b.from===b.to?b.from.slice(5):`${b.from.slice(5)}–${b.to.slice(5)}`};
      });
      const bez=h.buildSmoothBezierPath(pts,H);
      const area=document.createElementNS(svgNS,'path');area.setAttribute('class','curve-area');area.setAttribute('d',bez.areaPath);
      const line=document.createElementNS(svgNS,'path');line.setAttribute('class','curve-line');line.setAttribute('d',bez.linePath);
      svg.append(area,line);
      if(bez.peak){
        const dot=document.createElementNS(svgNS,'circle');
        dot.setAttribute('class','curve-peak-dot');dot.setAttribute('cx',String(Number(bez.peak.x.toFixed(2))));dot.setAttribute('cy',String(Number(bez.peak.y.toFixed(2))));dot.setAttribute('r','3.5');
        svg.append(dot);
      }
      stage.append(svg);
      if(bez.peak){
        const badge=node('span','curve-peak-badge',`${bez.peak.label} · ${compact(bez.peak.value)}`);
        const leftPct=Math.max(12,Math.min(88,(bez.peak.x/W)*100));
        const topPx=Math.max(18,bez.peak.y-6);
        badge.style.left=`${leftPct.toFixed(1)}%`;badge.style.top=`${topPx.toFixed(1)}px`;
        stage.append(badge);
      }
      const hits=node('div','curve-hits'),xLabels=node('div','curve-x-labels');
      for(const [i,bucket]of buckets.entries()){
        const hit=node('button','curve-hit');hit.type='button';
        const dot=node('i','curve-hit-dot');dot.style.top=`${pts[i].y.toFixed(1)}px`;
        hit.append(dot);bindBucket(hit,bucket);hits.append(hit);
        const showX=(period==='day'?keepLabel(i,dayStep):period==='week'?keepLabel(i,weekStep):keepLabel(i,monthStep))&&(!adaptiveThin||adaptiveThin[i]);
        xLabels.append(node('span','curve-x-slot',showX?xLabelText(bucket,i):''));
      }
      stage.append(hits,xLabels);
      $('plot').append(stage);
    }else{
    for(const [i,bucket]of buckets.entries()){
      const button=node('button','bar-column');button.type='button';const stack=node('div','stack');
      const segments=periodModels.filter(model=>bucket.models[model]?.total>0);
      // Continuous stack: rounding clips only its outer top corners. Internal
      // separators are inset, so small values and total heights remain exact.
      for(const [j,model]of segments.entries()){const r=bucket.models[model],bar=node('i','bar-segment'),height=r.total/ceiling*150;bar.dataset.model=model;bar.setAttribute('aria-hidden','true');bar.style.setProperty('--model-color',color(model));bar.style.height=height+'px';if(j&&height>=3)bar.style.boxShadow='inset 0 -1px 0 color-mix(in srgb,var(--pulse-card,var(--pulse-background)) 82%,transparent)';stack.append(bar);}
      if(!bucket.total)stack.append(node('i','empty-bar'));button.append(stack);
      const showX=(period==='day'?keepLabel(i,dayStep):period==='week'?keepLabel(i,weekStep):keepLabel(i,monthStep))&&(!adaptiveThin||adaptiveThin[i]);
      if(showX)button.append(node('span','x-label',xLabelText(bucket,i)));
      bindBucket(button,bucket);$('plot').append(button);
    }
    }
    if(!buckets.some(b=>b.total))$('plot').append(node('div','chart-empty',w('所选时段暂无用量记录','No usage recorded in this period','所選時段尚無用量記錄')));
    const headLabels=[w('模型','Model','模型'),w('总 Token','Total tokens','總 Token'),w('未缓存输入','Uncached input','未快取輸入'),w('缓存读取','Cache read','快取讀取'),w('缓存命中率','Cache hit','快取命中率'),w('缓存写入','Cache write','快取寫入'),w('输出','Output','輸出')];
    patchKeyed($('table-head'),headLabels,(_,i)=>i,()=>node('th',''),(th,label)=>patchText(th,label));
    const rangeTotals=totals(buckets[0].from,buckets.at(-1).to,true);
    const rangeUncached=Object.values(rangeTotals.models).reduce((n,r)=>n+(r.uncached||0),0);
    const rangeRead=Object.values(rangeTotals.models).reduce((n,r)=>n+(r.cacheRead||0),0);
    const rangeWrite=Object.values(rangeTotals.models).reduce((n,r)=>n+(r.cacheWrite||0),0);
    const rangeOutput=Object.values(rangeTotals.models).reduce((n,r)=>n+(r.output||0),0);
    const rangeInput=rangeUncached+rangeRead+rangeWrite;
    const rangeHit=rangeInput>0?` · ${w('缓存命中','Cache hit','快取命中')} ${(rangeRead/rangeInput*100).toFixed(1)}%`:'';
    if(!chartSummary.firstChild||chartSummary.childNodes.length!==2){
      chartSummary.replaceChildren(node('strong',''),document.createTextNode(''));
    }
    patchText(chartSummary.firstChild,compact(rangeTotals.total)+' Token');
    patchText(chartSummary.lastChild,' · '+w(`${full(rangeTotals.requests)} 次请求`,`${full(rangeTotals.requests)} requests`,`${full(rangeTotals.requests)} 次請求`)+rangeHit);
    const ratioStrip=$('ratio-strip');
    if(ratioStrip){
      const ratioTotal=rangeUncached+rangeRead+rangeOutput;
      ratioStrip.hidden=ratioTotal<=0;
      if(ratioTotal>0){
        $('ratio-seg-uncached').style.width=`${(rangeUncached/ratioTotal*100).toFixed(2)}%`;
        $('ratio-seg-cache').style.width=`${(rangeRead/ratioTotal*100).toFixed(2)}%`;
        $('ratio-seg-output').style.width=`${(rangeOutput/ratioTotal*100).toFixed(2)}%`;
        const ratioItems=[
          ['uncached','ratio-seg-uncached',w('新输入','New input','新輸入'),rangeUncached],
          ['cache','ratio-seg-cache',w('缓存读取','Cache read','快取讀取'),rangeRead],
          ['output','ratio-seg-output',w('输出','Output','輸出'),rangeOutput],
        ];
        patchKeyed($('ratio-meta'),ratioItems,it=>it[0],it=>{
          const wrap=node('span','ratio-item'),dot=node('i','ratio-dot '+it[1]),lbl=document.createElement('span'),val=document.createElement('strong');
          wrap.append(dot,lbl,val);return wrap;
        },(wrap,it)=>{
          patchText(wrap.children[1],it[2]);
          patchText(wrap.children[2],`${compact(it[3])} (${(it[3]/ratioTotal*100).toFixed(0)}%)`);
        });
      }
    }
    const pools={gemini:{total:0,requests:0},'3p':{total:0,requests:0},local:{total:0,requests:0},other:{total:0,requests:0}};
    for(const [model,r]of Object.entries(rangeTotals.models)){
      const pk=modelPool(model);pools[pk].total+=r.total||0;pools[pk].requests+=r.requests||0;
    }
    const poolStrip=$('pool-strip');
    if(poolStrip){
      const poolNames={gemini:language.t('poolGemini'),'3p':language.t('pool3p'),local:language.t('poolLocal'),other:language.t('poolOther')};
      const entries=Object.entries(pools).filter(([,v])=>v.total>0||v.requests>0);
      poolStrip.hidden=!entries.length;
      patchKeyed(poolStrip,entries,([pk])=>pk,()=>{
        const pill=node('div','pool-pill'),name=node('span','pool-pill-name'),val=node('span','pool-pill-val'),num=document.createElement('span'),meta=node('span','pool-pill-meta');
        val.append(num,meta);pill.append(name,val);return pill;
      },(pill,[pk,v])=>{
        const share=rangeTotals.total?` (${(v.total/rangeTotals.total*100).toFixed(0)}%)`:'';
        patchText(pill.children[0],poolNames[pk]||pk);
        patchText(pill.children[1].children[0],compact(v.total));
        patchText(pill.children[1].children[1],`${share} · ${full(v.requests)}`);
      });
    }
    const modelEntries=Object.entries(rangeTotals.models);
    const tableToolbar=$('table-toolbar');
    if(tableToolbar){
      tableToolbar.hidden=modelEntries.length<2;
      patchText($('table-sort-label'),w('排序','Sort by','排序'));
      const sortLabels={total:w('总 Token','Tokens','總 Token'),hit:w('缓存命中','Cache hit','快取命中'),output:w('输出','Output','輸出'),requests:w('请求数','Calls','請求數')};
      for(const b of $('table-sort-seg').querySelectorAll('button')){
        patchText(b,sortLabels[b.dataset.tableSort]||'');
        patchAttr(b,'aria-pressed',String(b.dataset.tableSort===tableSort));
      }
    }
    const hitRateOf=r=>{const inp=(r.uncached||0)+(r.cacheRead||0)+(r.cacheWrite||0);return inp>0?(r.cacheRead||0)/inp:-1;};
    const sortMetric=r=>tableSort==='hit'?hitRateOf(r):tableSort==='output'?(r.output||0):tableSort==='requests'?(r.requests||0):(r.total||0);
    const sortedModels=modelEntries.sort((a,b)=>(sortMetric(b[1])-sortMetric(a[1]))||(b[1].total-a[1].total)||modelName(a[0]).localeCompare(modelName(b[0])));
    patchKeyed($('table-body'),sortedModels,([model])=>model,()=>{
      const row=node('tr',''),label=node('td',''),dot=node('span','dot'),nameNode=document.createElement('span'),badge=node('span','tier-pill');
      badge.hidden=true;label.append(dot,nameNode,badge);
      row.append(label,node('td',''),node('td',''),node('td',''),node('td',''),node('td',''),node('td',''));
      row.addEventListener('pointerenter',()=>{if(row.dataset.model)highlightModel(row.dataset.model);});
      row.addEventListener('pointerleave',()=>highlightModel(null));
      return row;
    },(row,[model,r])=>{
      row.dataset.model=model;
      const hitInput=(r.uncached||0)+(r.cacheRead||0)+(r.cacheWrite||0),hitCell=hitInput>0?`${((r.cacheRead||0)/hitInput*100).toFixed(1)}%`:'—';
      const label=row.children[0],dot=label.children[0],nameNode=label.children[1],badge=label.children[2];
      dot.style.setProperty('--model-color',color(model));
      patchText(nameNode,modelName(model));
      const tiers=tierEntries(r,w('标准','Standard','標準'));
      if(tiers.length>1){
        badge.hidden=false;
        patchText(badge,w(`${tiers.length} 档`,`${tiers.length} tiers`,`${tiers.length} 檔`));
        const breakdown=tiers.map(([tier,tr])=>`${tier}: ${full(tr.total)}`).join('\n');
        badge.title=row.title=w('档位明细','Tier breakdown','檔位明細')+'\n'+breakdown;
      }else{
        badge.hidden=true;badge.title='';row.title='';
      }
      patchText(row.children[1],full(r.total));
      patchText(row.children[2],full(r.uncached));
      patchText(row.children[3],full(r.cacheRead));
      patchText(row.children[4],hitCell);
      patchText(row.children[5],full(r.cacheWrite));
      patchText(row.children[6],full(r.output));
    });
    for(const b of view.querySelectorAll('[data-period]'))b.setAttribute('aria-pressed',String(b.dataset.period===period));
    for(const b of view.querySelectorAll('[data-chart-mode]')){
      patchText(b,b.dataset.chartMode==='bars'?w('柱状','Bars','柱狀'):w('曲线','Curve','曲線'));
      patchAttr(b,'aria-pressed',String(b.dataset.chartMode===chartMode));
    }
    syncTableOverflow();
    if(pendingScrollChart){pendingScrollChart=false;const wrap=view.querySelector('.chart-wrap');const lastIdx=buckets.findLastIndex(b=>b.total>0);const align=()=>{if(!disposed&&wrap&&wrap.scrollWidth>wrap.clientWidth){wrap.scrollLeft=lastIdx>=Math.floor(buckets.length/2)?Math.max(0,wrap.scrollWidth-wrap.clientWidth):0;}};align();requestAnimationFrame(align);}
  }
  function render(){
    renderGuide();
    if(!value){
      closeYear(false);closeRange(false);hideTip();$('overview').hidden=true;$('details').hidden=true;$('usage-waiting').hidden=false;
      const sc=$('scope-controls');if(sc)sc.hidden=typeof onScope!=='function';
    text('usage-waiting',w('正在重新连接统计…','Reconnecting usage…','正在重新連線統計資料…'));text('subtitle',w('正在重新连接本机统计','Reconnecting local usage','正在重新連線本機統計'));text('coverage','');text('timezone','');$('alert').hidden=true;
      for(const metric of $('totals').children){metric.title='';metric.querySelector('.value')?.replaceChildren(node('span','','—'));}
      return;
    }
    $('usage-waiting').hidden=true;
    syncPalette();
    const activeScope=pendingScope||(value.scope==='local'?'local':'account');
    text('title',w('用量统计','Token usage','用量統計'));dialog?.setAttribute('aria-label',w('用量统计','Token usage','用量統計'));text('subtitle',activeScope==='local'?w(`本机 ${hostLabel} · 全部流经统计`,`Local ${hostLabel} · all local`,`本機 ${hostLabel} · 本機全部`):w(`本机 ${hostLabel} · 当前账号`,`Local ${hostLabel} · current account`,`本機 ${hostLabel} · 目前帳號`));
    const scopeControls=$('scope-controls');if(scopeControls){
      const hideControls=typeof onScope!=='function';
      if(scopeControls.hidden!==hideControls)scopeControls.hidden=hideControls;
      const scopeLabel=w('统计范围','Usage scope','統計範圍');
      if(scopeControls.getAttribute('aria-label')!==scopeLabel)scopeControls.setAttribute('aria-label',scopeLabel);
      if(scopeControls.dataset.activeScope!==activeScope)scopeControls.dataset.activeScope=activeScope;
      for(const b of scopeControls.querySelectorAll('button')){
        const k=b.dataset.usageScope,lbl=k==='local'?language.t('usageScopeLocal'):language.t('usageScopeAccount'),pressed=String(activeScope===k);
        if(b.textContent!==lbl)b.textContent=lbl;
        if(b.getAttribute('aria-pressed')!==pressed)b.setAttribute('aria-pressed',pressed);
      }
    }
    if(value.scope==='account'&&value.accountAvailable===false&&!scopeLoading){
      text('overview-tab',w('概览','Overview','概覽'));text('details-tab',w('详情','Details','詳細資料'));
      closeYear(false);closeRange(false);hideTip();$('overview').hidden=true;$('details').hidden=true;$('usage-waiting').hidden=false;
      text('usage-waiting',w('当前未检测到登录账号，可切换到「本机全部」查看统计，或在 Antigravity 登录后重试。','No signed-in account detected. Switch to All local or sign in to view account usage.','目前未偵測到登入帳號，可切換至「本機全部」檢視統計，或於 Antigravity 登入後重試。'));
      languagePicker?.update();for(const [id,label]of [['locale',language.t('language')],['refresh',w('刷新用量','Refresh usage','重新整理用量')],['close',w('关闭','Close','關閉')]]){$(id).setAttribute('aria-label',label);$(id).title=label;}
      for(const metric of $('totals').children){metric.title='';metric.querySelector('.value')?.replaceChildren(node('span','','—'));}
      text('coverage','');text('timezone','');$('alert').hidden=true;return;
    }
    text('overview-tab',w('活动概览','Activity','活動總覽'));text('details-tab',w('用量详情','Usage details','用量詳細資料'));text('activity-title',w('Token 活动','Token activity','Token 活動'));text('detail-title',w('按模型统计','Usage by model','依模型統計'));
    languagePicker?.update();for(const [id,label]of [['locale',language.t('language')],['refresh',w('刷新用量','Refresh usage','重新整理用量')],['close',w('关闭','Close','關閉')]]){$(id).setAttribute('aria-label',label);$(id).title=label;}text('less',w('少','Less','少'));text('more',w('多','More','多'));text('selection-details',w('查看明细','View breakdown','檢視明細'));
    for(const b of view.querySelectorAll('[data-heat]'))b.textContent=b.dataset.heat==='day'?w('每天','Daily','每日'):w('每周','Weekly','每週');
    for(const b of view.querySelectorAll('[data-period]'))b.textContent=({day:w('天','Day','日'),week:w('周','Week','週'),month:w('月','Month','月')})[b.dataset.period];
    $('overview-tab').setAttribute('aria-selected',String(tab==='overview'));$('details-tab').setAttribute('aria-selected',String(tab==='details'));$('overview').hidden=tab!=='overview';$('details').hidden=tab!=='details';
    patchKeyed($('totals'),[
      ['today',w('今日用量','Today','今日用量'),value.todayTokens],
      ['week',w('本周用量','This week','本週用量'),value.weekTokens],
      ['month',w('本月用量','This month','本月用量'),value.monthTokens],
      ['all',w('累计用量','All time','累積用量'),value.totalTokens],
    ],it=>it[0],()=>{
      const metric=node('div','metric'),lbl=node('label',''),val=node('div','value'),num=document.createElement('span'),unit=node('span','unit','Token');
      val.append(num,unit);metric.append(lbl,val);return metric;
    },(metric,[,label,total])=>{
      const val=metric.children[1];
      if(val.children.length!==2)val.replaceChildren(document.createElement('span'),node('span','unit','Token'));
      patchText(metric.children[0],label);
      patchText(val.children[0],compact(total));
      patchText(val.children[1],'Token');
      const title=full(total)+' Token';
      if(metric.title!==title)metric.title=title;
    });
    const todayStr=syncDateState(value);
    const years=[];const first=Number(value.firstDate?.slice(0,4)||todayStr.slice(0,4)),currentYear=Number(todayStr.slice(0,4)),minimum=Math.max(first,currentYear-10);for(let y=currentYear;y>=minimum;y--)years.push(y);
    if($('year').dataset.years!==years.join(',')){
      $('year-menu').replaceChildren(...years.map(y=>{const option=node('button','year-option');option.type='button';option.dataset.year=String(y);option.setAttribute('role','option');option.tabIndex=-1;
        setMarkup(option,'<span></span><svg class="year-check" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>');option.firstElementChild.textContent=String(y);
        option.addEventListener('click',()=>{year=String(y);pendingScrollHeat=embedded;syncYear();closeYear();renderHeat();});return option;}));$('year').dataset.years=years.join(',');
    }
    syncYear();
    text('coverage',w(`已记录 ${full(value.requests)} 次请求${value.firstDate?' · 始于 '+value.firstDate:''}`,`${full(value.requests)} requests recorded${value.firstDate?' · since '+value.firstDate:''}`,`已記錄 ${full(value.requests)} 次請求${value.firstDate?' · 起始於 '+value.firstDate:''}`));
    text('timezone',value.timeZone+' · '+(value.syncing||value.retryingConversations>0?w('正在同步历史…','Syncing history…','正在同步歷程記錄…'):w('本地统计','Local usage','本機統計')));
    const alerts=[];if(value.unknownRequests)alerts.push(w(`${value.unknownRequests} 次请求日期未知，共 ${compact(value.unknownTokens)} Token`,`${value.unknownRequests} undated requests · ${compact(value.unknownTokens)} tokens`,`${value.unknownRequests} 次請求日期未知，共 ${compact(value.unknownTokens)} Token`));
    const confirmedMissing=value.confirmedMissingConversations??(value.syncing?0:value.missingConversations);
    if(value.unreadableFiles||confirmedMissing>0&&!value.syncing||value.persistenceError)alerts.push(w('部分记录暂不可读取，用量可能不完整','Some records are unavailable; usage may be incomplete','部分記錄暫無法讀取，用量可能不完整'));
    if(value.partialRequests>0)alerts.push(w(`${full(value.partialRequests)} 次请求缺少部分 Token 字段`,`${full(value.partialRequests)} requests missing a token field`,`${full(value.partialRequests)} 次請求缺少部分 Token 欄位`));
    $('alert').hidden=!alerts.length;text('alert',alerts.join(' · '));
    if(tab==='overview')renderHeat();else renderChart();
  }
  function changeTab(next,notify=false){if(!['overview','details'].includes(next))return;closeYear(false);closeRange(false);tab=next;pendingScrollHeat=embedded&&next==='overview';pendingScrollChart=embedded&&next==='details';hideTip();if(!embedded)$('page-body').scrollTop=0;if(isActive()||!embedded)render();if(notify&&typeof onTabChange==='function')onTabChange(next);}
  $('overview-tab').addEventListener('click',()=>changeTab('overview',true));$('details-tab').addEventListener('click',()=>changeTab('details',true));
  for(const b of view.querySelectorAll('[data-chart-mode]'))b.addEventListener('click',()=>{
    const next=b.dataset.chartMode==='curve'?'curve':'bars';
    if(next===chartMode)return;
    chartMode=next;renderChart();
  });
  for(const b of view.querySelectorAll('[data-table-sort]'))b.addEventListener('click',()=>{
    const next=b.dataset.tableSort;
    if(!next||next===tableSort)return;
    tableSort=next;renderChart();
  });
  $('curve-heat-hint')?.addEventListener('click',()=>changeTab('overview',true));
  for(const button of view.querySelectorAll('[data-usage-scope]'))button.addEventListener('click',()=>{
    if(disposed||!onScope)return;
    const next=button.dataset.usageScope,currentScope=pendingScope||(value?.scope==='local'?'local':'account');
    if(!next||next===currentScope)return;
    pendingScope=next;
    const cached=scopeCache.get(next);
    if(cached){
      const data=normalizeUsageData(cached,mergeTiers);
      syncDateState(data);rawValue=cached;value=data;scopeLoading=false;delete page.dataset.scopeLoading;lastKey=contentKey(cached);render();animateScopeChange();
    }else{
      scopeLoading=true;page.dataset.scopeLoading='true';render();
    }
    void Promise.resolve(onScope(next)).then(()=>{
      if(!disposed&&pendingScope===next){pendingScope=null;scopeLoading=false;delete page.dataset.scopeLoading;if(isActive())render();}
    },()=>{
      if(!disposed&&pendingScope===next){pendingScope=null;scopeLoading=false;delete page.dataset.scopeLoading;if(isActive())render();}
    });
  });
  for(const b of view.querySelectorAll('[data-heat]'))b.addEventListener('click',()=>{heatMode=b.dataset.heat;pendingScrollHeat=embedded;renderHeat();});
  for(const b of view.querySelectorAll('[data-period]'))b.addEventListener('click',()=>{period=b.dataset.period;pendingScrollChart=embedded;renderChart();});
  function syncYear(){
    text('year-label',String(year));$('year').setAttribute('aria-label',w('选择年份','Select year','選取年份')+' · '+year);$('year-menu').setAttribute('aria-label',w('年份','Year','年份'));
    for(const option of $('year-menu').children)option.setAttribute('aria-selected',String(option.dataset.year===String(year)));
  }
  function closeYear(restore=true){if(!$('year-menu').matches(':popover-open'))return;$('year-menu').hidePopover();$('year').setAttribute('aria-expanded','false');if(restore)$('year').focus({preventScroll:true});}
  function positionYear(){
    if(!$('year-menu').matches(':popover-open'))return;const menu=$('year-menu'),r=$('year').getBoundingClientRect(),bounds=visibleBounds();
    if(embedded)menu.style.maxHeight=Math.max(0,Math.min(232,bounds.bottom-bounds.top-24))+'px';
    const width=menu.offsetWidth,height=menu.offsetHeight;
    menu.style.left=Math.max(bounds.left+12,Math.min(r.right-width,bounds.right-width-12))+'px';const below=r.bottom+7;
    menu.style.top=(below+height<=bounds.bottom-12?below:Math.max(bounds.top+12,r.top-height-7))+'px';
  }
  function closeRange(restore=true){if(!$('range-menu').matches(':popover-open'))return;$('range-menu').hidePopover();$('range-preset').setAttribute('aria-expanded','false');if(restore)$('range-preset').focus({preventScroll:true});}
  function positionRange(){
    if(!$('range-menu').matches(':popover-open'))return;const menu=$('range-menu'),r=$('range-preset').getBoundingClientRect(),bounds=visibleBounds();
    if(embedded)menu.style.maxHeight=Math.max(0,Math.min(232,bounds.bottom-bounds.top-20))+'px';
    const width=menu.offsetWidth,height=menu.offsetHeight;
    menu.style.left=Math.max(bounds.left+10,Math.min(r.left,bounds.right-width-10))+'px';
    const maxBottom=Math.min(bounds.bottom,window.innerHeight)-10,below=r.bottom+6;
    menu.style.top=(below+height<=maxBottom?below:Math.max(bounds.top+10,r.top-height-6))+'px';
  }
  function openRange(){
    closeYear(false);hideTip();$('range-menu').showPopover();$('range-preset').setAttribute('aria-expanded','true');positionRange();
    ($('range-menu').querySelector('[aria-selected=true]')||$('range-menu').firstElementChild)?.focus({preventScroll:true});
  }
  function openYear(){
    closeRange(false);hideTip();$('year-menu').showPopover();$('year').setAttribute('aria-expanded','true');positionYear();
    ($('year-menu').querySelector('[aria-selected=true]')||$('year-menu').firstElementChild)?.focus({preventScroll:true});
  }
  $('year').addEventListener('click',()=>{$('year-menu').matches(':popover-open')?closeYear():openYear();});
  $('year').addEventListener('keydown',event=>{if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();openYear();if(event.key==='Home')$('year-menu').firstElementChild?.focus();if(event.key==='End')$('year-menu').lastElementChild?.focus();}});
  $('year-menu').addEventListener('keydown',event=>{
    const options=[...$('year-menu').children],current=options.indexOf(view.activeElement);let next=null;
    if(event.key==='ArrowDown')next=Math.min(options.length-1,current+1);else if(event.key==='ArrowUp')next=Math.max(0,current-1);else if(event.key==='Home')next=0;else if(event.key==='End')next=options.length-1;
    if(next!==null){event.preventDefault();options[next]?.focus({preventScroll:true});}else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeYear();}else if(event.key==='Tab')closeYear();
  });
  $('range-preset').addEventListener('click',()=>{$('range-menu').matches(':popover-open')?closeRange():openRange();});
  $('range-preset').addEventListener('keydown',event=>{if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();openRange();if(event.key==='Home')$('range-menu').firstElementChild?.focus();if(event.key==='End')$('range-menu').lastElementChild?.focus();}});
  $('range-menu').addEventListener('keydown',event=>{
    const options=[...$('range-menu').children],current=options.indexOf(view.activeElement);let next=null;
    if(event.key==='ArrowDown')next=Math.min(options.length-1,current+1);else if(event.key==='ArrowUp')next=Math.max(0,current-1);else if(event.key==='Home')next=0;else if(event.key==='End')next=options.length-1;
    if(next!==null){event.preventDefault();options[next]?.focus({preventScroll:true});}else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeRange();}else if(event.key==='Tab')closeRange();
  });
  const handleOutsideMenuPointer=event=>{const path=event.composedPath();if(!path.includes($('year'))&&!path.includes($('year-menu')))closeYear(false);if(!path.includes($('range-preset'))&&!path.includes($('range-menu')))closeRange(false);};
  const handleScrollClose=()=>{closeYear(false);closeRange(false);if(!$('tip').hidden)hideTip();};
  const syncTableOverflow=()=>{
    if(!embedded||disposed)return;
    const wrap=view.querySelector('.table-wrap'),table=wrap?.querySelector('.table');
    if(!wrap||!table)return;
    wrap.classList.toggle('has-x-overflow',table.scrollWidth>wrap.clientWidth+1);
  };
  view.addEventListener('pointerdown',handleOutsideMenuPointer);
  document.addEventListener('pointerdown',handleOutsideMenuPointer);
  if(embedded)window.addEventListener('scroll',handleScrollClose,{passive:true});
  else $('page-body').addEventListener('scroll',handleScrollClose,{passive:true});
  window.addEventListener('resize',positionYear);
  window.addEventListener('resize',positionRange);
  window.addEventListener('resize',positionDialog);
  const heatWrap=view.querySelector('.heat-wrap');
  const heatObserver=embedded&&typeof ResizeObserver==='function'&&heatWrap?new ResizeObserver(()=>{
    if(disposed)return;
    syncTableOverflow();
    if($('overview').hidden||heatMode!=='day'||!value)return;
    if(embeddedHeatWindow()!==renderedHeatCols)renderHeat();
  }):null;
  heatObserver?.observe(heatWrap);
  if(embedded&&heatObserver)heatObserver.observe(page);
  $('heat').addEventListener('keydown',event=>{
    const buttons=[...$('heat').children],index=buttons.indexOf(event.target);if(index<0)return;
    const delta=heatMode==='day'?{ArrowLeft:-7,ArrowRight:7,ArrowUp:-1,ArrowDown:1}:{ArrowLeft:-1,ArrowRight:1,ArrowUp:-Math.ceil(buttons.length/2),ArrowDown:Math.ceil(buttons.length/2)};
    let next=event.key==='Home'?buttons.findIndex(b=>!b.disabled):event.key==='End'?buttons.findLastIndex(b=>!b.disabled):index+(delta[event.key]??NaN);
    if(!Number.isFinite(next)||next<0||next>=buttons.length||buttons[next].disabled)return;event.preventDefault();event.target.tabIndex=-1;buttons[next].tabIndex=0;buttons[next].focus();
  });
  $('legend').addEventListener('pointerleave',()=>highlightModel(null));$('plot').addEventListener('pointerleave',()=>highlightModel(null));
  $('legend-toggle').addEventListener('click',()=>{legendExpanded=!legendExpanded;renderChart();});
  $('selection-details').addEventListener('click',()=>{anchor=(selected?.from||safeToday(value));period=heatMode;changeTab('details',true);});
  for(const [id,step]of [['previous',-1],['next',1]])$(id).addEventListener('click',()=>{
    const today=safeToday(value);
    if(rangePreset==='custom'&&/^\d{4}-\d{2}-\d{2}$/.test(customFrom)&&/^\d{4}-\d{2}-\d{2}$/.test(customTo)){
      const span=Math.round((Date.parse(customTo)-Date.parse(customFrom))/86400000)+1;
      const nextFrom=h.addDays(customFrom,step*span),nextTo=h.addDays(customTo,step*span);
      if(step>0&&nextTo>today){customFrom=h.addDays(today,-(span-1));customTo=today;}else{customFrom=nextFrom;customTo=nextTo;}
    }else if(rangePreset==='thisMonth'){
      const curYm=(customAnchor||today).slice(0,7)+'-01',nextYm=h.addMonths(curYm,step);
      const monthEnd=h.addDays(h.addMonths(nextYm,1),-1);
      customAnchor=nextYm.slice(0,7)>=today.slice(0,7)?today:monthEnd;
    }else if(rangePreset==='lastMonth'){
      const curYm=(customAnchor||today).slice(0,7)+'-01',nextYm=h.addMonths(curYm,step),maxAnchor=h.addMonths(today.slice(0,7)+'-01',1);
      customAnchor=nextYm>maxAnchor?maxAnchor:nextYm;
    }else if(rangePreset!=='default'){
      const base=h.presetRange(rangePreset,today),span=base?Math.round((Date.parse(base.to)-Date.parse(base.from))/86400000)+1:1;
      const shifted=h.addDays(customAnchor||today,step*span);
      customAnchor=shifted>today?today:shifted;
    }else anchor=period==='day'?month(anchor,step):period==='week'?add(anchor,step*(embedded?8:12)*7):month(anchor,step*(embedded?6:12));
    renderChart();
  });
  $('range-from').addEventListener('change',()=>{customFrom=$('range-from').value||'';renderChart();});
  $('range-to').addEventListener('change',()=>{customTo=$('range-to').value||'';renderChart();});
  $('tier-merge-toggle').addEventListener('click',()=>{
    mergeTiers=!mergeTiers;disabledModels.clear();paletteKey='';
    value=rawValue?normalizeUsageData(rawValue,mergeTiers):null;
    lastKey=rawValue?contentKey(rawValue):'';
    renderChart();
  });
  const languagePicker=embedded?null:language.mountLanguagePicker({button:$('locale'),label:$('locale-label'),parent:dialog,choose:onLanguage});
  $('refresh').addEventListener('click',async()=>{
    if(busy||disposed)return;busy=true;const button=$('refresh'),turn=600,started=performance.now();button.disabled=true;button.setAttribute('aria-busy','true');
    refreshMotion=button.querySelector('svg').animate([{transform:'rotate(0deg)'},{transform:'rotate(360deg)'}],{duration:turn,iterations:Infinity});
    try{await onRefresh();}
    catch{if(!disposed){text('alert',w('暂时无法刷新，请稍后重试','Refresh unavailable. Try again shortly.','暫時無法重新整理，請稍後重試'));$('alert').hidden=false;}}
    finally{
      // Fast requests still paint one whole turn. Slow requests finish their
      // current turn, so cancel never snaps a half-rotated icon back to zero.
      if(!disposed){const elapsed=performance.now()-started,remaining=Math.max(turn,Math.ceil(elapsed/turn)*turn)-elapsed;
        await new Promise(resolve=>{finishRefresh=resolve;refreshDelay=setTimeout(resolve,Math.max(0,remaining));});}
      clearTimeout(refreshDelay);refreshDelay=null;finishRefresh=null;refreshMotion?.cancel();refreshMotion=null;busy=false;
      if(!disposed){button.disabled=false;button.setAttribute('aria-busy','false');}
    }
  });
  // Native showModal()/close() changes inertness across the complete host DOM.
  // In long chats this alone can block Chromium for seconds. A top-layer
  // popover keeps the same backdrop without touching every background node.
  // Contain pointer, focus, Tab, Escape and scrolling explicitly instead.
  function positionDialog(){
    if(embedded||!dialog?.open)return;
    const vw=typeof window!=='undefined'?window.innerWidth||0:0,b=vw>0?getBounds?.():null;
    if(!b||(b.left<=1&&b.right>=vw-1)){
      dialog.style.removeProperty('inset');dialog.style.removeProperty('margin');
      dialog.style.width='min(1040px,calc(100vw - 40px))';
      return;
    }
    const avail=Math.max(0,b.right-b.left),pad=avail>=320?20:12;
    const width=Math.max(0,Math.min(1040,avail-pad*2));
    const left=Math.round(b.left+(avail-width)/2);
    dialog.style.inset='0 auto 0 '+left+'px';
    dialog.style.margin='auto 0';
    dialog.style.width=width+'px';
  }
  let guardsAttached=false;
  function attachModalGuards(){
    if(embedded||disposed||guardsAttached)return;
    guardsAttached=true;
    document.addEventListener('focusin',containFocus,true);document.addEventListener('keydown',containKeys,true);
    document.addEventListener('wheel',containScroll,{capture:true,passive:false});document.addEventListener('touchmove',containScroll,{capture:true,passive:false});
    for(const type of ['pointerdown','mousedown','click'])document.addEventListener(type,containPointer,true);
  }
  function detachModalGuards(){
    if(!guardsAttached)return;
    guardsAttached=false;
    document.removeEventListener('focusin',containFocus,true);document.removeEventListener('keydown',containKeys,true);
    document.removeEventListener('wheel',containScroll,true);document.removeEventListener('touchmove',containScroll,true);
    for(const type of ['pointerdown','mousedown','click'])document.removeEventListener(type,containPointer,true);
  }
  function present(){
    if(embedded||dialog.matches(':popover-open'))return;
    dialog.removeAttribute('open');dialog.showPopover();dialog.setAttribute('open','');
    attachModalGuards();
    positionDialog();
    $('locale').focus({preventScroll:true});
  }
  function conceal(){
    detachModalGuards();
    if(!embedded&&dialog.matches(':popover-open'))dialog.hidePopover();
    dialog?.removeAttribute('open');
  }
  function close(){languagePicker?.close(false);closeYear(false);closeRange(false);if(!embedded)conceal();hideTip();opener?.focus({preventScroll:true});}
  const contentKey=data=>JSON.stringify([{...(data||{}),updatedAt:undefined},language.language,themeSignature(),typeof onScope==='function',pendingScope,scopeLoading,mergeTiers]);
  const within=event=>event.composedPath().includes(surface);
  function containFocus(event){if(!disposed&&dialog.open&&!within(event)){$('locale').focus({preventScroll:true});}}
  function containKeys(event){
    if(disposed||!dialog.open)return;
    if(event.key==='Escape'){
      event.preventDefault();event.stopImmediatePropagation();
      if($('year-menu').matches(':popover-open'))closeYear();else if($('range-menu').matches(':popover-open'))closeRange();else close();return;
    }
    if(event.key!=='Tab')return;
    // The year menu retains its own Tab dismissal; focus stays in the dialog.
    if($('year-menu').matches(':popover-open'))closeYear(false);
    if($('range-menu').matches(':popover-open'))closeRange(false);
    const controls=[...view.querySelectorAll('button,input,select,a[href],[tabindex]')].filter(n=>n.tabIndex>=0&&!n.disabled&&n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
    if(!controls.length){event.preventDefault();return;}
    const index=controls.indexOf(view.activeElement);
    if(index<0||event.shiftKey&&index===0||!event.shiftKey&&index===controls.length-1){
      event.preventDefault();event.stopImmediatePropagation();(event.shiftKey?controls.at(-1):controls[0]).focus({preventScroll:true});
    }
  }
  function containScroll(event){if(!disposed&&dialog.open&&!within(event))event.preventDefault();}
  function containPointer(event){
    if(disposed||!dialog.open)return;
    const r=dialog.getBoundingClientRect();
    const backdropHit=event.composedPath()[0]===dialog;
    if(!within(event)||backdropHit&&(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)){event.preventDefault();event.stopImmediatePropagation();if(event.type==='click')close();}
  }
  if(!embedded){
    $('close').addEventListener('click',close);dialog.addEventListener('cancel',event=>{event.preventDefault();close();});dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)close();}});
  }
  // CSS surfaces update immediately; JS model colors must follow in the same
  // theme change, rather than waiting for the next metrics poll.
  let rawValue=null;
  const themeObserver=new MutationObserver(()=>{if(!disposed&&isActive()){const key=rawValue?contentKey(rawValue):'';if(key!==lastKey||!rawValue){lastKey=key;render();}}});
  const observedTheme=themeTarget();
  if(observedTheme)themeObserver.observe(observedTheme,{attributes:true,attributeFilter:['data-pulse-theme','style']});
  return {
    open(raw,trigger){
      if(disposed)return;
      if(!raw){if(embedded&&isActive()){rawValue=value=null;lastKey='';render();}return;}
      if(raw.scope==='local'||raw.scope==='account')scopeCache.set(raw.scope,raw);
      const data=normalizeUsageData(raw,mergeTiers);
      pendingScope=null;scopeLoading=false;delete page.dataset.scopeLoading;
      syncDateState(data);rawValue=raw;value=data;opener=trigger;pendingScrollHeat=embedded&&tab==='overview';pendingScrollChart=embedded&&tab==='details';lastKey=contentKey(raw);render();present();
    },
    update(raw){
      if(disposed)return;
      if(!raw){if(!value)return;rawValue=value=null;lastKey='';if(isActive())render();return;}
      if(raw.scope==='local'||raw.scope==='account')scopeCache.set(raw.scope,raw);
      const data=normalizeUsageData(raw,mergeTiers);
      if(pendingScope){
        if(data.scope!==pendingScope)return;
        const wasLoading=scopeLoading;
        pendingScope=null;scopeLoading=false;delete page.dataset.scopeLoading;
        syncDateState(data);rawValue=raw;value=data;if(!isActive())return;lastKey=contentKey(raw);render();
        if(wasLoading)animateScopeChange();
        return;
      }
      syncDateState(data);rawValue=raw;value=data;if(!isActive())return;const key=contentKey(raw);if(key===lastKey)return;lastKey=key;render();
    },
    setTab(next){changeTab(next,false);},
    renderIfVisible(){if(!disposed&&isActive()){lastKey=rawValue?contentKey(rawValue):'';render();}},
    position:positionDialog,
    restoreModal(){if(!embedded&&!disposed&&dialog.open&&dialog.isConnected&&!dialog.matches(':popover-open')){closeYear(false);closeRange(false);present();}},
    closeMenus:handleScrollClose,
    close,syncGuideDismissed(){if(!replayGuide)dismissGuide();},dispose(){disposed=true;languagePicker?.dispose();themeObserver.disconnect();heatObserver?.disconnect();clearTimeout(refreshDelay);clearTimeout(tipHideTimer);tipHideTimer=null;finishRefresh?.();refreshMotion?.cancel();for(const anim of scopeAnimations)anim.cancel();scopeAnimations=[];closeYear(false);closeRange(false);view.removeEventListener('pointerdown',handleOutsideMenuPointer);document.removeEventListener('pointerdown',handleOutsideMenuPointer);if(embedded)window.removeEventListener('scroll',handleScrollClose);else $('page-body')?.removeEventListener('scroll',handleScrollClose);window.removeEventListener('resize',positionYear);window.removeEventListener('resize',positionRange);window.removeEventListener('resize',positionDialog);if(!embedded)conceal();surface.remove();backdrop?.remove();},get isOpen(){return embedded?isActive():Boolean(dialog?.open);}};
};
