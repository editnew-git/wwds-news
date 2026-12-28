// Executed only inside the isolated Astro build. No downloads or source edits.
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,realpath,stat} from 'node:fs/promises';
import {resolve} from 'node:path';

const root=resolve('dist'),files=new Map(),copies=new Map();
let sharp;
async function measure(src,convert){
  if(!/^\/(?!\/)(?:[\w-]+\/)*[\w.-]+\.(png|jpe?g|webp)$/i.test(src))return;
  const file=resolve(root,'.'+src);
  if(!file.startsWith(root+'/')||await realpath(file).catch(()=>null)!==file)return;
  const info=await stat(file);
  if(!info.isFile()||info.size>20*1024*1024)return;
  if(!sharp){
    sharp=(await import('sharp')).default;
    sharp.concurrency(1);sharp.cache(false);
  }
  const image=sharp(file,{limitInputPixels:40000000,failOn:'warning'});
  const m=await image.metadata().catch(()=>null);
  if(!m||m.pages>1||!m.width||!m.height||m.width>16384||m.height>16384)return;
  const {width,height}=m.autoOrient??m;
  const dimensions={width,height};
  if(!convert||info.size<=1048576||/logo|icon|placeholder|(?:^|[-/_.])qr|\/brand\//i.test(src))return dimensions;
  const digest=createHash('sha256').update(await readFile(file)).digest('hex');
  if(copies.has(digest))return copies.get(digest);
  const variants=[],largest=Math.min(width,1920);
  for(const w of new Set([Math.min(width,720),largest])){
    const bytes=await image.clone().autoOrient().resize({width:w,withoutEnlargement:true}).webp({quality:86,effort:2}).toBuffer().catch(()=>null);
    if(!bytes||bytes.length>=info.size)continue;
    const dir=resolve(root,'pressly-images');
    await mkdir(dir,{recursive:true});
    if(await realpath(dir)!==dir)throw Error('SITE_UNSAFE_BUILD_OUTPUT');
    const name=digest+'-'+w+'.webp';
    await writeFile(resolve(dir,name),bytes,{flag:'wx'});
    variants.push('/pressly-images/'+name+' '+w+'w');
  }
  if(variants.at(-1)?.endsWith(' '+largest+'w'))dimensions.srcset=variants.join(', ');
  copies.set(digest,dimensions);
  return dimensions;
}
export async function optimizeImages(html,images,settings){
  if(!settings?.weight&&!settings?.size)return html;
  for(const image of [...images].reverse()){
    const {src,insert}=image;
    if(!src||!Number.isSafeInteger(insert)||image.picture||image.srcset)continue;
    if(!files.has(src))files.set(src,settings.dimensions?.[src]??await measure(src,settings.weight));
    const data=files.get(src);
    if(!data||![data.width,data.height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=16384))continue;
    let attrs='';
    if(settings.size&&!image.partial)attrs+=' width="'+data.width+'" height="'+data.height+'"';
    if(settings.weight&&data.srcset&&/^\/pressly-images\/[a-f0-9]{64}-\d+\.webp \d+w(?:, \/pressly-images\/[a-f0-9]{64}-\d+\.webp \d+w)?$/.test(data.srcset)&&
        !/\b(?:qr|barcode|logo)\b/i.test(image.alt??''))attrs+=' srcset="'+data.srcset+'"';
    if(attrs)html=html.slice(0,insert)+attrs+html.slice(insert);
  }
  return html;
}
