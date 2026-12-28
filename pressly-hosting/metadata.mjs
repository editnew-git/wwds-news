/** Shared by the offline Astro build and the authenticated inspection worker. */
export const discovery=['Googlebot','Bingbot','OAI-SearchBot','PerplexityBot','Claude-SearchBot'];
export const training=['GPTBot','ClaudeBot','Applebot-Extended'];
export const compact=s=>String(s??'').replace(/\s+/g,' ').trim();
export const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const excerpt=(s,n=165)=>compact(s).length<=n?compact(s):compact(s).slice(0,n-1).replace(/\s+\S*$/,'')+'…';

export function robotsRules(text){
  const groups=[];
  let group;
  for(const line of text.split(/\r?\n/)){
    const parts=/^\s*(user-agent|allow|disallow)\s*:\s*([^#]*)/i.exec(line);
    if(!parts)continue;
    const key=parts[1].toLowerCase(),value=parts[2].trim();
    if(key==='user-agent'){
      if(!group||group.rules.length)groups.push(group={agents:[],rules:[]});
      group.agents.push(value.toLowerCase());
    }else if(group)group.rules.push({allow:key==='allow',value});
  }
  return groups;
}
// Match the most specific user agent and longest path. Avoid compiling remote patterns as regexes.
function matches(pattern,path){
  const anchored=pattern.endsWith('$'),parts=(anchored?pattern.slice(0,-1):pattern).split('*');
  if(!path.startsWith(parts[0]))return false;
  let offset=parts[0].length;
  if(parts.length===1)return !anchored||path.length===offset;
  for(const part of parts.slice(1,anchored?-1:undefined)){
    const at=path.indexOf(part,offset);
    if(at<0)return false;
    offset=at+part.length;
  }
  return !anchored||path.slice(offset).endsWith(parts.at(-1));
}
export function permitted(groups,bot,path){
  const named=groups.filter(g=>g.agents.includes(bot.toLowerCase()));
  let best;
  for(const group of named.length?named:groups.filter(g=>g.agents.includes('*'))){
    for(const rule of group.rules){
      if(!rule.value||!matches(rule.value,path))continue;
      if(!best||rule.value.length>best.value.length||rule.value.length===best.value.length&&rule.allow)best=rule;
    }
  }
  return best?.allow??true;
}
export function robotsFile(existing,origin){
  const groups=robotsRules(existing);
  const text=[existing.trim()||'User-agent: *\nAllow: /'];
  // A trailing group without rules must not inherit the first opt-out.
  if(groups.at(-1)?.rules.length===0)text.push('Disallow:');
  for(const bot of training){
    if(!groups.some(g=>g.agents.includes(bot.toLowerCase())))text.push('User-agent: '+bot+'\nDisallow: /');
  }
  const sitemap=origin+'/sitemap.xml';
  if(!existing.split(/\r?\n/).some(line=>line.replace(/^\s*sitemap:\s*/i,'').trim()===sitemap))text.push('Sitemap: '+sitemap);
  return text.join('\n\n')+'\n';
}

function content(node){
  if(['style','script','noscript','template','nav','footer'].includes(node.tagName)||node.attrs?.some(a=>a.name==='hidden'||a.name==='aria-hidden'&&a.value==='true'))return '';
  return node.value??(node.childNodes??[]).map(content).join(' ');
}
export function inspectHtml(html,parse,locations=false){
  const doc=parse(html,{sourceCodeLocationInfo:locations});
  const tags=Object.create(null),spans=[],links=[],images=[],types=[],headings=[],paragraphs=[],directives=[];
  let headEnd,body,main,article,redirect=false,invalidSchema=false,feed=false;
  function field(key,value,node){
    (tags[key]??=[]).push(compact(value));
    const loc=node.sourceCodeLocation;
    if(loc)spans.push({key,start:loc.startOffset,end:loc.endOffset});
  }
  function visit(n){
    const tag=n.tagName;
    const a=Object.fromEntries((n.attrs??[]).map(attr=>[attr.name,attr.value]));
    const name=(a.name||a.property||'').toLowerCase();
    if(tag==='head')headEnd=n.sourceCodeLocation?.endTag?.startOffset;
    if(tag==='body')body=n;
    if(tag==='main')main??=n;
    if(tag==='article')article??=n;
    if(tag==='title'&&n.parentNode?.tagName==='head')field('title',content(n),n);
    if(tag==='meta'){
      if(['description','og:title','og:description','og:url','og:type','og:image','og:site_name','twitter:card','viewport'].includes(name))field(name,a.content,n);
      if(['robots','googlebot','bingbot'].includes(name))directives.push({name,value:a.content??''});
      if(a['http-equiv']?.toLowerCase()==='refresh')redirect=true;
    }
    if(tag==='link'&&a.rel?.toLowerCase().split(/\s+/).includes('canonical'))field('canonical',a.href,n);
    if(tag==='link'&&a.type==='application/rss+xml')feed=true;
    if(tag==='a'&&a.href)links.push(a.href);
    if(tag==='img')images.push({src:a.src,srcset:a.srcset,alt:a.alt,sized:Number(a.width)>0&&Number(a.height)>0,insert:n.sourceCodeLocation?.startTag?.startOffset+4,partial:!!(a.width||a.height),picture:n.parentNode?.tagName==='picture'});
    if(/^h[1-6]$/.test(tag))headings.push({level:Number(tag[1]),text:compact(content(n))});
    if(tag==='p'&&paragraphs.length<8)paragraphs.push(compact(content(n)));
    if(tag==='script'&&a.type?.toLowerCase()==='application/ld+json'){
      try{
        const data=JSON.parse(n.childNodes?.[0]?.value??'');
        for(const item of [data].flat()){
          for(const entity of item?.['@graph']??[item]){
            if(!entity?.['@type'])invalidSchema=true;
            else types.push(...[entity['@type']].flat().filter(t=>typeof t==='string'));
          }
        }
      }catch{invalidSchema=true;}
    }
    for(const child of n.childNodes??[])visit(child);
  }
  visit(doc);
  return {tags,headEnd,spans,links,images,types,headings,paragraphs,directives,feed,redirect,invalidSchema,
    text:compact(content(main??body??doc)),article:!!article,h1:headings.find(h=>h.level===1)?.text};
}
export const excluded=value=>/\b(?:noindex|none)\b/i.test(value);
export const noindex=page=>page.directives.some(d=>d.name==='robots'&&excluded(d.value));
export function sitemapUrls(text){
  return Array.from(text.matchAll(/<loc>\s*([^<>]+?)\s*<\/loc>/gi),m=>m[1].replaceAll('&amp;','&'));
}
