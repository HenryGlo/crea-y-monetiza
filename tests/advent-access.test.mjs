import {test} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {makeHandler} from '../automation/advent-access.mjs';
function harness(){
 let now=1000000;const data=new Map();
 const get=k=>{const v=data.get(k);if(v&&v.until>now)return v.value;data.delete(k);return null;};
 const set=(k,v,ttl)=>{data.set(k,{value:v,until:now+ttl*1000});};
 const state=async(cmd,...args)=>{
  if(cmd==='GET')return get(args[0]);if(cmd==='DEL')return data.delete(args[0]);
  if(cmd==='SET'){if(args.includes('NX')&&get(args[0]))return null;set(args[0],args[1],Number(args.at(-1)));return'OK';}
  if(cmd==='EVAL'){
   const script=args[0],keys=Number(args[1]),k=args[2];
   if(script.includes("local n=redis.call('INCR'")){
    if(keys===2){const tries=Number(get(args[3])||0)+1;set(args[3],String(tries),600);if(tries>5)return 0;if(get(k)===args[4]){data.delete(k);return 1;}return 0;}
    const n=Number(get(k)||0)+1;set(k,String(n),Number(args[3]));return n;
   }
   if(script.includes("redis.call('GET',KEYS[1])==ARGV[1]")){if(get(k)===args[3])data.delete(k);return 1;}
  }
  throw new Error('Unknown state operation');
 };
 // PerfectFlow lookup: only student@example.com is a `contacto` in `inscrita`.
 const lookups=[];
 const request=async url=>{
  const u=new URL(url);lookups.push(Object.fromEntries(u.searchParams));
  if(!u.pathname.endsWith('/api/v1/automation/records/Entity')||u.searchParams.get('model')!=='contacto')throw new Error('Unexpected CRM request');
  const hit=u.searchParams.get('email')==='student@example.com'&&u.searchParams.get('state')==='inscrita';
  return {ok:true,json:async()=>({count:hit?1:0,records:[]})};
 };
 const handler=makeHandler({state,now:()=>now,random:()=>123456,request});
 const email='student@example.com';
 const base={gatewayKey:'test-gateway',signingKey:'test-signing',memberModel:'contacto',memberStates:'inscrita,plaza_por_cobrar',
  allowedOrigins:['https://campuscreaymonetiza.com'],headers:{'x-advent-gateway':'test-gateway'}};
 return {run:p=>handler({...base,payload:{client_ip:'test-ip',email,...p}}),advance:ms=>{now+=ms;},handler,base,lookups};
}
test('email eligibility and wrong gateway cannot send email',async()=>{
 const h=harness();assert.equal((await h.run({action:'request',email:'outsider@example.com'})).send,false);
 const denied=await h.handler({...h.base,headers:{},payload:{action:'request'}});assert.equal(denied.status,403);
});
test('issues an OTP, consumes it once and signs a scoped session',async()=>{
 const h=harness(),issued=await h.run({action:'request'});assert.equal(issued.send,true);assert.match(issued.html,/123456/);
 const accepted=await h.run({action:'verify',otp:'123456'});assert.equal(accepted.result.ok,true);
 const claims=JSON.parse(Buffer.from(accepted.result.token.split('.')[0],'base64url'));
 assert.equal(claims.scope,'student');assert.equal(claims.aud,'cym-advent-2026');
 assert.equal((await h.run({action:'verify',otp:'123456'})).status,422);
});
test('resend cooldown, five-attempt lockout and expiry are enforced',async()=>{
 const h=harness();await h.run({action:'request'});assert.equal((await h.run({action:'request'})).send,false);
 for(let i=0;i<5;i++)assert.equal((await h.run({action:'verify',otp:'111111'})).status,422);
 assert.equal((await h.run({action:'verify',otp:'123456'})).status,422);
 h.advance(61000);assert.equal((await h.run({action:'request'})).send,true);
 h.advance(601000);assert.equal((await h.run({action:'verify',otp:'123456'})).status,422);
});
test('invalid engagement and missing consent never reach the CRM',async()=>{
 const h=harness();const result=await h.run({action:'event',event:{event_type:'registration',email:'student@example.com',event_id:'valid-id-123',device:'device',consent:false}});
 assert.equal(result.status,422);
});
// A CRM double: `contacto` lookups by email, POSTs answered as PerfectFlow does
// (201 new, 200 + deduplicated when the email exists), every write recorded.
function crmHarness({existing=null}={}){
 const values=new Map();const state=async(command,...args)=>{
  if(command==='GET')return values.get(args[0])||null;
  if(command==='SET'){if(args.includes('NX')&&values.has(args[0]))return null;values.set(args[0],String(args[1]));return'OK';}
  if(command==='EVAL'){if(args[0].includes('INCR'))return 1;values.delete(args[2]);return 1;}
 };
 const writes=[];const request=async(url,options)=>{
  const u=new URL(url);let body;
  if(options.method==='GET'&&u.searchParams.get('model')==='contacto')body={records:existing?[existing]:[]};
  else if(options.method==='GET')body={records:[]};
  else{const sent=JSON.parse(options.body);writes.push({method:options.method,path:u.pathname+u.search,key:options.headers['Idempotency-Key'],...sent});
   body=options.method==='POST'&&u.search.includes('model=contacto')?(existing?{id:existing.id,deduplicated:true}:{id:77}):{id:51};}
  return{ok:true,json:async()=>body};
 };
 const handler=makeHandler({state,request});
 const base={gatewayKey:'key',signingKey:'sign',headers:{'x-advent-gateway':'key'}};
 const send=payload=>handler({...base,payload:{client_ip:'test',...payload}});
 return {send,event:ev=>send({action:'event',event:{email:'student@example.com',device:'device',...ev}}),writes,values};
}
const answers={instagram:'@ana',edad:'30',pais:'España',ocupacion:'Diseñadora',punto:'Vivo de esto',dificultad:'Ser constante',meta_2027:'Lanzar',ingreso_deseado:'1.500 €'};
test('registration creates or enriches the contact with the form answers, tags it and records consent once',async()=>{
 const h=crmHarness({existing:{id:42,email:'student@example.com',full_name:'Existing name'}});
 const ev={event_type:'registration',event_id:'repeat-event-123',name:'Ana',consent:true,consent_text:'Accepted',answers};
 assert.equal((await h.event(ev)).status,202);assert.equal((await h.event(ev)).status,202);
 assert.equal(h.writes.length,3);
 const [alta,tag,engagement]=h.writes;
 // The answers go through the create endpoint: PerfectFlow deduplicates by email and only fills blanks.
 assert.equal(alta.method,'POST');assert.match(alta.path,/model=contacto/);assert.equal(alta.key,'advent-registration-repeat-event-123');
 assert.deepEqual({...alta.record.custom_fields,consentimiento_fecha:undefined,consentimiento_texto:undefined},{instagram:'@ana',pais:'España',ocupacion:'Diseñadora',edad:30,punto_calendario:'Vivo de esto',dificultad:'Ser constante',meta_2027:'Lanzar',ingreso_deseado:'1.500 €',via_entrada:'Calendario de Adviento',canal:'Landing',campana:'Adviento 2026',consentimiento:true,consentimiento_fecha:undefined,consentimiento_via:'Calendario de Adviento',consentimiento_texto:undefined});
 assert.deepEqual(tag.record,{tags:{add:['Calendario de Adviento']}});assert.equal(tag.path,'/api/v1/automation/records/Entity/42');
 assert.equal(engagement.record.custom_fields.consent,true);assert.equal(engagement.record.subject_links.campaign_engagement_contact,42);
});
test('answers outside the form rules are dropped, not stored',async()=>{
 const h=crmHarness();
 await h.event({event_type:'registration',event_id:'bad-answers-123',consent:true,answers:{edad:'15',punto:'Otra cosa',pais:'  ',instagram:'@ana'}});
 assert.deepEqual(Object.keys(h.writes[0].record.custom_fields).filter(k=>['edad','punto_calendario','pais','instagram'].includes(k)),['instagram']);
});
test('"exists" answers yes only for an email that registered or entered with its email, and says nothing else',async()=>{
 const h=crmHarness({existing:{id:42,email:'student@example.com'}});
 assert.deepEqual((await h.send({action:'exists',email:'student@example.com'})).result,{existe:false});
 await h.event({event_type:'registration',event_id:'reg-event-1234',consent:true,answers});
 const yes=await h.send({action:'exists',email:' Student@Example.com '});
 assert.equal(yes.status,200);assert.deepEqual(yes.result,{existe:true});
 assert.deepEqual((await h.send({action:'exists',email:'other@example.com'})).result,{existe:false});
 assert.deepEqual((await h.send({action:'exists',email:'not-an-email'})).result,{existe:false});
});
test('access from another device tags an existing contact; for an unknown email it records nothing',async()=>{
 const known=crmHarness({existing:{id:42,email:'student@example.com'}});
 assert.equal((await known.event({event_type:'access',event_id:'access-event-123',verified:'sí'})).status,202);
 assert.deepEqual(known.writes[0].record,{tags:{add:['Calendario de Adviento']}});
 assert.deepEqual((await known.send({action:'exists',email:'student@example.com'})).result,{existe:true});
 const unknown=crmHarness();
 assert.equal((await unknown.event({event_type:'access',event_id:'access-event-456'})).status,422);
 assert.equal(unknown.writes.length,0);
});
test('resource clicks are recorded with their day and button; malformed ones are refused',async()=>{
 const h=crmHarness({existing:{id:42,email:'student@example.com'}});
 assert.equal((await h.event({event_type:'resource',event_id:'resource-event-1',day:5,button:'artefacto'})).status,202);
 assert.equal(h.writes.length,1);
 assert.equal(h.writes[0].record.custom_fields.button,'artefacto');assert.equal(h.writes[0].record.custom_fields.day,5);
 assert.equal((await h.event({event_type:'resource',event_id:'resource-event-2',day:5,button:'otro'})).status,422);
 assert.equal((await h.event({event_type:'resource',event_id:'resource-event-3',day:30,button:'recurso'})).status,422);
});

