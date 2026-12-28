import {readFile,writeFile,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {optimizeImages} from './images.mjs';
import {parse} from 'parse5';
import yaml from 'js-yaml';
import {compact,escape,excerpt,inspectHtml,noindex,permitted,robotsFile,robotsRules} from './metadata.mjs';

const read=async path=>readFile(path,'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;return '';});
const {origin,routePrefix,companyName,images}=JSON.parse(await read('pressly-hosting/search.json'));
const site=JSON.parse(await read('site.config.json')||'{}');
if(site.siteUrl&&new URL(site.siteUrl).origin!==origin||site.routePrefix&&site.routePrefix!==routePrefix)throw Error('SITE_BINDING_CHANGED');
const siteName=site.siteName||companyName;
const robots=robotsFile(await read('dist/robots.txt'),origin),rules=robotsRules(robots);
const rss=await stat('dist/rss.xml').catch(()=>null);
const stories=new Map(),urls=[],titles=new Set(),descriptions=new Set();
for(const name of await readdir('src/content/news').catch(e=>{if(e.code==='ENOENT')return [];throw e;})){
  if(!/\.mdx?$/.test(name))continue;
  const header=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(await read(join('src/content/news',name)));
  if(!header)continue;
  const data=yaml.load(header[1],{schema:yaml.JSON_SCHEMA});
  if(data?.slug)stories.set(routePrefix+data.slug+'/',data);
}
function unique(value,used,context,path){
  if(used.has(value))value=context+' — '+value;
  if(used.has(value))value+=' · '+path.split('/').filter(Boolean).join(' / ').replaceAll('-',' ');
  used.add(value);
  return value;
}
function socialImage(page,story){
  const image=page.tags['og:image']?.[0]||story?.image||page.images.find(i=>i.alt&&i.src&&!/logo|icon/.test(i.src))?.src;
  if(!image||/placeholder\./.test(image))return;
  try{
    const url=new URL(image,origin);
    if(url.origin===origin&&!url.username&&!url.password&&!url.search)return url.href;
  }catch{}
}
function structured(page,story,url,title,description,image){
  const org={'@id':origin+'/#organization'},web={'@id':origin+'/#website'};
  const nodes=[];
  if(url===origin+'/'){
    if(!page.types.includes('Organization'))nodes.push({'@type':'Organization',...org,name:companyName,url});
    if(!page.types.includes('WebSite'))nodes.push({'@type':'WebSite',...web,name:siteName,url,publisher:{'@type':'Organization',name:companyName}});
  }
  if(!page.types.some(t=>t.endsWith('Page')))nodes.push({'@type':'WebPage','@id':url+'#page',url,name:title,description,isPartOf:web});
  if(story&&!page.types.some(t=>['Article','NewsArticle','BlogPosting','TechArticle'].includes(t))){
    nodes.push({'@type':'Article',headline:page.h1||story.title,mainEntityOfPage:url,description,
      publisher:{'@type':'Organization',name:companyName},...(image?{image}:{}),
      ...(/^\d{4}-\d{2}-\d{2}$/.test(story.date)?{datePublished:story.date}:{})});
  }
  if(url!==origin+'/'&&page.h1&&page.links.includes('/')&&!page.types.includes('BreadcrumbList')){
    nodes.push({'@type':'BreadcrumbList',itemListElement:[{name:siteName,item:origin+'/'},{name:page.h1,item:url}]
      .map((v,i)=>({'@type':'ListItem',position:i+1,...v}))});
  }
  return nodes.length?'<script type="application/ld+json">'+JSON.stringify({'@context':'https://schema.org','@graph':nodes}).replaceAll('<','\\u003c')+'</script>':'';
}

async function optimize(file,path){
  const html=await read(file),page=inspectHtml(html,parse,true),story=stories.get(path);
  if(story?.draft)throw Error('SITE_DRAFT_EXPOSED');
  if(page.redirect||noindex(page)||path==='/404/'||path==='/404.html')return;
  const insert=page.headEnd;
  if(!page.text&&!page.links.length){
    if(path==='/'&&insert!=null)await writeFile(file,html.slice(0,insert)+'<meta name="robots" content="noindex">'+html.slice(insert));
    return;
  }
  if(insert==null)throw Error('SITE_HEAD_MISSING '+path);
  const tags=page.tags,href=origin+path;
  const original=tags.canonical?.[0];
  const canonical=original?new URL(original,href):new URL(href);
  if(canonical.protocol!=='https:'||canonical.username||canonical.password||canonical.hash)throw Error('SITE_CANONICAL_INVALID');
  // Retain deliberate syndication and alias canonicals. Never list their duplicate URLs.
  if(canonical.origin!==origin||canonical.pathname.replace(/\/?$/,'/')!==path.replace(/\/?$/,'/')||canonical.search)return;
  if(permitted(rules,'Googlebot',path)&&!page.directives.some(d=>d.name==='googlebot'&&/\b(noindex|none)\b/i.test(d.value)))urls.push(href);
  const heading=page.h1||story?.title||tags.title?.[0]||siteName;
  const title=unique(tags.title?.[0]||heading,titles,heading,path);
  const originalDescription=tags.description?.[0];
  const lead=page.paragraphs.find(p=>p.length>=50&&!p.startsWith('http'))||page.text;
  const supplied=originalDescription&&originalDescription!==site.description&&!descriptions.has(originalDescription);
  // Supplied excerpts are also editorial publication evidence. Keep their complete wording.
  const description=compact(story?.excerpt)||unique(excerpt(story?.subheadline||(supplied?originalDescription:lead)||heading),descriptions,heading,path);
  descriptions.add(description);
  const image=socialImage(page,story);
  const values={title,canonical:href,description,'og:title':title,'og:description':description,'og:url':href,
    'og:type':story?'article':'website','og:site_name':siteName,'twitter:card':image?'summary_large_image':'summary',
    ...(image?{'og:image':image}:{})};
  let added=tags.viewport?'':'<meta name="viewport" content="width=device-width, initial-scale=1">';
  for(const [key,value] of Object.entries(values)){
    const text=escape(value);
    added+=key==='title'?'<title>'+text+'</title>':key==='canonical'?'<link rel="canonical" href="'+text+'">':
      '<meta '+(key.startsWith('og:')?'property':'name')+'="'+key+'" content="'+text+'">';
  }
  if(rss&&!page.feed)added+='<link rel="alternate" type="application/rss+xml" href="'+origin+'/rss.xml">';
  added+=structured(page,story,href,title,description,image);
  // Patch head spans only. Astro island attributes, scripts, CSS and editorial bytes stay intact.
  const optimized=await optimizeImages(html,page.images,images);
  let out=optimized.slice(0,insert)+added+optimized.slice(insert);
  for(const span of page.spans.reverse())if(Object.hasOwn(values,span.key)&&span.end<=insert)out=out.slice(0,span.start)+out.slice(span.end);
  if(out!==html)await writeFile(file,out);
}
async function visit(dir,path){
  const entries=await readdir(dir,{withFileTypes:true});
  for(const entry of entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    if(entry.isSymbolicLink())throw Error('SITE_UNSAFE_BUILD_OUTPUT');
    const file=join(dir,entry.name);
    if(entry.isDirectory())await visit(file,path+encodeURIComponent(entry.name)+'/');
    else if(entry.name.endsWith('.html'))await optimize(file,entry.name==='index.html'?path:path+encodeURIComponent(entry.name));
  }
}
await visit('dist','/');
const xml='<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+
  urls.sort().map(url=>'<url><loc>'+escape(url)+'</loc></url>').join('\n')+'\n</urlset>\n';
await writeFile('dist/robots.txt',robots);
await writeFile('dist/sitemap.xml',xml);
