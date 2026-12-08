// Shared theme controller for the injected Shadow DOM and the SDK side panel.
module.exports = function createAgPulseTheme() {
  const THEME_MODES = ['auto', 'light', 'dark'];
  const PANEL_THEME_IDS = ['host', 'tokyo-night', 'catppuccin', 'nord', 'warm-paper', 'matcha'];
  const PANEL_THEMES = {
    'tokyo-night': { mode: 'dark', background: '#161822', card: '#212536', foreground: '#d5ddf8', accent: '#7aa2f7' },
    catppuccin: { mode: 'dark', background: '#1b1b2b', card: '#26263a', foreground: '#dce2f9', accent: '#cba6f7' },
    nord: { mode: 'dark', background: '#222731', card: '#2c3340', foreground: '#eceff4', accent: '#88c0d0' },
    'warm-paper': { mode: 'light', background: '#f5f0e6', card: '#fffcf6', foreground: '#29231c', accent: '#b45309' },
    matcha: { mode: 'light', background: '#edf4ee', card: '#f9fcf9', foreground: '#1c2d23', accent: '#2b7a4b' },
  };
  const BAR_COLOR_KEYS = ['speed', 'token', 'quota', 'context', 'cacheHit', 'cacheHitHigh', 'cacheHitMid', 'cacheHitLow', 'cacheHitCold'];
  // Categorical context-composition colors. They never follow the host accent:
  // accent, ring and emphasis share one hue, which made six of the eight host
  // token groups render as the same blue.
  const SEG_COLOR_KEYS = ['seg-chat', 'seg-tool', 'seg-system', 'seg-rules', 'seg-skills', 'seg-subagents', 'seg-plugins', 'seg-mcp', 'seg-thinking', 'seg-reply', 'seg-assistant', 'seg-other'];
  function normalizeHexColor(value) {
    if (typeof value !== 'string') return null;
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
    if (!m) return null;
    const h = m[1].length === 3 ? Array.from(m[1], c => c + c).join('') : m[1];
    return `#${h.toLowerCase()}`;
  }
  function normalizeBarColors(value) {
    const out = {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
    for (const key of BAR_COLOR_KEYS) {
      const clean = normalizeHexColor(value[key]);
      if (clean) out[key] = clean;
    }
    return out;
  }
  function normalizeThemeMode(value) {
    return typeof value === 'string' && THEME_MODES.includes(value) ? value : 'auto';
  }
  function normalizePanelTheme(value) {
    return typeof value === 'string' && PANEL_THEME_IDS.includes(value) ? value : 'host';
  }
  const palettes = {
    dark: { scheme:'dark', page:'#121315', background:'#1c1d1f', card:'#2a2c2f', 'card-end':'#303235', foreground:'#e1e3e7', chip:'#aaaeb6', muted:'#adb2ba', subtle:'#a3aab5', label:'#b8bdc5', hover:'#292b2e', 'hover-text':'#d9dce2', accent:'#85a8ff', 'context-accent':'#7688b2', 'quota-accent':'#7ea5ff', emphasis:'#dbe5ff', border:'#41454d', separator:'#ffffff15', track:'#ffffff15', control:'#383b3f', 'control-text':'#c2c7d1', menu:'#303338', selected:'#444950', ring:'#9fadc7', 'ring-track':'#565c67', dot:'#777c84', success:'#8bb19b', warning:'#f59e0b', danger:'#e99b9b', shadow:'#0005',
      'seg-chat':'#2ee6a6','seg-tool':'#f28c38','seg-system':'#94a3b8','seg-rules':'#f05a67','seg-skills':'#38d97c','seg-subagents':'#cf79f2',
      'seg-plugins':'#f5b82e','seg-mcp':'#ec5a96','seg-thinking':'#a78bfa','seg-reply':'#60a5fa','seg-assistant':'#7494b8','seg-other':'#64748b' },
    light: { scheme:'light', page:'#f5f6f8', background:'#ffffff', card:'#ffffff', 'card-end':'#f5f7fa', foreground:'#202631', chip:'#485261', muted:'#596575', subtle:'#626d7c', label:'#515c6b', hover:'#e9edf3', 'hover-text':'#172333', accent:'#315fc4', 'context-accent':'#4e6799', 'quota-accent':'#4678e6', emphasis:'#284e9b', border:'#ccd3df', separator:'#18253b20', track:'#dce2ec', control:'#e8edf4', 'control-text':'#354255', menu:'#ffffff', selected:'#e4ebf6', ring:'#4667a0', 'ring-track':'#c5cedd', dot:'#707b8a', success:'#347451', warning:'#d97706', danger:'#b13c3c', shadow:'#14234026',
      'seg-chat':'#0f9f74','seg-tool':'#d97706','seg-system':'#64748b','seg-rules':'#dc3545','seg-skills':'#16a34a','seg-subagents':'#a855f7',
      'seg-plugins':'#ca8a04','seg-mcp':'#db2777','seg-thinking':'#7c3aed','seg-reply':'#2563eb','seg-assistant':'#476f95','seg-other':'#475569' },
  };
  const declarations = theme => Object.entries(palettes[theme]).map(([key,value])=>`--pulse-${key}:${value}`).join(';');
  function css(selector) {
    return `${selector}{${declarations('dark')}}${selector}[data-pulse-theme="light"]{${declarations('light')}}@media(prefers-color-scheme:light){${selector}:not([data-pulse-theme]){${declarations('light')}}}`;
  }
  // Shadow selectors need the attribute inside :host(), unlike ordinary DOM.
  function shadowCss() {
    return `:host{${declarations('dark')}}:host([data-pulse-theme="light"]){${declarations('light')}}`;
  }
  const GENERIC_FONTS=new Set(['sans-serif','serif','monospace','system-ui','ui-sans-serif','ui-serif','ui-monospace','cursive','fantasy','emoji','math','fangsong','-apple-system','blinkmacsystemfont']);
  const UNSAFE_FONT=/[;{}<>\\/\n\r\0]|url\s*\(|var\s*\(|expression\s*\(|javascript:|@import/i;
  const FONT_KEYWORDS=new Set(['inherit','initial','unset','revert','revert-layer','default','none','normal']);
  function sanitizeFontFamily(value) {
    if(typeof value!=='string')return null;
    const raw=value.replace(/[\r\n\t]+/g,' ').trim();
    if(!raw||raw.length>240||UNSAFE_FONT.test(raw))return null;
    const parts=raw.split(',').map(part=>part.trim()).filter(Boolean);
    if(!parts.length||parts.length>12)return null;
    const cleaned=[];
    for(const part of parts){
      const quoted=/^(['"]).*\1$/.test(part);
      const name=(quoted?part.slice(1,-1):part).trim();
      if(!name||name.length>80||FONT_KEYWORDS.has(name.toLowerCase()))return null;
      if(quoted&&!/^[\p{L}\p{N} _.+()-]+$/u.test(name))return null;
      if(!quoted&&!/^[\p{L}\p{N} _.-]+$/u.test(name))return null;
      const lower=name.toLowerCase();
      if(GENERIC_FONTS.has(lower)){cleaned.push(lower==='blinkmacsystemfont'?'BlinkMacSystemFont':lower);continue;}
      if(name.startsWith('-'))return null;
      cleaned.push(quoted||/[^A-Za-z0-9_-]/.test(name)?`'${name}'`:name);
    }
    return cleaned.join(', ');
  }
  function withFontFallback(family,mono=false) {
    const clean=sanitizeFontFamily(family);if(!clean)return null;
    const tail=clean.split(',').at(-1)?.trim().replace(/^['"]|['"]$/g,'').toLowerCase();
    if(GENERIC_FONTS.has(tail))return clean;
    return mono?`${clean}, ui-monospace, 'Cascadia Mono', 'Consolas', monospace`:`${clean}, 'Microsoft YaHei', sans-serif`;
  }
  function normalizeHostTheme(value) {
    const result={};
    if(!value||typeof value!=='object'||Array.isArray(value))return result;
    if(['dark','light','system'].includes(value.mode))result.mode=value.mode;
    for(const mode of ['dark','light']){
      for(const key of ['primary','background','foregroundOverride']){
        const color=value[mode]?.[key];
        if(typeof color!=='string'||!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color))continue;
        (result[mode]||={})[key]=(color.length===4?'#'+Array.from(color.slice(1),v=>v+v).join(''):color).toLowerCase();
      }
    }
    for(const key of ['fontFamily','monoFontFamily']){
      const font=sanitizeFontFamily(value[key]);
      if(font)result[key]=font;
    }
    return result;
  }
  const luminance=rgb=>rgb.map(value=>{value/=255;return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>(Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);
  const mix=(a,b,amount)=>a.map((value,i)=>Math.round(value+(b[i]-value)*amount));
  const mutedContext=(color,dark)=>{
    const l=Math.round(.2126*color[0]+.7152*color[1]+.0722*color[2]);
    const desat=mix(color,[l,l,l],dark?.35:.42);
    return dark?mix(desat,[38,42,48],.22):desat;
  };
  const colorCss=color=>'rgb('+color.join(' ')+')';
  function attach(target, { embedded = false, onChange = null } = {}) {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const canvas = document.createElement('canvas'); canvas.width=canvas.height=1;
    const context = canvas.getContext('2d', { willReadFrequently:true });
    let stopped=false,hostTheme={},themeMode='auto',panelTheme='host',barColors={},lastSig=null;
    function rgb(color) {
      if (!color || !context || !CSS.supports('color',color)) return null;
      context.clearRect(0,0,1,1); context.fillStyle='transparent';context.fillStyle=color; context.fillRect(0,0,1,1);
      const [r,g,b,a]=context.getImageData(0,0,1,1).data;
      if (a<250) return null; // Transparent surfaces do not define a theme.
      return [r,g,b];
    }
    function fromColor(color) {
      const values=rgb(color);return values ? .2126*values[0]+.7152*values[1]+.0722*values[2]>=145?'light':'dark' : null;
    }
    function explicit(element) {
      if (!element) return null;
      for (const key of ['data-theme','data-color-mode','data-theme-mode','data-vscode-theme-kind']) {
        const value=element.getAttribute(key)?.toLowerCase();
        if (/^(light|light-theme|vs|vscode-light|hc-light)$/.test(value)) return 'light';
        if (/^(dark|dark-theme|vs-dark|vscode-dark|hc-black|hc-dark)$/.test(value)) return 'dark';
      }
      const classes=element.classList;
      const light=['light','light-theme','theme-light','vscode-light','vs'].some(value=>classes.contains(value));
      const dark=['dark','dark-theme','theme-dark','vscode-dark','vs-dark','hc-black'].some(value=>classes.contains(value));
      return light===dark ? null : light ? 'light' : 'dark';
    }
    function resolveHostScheme() {
      const root=document.documentElement;
      // App settings override the OS, including when the app uses a fixed theme.
      const declared=explicit(document.body)||explicit(root);
      if (declared) return declared;
      // The sidecar SDK pushes --background on theme-change messages.
      const sdk=fromColor(getComputedStyle(root).getPropertyValue('--background').trim());
      if (sdk) return sdk;
      if (embedded) {
        for (let element=target.parentElement;element;element=element.parentElement) {
          const theme=explicit(element)||fromColor(getComputedStyle(element).backgroundColor);
          if (theme) return theme;
        }
        const scheme=getComputedStyle(root).colorScheme;
        if (scheme==='light'||scheme==='dark') return scheme;
      }
      if(hostTheme.mode==='light'||hostTheme.mode==='dark')return hostTheme.mode;
      return media.matches ? 'dark' : 'light';
    }
    function resolve() {
      const preset = !embedded && panelTheme !== 'host' ? PANEL_THEMES[panelTheme] : null;
      if (preset) return preset.mode;
      if (themeMode==='light'||themeMode==='dark') return themeMode;
      return resolveHostScheme();
    }
    function hostColor(tokens) {
      // The renderer's active primary wins over saved seeds: a user may have
      // switched back to a preset while retaining custom-theme settings.
      const elements=embedded?[target.parentElement,document.body,document.documentElement]:[document.documentElement,document.body];
      for(const element of elements.filter(Boolean)){
        const style=getComputedStyle(element);
        for(const token of tokens){
          const value=style.getPropertyValue(token).trim();
          if(!value)continue;
          const color=rgb(value)||rgb(`hsl(${value})`);
          if(color)return color;
        }
      }
      return null;
    }
    function readableColor(color,surfaces) {
      const readable=values=>surfaces.every(surface=>contrast(values,surface)>=4.5);
      if(readable(color))return colorCss(color);
      // Keep the selected hue while ensuring small accent text stays legible.
      const ends=[[255,255,255],[0,0,0]];
      const score=values=>Math.min(...surfaces.map(surface=>contrast(values,surface)));
      const end=score(ends[0])>=score(ends[1])?ends[0]:ends[1];
      for(let step=1;step<=100;step++){
        const mixed=mix(color,end,step/100);
        if(readable(mixed))return colorCss(mixed);
      }
      return colorCss(end);
    }
    function deriveSurfaceValues(background, card, foreground, dark) {
      const end=dark?[255,255,255]:[0,0,0];
      const hover=mix(card,end,.06),control=mix(card,end,.08),selected=mix(card,end,.12);
      const surfaces=[background,card,hover,control,selected];
      const text=rgb(readableColor(foreground,surfaces));
      const values={page:background,background,card,'card-end':card,menu:card,hover,control,selected,
        foreground:text,chip:mix(card,text,.8),muted:mix(card,text,.75),subtle:mix(card,text,.7),label:mix(card,text,.8),
        'hover-text':text,'control-text':mix(card,text,.85),border:mix(card,text,.24),separator:mix(card,text,.14),track:mix(card,text,.14),
        'ring-track':mix(card,text,.24),dot:mix(card,text,.6)};
      for(const key of ['chip','muted','subtle','label','control-text'])values[key]=rgb(readableColor(values[key],surfaces));
      return { values: { ...Object.fromEntries(Object.entries(values).map(([key,value])=>[key,colorCss(value)])), shadow: dark ? 'rgba(0,0,0,.38)' : 'rgba(20,35,64,.14)' }, surfaces };
    }
    function surfaceColors(theme) {
      const followHost=themeMode==='auto';
      const explicitBg=hostColor(['--background','--color-background']);
      const explicitMatches=Boolean(explicitBg&&((luminance(explicitBg)<.35)===(theme==='dark')));
      let background=(explicitBg&&(followHost||explicitMatches)?explicitBg:null)||rgb(hostTheme[theme]?.background);
      if(!background&&embedded){
        for(let element=target.parentElement;element;element=element.parentElement){
          const candidate=rgb(getComputedStyle(element).backgroundColor);
          if(candidate&&(followHost||(luminance(candidate)<.35)===(theme==='dark'))){background=candidate;break;}
        }
      }
      if(!background)return {};
      const hostMatchesTheme=followHost||explicitMatches||(!explicitBg&&resolveHostScheme()===theme);
      const dark=luminance(background)<.35,end=dark?[255,255,255]:[0,0,0];
      let card=(hostMatchesTheme?hostColor(['--popover','--card','--color-card']):null)||mix(background,end,dark?.05:.015);
      const commonContrast=bg=>Math.max(...[[255,255,255],[0,0,0]].map(fg=>Math.min(contrast(fg,background),contrast(fg,bg))));
      if(commonContrast(card)<4.5)card=mix(background,end,dark?.05:.015);
      const foreground=(hostMatchesTheme?hostColor(['--foreground','--color-foreground']):null)||rgb(hostTheme[theme]?.foregroundOverride)||rgb(palettes[dark?'dark':'light'].foreground);
      return deriveSurfaceValues(background, card, foreground, dark).values;
    }
    function hostCssVar(keys) {
      for(const source of [target.parentElement,document.body,document.documentElement]){
        if(!source)continue;
        const computed=getComputedStyle(source);
        for(const key of keys){
          const clean=sanitizeFontFamily(source.style?.getPropertyValue?.(key))||sanitizeFontFamily(computed.getPropertyValue(key));
          if(clean)return clean;
        }
      }
      return null;
    }
    function resolvedFonts() {
      let ui=null;
      for(const source of [target.parentElement,document.body,document.documentElement]){
        if(!source?.style?.fontFamily)continue;
        const clean=sanitizeFontFamily(source.style.fontFamily);
        if(clean){ui=clean;break;}
      }
      ui||=hostCssVar(['--ui-font-family','--font-sans','--font-family','--vscode-font-family','--antigravity-font-family']);
      if(!ui&&embedded){
        for(const source of [target.parentElement,document.body,document.documentElement]){
          if(!source)continue;
          const clean=sanitizeFontFamily(getComputedStyle(source).fontFamily);
          if(clean){ui=clean;break;}
        }
      }
      ui||=hostTheme.fontFamily||null;
      const mono=hostCssVar(['--vscode-editor-font-family','--font-mono'])||hostTheme.monoFontFamily||null;
      return { font:withFontFallback(ui,false), fontMono:withFontFallback(mono,true) };
    }
    function update() {
      if (stopped) return;
      const preset = !embedded && panelTheme !== 'host' ? PANEL_THEMES[panelTheme] : null;
      const theme=resolve();
      const hostMatchesTheme=!preset&&(themeMode==='auto'||resolveHostScheme()===theme);
      if (target.dataset.pulseTheme!==theme) target.dataset.pulseTheme=theme;
      if (preset) {
        if (target.dataset.pulsePanelTheme !== panelTheme) target.dataset.pulsePanelTheme = panelTheme;
      } else if (target.dataset.pulsePanelTheme) {
        delete target.dataset.pulsePanelTheme;
      }
      if (target.dataset.pulseSkin) delete target.dataset.pulseSkin;
      if (target.dataset.pulseBarSkinned) delete target.dataset.pulseBarSkinned;
      const values = preset
        ? deriveSurfaceValues(rgb(preset.background), rgb(preset.card), rgb(preset.foreground), preset.mode === 'dark').values
        : surfaceColors(theme);
      for(const key of SEG_COLOR_KEYS)values[key]=palettes[theme][key];
      const surfaces=[values.card||palettes[theme].card,values.background||palettes[theme].background,values.control||palettes[theme].control].map(rgb);
      const primarySurfaces=[values.background||palettes[theme].background,values.card||palettes[theme].card].map(rgb);
      const domPrimary=hostMatchesTheme?hostColor(['--primary','--color-primary']):null;
      // Ignore host --primary tokens that are dark/low-contrast button surfaces
      // (e.g. Antigravity IDE dark #404754 on #1a1c22) instead of foreground accents.
      const usableDomPrimary=domPrimary&&primarySurfaces.every(surface=>contrast(domPrimary,surface)>=2.2)?domPrimary:null;
      const primary=preset?rgb(preset.accent):(usableDomPrimary||rgb(hostTheme[theme]?.primary));
      if(primary){
        values.accent=colorCss(primary);
        values.ring=colorCss(primary);
        values['quota-accent']=colorCss(primary);
        values['context-accent']=colorCss(mutedContext(primary,theme==='dark'));
      }
      if(primary||values.card)values.emphasis=readableColor(primary||rgb(palettes[theme].emphasis),surfaces);
      // Severity text must also remain readable on custom surfaces.
      if(values.card)for(const key of ['success','warning','danger'])values[key]=readableColor(rgb(palettes[theme][key]),surfaces);
      for(const key of BAR_COLOR_KEYS){
        if(barColors[key])values['bar-'+key]=readableColor(rgb(barColors[key]),surfaces);
      }
      const fonts=resolvedFonts();
      for(const key of [...Object.keys(palettes[theme]),...BAR_COLOR_KEYS.map(k=>'bar-'+k)]){
        const property='--pulse-'+key,value=values[key];
        if(value){if(target.style.getPropertyValue(property)!==value)target.style.setProperty(property,value);}
        else if(target.style.getPropertyValue(property))target.style.removeProperty(property);
      }
      for(const [property,value] of [['--pulse-font',fonts.font],['--pulse-font-mono',fonts.fontMono]]){
        if(value){if(target.style.getPropertyValue(property)!==value)target.style.setProperty(property,value);}
        else if(target.style.getPropertyValue(property))target.style.removeProperty(property);
      }
      const nextSig=JSON.stringify([theme,themeMode,panelTheme,barColors,values.background,values.card,values.accent,fonts.font,fonts.fontMono]);
      if(lastSig!==null&&lastSig!==nextSig){lastSig=nextSig;onChange?.(theme);}else lastSig=nextSig;
      return theme;
    }
    const observer=new MutationObserver(update);
    const attributes=['class','style','data-theme','data-color-mode','data-theme-mode','data-vscode-theme-kind','data-font','data-font-family'];
    const elements=new Set([document.documentElement,document.body]);
    if (embedded) for(let element=target.parentElement;element;element=element.parentElement) elements.add(element);
    for(const element of elements) if(element) observer.observe(element,{attributes:true,attributeFilter:attributes});
    if(document.head) observer.observe(document.head,{childList:true,subtree:true,attributes:true,attributeFilter:['href','media','disabled']});
    media.addEventListener('change',update);
    // Catch stylesheet replacement and reparented composers without observing chat text.
    const timer=setInterval(update,1500);
    update();
    return { update, setHostTheme(value) { hostTheme=normalizeHostTheme(value);return update(); }, setThemeMode(value) { const next=normalizeThemeMode(value);if(next===themeMode)return resolve();themeMode=next;return update(); }, setPanelTheme(value) { const next=normalizePanelTheme(value);if(next===panelTheme)return resolve();panelTheme=next;return update(); }, setBarColors(value) { const next=normalizeBarColors(value);if(JSON.stringify(next)===JSON.stringify(barColors))return resolve();barColors=next;return update(); }, dispose() { stopped=true;observer.disconnect();media.removeEventListener('change',update);clearInterval(timer); } };
  }
  return { css, shadowCss, attach, normalizeHostTheme, normalizeThemeMode, normalizePanelTheme, normalizeBarColors, THEME_MODES, PANEL_THEME_IDS, PANEL_THEMES, BAR_COLOR_KEYS };
};
