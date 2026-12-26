// node test/shot.js <page path under project root> <out.png> [WxH] [waitMs] [jsToEval]   (serves project root on a random port; three.js CDN url is served from the local copy)
require('./cap.js');
const http=require('http'),fs=require('fs'),path=require('path'),pp=require('puppeteer-core');
const root=path.join(__dirname,'..'),[,,page,out,size='1280x800',wait='4000',js]=process.argv;
const mt={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'};
(async()=>{
 const s=http.createServer((q,r)=>{const f=path.join(root,decodeURIComponent(q.url.split('?')[0]));fs.readFile(f,(e,d)=>{if(e){r.writeHead(404);r.end();return}r.writeHead(200,{'content-type':mt[path.extname(f)]||'application/octet-stream'});r.end(d)})});
 await new Promise(r=>s.listen(0,r));const port=s.address().port;
 const b=await pp.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']});
 try{const p=await b.newPage(),[w,h]=size.split('x').map(Number);await p.setViewport({width:w,height:h});
 p.on('console',m=>console.log('['+m.type()+']',m.text()));p.on('pageerror',e=>console.log('[pageerror]',e.stack||e.message));
 p.on('requestfailed',q=>console.log('[failed]',q.url()));
 await p.setRequestInterception(true);p.on('request',q=>/three(@0\.159\.0)?.*three\.min\.js/.test(q.url())&&!q.url().includes('localhost')?q.respond({contentType:'text/javascript',body:fs.readFileSync(path.join(__dirname,'three.min.js'))}):q.continue());
 await p.goto(`http://localhost:${port}/${page}`,{waitUntil:'load'});await new Promise(r=>setTimeout(r,+wait));
 if(js){console.log('eval:',JSON.stringify(await p.evaluate(js)));await new Promise(r=>setTimeout(r,1500))}
 await p.screenshot({path:out});}finally{await b.close();s.close()}
})().catch(e=>{console.error(e);process.exit(1)});
