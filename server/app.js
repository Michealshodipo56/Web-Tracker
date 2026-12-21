import express from 'express';
import helmet from 'helmet';
import rateLimit, {ipKeyGenerator} from 'express-rate-limit';
import {isIP} from 'node:net';
import pg from 'pg';
import crypto from 'node:crypto';
import path from 'node:path';
import {parseRepo, parseStoredRepo, validMilestonePath, parseWebsiteUrl, milestoneParse} from './core.js';

export function createApp({serverless=false}={}) {
const app=express(), pool=new pg.Pool({connectionString:process.env.DATABASE_URL,...(serverless?{max:2,idleTimeoutMillis:5000,connectionTimeoutMillis:5000}:{})});
const production=serverless||process.env.NODE_ENV==='production';
const previewOrigin=serverless&&process.env.VERCEL_ENV==='preview'&&process.env.VERCEL_URL?'https://'+process.env.VERCEL_URL:undefined;
const appOrigin=process.env.APP_ORIGIN||previewOrigin;
const key=process.env.VAULT_KEY?Buffer.from(process.env.VAULT_KEY,'base64'):null;
if(!key||key.length!==32)throw Error('VAULT_KEY must be a base64-encoded 32-byte key');
if(!process.env.ADMIN_PASSWORD)throw Error('ADMIN_PASSWORD is required');
if(!process.env.DATABASE_URL)throw Error('DATABASE_URL required');
if(production && (!appOrigin || (()=>{try{return new URL(appOrigin).origin!==appOrigin||new URL(appOrigin).protocol!=='https:'}catch{return true}})()))throw Error('APP_ORIGIN must be an exact HTTPS origin');
app.disable('x-powered-by');app.set('trust proxy',!serverless&&process.env.TRUST_PROXY==='1'?1:false);
app.use(helmet({contentSecurityPolicy:false}));app.use(express.json({limit:'128kb'}));
app.use('/api',(_req,res,next)=>{res.set('Cache-Control','private, no-store');next()});
if(!serverless)app.use('/api',rateLimit({windowMs:15*60*1000,limit:240,standardHeaders:'draft-7',legacyHeaders:false}));
const query=(sql,values=[])=>pool.query(sql,values);
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const passwordHash=crypto.scryptSync(process.env.ADMIN_PASSWORD,'web-tracker-admin-v1',64);
const cookies=req=>Object.fromEntries((req.headers.cookie||'').split(';').filter(Boolean).map(p=>{const i=p.indexOf('=');return[p.slice(0,i).trim(),p.slice(i+1).trim()]}));
const auth=async(req,res,next)=>{try{const token=cookies(req).wt_session;if(!token||!(/^[a-f0-9]{64}$/.test(token)))return res.status(401).json({error:'Authentication required'});const result=await query('SELECT 1 FROM sessions WHERE id_hash=$1 AND expires_at>now()',[hash(token)]);if(!result.rowCount)return res.status(401).json({error:'Session expired'});next()}catch(err){next(err)}};
app.use('/api',(req,res,next)=>{if(['GET','HEAD','OPTIONS'].includes(req.method))return next();const origin=req.get('origin');const allowed=[appOrigin,previewOrigin,process.env.FRONTEND_ORIGIN].filter(Boolean);if(!origin||!allowed.includes(origin))return res.status(403).json({error:'Invalid origin'});next()});
const loginLimiter=serverless?async(req,res,next)=>{
  try {
    const ip=req.get('x-vercel-forwarded-for');
    const bucket=isIP(ip||'')?hash(ipKeyGenerator(ip)):'unknown';
    const {rows:[limit]}=await query(`INSERT INTO login_rate_limits(bucket,hits,resets_at)
      VALUES($1,1,now()+interval '15 minutes')
      ON CONFLICT(bucket) DO UPDATE SET
        hits=CASE WHEN login_rate_limits.resets_at<=now() THEN 1 ELSE LEAST(login_rate_limits.hits+1,9) END,
        resets_at=CASE WHEN login_rate_limits.resets_at<=now() THEN EXCLUDED.resets_at ELSE login_rate_limits.resets_at END
      RETURNING hits,resets_at`,[bucket]);
    if(limit.hits>8) {
      res.set('Retry-After',String(Math.max(1,Math.ceil((new Date(limit.resets_at).getTime()-Date.now())/1000))));
      return res.status(429).json({error:'Too many login attempts. Try again later.'});
    }
    next();
  }catch{res.status(503).json({error:'Login temporarily unavailable'})}
}:rateLimit({windowMs:15*60*1000,limit:8});
app.post('/api/login',loginLimiter,async(req,res,next)=>{try{if(typeof req.body?.password!=='string'||req.body.password.length>1024)return res.status(401).json({error:'Invalid credentials'});const candidate=crypto.scryptSync(req.body.password,'web-tracker-admin-v1',64);if(!crypto.timingSafeEqual(candidate,passwordHash))return res.status(401).json({error:'Invalid credentials'});const token=crypto.randomBytes(32).toString('hex');await query("INSERT INTO sessions(id_hash,expires_at) VALUES($1,now()+interval '12 hours')",[hash(token)]);res.cookie('wt_session',token,{httpOnly:true,secure:production,sameSite:'strict',maxAge:12*60*60*1000,path:'/'}).json({ok:true})}catch(err){next(err)}});
app.post('/api/logout',auth,async(req,res,next)=>{try{await query('DELETE FROM sessions WHERE id_hash=$1',[hash(cookies(req).wt_session)]);res.clearCookie('wt_session',{path:'/'}).json({ok:true})}catch(err){next(err)}});
app.get('/api/session',auth,(_req,res)=>res.json({ok:true}));
const github=async(url)=>{const r=await fetch(url,{headers:{'Accept':'application/vnd.github+json','User-Agent':'web-tracker',...(process.env.GITHUB_TOKEN?{'Authorization':'Bearer '+process.env.GITHUB_TOKEN}:{})},signal:AbortSignal.timeout(10000)});if(!r.ok){const remaining=r.headers.get('x-ratelimit-remaining');const reset=Number(r.headers.get('x-ratelimit-reset'));const limited=(r.status===403&&remaining==='0')||r.status===429;const error=new Error(limited?'GitHub API rate limit reached'+(reset?' — try again after '+new Date(reset*1000).toLocaleString('en-US',{timeZone:'UTC'})+' UTC':''):'GitHub returned HTTP '+r.status);error.status=limited?429:r.status;throw error}return r};
const sync=async p=>{const repo=parseStoredRepo(p.repo),branch=p.branch||'main',file=p.milestone_path||'MILESTONES.md';if(!validMilestonePath(file))throw Error('Invalid milestone path');const response=await github('https://api.github.com/repos/'+repo+'/contents/'+file.split('/').map(encodeURIComponent).join('/')+'?ref='+encodeURIComponent(branch));const data=await response.json();if(data.type!=='file'||data.size>100000||typeof data.content!=='string')throw Error('Milestone file must be under 100KB');const md=Buffer.from(data.content,'base64').toString('utf8');const milestones=milestoneParse(md);let description=p.description;try{const metadata=await(await github('https://api.github.com/repos/'+repo)).json();if(typeof metadata.description==='string')description=metadata.description}catch(err){console.warn('GitHub description sync skipped for',repo,err.message)}await query('UPDATE projects SET milestones=$1,description=$3,updated_at=now() WHERE id=$2',[JSON.stringify(milestones),p.id,description]);return milestones};
const publicProject=p=>({...p,progress:p.milestones.length?Math.round(p.milestones.filter(t=>t.done).length/p.milestones.length*100):0});
app.get('/api/projects',auth,async(_req,res,next)=>{try{res.json((await query('SELECT * FROM projects ORDER BY updated_at DESC')).rows.map(publicProject))}catch(err){next(err)}});
app.post('/api/projects',auth,async(req,res,next)=>{try{const repo=parseRepo(req.body.repo),meta=await(await github('https://api.github.com/repos/'+repo)).json();const id=crypto.randomUUID();let homepage='';if(meta.homepage){try{homepage=parseWebsiteUrl(meta.homepage)}catch{}}const row=(await query('INSERT INTO projects(id,name,repo,branch,description,url) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',[id,meta.name,repo,meta.default_branch||'main',meta.description||'',homepage])).rows[0];try{row.milestones=await sync(row)}catch(err){console.warn('Initial milestone sync failed for',repo,err.message)}res.status(201).json(publicProject(row))}catch(err){next(err)}});
app.patch('/api/projects/:id',auth,async(req,res,next)=>{try{const {url,milestone_path,description}=req.body;if(description!==undefined&&(typeof description!=='string'||description.length>2000))return res.status(400).json({error:'Description must be 2000 characters or fewer'});if(url!==undefined&&url!==''){try{parseWebsiteUrl(url)}catch{return res.status(400).json({error:'Invalid HTTPS website URL'})}}if(milestone_path!==undefined&&!validMilestonePath(milestone_path))return res.status(400).json({error:'Invalid Markdown path'});const row=(await query('UPDATE projects SET url=COALESCE($2,url),milestone_path=COALESCE($3,milestone_path),description=COALESCE($4,description),updated_at=now() WHERE id=$1 RETURNING *',[req.params.id,url,milestone_path,description])).rows[0];if(!row)return res.sendStatus(404);res.json(publicProject(row))}catch(err){next(err)}});
app.delete('/api/projects/:id',auth,async(req,res,next)=>{try{await query('DELETE FROM projects WHERE id=$1',[req.params.id]);res.json({ok:true})}catch(err){next(err)}});
app.post('/api/projects/:id/sync',auth,async(req,res,next)=>{try{const p=(await query('SELECT * FROM projects WHERE id=$1',[req.params.id])).rows[0];if(!p)return res.sendStatus(404);res.json({milestones:await sync(p)})}catch(err){next(err)}});
const encrypt=(plaintext,projectId,name)=>{const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(Buffer.from(projectId+':'+name));const data=Buffer.concat([cipher.update(plaintext,'utf8'),cipher.final(),cipher.getAuthTag()]);return{nonce:nonce.toString('base64'),ciphertext:data.toString('base64')}};
const decrypt=s=>{const data=Buffer.from(s.ciphertext,'base64'),dec=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(s.nonce,'base64'));dec.setAAD(Buffer.from(s.project_id+':'+s.name));dec.setAuthTag(data.subarray(data.length-16));return Buffer.concat([dec.update(data.subarray(0,-16)),dec.final()]).toString('utf8')};
app.get('/api/projects/:id/secrets',auth,async(req,res,next)=>{try{res.set('Cache-Control','no-store');res.json((await query('SELECT id,name,created_at FROM secrets WHERE project_id=$1 ORDER BY created_at',[req.params.id])).rows)}catch(err){next(err)}});
app.post('/api/projects/:id/secrets',auth,async(req,res,next)=>{try{const name=String(req.body.name||'').trim(),value=String(req.body.value||'');if(!name||name.length>100||!value||value.length>10000)return res.status(400).json({error:'Invalid secret'});const id=crypto.randomUUID(),encrypted=encrypt(value,req.params.id,name);await query('INSERT INTO secrets(id,project_id,name,nonce,ciphertext) VALUES($1,$2,$3,$4,$5)',[id,req.params.id,name,encrypted.nonce,encrypted.ciphertext]);res.status(201).json({id,name})}catch(err){next(err)}});
app.post('/api/projects/:id/secrets/:secretId/reveal',auth,async(req,res,next)=>{try{const s=(await query('SELECT * FROM secrets WHERE id=$1 AND project_id=$2',[req.params.secretId,req.params.id])).rows[0];if(!s)return res.sendStatus(404);res.set('Cache-Control','no-store');res.json({value:decrypt(s)})}catch(err){next(err)}});
app.delete('/api/projects/:id/secrets/:secretId',auth,async(req,res,next)=>{try{await query('DELETE FROM secrets WHERE id=$1 AND project_id=$2',[req.params.secretId,req.params.id]);res.json({ok:true})}catch(err){next(err)}});
app.post('/api/projects/:id/screenshot',auth,async(_req,res)=>res.status(503).json({error:'Screenshot capture requires a separately isolated and verified worker'}));
app.get('/api/projects/:id/screenshot',auth,async(req,res,next)=>{if(serverless)return res.sendStatus(404);try{const p=(await query('SELECT screenshot FROM projects WHERE id=$1',[req.params.id])).rows[0];if(!p?.screenshot)return res.sendStatus(404);res.set('Cache-Control','private, max-age=300');res.type('png').sendFile(path.resolve('screenshots',p.screenshot))}catch(err){next(err)}});
app.get('/api/health',async(_req,res)=>{try{if(serverless)await query('SELECT s.id_hash,p.id,v.id,l.bucket FROM sessions s,projects p,secrets v,login_rate_limits l LIMIT 0');else await query('SELECT 1');res.json({status:'ok'})}catch{res.status(503).json({status:'unavailable'})}});
app.use('/api',(_req,res)=>res.status(404).json({error:'Not found'}));
if(production&&!serverless){app.use(express.static('dist'));app.get('/{*path}',(_req,res)=>res.sendFile(path.resolve('dist/index.html')))}
app.use((err,req,res,next)=>{console.error('Request failed:',err.message);res.status(err.code==='23505'?409:err.status===429?429:err.status===404?404:400).json({error:err.status===429||err.status===404?err.message:production?'Request failed':err.message})});
return {app,query,sync,close:()=>pool.end()};
}
