import {readFile} from 'node:fs/promises';
import {createApp} from './app.js';

const {app,query,sync}=createApp();
const port=Number(process.env.PORT||4000), host=process.env.HOST||'127.0.0.1';
await query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
const syncMinutes=Number(process.env.MILESTONE_SYNC_MINUTES||15);
if(!Number.isInteger(syncMinutes)||syncMinutes<5||syncMinutes>1440)throw Error('MILESTONE_SYNC_MINUTES must be between 5 and 1440');
let syncing=false;
async function syncAll(){if(syncing)return;syncing=true;try{const projects=(await query('SELECT * FROM projects')).rows;for(const project of projects){try{await sync(project)}catch(err){console.warn('Milestone sync failed for',project.repo,err.message)}}await query('DELETE FROM sessions WHERE expires_at<=now()')}catch(err){console.error('Periodic sync failed:',err.message)}finally{syncing=false}}
const timer=setInterval(syncAll,syncMinutes*60*1000);timer.unref();
app.listen(port,host,()=>console.log('Web Tracker listening on',host,port));
