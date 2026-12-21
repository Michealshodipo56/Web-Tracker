import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import handler from '../api/[...path].js';

async function withServer(callback) {
  const server=createServer(handler).listen(0,'127.0.0.1');
  await once(server,'listening');
  try { await callback(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve,reject)=>server.close(err=>err?reject(err):resolve())); }
}

test('Vercel handler fails closed when deployment credentials are absent', async()=>{
  delete process.env.DATABASE_URL;
  await withServer(async base=>{
    const response=await fetch(base+'/api/health');
    assert.equal(response.status,503);
    assert.match(response.headers.get('cache-control'),/no-store/);
    assert.equal((await response.json()).status,'unavailable');
  });
});

test('Vercel handler enforces origin and auth without a working database', async()=>{
  process.env.DATABASE_URL='postgresql://test:test@127.0.0.1:1/test';
  process.env.ADMIN_PASSWORD='test-password-only';
  process.env.VAULT_KEY=Buffer.alloc(32,3).toString('base64');
  process.env.APP_ORIGIN='https://webtracker.example';
  delete process.env.FRONTEND_ORIGIN;
  await withServer(async base=>{
    const unauthorized=await fetch(base+'/api/session');
    assert.equal(unauthorized.status,401);
    assert.match(unauthorized.headers.get('cache-control'),/no-store/);
    const invalidOrigin=await fetch(base+'/api/login',{method:'POST',headers:{Origin:'https://wrong.example'}});
    assert.equal(invalidOrigin.status,403);
    const missing=await fetch(base+'/api/missing');
    assert.equal(missing.status,404);
    const unavailable=await fetch(base+'/api/health');
    assert.equal(unavailable.status,503);
  });
});