test('published artifacts must contain the tested source and reject an accidentally substituted test file',async()=>{
 const fs=await import('node:fs');const {validateWorkflow}=await import('../automation/validate-workflow.mjs');
 const template=JSON.parse(fs.readFileSync(new URL('../automation/advent-access.template.json',import.meta.url),'utf8'));
 assert.equal(validateWorkflow(template),true);
 template.trigger.nextAction.settings.sourceCode.code=fs.readFileSync(new URL('./advent-access.test.mjs',import.meta.url),'utf8');
 assert.throws(()=>validateWorkflow(template),/differs from the tested access source/);
});

test('the publication validator also rejects bad artifacts when invoked through a symlink',async()=>{
 const fs=await import('node:fs');const os=await import('node:os');const path=await import('node:path');
 const {fileURLToPath}=await import('node:url');const {spawnSync}=await import('node:child_process');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cym-validator-'));
 try{
  const alias=path.join(dir,'validate.mjs'),artifact=path.join(dir,'bad.json');
  fs.symlinkSync(fileURLToPath(new URL('../automation/validate-workflow.mjs',import.meta.url)),alias);
  fs.writeFileSync(artifact,JSON.stringify({trigger:{nextAction:{settings:{sourceCode:{code:'wrong source'}}}}}));
  const result=spawnSync(process.execPath,[alias,artifact],{encoding:'utf8'});
  assert.notEqual(result.status,0);assert.match(result.stderr,/differs from the tested access source/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('the landing calls directly by Origin; other origins are refused',async()=>{
 const h=harness(),landing={...h.base,headers:{origin:'https://campuscreaymonetiza.com','x-real-ip':'198.51.100.1'}};
 const issued=await h.handler({...landing,payload:{action:'request',email:'student@example.com'}});
 assert.equal(issued.send,true);
 const other=await h.handler({...h.base,headers:{origin:'https://evil.example'},payload:{action:'request',email:'student@example.com'}});
 assert.equal(other.status,403);
});

test('a browser cannot pick its own rate-limit bucket through client_ip',async()=>{
 const h=harness(),landing={...h.base,headers:{origin:'https://campuscreaymonetiza.com','x-real-ip':'198.51.100.2'}};
 let last;
 for(let i=0;i<11;i++)last=await h.handler({...landing,payload:{action:'request',email:`x${i}@example.com`,client_ip:`spoof-${i}`}});
 assert.equal(last.status,429);
});

test('access is decided by PerfectFlow: outsiders get the same neutral answer and no email',async()=>{
 const h=harness();
 const outsider=await h.run({action:'request',email:'outsider@example.com'});
 assert.deepEqual([outsider.status,outsider.result,outsider.send],[200,{ok:true},false]);
 assert.deepEqual(h.lookups.map(q=>q.state),['inscrita','plaza_por_cobrar']);
 assert.ok(h.lookups.every(q=>q.model==='contacto'&&q.limit==='1'));
});

test('transitional legacy hashes still receive a code until they are in PerfectFlow',async()=>{
 const h=harness(),legacy='legacy@example.com';
 const legacyHashes=[crypto.createHash('sha256').update(legacy).digest('hex')];
 const issued=await h.handler({...h.base,legacyHashes,payload:{client_ip:'ip',action:'request',email:legacy}});
 assert.equal(issued.send,true);
});

test('when PerfectFlow cannot be reached the student is told, not silently refused',async()=>{
 const h=harness();
 const handler=makeHandler({state:async(cmd)=>cmd==='EVAL'?1:'OK',request:async()=>{throw new Error('down');}});
 const result=await handler({...h.base,payload:{client_ip:'ip',action:'request',email:'student@example.com'}});
 assert.equal(result.status,503);assert.equal(result.send,false);
});

test('a spoofed X-Forwarded-For prefix does not open a new rate-limit bucket',async()=>{
 const h=harness();let last;
 for(let i=0;i<11;i++)last=await h.handler({...h.base,headers:{origin:'https://campuscreaymonetiza.com','x-forwarded-for':`10.0.0.${i}, 198.51.100.9`},payload:{action:'request',email:`y${i}@example.com`}});
 assert.equal(last.status,429);
});

test('a bare GET with no body (link preview) is refused without crashing',async()=>{
 const h=harness();
 const result=await h.handler({...h.base,headers:'',payload:''});
 assert.equal(result.status,403);assert.equal(result.send,false);
});
