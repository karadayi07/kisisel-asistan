/* Claude dışında çalışması için: claude.use('db' | 'sample' | 'dictation') yerine geçen katman. */
(function(){
  const KEY='asistan_key';
  const getKey=()=>{try{return localStorage.getItem(KEY)||''}catch(e){return ''}};
  const setKey=k=>{try{localStorage.setItem(KEY,k)}catch(e){}};
  async function raw(path,opt){
    const r=await fetch('/api/'+path,{...opt,headers:{'content-type':'application/json','x-app-key':getKey(),...(opt&&opt.headers||{})}});
    return r;
  }
  async function api(path,body){
    const r=await raw(path,body?{method:'POST',body:JSON.stringify(body)}:{});
    if(r.status===401){const e=new Error('auth');e.code='auth';throw e}
    if(!r.ok){const e=new Error('http '+r.status);e.code=r.status===429?'rate_limited':'http';throw e}
    return r.json();
  }

  /* ---- giriş ---- */
  function loginUI(msg){
    return new Promise(res=>{
      const w=document.createElement('div');
      w.style.cssText='position:fixed;inset:0;background:var(--bg,#f6f4ef);z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px';
      const c=document.createElement('div');c.style.cssText='max-width:340px;width:100%;background:var(--card,#fff);padding:22px;border-radius:14px;border:1px solid var(--line,#ddd)';
      const h=document.createElement('h2');h.textContent='Kişisel Asistanım';h.style.margin='0 0 6px';
      const p=document.createElement('p');p.textContent=msg||'Uygulama şifreni gir.';p.style.cssText='margin:0 0 12px;color:#6b7482;font-size:14px';
      const i=document.createElement('input');i.type='password';i.autocomplete='current-password';i.placeholder='Şifre';i.style.cssText='width:100%;padding:12px;font-size:16px;border:1px solid #ccc;border-radius:10px;box-sizing:border-box';
      const b=document.createElement('button');b.textContent='Giriş';b.style.cssText='width:100%;margin-top:10px;padding:12px;font-size:16px;border:0;border-radius:10px;background:#1f6f5c;color:#fff';
      const go=()=>{if(!i.value)return;setKey(i.value);w.remove();res()};
      b.onclick=go;i.onkeydown=e=>{if(e.key==='Enter')go()};
      c.append(h,p,i,b);w.append(c);document.body.append(w);setTimeout(()=>i.focus(),50);
    });
  }
  async function ensureLogin(){
    let msg='';
    for(;;){
      if(getKey()){try{await api('ping');return}catch(e){if(e.code!=='auth'){return}msg='Şifre yanlış, tekrar dene.'}}
      await loginUI(msg);
    }
  }

  /* ---- veritabanı ---- */
  let pending=0;
  const db={
    collection(c){return{onSnapshot(cb,err){
      let last='',stopped=false,busy=false;
      const tick=async()=>{
        if(stopped||busy||pending>0)return;busy=true;
        try{
          const v=(await api('ver?c='+c)).v;
          if(v!==last||!last){const r=await api('list?c='+c);if(pending===0){last=r.v;cb({docs:r.docs.map(d=>({data:()=>d}))})}}
        }catch(e){if(e.code==='auth'){try{localStorage.removeItem(KEY)}catch(x){}location.reload()}else if(!last&&err){err(e);}}
        busy=false;
      };
      tick();const t=setInterval(tick,4000);
      document.addEventListener('visibilitychange',()=>{if(!document.hidden)tick()});
      return()=>{stopped=true;clearInterval(t)};
    }}},
    doc(path){const [c,id]=path.split('/');return{
      async set(o){pending++;try{await api('set',{c,id,doc:o})}finally{pending--}},
      async delete(){pending++;try{await api('del',{c,id})}finally{pending--}}}}
  };

  /* ---- yapay zeka ---- */
  async function stream(payload,onText){
    const r=await raw('ai',{method:'POST',body:JSON.stringify(payload)});
    if(r.status===401){const e=new Error('auth');e.code='auth';throw e}
    if(r.status===429){const e=new Error('rate');e.code='rate_limited';throw e}
    if(!r.ok||!r.body){const e=new Error('ai '+r.status);e.code='ai';throw e}
    const rd=r.body.getReader(),dec=new TextDecoder();let buf='';const blocks=[];let stop='';
    for(;;){
      const {done,value}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});
      let i;while((i=buf.indexOf('\n\n'))>=0){
        const ev=buf.slice(0,i);buf=buf.slice(i+2);
        const line=ev.split('\n').find(l=>l.startsWith('data:'));if(!line)continue;
        let d;try{d=JSON.parse(line.slice(5))}catch(e){continue}
        if(d.type==='content_block_start'){const b=d.content_block;blocks[d.index]=b.type==='tool_use'?{type:'tool_use',id:b.id,name:b.name,input:{},_j:''}:{type:'text',text:''}}
        else if(d.type==='content_block_delta'){const b=blocks[d.index];if(!b)continue;
          if(d.delta.type==='text_delta'){b.text+=d.delta.text;if(onText)onText(blocks.filter(x=>x&&x.type==='text').map(x=>x.text).join(''))}
          else if(d.delta.type==='input_json_delta'){b._j+=d.delta.partial_json}}
        else if(d.type==='content_block_stop'){const b=blocks[d.index];if(b&&b.type==='tool_use'){try{b.input=b._j?JSON.parse(b._j):{}}catch(e){b.input={}}delete b._j}}
        else if(d.type==='message_delta'&&d.delta&&d.delta.stop_reason){stop=d.delta.stop_reason}
        else if(d.type==='error'){const e=new Error('ai');e.code=d.error&&d.error.type==='overloaded_error'?'rate_limited':'ai';throw e}
      }
    }
    return{blocks:blocks.filter(Boolean),stop};
  }
  async function sample(msgs,opts){
    opts=opts||{};
    let messages=msgs.map(m=>({role:m.role,content:m.content}));
    while(messages.length&&messages[0].role!=='user')messages.shift();
    const tdefs=(opts.tools||[]).map(t=>({name:t.name,description:t.description,input_schema:t.inputSchema}));
    const byName=Object.fromEntries((opts.tools||[]).map(t=>[t.name,t]));
    let all=[];
    for(let n=0;n<8;n++){
      const {blocks,stop}=await stream({messages,tools:tdefs,max_tokens:opts.max_tokens||2000},t=>{if(opts.onText)opts.onText({text:[...all,t].join('\n')})});
      const text=blocks.filter(b=>b.type==='text').map(b=>b.text).join('');if(text)all.push(text);
      const uses=blocks.filter(b=>b.type==='tool_use');
      if(stop!=='tool_use'||!uses.length)break;
      messages.push({role:'assistant',content:blocks.map(b=>b.type==='tool_use'?{type:'tool_use',id:b.id,name:b.name,input:b.input}:b)});
      const res=[];for(const u of uses){let out;try{out=byName[u.name]?await byName[u.name].execute(u.input):'Bilinmeyen araç'}catch(e){out='Hata: '+(e&&e.message||e)}res.push({type:'tool_result',tool_use_id:u.id,content:String(out==null?'Tamam':out)})}
      messages.push({role:'user',content:res});
    }
    return{text:all.join('\n')};
  }
  const toB64=blob=>new Promise((res,rej)=>{const f=new FileReader();f.onload=()=>res(String(f.result).split(',')[1]);f.onerror=rej;f.readAsDataURL(blob)});
  sample.json=async function(prompt,opts){
    opts=opts||{};const content=[];
    for(const im of (opts.images||[])){content.push({type:'image',source:{type:'base64',media_type:im.type||'image/jpeg',data:await toB64(im)}})}
    content.push({type:'text',text:prompt});
    const {blocks}=await stream({messages:[{role:'user',content}],max_tokens:1500});
    const t=blocks.filter(b=>b.type==='text').map(b=>b.text).join('');
    const m=t.match(/\{[\s\S]*\}/);if(!m)throw new Error('json');return JSON.parse(m[0]);
  };
  sample.limits=async()=>({images:true});

  /* ---- sesle yazma ---- */
  function dictation(){
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;if(!SR)return null;
    let rec=null,pF=[],pP=[],pS=[];
    const emit=(a,x)=>a.forEach(f=>f(x));
    return{
      async start(){rec=new SR();rec.lang='tr-TR';rec.continuous=true;rec.interimResults=true;
        rec.onresult=e=>{let fin='',part='';for(let i=e.resultIndex;i<e.results.length;i++){const r=e.results[i];if(r.isFinal)fin+=r[0].transcript;else part+=r[0].transcript}
          if(fin)emit(pF,{text:fin.trim()});if(part)emit(pP,{text:part.trim()})};
        rec.onstart=()=>emit(pS,{state:'listening'});rec.onend=()=>emit(pS,{state:'idle'});rec.onerror=()=>emit(pS,{state:'idle'});
        rec.start()},
      stop(){try{rec&&rec.stop()}catch(e){}},
      onPartial(f){pP.push(f)},onFinal(f){pF.push(f)},onState(f){pS.push(f)}};
  }

  const dict=dictation();
  window.claude={use:async name=>{
    if(name==='db'){await ensureLogin();return db}
    if(name==='sample'){await ensureLogin();return sample}
    if(name==='dictation')return dict;
    return null;
  }};
  if('serviceWorker' in navigator)addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));
})();
