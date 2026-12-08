// Read only whitelisted theme/font settings; never expose the customization config.
import {readFile,stat} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {platformPaths} from './platform.mjs';
const theme=createRequire(import.meta.url)('./theme.cjs')();
const themeCache=new Map();
function resolveConfigFont(settings,keys) {
  for(const key of keys){if(typeof settings?.[key]==='string'&&settings[key].trim())return settings[key];}
  return undefined;
}

export async function readHostTheme({file=platformPaths().pluginConfig,read=readFile,statFn=stat}={}) {
  const useCache=read===readFile;
  let stamp=null;
  if(useCache){
    try{
      const info=await statFn(file,{bigint:true});
      stamp=`${info.mtimeNs??info.mtimeMs}:${info.ctimeNs??info.ctimeMs}:${info.size}:${info.ino}`;
      const cached=themeCache.get(file);
      if(cached&&cached.stamp===stamp)return {...cached.value};
    }catch{themeCache.delete(file);return {};}
  }
  try {
    const text=await read(file,'utf8');if(text.length>1048576){if(useCache)themeCache.delete(file);return {};}
    const settings=JSON.parse(text.replace(/^\uFEFF/,''))?.userSettings;
    const mode={THEME_MODE_DARK:'dark',THEME_MODE_LIGHT:'light',THEME_MODE_SYSTEM:'system',dark:'dark',light:'light',system:'system'}[settings?.themeMode];
    const fontFamily=resolveConfigFont(settings,['fontFamily','uiFontFamily','appearanceFont','appearanceFontFamily','customFontFamily','font'])
      ||resolveConfigFont(settings?.appearance,['fontFamily','uiFontFamily','font']);
    const monoFontFamily=resolveConfigFont(settings,['monoFontFamily','editorFontFamily','codeFontFamily','monospaceFontFamily'])
      ||resolveConfigFont(settings?.appearance,['monoFontFamily','editorFontFamily','codeFontFamily']);
    const result=theme.normalizeHostTheme({mode,dark:settings?.customThemeSeedsDark,light:settings?.customThemeSeedsLight,fontFamily,monoFontFamily});
    if(useCache&&stamp){
      themeCache.delete(file);themeCache.set(file,{stamp,value:result});
      while(themeCache.size>16)themeCache.delete(themeCache.keys().next().value);
    }
    return {...result};
  }catch{if(useCache)themeCache.delete(file);return {};}
}
