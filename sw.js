importScripts("https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js");
const V="cb-fb5415edd6";
self.addEventListener("install",e=>{self.skipWaiting();});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V&&k!=="cb-demos").map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener("fetch",e=>{const r=e.request; if(r.method!=="GET"||r.url.indexOf("onesignal.com")>=0) return;
  const net=fetch(r).then(res=>{ if(res.ok){const c=res.clone(); caches.open(V).then(ca=>ca.put(r,c));} return res; });
  if(r.mode==="navigate"||r.url.endsWith(".html")){ e.respondWith(net.catch(()=>caches.match(r).then(m=>m||caches.match("./")))); }
  else { e.respondWith(caches.match(r).then(m=>m||net)); }
});