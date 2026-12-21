import {createApp} from '../server/app.js';

let app;
export default function handler(req,res) {
  try {
    app??=createApp({serverless:true}).app;
  }catch {
    res.statusCode=503;
    res.setHeader('Content-Type','application/json');
    res.setHeader('Cache-Control','private, no-store');
    return res.end(JSON.stringify({status:'unavailable',error:'Backend is not configured'}));
  }
  return app(req,res);
}
