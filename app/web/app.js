// The app's screens. Everything shown comes from the server; every change is sent to it.
import * as E from "/shared/engine.js";
import * as R from "/shared/schedule.js";
import * as HD from "/shared/holidays.js";
import { KINDS, TYPES, GROUPS } from "/shared/kinds.js";

const $ = (q) => document.querySelector(q), still = matchMedia("(prefers-reduced-motion:reduce)").matches;
/** The house drawing (the house.json the viewer uploaded; none until then) and where every bulb sits. */
let HOUSE = { views: [] }, VIEWS = [], LAY = {}, layKey = 0;
const relayout = () => { LAY = E.layout(S.devices ?? [], HOUSE.frontCenter ?? null); layKey++; };
const IDS = () => E.lightIds(S);
/** A light's name. LN[id] reads like a list, for any light. */
const LN = new Proxy({}, { get: (_, id) => S.devices?.find((d) => d.id === id)?.name ?? "Removed Light" });
const lnames = (ids = IDS()) => Object.fromEntries(ids.map((l) => [l, LN[l]]));
const MOTION = { still: "Solid", chase: "Chase", fade: "Fade", twinkle: "Twinkle", wave: "Wave", toggle: "Toggle" };
// The login screen always shows this, never what the lights are doing.
const WARMTH = E.cleanTheme({ name: "Login", category: "Login", colors: ["#ffb45e"], motion: "still", speed: 35, direction: "ltr", arrangement: "repeating", width: 1, lights: [], brightness: 80 });
let view = "front", start = performance.now();

// ---------- The server ----------
let S = { devices: [], themes: [], trash: [], groups: [], playlists: [], schedules: [], nights: {}, settings: { buttonColor: "#8ec5ff" }, categories: [] }, ST = null, rev = "", first = false, seq = 0, applied = 0;
const theme = (id) => (id === "trial" ? ST?.trial : S.themes.find((t) => t.id === id)) ?? null;
/** Ask the server. Always resolves: { ok, error, code, ...answer }. */
async function ask(path, body) {
  const n = ++seq;
  try {
    const res = await fetch(path, { signal: AbortSignal.timeout(12000), ...(body !== undefined && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    const j = await res.json();
    down(false);
    if (j.code === "LOGIN") { loggedOut(); return { ok: false, error: "", code: "LOGIN" }; }
    if (j.status && n > applied) { applied = n; take(j); }
    return { ok: res.ok, ...j };
  } catch {
    down(true);
    return { ok: false, error: "Can't reach the app. Check that this device is on the home network.", code: "DOWN" };
  }
}
/** For buttons outside a dialog: an error shows as a message at the bottom. */
async function act(path, body = {}) { const r = await ask(path, body); if (!r.ok && r.error) toast(r.error); return r; }
/** For dialogs: an error shows inside, and the dialog stays open. */
async function inDlg(path, body) { const r = await ask(path, body); if (r.ok) return r; const p = $("#derr"); if (p && r.error) { p.textContent = r.error; p.scrollIntoView({ block: "nearest" }); } return false; }
let lastLights = "", lastMinute = "", houseOwn = false, houseAt = null, testsAll = {}; // houseOwn: an uploaded house drawing is in use; testsAll: the test kit's answers
function take(j) {
  const ownNow = j.houseOwn === true, ownMoved = ownNow !== houseOwn || (j.houseAt ?? null) !== houseAt; houseOwn = ownNow; houseAt = j.houseAt ?? null; testsAll = j.tests ?? {};
  const data = j.data && j.rev !== rev, lightsNow = JSON.stringify([j.status.lights, j.status.trial]), minuteNow = j.status.date + j.status.minute;
  if (j.data) { const moved = JSON.stringify(S.devices) !== JSON.stringify(j.data.devices); S = j.data; rev = j.rev; HD.setPlace(S.settings.place); if (moved) relayout(); if (!picking) setColor(S.settings.buttonColor); }
  ST = j.status; tkFollow(j);
  const L = lightsNow !== lastLights, M = minuteNow !== lastMinute;
  lastLights = lightsNow; lastMinute = minuteNow;
  if (L) follow();
  alertBar();
  if (data || M || L) tonight();
  if (data && screen === "home") homeGrid();
  if (ownMoved && !data && screen === "settings" && setTab === "devices" && !dlg.open && !busyInput()) settings();
  if (data && !dlg.open && !busyInput()) { if (screen === "themes") themes(); if (screen === "calendar") calendar(); if (screen === "settings") { if (setTab === "devices") settings(); else markColor(); } }
  if (M && screen === "calendar" && !dlg.open && minuteNow.endsWith("-0")) calendar();
  if ((data || L) && screen === "lights" && !sliding) lights();
}
const busyInput = () => ["INPUT", "SELECT"].includes(document.activeElement?.tagName) && document.activeElement.type !== "range";
let timer = 0, polling = null;
/** Gets the latest state. If one is already on its way (it may have left before a change was saved), waits for it, then gets a fresh one. */
async function poll() {
  clearTimeout(timer);
  if (screen === "login") return;
  if (polling) { await polling; if (polling) return polling; }
  polling = (async () => { if (!document.hidden) await ask("/api/state?rev=" + encodeURIComponent(rev)); })();
  try { await polling; } finally { polling = null; }
  clearTimeout(timer); timer = setTimeout(poll, 2000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
let misses = 0;
function down(x) { misses = x ? misses + 1 : 0; $("#down").hidden = misses < 2 && !(x && !ST); }
function loggedOut() { $("#alert").hidden = true; document.body.classList.remove("alerting"); alertKey = ""; if (dlg.open) dlg.close(); ST = null; rev = ""; first = false; session(); }
async function session() {
  const s = await ask("/api/session");
  if (!s.ok) { setTimeout(session, 3000); return; }
  setColor(s.color); $("#tag").hidden = !s.pretend;
  if (!s.loggedIn) { first = !s.hasPassword; if (screen !== "login") go("login"); return; }
  await enter();
}
/** The house drawing: the viewer's own house.json. Before one is uploaded (and before login) there is none: only the night sky. */
async function loadHouse() {
 try { const r = await fetch("/house.json", { signal: AbortSignal.timeout(12000) }); const h = await r.json(); HOUSE = Array.isArray(h.views) && h.views.length ? { views: h.views, frontCenter: Number.isFinite(h.frontCenter) ? h.frontCenter : null } : { views: [] }; } catch { setTimeout(loadHouse, 5000); return; }
 VIEWS = HOUSE.views.map((v) => [v.id, v.name]); if (VIEWS.length && !VIEWS.some((v) => v[0] === view)) view = VIEWS[0][0];
 for (const box of ["#views", "#eviews", "#lviews"]) { $(box).innerHTML = ""; VIEWS.forEach(([id, n]) => { const b = document.createElement("button"); b.textContent = n; b.dataset.view = id; b.onclick = () => { view = id; paint(); }; $(box).append(b); }); }
 relayout(); paint();
 if (screen === "settings" && setTab === "devices" && !dlg.open) settings();
}
async function enter() { const r = await ask("/api/state"); if (r.ok) { loadHouse(); go("home"); poll(); } else if (r.code === "DOWN") setTimeout(session, 3000); }

const when = (ms) => { const d = new Date(ms), t = clock(d.getHours() * 60 + d.getMinutes()), day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); return day === ST.date ? t : short(day) + ", " + t; };
let alertKey = "";
function alertBar() {
 const a = ST?.alerts ?? [], show = a.length > 0 && screen !== "login", key = show ? JSON.stringify(a) + ST.date : "";
 if (key === alertKey) return; alertKey = key;
 $("#alert").hidden = !show; document.body.classList.toggle("alerting", show); if (!show) return;
 const one = a.length === 1, live = a.some((x) => x.active);
 $("#alert b").textContent = one ? LN[a[0].light] + (live ? " Is Not Responding" : " Stopped Responding") : a.length + (live ? " Lights Are Not Responding" : " Lights Stopped Responding");
 $("#alert span").textContent = one ? "Since " + when(a[0].since) : a.map((x) => LN[x.light]).join(", ");
}

// ---------- What each light is doing ----------
const shown = new Proxy({}, { get: (o, l) => (o[l] ??= { theme: null, level: 70, pw: 0 }) });
const isOn = (l) => !!ST?.lights[l]?.on, anyOn = () => IDS().some(isOn);
let startKey = "";
/** Keep the last theme of a light that went off, so it can fade out in the drawing. */
function follow() {
  for (const l of IDS()) { const x = ST.lights[l], t = x && theme(x.theme); if (!x) continue; if (x.on && t) { shown[l].theme = t; shown[l].level = x.brightness; } }
  const k = IDS().map((l) => ST.lights[l]?.theme).join(); if (k !== startKey) { startKey = k; start = performance.now(); }
}
const liveNow = () => IDS().filter((l) => shown[l].theme && shown[l].pw > .01).map((l) => ({ id: l, ...shown[l] }));
const asList = (th) => th.lights.map((id) => ({ id, theme: th, level: E.levelOf(th, id), pw: 1 }));
/** Color of every light in a list, with lights on the same theme in step. */
function colors(list, t) { const out = {}, by = new Map(); for (const x of list) by.set(x.theme, [...(by.get(x.theme) ?? []), x.id]); for (const [th, ids] of by) Object.assign(out, E.frame({ ...th, lights: ids }, t, LAY)); return out; }

// ---------- Drawing ----------
// The house comes from house.json. Shapes: r roof, w siding, b board and batten, l near wall, o garage door, g lit window, d dark window,
// s slider window, k porch shade, t trim, e door (see the key in examples/single-story-house.json).
const FILL={h:"#f0b765",s:"#101b27",i:"#101b27",p:"#f0b765",q:"#101b27",r:"#212b36",w:"#2d3843",b:"#34404b",l:"#33404b",o:"#46525d",g:"#f0b765",d:"#101b27",k:"#17212b",t:"#5a6873",e:"#141c25"};
const pts=p=>p.split(" ").map(q=>q.split(",").map(Number));
function path(x,p){x.beginPath();p.forEach(([a,b],i)=>i?x.lineTo(a,b):x.moveTo(a,b));x.closePath()}
function scene(W,Hh,dpr,vw=view,skip=null){ // everything that does not move. vw: which side; skip: a light whose wire is not drawn (it is being traced)
 const c=document.createElement("canvas");c.width=W*dpr;c.height=Hh*dpr;const x=c.getContext("2d");x.scale(dpr,dpr);
 const g=x.createLinearGradient(0,0,0,Hh);g.addColorStop(0,"#08111c");g.addColorStop(.55,"#142c42");g.addColorStop(.85,"#28465a");x.fillStyle=g;x.fillRect(0,0,W,Hh);
 for(let i=0;i<90;i++){const a=(i*137.5)%W,b=(i*i*31.7)%(Hh*.6);x.fillStyle=`rgba(230,240,255,${.12+(i%5)*.1})`;x.beginPath();x.arc(a,b,i%7?.7:1.2,0,7);x.fill()}
 const v=place(W,Hh);x.save();x.translate(v.ox,v.oy);x.scale(v.s,v.s);
 x.fillStyle="#10202c";x.beginPath();x.moveTo(-2000,440);for(let i=-2000;i<3000;i+=40)x.lineTo(i,372+18*Math.sin(i*.011)+10*Math.sin(i*.047)+(i%80?0:-9));x.lineTo(3000,440);x.fill();
 for(const[k,s]of HOUSE.views.find(q=>q.id===vw)?.shapes??[]){const p=pts(s);path(x,p);x.fillStyle=FILL[k];x.fill();x.save();path(x,p);x.clip();
  const xs=p.map(q=>q[0]),ys=p.map(q=>q[1]),x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
  x.lineWidth=1;x.strokeStyle="#0000002e";
  if(k==="w"||k==="l")for(let y=y0;y<y1;y+=7){x.beginPath();x.moveTo(x0,y);x.lineTo(x1,y);x.stroke()}
  if(k==="b")for(let q=x0;q<x1;q+=11){x.beginPath();x.moveTo(q,y0);x.lineTo(q,y1);x.stroke()}
  if(k==="r"){x.strokeStyle="#ffffff0a";for(let y=y0;y<y1;y+=6){x.beginPath();x.moveTo(x0,y);x.lineTo(x1,y);x.stroke()}}
  if(k==="o"){x.strokeStyle="#0000004d";for(let r=1;r<4;r++){const y=y0+(y1-y0)*r/4;x.beginPath();x.moveTo(x0,y);x.lineTo(x1,y);x.stroke()}}
  if("gdhipqs".includes(k)){if("ghp".includes(k)){const w=x.createLinearGradient(0,y0,0,y1);w.addColorStop(0,"#ffd793");w.addColorStop(1,"#c98a45");x.fillStyle=w;x.globalAlpha=.82;x.fillRect(x0,y0,x1-x0,y1-y0);x.globalAlpha=1}
   x.strokeStyle="#7d8a95";x.lineWidth=6;x.strokeRect(x0,y0,x1-x0,y1-y0);x.lineWidth=1.8;x.beginPath();if("gds".includes(k)){x.moveTo((x0+x1)/2,y0);x.lineTo((x0+x1)/2,y1)}if(!"pqs".includes(k)){x.moveTo(x0,(y0+y1)/2);x.lineTo(x1,(y0+y1)/2)}x.stroke()}
  x.restore()}
 x.lineJoin="miter";x.lineCap="butt";for(const[col,w,dy]of[["#161e27",5,-9],["#74828e",6,-4]]){x.strokeStyle=col;x.lineWidth=w;x.beginPath();for(const d of S.devices??[]){if(d.id===skip)continue;let px,py;for(const[a,x1,y1,x2,y2]of d.route)if(a===vw){if(px!==x1||py!==y1)x.moveTo(x1,y1+dy);x.lineTo(x2,y2+dy);px=x2;py=y2}}x.stroke()}
 for(const d of S.devices??[])if(d.type==="bulb"&&d.id!==skip)for(const[a,x1,y1]of d.route)if(a===vw){x.fillStyle="#161e27";x.beginPath();x.arc(x1,y1-4,7,0,7);x.fill();x.fillStyle="#74828e";x.beginPath();x.arc(x1,y1,4.5,0,7);x.fill()}
 x.restore();
 const gy=v.oy+440*v.s,l=x.createLinearGradient(0,gy,0,Hh);l.addColorStop(0,"#13232b");l.addColorStop(1,"#0b1622");x.fillStyle=l;x.fillRect(0,gy,W,Hh-gy+1);
 if(!HOUSE.views.length&&screen!=="login"){x.font="600 16px system-ui, sans-serif";x.textAlign="center";x.fillStyle="#9fb3c4";x.fillText("Your house shows here once you upload it.",W/2,gy-0.3*(gy-v.oy-300*v.s))}
 return c}
function place(W,Hh){const s=Math.min(W/880,(Hh*.8)/420);return{s,ox:(W-900*s)/2,oy:Hh*.8-440*s}}
function glow(x,X,Y,rx,ry,c,a){if(!a||c[0]+c[1]+c[2]<6)return;x.save();x.translate(X,Y);x.scale(1,ry/rx);const g=x.createRadialGradient(0,0,0,0,0,rx);g.addColorStop(0,`rgba(${c},${a})`);g.addColorStop(.45,`rgba(${c},${a*.35})`);g.addColorStop(1,`rgba(${c},0)`);x.fillStyle=g;x.fillRect(-rx,-rx,2*rx,2*rx);x.restore()}
const caches = new Map();
function house(cv, list, t) {
 if (!caches.has(cv)) caches.set(cv, { key: "", bg: null, lay: document.createElement("canvas") });
 const K = caches.get(cv), lightLayer = K.lay, W = cv.clientWidth, Hh = cv.clientHeight, dpr = Math.min(2, devicePixelRatio || 1); if (!W) return;
 const k = [W, Hh, dpr, view, layKey].join(); if (k !== K.key) { K.key = k; cv.width = W * dpr; cv.height = Hh * dpr; lightLayer.width = W * dpr; lightLayer.height = Hh * dpr; K.bg = scene(W, Hh, dpr); }
 const v = place(W, Hh), L = lightLayer.getContext("2d"); L.setTransform(1, 0, 0, 1, 0, 0); L.clearRect(0, 0, W * dpr, Hh * dpr); L.setTransform(dpr * v.s, 0, 0, dpr * v.s, v.ox * dpr, v.oy * dpr); L.globalCompositeOperation = "lighter";
 const f = colors(list, t);
 for (const { id, level, pw } of list) {
  const a = pw * (.35 + .65 * level / 100);
  if (!LAY[id] || !f[id]) continue;
  for (const b of LAY[id].bulbs) if (b.view === view) { const c = f[id][b.point]; glow(L, b.x, b.y + 24, 30, 46, c, .3 * a); glow(L, b.x, b.y, 11, 11, c, 1 * a); glow(L, b.x, b.y, 5, 5, c, 1 * a); }
  for (const b of LAY[id].bulbs) if (b.view === view) { const c = f[id][b.point]; if (c[0] + c[1] + c[2] > 60) { L.fillStyle = `rgba(255,255,255,${.22 * a})`; L.beginPath(); L.arc(b.x, b.y, 1.3, 0, 7); L.fill(); } }
 }
 const x = cv.getContext("2d"); x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = "source-over"; x.drawImage(K.bg, 0, 0); x.globalCompositeOperation = "lighter"; x.drawImage(lightLayer, 0, 0);
 const gy = (v.oy + 440 * v.s) * dpr; x.save(); x.beginPath(); x.rect(0, gy, W * dpr, Hh * dpr - gy); x.clip(); x.globalAlpha = .3; x.translate(0, gy * 1.5); x.scale(1, -.5); x.filter = "blur(6px)"; x.drawImage(lightLayer, 0, 0); x.restore(); x.filter = "none"; x.globalAlpha = 1;
}
// A theme preview: one bowed strand per light (up to 3), each moving its own way. The dip is capped (22) so one strand on a card is no slacker than two. data-l lists the lights that will light; the others are drawn dark.
// With no lights yet, one strand shows the theme. data-hide: draw nothing when none of them will light.
// More than one strand only when the strands hang at different heights (a two-story house, high and low): otherwise one strand shows the theme.
let stackKey=null,stackIds=[];
function stacked(){const ds=S.devices??[];if(ds===stackKey)return stackIds;stackKey=ds;
 const ys=ds.filter(d=>d.type!=="bulb"&&d.route?.length).map(d=>({id:d.id,y:d.route.reduce((a,p)=>a+p[2]+p[4],0)/(2*d.route.length)})).sort((a,b)=>a.y-b.y);
 return stackIds=ys.length>1&&ys.at(-1).y-ys[0].y>60?ys.slice(0,3).map(v=>v.id):[];}
function string(cv,th,t,pw=1){
 const W=cv.clientWidth,Hh=cv.clientHeight,dpr=Math.min(2,devicePixelRatio||1),G=cv._g;if(!W)return;if(cv.width!==Math.round(W*dpr)){cv.width=Math.round(W*dpr);cv.height=Math.round(Hh*dpr)}
 const x=cv.getContext("2d");x.setTransform(dpr,0,0,dpr,0,0);x.globalCompositeOperation="source-over";x.clearRect(0,0,W,Hh);
 if(G&&G.hide&&!G.on.length)return;
 const one=cv.dataset.one,ids=one?(IDS().includes(one)?[one]:[]):stacked(),rows=ids.length?ids:[null],nr=rows.length; // data-one: a single strand (Motion tiles, Direction tiles per strand); data-one="<light id>": just that light (Lights page)
 const z0=W<90?.6:1,n=Math.max(z0<1?5:9,Math.round(W/17)),half=Hh/nr,z=Math.min(z0,Math.max(.5,half/30)),[tp,pd]=half<20?[1,10]:half<35?[4,18]:[8,26],a=(.35+.65*th.brightness/100)*pw;
 rows.forEach((id,k)=>{if(id&&S.devices?.find(v=>v.id===id)?.type==="bulb"){const on=G?G.on.includes(id):th.lights.includes(id),c=E.bulbColor(E.strand(th,id),t),X=W/2,y=Hh/2,b=on?a:0;x.globalCompositeOperation="lighter";glow(x,X,y,30,30,c,.42*b);glow(x,X,y,12,14,c,b);x.globalCompositeOperation="source-over";x.fillStyle=b?`rgba(${c},${b})`:"#2c4152";x.beginPath();x.ellipse(X,y,6,8.5,0,0,7);x.fill();return}const on=id===null?!G||G.on.length>0:(G?G.on.includes(id):th.lights.includes(id)),dt=id?{...E.withDir(th,id),shift:E.shiftFor(th,id,n)}:th,room=Math.max(2,half-pd),sag=Math.min(room,22),Y=u=>k*half+tp+(room-sag)/2+sag*(1-(2*u-1)**2);x.globalCompositeOperation="source-over";x.strokeStyle="#40586a";x.lineWidth=k?2:1.6;x.beginPath();for(let i=0;i<=30;i++){const u=i/30;i?x.lineTo(u*W,Y(u)):x.moveTo(0,Y(0))}x.stroke();
 x.globalCompositeOperation="lighter";for(let i=0;i<n;i++){const u=(i+.5)/n,c=E.pointColor(dt,i,n,t),X=u*W,y=Y(u)+6*z,b=on?a:0;glow(x,X,y,19*z,19*z,c,.42*b);glow(x,X,y,7.5*z,9*z,c,1*b);x.fillStyle=b?`rgba(${c},${b})`:"#2c4152";x.beginPath();x.ellipse(X,y,3.8*z,5.2*z,0,0,7);x.fill()}})}

// ---------- Home ----------
const at = (total) => { const c = clock(total); return total < 1440 ? c : total < 2880 ? c + " Tomorrow" : c + " " + short(R.addDays(ST.date, Math.floor(total / 1440))); };
/** Minutes until the next schedule that uses this light (any light if none given), if there is one in the next two weeks. */
function nextStart(l) {
 for (let k = 0; k < R.AHEAD; k++) { const a = R.entries(S, R.addDays(ST.date, k)).filter((e) => !e.skip && (e.theme || e.group || e.playlist) && (!l || e.schedule.lights.includes(l))).map((e) => R.span(e.schedule)[0] + k * 1440 - ST.minute).filter((m) => m > 0); if (a.length) return Math.min(...a); }
 return null;
}
const untilOf = (list) => { let best = null; for (const l of list) { const m = ST.lights[l].until ?? nextStart(l); if (m === null) return null; best = Math.max(best ?? 0, m); } return best; };
function paint() {
 document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.view === view));
 if (!ST) return;
 const none = !IDS().length; $("#power").hidden = none; setupBox();
 if (none) { $("#title").textContent = "Welcome"; $("#sub").textContent = "A few steps and your lights are ready."; for (const h of ["#hand", "#lhand"]) $(h).hidden = true; return; }
 const on = IDS().filter(isOn), names = [...new Set(on.map((l) => theme(ST.lights[l].theme)?.name))].filter(Boolean), u = on.length ? untilOf(on) : nextStart();
 $("#title").textContent = !on.length ? "Lights Are Off" : names.length > 2 ? "Several Themes" : names.join(" + ");
 $("#sub").textContent = on.length ? "On Until " + (u === null ? "You Turn It Off" : at(ST.minute + u)) : u === null ? "Nothing Scheduled Right Now" : "Off Until " + at(ST.minute + u);
 $("#power").setAttribute("aria-pressed", !!on.length);
 const mine = IDS().filter((l) => ST.lights[l]?.changed && differs(l)), cu = mine.length ? untilOf(mine) : null;
 for (const h of ["#hand", "#lhand"]) { $(h).hidden = !mine.length; $(h + " span").textContent = cu === null ? "You Changed The Lights" : "Your Change Lasts Until " + at(ST.minute + cu); }
 document.querySelectorAll("#grid .card").forEach((b) => b.setAttribute("aria-pressed", on.some((l) => ST.lights[l].theme === b.dataset.v)));
}
/** A change only counts as one if the light is not doing what its schedule says. */
function differs(l) {
 const p = R.playing(S, ST.date, ST.minute)[l], x = ST.lights[l];
 if (!x) return false;
 if (!p) return x.on;
 const t = theme(p.theme); return !x.on || x.theme !== p.theme || (t && x.brightness !== E.levelOf(t, l));
}
/** Lights that at least one theme uses: what a new theme or schedule starts with. */
const usual = () => { const l = IDS().filter((x) => S.themes.some((t) => t.lights.includes(x))); return l.length ? l : IDS(); };
const favs = () => S.themes.filter((t) => t.favorite);
function homeGrid() {
 $("#grid").innerHTML = favs().map((t) => '<button class="card" data-a="play" data-v="' + t.id + '">' + cvs(t) + '<b>' + esc(t.name) + '</b><small>' + mName(t) + '</small></button>').join("") || "No favorites yet. Tap the star on any theme.";
 strings.clear(); seen.disconnect(); live($("#grid")); paint();
}
$("#power").onclick = () => act("/api/power", { on: !anyOn() });
let sx = 0; for (const h of ["#house", "#ehouse", "#lhouse"]) { $(h).addEventListener("pointerdown", (e) => sx = e.clientX); $(h).addEventListener("pointerup", (e) => { const d = e.clientX - sx; if (Math.abs(d) < 50) return; const k = VIEWS.length; if (!k) return; const i = VIEWS.findIndex((q) => q[0] === view); view = VIEWS[(i + (d < 0 ? 1 : k - 1)) % k][0]; paint(); }); }
$("#sl").onclick = () => { const o = $("#slots").classList.toggle("open"); $("#sl").setAttribute("aria-expanded", o); $("#sl span").textContent = o ? "Hide Lights" : "Show Lights"; };
let slotsHtml = "";
/** Tonight's list. After midnight it stays on last night until that night's schedules end. */
function tonight() {
 // Tonight runs 6 AM to 6 AM (as in the play history), so a schedule that starts after midnight (12 AM - 1 AM) comes after the evening one,
 // and the one shown is the one still to come tonight, not the one that ran early this morning.
 const NIGHT = 360, can = (e) => !e.skip && (e.theme || e.playlist), day = ST.minute < NIGHT ? R.addDays(ST.date, -1) : ST.date, now = ST.minute + (day === ST.date ? 0 : 1440);
 const of = (d, add, keep) => R.entries(S, d).filter(can).map((e) => ({ e, p: R.span(e.schedule, d).map((m) => m + add) })).filter(({ p }) => keep(p[0] - add));
 const so = [...of(day, 0, (m) => m >= NIGHT), ...of(R.addDays(day, 1), 1440, (m) => m < NIGHT)].sort((a, b) => a.p[0] - b.p[0]);
 const h = so.map(({ e }) => { const f = from(e); return '<div class="slot"><div class="line"><time>' + times(e.schedule) + '</time><b>' + esc(titleOf(e)) + '</b></div><div class="more">' + (f ? "<span>" + esc(f) + "</span>" : "") + "<ul>" + e.schedule.lights.map((l) => "<li>" + LN[l] + "</li>").join("") + "</ul></div></div>"; }).join("") || '<p class="hint">Nothing Scheduled Tonight</p>';
 if (h !== slotsHtml) { slotsHtml = h; $("#slots").innerHTML = h; }
 const nt = document.querySelector(".night"), show = so.length > 0 && IDS().length > 0; nt.hidden = !show; $("#sl").hidden = !show; if (!show) $("#slots").classList.remove("open");
 if (show) {
  const A0 = so[0].p[0], Z = Math.max(...so.map((q) => q.p[1])), W = Z - A0; let pos = A0, b = "";
  for (const { p } of so) { const a = Math.max(pos, p[0]); if (p[1] <= a) continue; if (a > pos) b += '<i style="width:' + (a - pos) * 100 / W + '%;background:none"></i>'; const f = Math.max(0, Math.min(100, (now - a) * 100 / (p[1] - a))); b += '<i style="width:' + (p[1] - a) * 100 / W + '%;background:linear-gradient(90deg,var(--cream) ' + f + '%,#35506a ' + f + '%)"></i>'; pos = p[1]; }
  const m = nt.querySelector(".mark"); nt.querySelector(".bar").innerHTML = b; m.hidden = now < A0 || now > Z; m.style.left = Math.max(8, Math.min(92, (now - A0) * 100 / W)) + "%"; m.textContent = clock(now);
 }
 paint();
}

// ---------- Themes ----------
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const bwText = (b) => (b ? b + " Bulbs Per Block" : "One Block Per Color Around The Whole Strand");
const DIR = { ltr: "Left To Right", rtl: "Right To Left", bounce: "Bounce", "center-out": "Center Out", "edges-in": "Edges In" }, ARR = { repeating: "Repeating", blocks: "Blocks", gradient: "Gradient" };
/** Shown on Home, Themes, Calendar and Lights until the first light is added. */
const noLights = (what) => '<div class="nolights"><div><b>No Lights Yet: Add One In Devices</b><p>' + what + '</p></div><button class="btn pri" data-a="godev">Add A Light</button></div>';
const QUICK = ["#ff1616", "#ff5a14", "#ffc814", "#16d648", "#1030ff", "#7a14f0", "#ff5fb0", "#ffffff", "#ffd9a0"];
const STAR='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.8 6.2.9-4.5 4.4 1.1 6.3L12 17.4 6.4 20.4l1.100-6.300L3 9.700l6.200-.9z"/></svg>';
const cats = () => S.categories, same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
let screen = "", part = "Themes", cat = "All", ed = null, edId = null, sel = 0, selS = null, newCat = false, dirty = false;
const strings = new Set(), seen = new IntersectionObserver((es) => es.forEach((x) => { x.target._on = x.isIntersecting; }));
function live(root) {
 root.querySelectorAll("canvas[data-t]").forEach((c) => {
  const T = c.dataset.t, L = T.startsWith("live:") && T.slice(5);
  c._pw = () => (L ? (isOn(L) ? 1 : 0) : 1);
  if (c.dataset.l !== undefined) c._g = { on: c.dataset.l ? c.dataset.l.split(",") : [], hide: c.dataset.hide === "1" };
  const P = T.startsWith("pl:") && T.slice(3), GR = T.startsWith("g:") && T.slice(2);
  c._th = () => (L ? shown[L].theme && { ...shown[L].theme, brightness: shown[L].level } : P ? plNow(c, P) : GR ? grNow(GR) : T === "ed" ? edTile(c) : theme(T));
  seen.observe(c); strings.add(c);
 });
}
/** Editor tile: the theme as one strand plays it (data-s), with the tile's own motion (data-m) or direction (data-d). */
const edTile = (c) => { const b = c.dataset.s ? { ...E.strand(ed, c.dataset.s), motionEach: false, dirEach: false } : ed; return { ...b, motion: c.dataset.m ?? b.motion, ...(c.dataset.d ? { direction: c.dataset.d, dirEach: false, motionEach: false } : {}), speed: Math.max(25, b.speed) }; };
/** Motion name on a theme card: "Chase And Twinkle" when strands differ. */
const mName = (t) => [...new Set((t.motionEach ? t.lights : [0]).map((l) => MOTION[l ? E.motionOf(t, l) : t.motion]))].join(" And ");
/** A theme group preview shows each of its themes for 3 s in turn. */
const grNow = (id) => { const g = S.groups.find((x) => x.id === id), ts = (g?.themes ?? []).map(theme).filter(Boolean); return ts.length ? ts[Math.floor(performance.now() / 3000) % ts.length] : null; };
/** A playlist preview shows each of its themes for 3 s in turn and lights up that theme's part of the bar next to it. */
function plNow(c, id) {
 const p = S.playlists.find((x) => x.id === id), its = p ? plItems(p) : [];
 if (!its.length) return null;
 const k = Math.floor(performance.now() / 3000) % its.length, bar = c.parentNode?.querySelector(".plbar");
 if (bar && bar._k !== k) { bar._k = k; [...bar.children].forEach((e, i) => e.classList.toggle("on", i === k)); }
 return its[k].theme;
}
const plItems = (p) => p.items.map((it) => ({ theme: theme(it.theme), min: it.min })).filter((it) => it.theme);
const segBar = (p) => '<div class="plbar" aria-hidden="true">' + plItems(p).map((it) => { const c = E.allColors(it.theme); return '<i style="--m:' + it.min + ';background:linear-gradient(90deg,' + (c.length > 1 ? c : [c[0], c[0]]).join(",") + ')"></i>'; }).join("") + '</div>';
function go(v) {
 if (screen === "editor" && v !== "editor" && ST?.trial) ask("/api/try/end", {});
 screen = v; strings.clear();
 for (const id of ["home", "themes", "editor", "calendar", "lights", "settings", "login"]) $("#" + id).hidden = id !== v;
 document.querySelectorAll("[data-go]").forEach((b) => b.dataset.go === (v === "editor" ? "themes" : v) ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
 document.body.classList.toggle("out", v === "login");
 if (v === "home") { homeGrid(); tonight(); }
 if (v === "themes") themes(); if (v === "calendar") { calY = calM = null; calendar(); } if (v === "lights") { lights(); paint(); } if (v === "settings") settings(); if (v === "login") { view = "front"; login(); }
 scrollTo(0, 0);
}
const press=(on)=>' aria-pressed="'+!!on+'"',btns=(o,v,a,c="chip")=>Object.entries(o).map(([k,n])=>'<button class="'+c+'" data-a="'+a+'" data-v="'+esc(k)+'"'+press(Array.isArray(v)?v.includes(k):v===k)+'>'+esc(n)+'</button>').join("");
const range=(a,v,lo,hi,lab,x="")=>'<input type="range" data-r="'+a+'" min="'+lo+'" max="'+hi+'" value="'+v+'" aria-label="'+esc(lab)+'" style="--v:'+(v-lo)*100/(hi-lo)+'%" '+x+'>';
function themes() {
 const T = part === "Themes", G = part === "Groups", list = cats(); if (cat !== "All" && !list.includes(cat)) cat = "All";
 let h = (IDS().length ? "" : noLights("Your themes are ready. They play once a light is added.")) + '<div class="head"><h1>Themes</h1><div class="seg">' + btns({ Themes: "Themes", Groups: "Groups", Playlists: "Playlists" }, part, "part", "") + '</div><button class="btn pri" data-a="' + (T ? "new" : G ? "gnew" : "pnew") + '">' + (T ? "New Theme" : G ? "New Group" : "New Playlist") + '</button></div>';
 if (T) {
  h += '<div class="filter">' + ["All", ...list].map((c) => '<button class="chip" data-a="cat" data-v="' + esc(c) + '"' + press(c === cat) + '>' + esc(c) + '</button>').join("") + '</div><div class="chips" style="gap:20px">' + (list.length > 1 ? '<button class="small" data-a="sort">Sort Categories</button>' : "") + (S.trash.length ? '<button class="small" data-a="trash">Trash</button>' : "") + '</div>';
  for (const c of cat === "All" ? list : [cat]) h += '<div class="cathead"><h2>' + esc(c) + '</h2><button data-a="cedit" data-v="' + esc(c) + '">Edit Category</button></div><div class="grid">' + S.themes.map((t) => t.category !== c ? "" : '<div class="tcard"><button class="card" data-a="edit" data-v="' + t.id + '">' + cvs(t) + '<b>' + esc(t.name) + '</b><small>' + mName(t) + '</small></button><button class="star" data-a="star" data-v="' + t.id + '" aria-label="Favorite ' + esc(t.name) + '"' + press(t.favorite) + '>' + STAR + '</button></div>').join("") + '</div>';
 } else if (!G) h += '<p class="hint" style="margin:0 0 18px">A playlist plays its themes in order, each for its own minutes, then starts over until the schedule ends.</p>' + (S.playlists.map((p) => '<div class="group"><div><b>' + esc(p.name) + '</b><p>' + p.items.map((it) => [theme(it.theme), it.min]).filter(([t]) => t).map(([t, m]) => '<span style="white-space:nowrap;margin-right:16px">' + dots(t) + esc(t.name) + ' <small>' + m + ' Min</small></span>').join(" ") + '</p><p>Starts Over Every ' + howLong(loopOf(p)) + '</p></div><button class="btn" data-a="pedit" data-v="' + p.id + '">Edit</button><button class="btn bad" data-a="pdel" data-v="' + p.id + '">Delete</button></div>').join("") || '<p class="hint">No playlists yet.</p>');
 else h += '<p class="hint" style="margin:0 0 18px">A schedule can pick a different theme from a group each night.</p>' + (S.groups.map((g) => '<div class="group"><div><b>' + esc(g.name) + '</b><p>' + g.themes.map(theme).filter(Boolean).map((t) => '<span style="white-space:nowrap;margin-right:16px">' + dots(t) + esc(t.name) + '</span>').join(" ") + '</p></div><button class="btn" data-a="gedit" data-v="' + g.id + '">Edit</button><button class="btn bad" data-a="gdel" data-v="' + g.id + '">Delete</button></div>').join("") || '<p class="hint">No groups yet.</p>');
 const fl = $("#themes .filter")?.scrollLeft ?? 0;
 strings.clear(); seen.disconnect(); $("#themes").innerHTML = h; if ($("#themes .filter")) $("#themes .filter").scrollLeft = fl; live($("#themes"));
}
/** The color list being edited: one strand's (Individual Strands) or the theme's. */
const CLs = () => (ed.colorsEach && selS ? ed.colorSets[selS] : ed.colors);
const allS = (k) => Object.fromEntries(ed.lights.map((l) => [l, ed[k]]));
const dots = (t) => '<span class="dots">' + [...new Set(E.allColors(t))].slice(0, 4).map((c) => '<i style="background:' + c + '"></i>').join("") + '</span>';
function openEd(t, id) { ed = structuredClone(t); edId = id; sel = 0; selS = t.colorsEach ? t.lights[0] ?? null : null; newCat = false; dirty = false; start = performance.now(); $("#err").textContent = ""; go("editor"); form(); }
function form(){
 const e=ed,mv=e.motion==="chase"||e.motion==="wave",P=(t,b)=>'<section class="panel"><h3>'+t+'</h3>'+b+'</section>';
 let h='<section class="panel two"><label><span class="lab">Name</span><input type="text" id="nm" data-i="name" maxlength="60" value="'+esc(e.name)+'"></label><label><span class="lab">Category</span><select id="cat" data-i="category"><option value="" disabled '+(e.category||newCat?"":"selected")+'>Choose A Category</option>'+cats().map(c=>'<option '+(!newCat&&c===e.category?"selected":"")+'>'+esc(c)+'</option>').join("")+'<option value="+" '+(newCat?"selected":"")+'>+ New Category</option></select></label>'+(newCat?'<label><span class="lab">New Category Name</span><input type="text" id="nc" data-i="newcat" maxlength="60" value="'+esc(e.category)+'"></label>':"")+'<div><button class="chip" data-a="efav"'+press(e.favorite)+'>'+(e.favorite?"On Home As A Favorite":"Add To Favorites")+'</button></div></section>';
 // Colors, Color Width, Repeats and Arrangement: each the same for all strands, or each strand its own (2026-12-10).
 const both2=e.lights.length>1,US=e.lights,SN=l=>esc(LN[l]),bulbL=l=>S.devices?.find(v=>v.id===l)?.type==="bulb",
  modes2=(v,a)=>'<div class="chips">'+btns({same:"Same For All Strands",each:"Individual Strands"},v,a)+'</div>',CL=l=>l?(e.colorSets[l]??=[...e.colors]):e.colors,cur=CL(selS),
  row=l=>'<div class="bulbs"'+(l?' style="margin-top:12px"':"")+'>'+CL(l).map((c,i)=>'<button class="bulb" style="--c:'+c+'" data-a="sel" data-v="'+(l?esc(l)+":":"")+i+'" aria-label="'+(l?SN(l)+" color ":"Color ")+(i+1)+', '+c+'"'+press(l===selS&&i===sel)+'></button>').join("")+(CL(l).length<8?'<button class="bulb add" data-a="cadd" data-v="'+esc(l||"")+'" aria-label="Add a color'+(l?" to "+SN(l):"")+'">+</button>':"")+'</div>';
 const CTL=CTL_();
 h+=P("Colors",(both2?modes2(e.colorsEach?"each":"same","colmode"):"")+(e.colorsEach&&both2?US.map(l=>'<div class="strand"><h4>'+SN(l)+'</h4>'+row(l)+(l===selS?CTL:"")+'</div>').join(""):row(null)+CTL));
 function CTL_(){return'<div class="edit"><button class="btn" data-a="cmove" data-v="-1" '+(sel?"":"disabled")+'>Move Left</button><button class="btn" data-a="cmove" data-v="1" '+(sel<cur.length-1?"":"disabled")+'>Move Right</button><button class="btn bad" data-a="cdel" '+(cur.length>1?"":"disabled")+'>Remove</button><span style="flex-basis:100%"></span><label class="cur"><input type="color" data-i="col" value="'+cur[sel]+'" aria-label="Change color '+(sel+1)+'"><span><b>Current Selection</b><small>Click To Change Color</small></span></label>'+(warmth(cur[sel])<0?'':'<div style="flex-basis:100%;margin-top:10px"><div class="sl"><span>Warmth Of This White</span></div>'+range("warmth",warmth(cur[sel]),0,100,"Warmth of this white")+'<div class="sl"><span>Warm</span><span>Cool</span></div></div>')+'</div>'}
 {const AR=l=>E.arrangeOf(e,l),SS=US.filter(l=>!bulbL(l)),has=a=>SS.length?SS.filter(l=>AR(l)===a):e.arrangement===a?[null]:[],not=a=>SS.length?SS.filter(l=>AR(l)!==a):e.arrangement!==a?[null]:[],
  one=(l,body)=>'<div style="margin-top:14px"><div class="sl"><span>'+SN(l)+'</span></div>'+body+'</div>',
  pan=(title,flag,act,rel,each,same)=>{if(!rel.length)return;const ind=e[flag]&&both2&&rel[0]!==null;h+=P(title,(rel.length>1?modes2(ind?"each":"same",act):"")+(ind?rel.map(l=>one(l,each(l))).join(""):same()))},
  W=not("blocks"),B=has("blocks"),G=has("gradient"),NW='<div class="sl"><span>Narrow</span><span>Wide</span></div>';
  pan("Color Width","widthEach","wmode",W,l=>range("wd:"+l,e.widths[l]??e.width,1,5,SN(l)+" color width",AR(l)==="repeating"?"":"disabled")+NW+(AR(l)==="repeating"?"":'<p class="hint">Only used with Repeating.</p>'),()=>{const rp=W.some(l=>(l?AR(l):e.arrangement)==="repeating");return range("width",e.width,1,5,"Color Width",rp?"":"disabled")+NW+(rp?"":'<p class="hint">Only used with Repeating.</p>')});
  pan("Block Width","widthEach","wmode",B,l=>range("bk:"+l,(e.blocks[l]??e.block)||E.BLOCK_MAX+1,2,E.BLOCK_MAX+1,SN(l)+" block width")+'<div class="sl"><span>Narrow</span><span>One Block Per Color</span></div><p class="hint" id="bw-'+esc(l)+'">'+bwText(e.blocks[l]??e.block)+'</p>',()=>range("block",e.block||E.BLOCK_MAX+1,2,E.BLOCK_MAX+1,"Block Width")+'<div class="sl"><span>Narrow</span><span>One Block Per Color</span></div><p class="hint" id="bw">'+bwText(e.block)+'</p>');
  pan("Repeats","repeatsEach","rmode",G,l=>range("rp:"+l,e.repeatsBy[l]??e.repeats??1,1,8,SN(l)+" repeats")+'<div class="sl"><span>Once Around</span><span>8 Times</span></div>',()=>range("repeats",e.repeats??1,1,8,"Repeats")+'<div class="sl"><span>Once Around</span><span>8 Times</span></div><p class="hint">How many times the blended colors run around the house.</p>')}
 {const ss=e.lights.filter(l=>S.devices?.find(v=>v.id===l)?.type!=="bulb");if(ss.length)h+=P("Color Start",'<p class="hint" style="margin-top:0">Moves where the colors begin along '+(ss.length>1?"each strand":"the strand")+', so a color can show on a different side of the house.</p>'+ss.map(l=>'<div style="margin-top:14px"><div class="sl"><span>'+esc(LN[l])+'</span><b>'+(e.starts?.[l]??0)+'%</b></div>'+range("cs:"+l,e.starts?.[l]??0,0,E.START_MAX,LN[l]+" color start",'step="5"')+'</div>').join("")+'<div class="sl"><span>Start Of Strand</span><span>Almost All The Way Around</span></div>')}
 h+=P("Arrangement",(both2?modes2(e.arrangeEach?"each":"same","amode"):"")+(e.arrangeEach&&both2?US.map(l=>'<p class="lab" style="margin-top:14px">'+SN(l)+'</p><div class="chips">'+btns(Object.fromEntries(Object.entries(ARR).map(([k,n])=>[l+":"+k,n])),l+":"+E.arrangeOf(e,l),"sarr")+'</div>').join(""):'<div class="chips"'+(both2?' style="margin-top:12px"':"")+'>'+btns(ARR,e.arrangement,"arrangement")+'</div>'));
 // Motion, Speed and Direction: the same for all strands, or each strand its own (e.g. Chase on one, Twinkle on another).
 {const both=e.lights.length>1,me=both&&e.motionEach,each=both&&e.dirEach,TOG=m=>(m==="toggle"?'<p class="hint">'+(e.colors.length<2?"Add a second color to toggle between.":"Each bulb fades from its color to the next one in your list, then back.")+'</p><div class="chips" style="margin-top:12px">'+btns({blend:"Blend",dim:"Dim Between"},e.toggleStyle,"tstyle")+'</div>':""),DH='<p class="hint">Center Out and Edges In move from and to the middle of the front of the house. Bounce goes back and forth about every 15 bulbs.</p>',
  modes=(v,a)=>'<div class="chips">'+btns({same:"Same For All Strands",each:"Individual Strands"},v,a)+'</div>',
  mt=(a,pre,cur,s)=>'<div class="tiles"'+(both?' style="margin-top:12px"':"")+'>'+Object.entries(MOTION).map(([k,n])=>'<button class="tile" data-a="'+a+'" data-v="'+esc(pre)+k+'"'+press(cur===k)+'><canvas data-t="ed" data-m="'+k+'" data-one="1"'+(s?' data-s="'+esc(s)+'"':"")+' aria-hidden="true"></canvas>'+n+'</button>').join("")+'</div>',
  dt=(a,pre,cur,s,one)=>'<div class="tiles"'+(both?' style="margin-top:12px"':"")+'>'+Object.entries(DIR).map(([k,n])=>'<button class="tile" data-a="'+a+'" data-v="'+esc(pre)+k+'"'+press(cur===k)+'><canvas data-t="ed" data-d="'+k+'"'+(one?' data-one="1"':"")+(s?' data-s="'+esc(s)+'"':"")+' aria-hidden="true"></canvas>'+n+'</button>').join("")+'</div>',
  spd=(k,v)=>'<div>'+range(k,v,0,100,"Speed")+'<div class="sl"><span>Slow</span><span>Fast</span></div></div>';
 if(me){let any=false;
  h+=P("Motion",modes("each","mmode")+e.lights.map(l=>{const m=E.motionOf(e,l),mvl=m==="chase"||m==="wave";any||=mvl;
   return '<div class="strand"><h4>'+esc(LN[l])+'</h4>'+mt("smotion",l+":",m,l)+TOG(m)+(m!=="still"?'<p class="lab" style="margin-top:14px">Speed</p>'+spd("sp:"+l,E.speedOf(e,l)):"")+(mvl?'<p class="lab" style="margin-top:14px">Direction</p>'+dt("sdir",l+":",E.dirOf(e,l),l,true):"")+'</div>'}).join("")+(any?DH:""))}
 else{h+=P("Motion",(both?modes("same","mmode"):"")+mt("motion","",e.motion)+TOG(e.motion));
  if(e.motion!=="still")h+=P("Speed",spd("speed",e.speed));
  if(mv){let d=both?modes(each?"each":"same","dmode"):"";
   d+=each?e.lights.map(l=>'<p class="lab" style="margin-top:14px">'+esc(LN[l])+'</p>'+dt("sdir",l+":",E.dirOf(e,l),"",true)).join(""):dt("direction","",e.direction,"",false);
   h+=P("Direction",d+DH)}}}
 h+=P("Lights",IDS().length?'<div class="chips">'+btns(lnames(),e.lights,"light")+'</div>':'<p class="hint">No lights yet. Add one in Settings > Devices; it joins this theme.</p>');
 const bl=(k,n,v)=>'<div style="margin-top:14px"><div class="sl"><span>'+n+'</span><b>'+v+'%</b></div>'+range(k,v,5,100,n+" brightness")+'</div>';
 h+=P("Brightness",'<div class="chips">'+btns({same:"Same For All",ind:"Individual"},e.individual?"ind":"same","bmode")+'</div>'+(e.individual?e.lights.map(l=>bl("lv:"+l,LN[l],E.levelOf(e,l))).join(""):bl("brightness","All Lights In This Theme",e.brightness)));
 if(edId)h+='<div class="chips"><button class="btn" data-a="dup">Duplicate</button><button class="btn bad" data-a="tdel">Delete Theme</button></div>';
 strings.clear();seen.disconnect();$("#form").innerHTML=h;live($("#form"))}
const dlg = $("#dlg"); let dfn = null, draft = null;
/** A click on the dark area around a window closes it, like the X. */
dlg.addEventListener("click", (e) => { if (e.target !== dlg) return; const r = dlg.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close(); });
function dialog(t,body,ok,fn,bad){dfn=fn;dlg.className="";dlg.innerHTML='<div class="dhead"><h2>'+esc(t)+'</h2><button class="dx" data-a="dclose" aria-label="Close" title="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>'+body+'<p class="err" id="derr" role="alert"></p><div class="dact">'+(ok?'<button class="btn" data-a="dclose">Cancel</button><button class="btn '+(bad?"badgo":"pri")+'" data-a="dok">'+ok+'</button>':"")+'</div>';dlg.scrollTop=0;if(!dlg.open)dlg.showModal()}
let tt;function toast(m){const t=$("#toast");t.textContent=m;t.hidden=false;clearTimeout(tt);tt=setTimeout(()=>t.hidden=true,2600)}
const WH=["#ff9329","#ffb45e","#ffd9a0","#ffffff","#c4dcff"].map(E.rgb),white=v=>{const p=v/25,i=Math.min(3,Math.floor(p)),q=p-i;return"#"+WH[i].map((a,j)=>Math.round(a+(WH[i+1][j]-a)*q).toString(16).padStart(2,"0")).join("")};
const warmth=c=>{const g=E.rgb(c);let best=-1,bd=30;for(let v=0;v<=100;v++){const w=E.rgb(white(v)),d=Math.abs(w[0]-g[0])+Math.abs(w[1]-g[1])+Math.abs(w[2]-g[2]);if(d<bd){bd=d;best=v}}return best};
const free = (b) => { let n = b, k = 2; while (S.themes.some((t) => same(t.name, n))) n = b + " " + k++; return n; };
const leave = (to) => dirty ? dialog("Discard Your Changes?", "", "Discard", () => { dirty = false; go(to); }, true) : go(to);
const leaveTo = (to) => screen === "editor" ? leave(to) : go(to);
const cantDelete = (n, m) => dialog("Can't Delete " + n + " Yet", "<p>" + esc(m) + "</p>");
const A = {
 alertgo: () => leaveTo("lights"), alertx: () => act("/api/alerts/dismiss"),
 play: (v) => act("/api/play", { id: v }), resume: () => act("/api/resume"),
 part: (v) => { part = v; themes(); }, cat: (v) => { cat = v; themes(); }, edit: (v) => openEd(theme(v), v), star: (v) => act("/api/theme/favorite", { id: v, favorite: !theme(v).favorite }),
 new: () => openEd({ name: "", category: cat === "All" ? "" : cat, favorite: false, colors: ["#ff1616", "#ffffff"], motion: "chase", speed: 35, direction: "ltr", arrangement: "repeating", width: 2, repeats: 1, block: 0, lights: usual(), toggleStyle: "blend", individual: false, brightness: 100, levels: {}, dirEach: false, dirs: {} }, null),
 cancel: () => leave("themes"),
 try: async () => { $("#err").textContent = ""; const r = await ask("/api/try", { theme: ed }); if (r.ok) toast("Playing On The House"); else if (r.error) $("#err").textContent = r.error; },
 save: async () => {
  const er = (m) => { $("#err").textContent = m; };
  if (!ed.name.trim()) return er("Give the theme a name."); if (newCat && !ed.category.trim()) return er("Name the new category."); if (!ed.category.trim()) return er("Choose a category.");
  const r = await ask("/api/theme", { theme: ed, ...(edId && { id: edId }) });
  if (!r.ok) return r.error && er(r.error);
  dirty = false; cat = cat === "All" ? cat : r.result.category; go("themes"); toast("Saved " + r.result.name);
 },
 dup: () => { ed = structuredClone(ed); ed.name = free(ed.name.trim().slice(0, 50) + " copy"); ed.favorite = false; edId = null; dirty = true; form(); scrollTo(0, 0); toast("This is a copy. Save to keep it."); },
 tdel: () => {
  const t = theme(edId), n = t.name, only = [...S.groups.filter((g) => g.themes.length === 1 && g.themes[0] === edId), ...S.playlists.filter((p) => p.items.every((it) => it.theme === edId))].map((g) => g.name), ing = [...S.groups.filter((g) => g.themes.includes(edId)), ...S.playlists.filter((p) => p.items.some((it) => it.theme === edId))].map((g) => g.name), sp = S.schedules.filter((x) => x.kind === "theme" && x.plays === edId).map((x) => x.name);
  if (IDS().some((l) => ST.lights[l]?.theme === edId)) return cantDelete(n, "It is playing right now. Play a different theme or turn the lights off first.");
  if (sp.length) return cantDelete(n, "A schedule plays it: " + sp.join(", ") + ". Change that schedule first."); if (only.length) return cantDelete(n, "It is the only theme in: " + only.join(", ") + ".");
  dialog("Delete " + n + "?", "<p>" + esc((ing.length ? "It will be removed from: " + ing.join(", ") + ". " : "") + "You can bring it back from the Trash for 30 days.") + "</p>", "Delete", async () => { if (!await inDlg("/api/theme/delete", { id: edId })) return false; dirty = false; go("themes"); toast("Deleted " + n); }, true);
 },
 trash: () => dialog("Trash", '<p class="hint" style="margin:0 0 14px">Deleted themes stay here for 30 days.</p>' + ([...S.trash].reverse().map((x) => '<div class="lrow"><div><b>' + dots(x.theme) + esc(x.theme.name) + '</b><p>Deleted ' + new Date(x.deleted).toLocaleDateString("en-US", { month: "short", day: "numeric" }) + '</p></div><button class="btn" data-a="untrash" data-v="' + x.theme.id + '">Restore</button></div>').join("") || "<p>The Trash is empty.</p>")),
 untrash: async (v) => { const r = await inDlg("/api/theme/restore", { id: v }); if (!r) return; if (S.trash.length) A.trash(); else dlg.close(); if (screen === "themes") themes(); toast("Restored " + r.result.name); },
 efav:()=>{ed.favorite=!ed.favorite;form()},sel:v=>{const i=v.lastIndexOf(":");if(i>=0){selS=v.slice(0,i);v=v.slice(i+1)}sel=+v;form()},cadd:v=>{if(v)selS=v;const L=CLs();L.push(QUICK[L.length%QUICK.length]);sel=L.length-1;form()},cmove:v=>{const L=CLs(),j=sel+ +v;[L[sel],L[j]]=[L[j],L[sel]];sel=j;form()},cdel:()=>{CLs().splice(sel,1);sel=Math.max(0,sel-1);form()},
 colmode:v=>{if(v==="each"){ed.colorSets=Object.fromEntries(ed.lights.map(l=>[l,[...ed.colors]]));ed.colorsEach=true;selS=ed.lights[0]}else{ed.colors=[...E.colorsOf(ed,ed.lights[0])];ed.colorsEach=false;selS=null}sel=0;form()},
 wmode:v=>{if(v==="each"){ed.widths=allS("width");ed.blocks=allS("block");ed.widthEach=true}else{const k=ed.lights[0];ed.width=ed.widths[k]??ed.width;ed.block=ed.blocks[k]??ed.block;ed.widthEach=false}form()},
 rmode:v=>{if(v==="each"){ed.repeatsBy=allS("repeats");ed.repeatsEach=true}else{ed.repeats=ed.repeatsBy[ed.lights[0]]??ed.repeats;ed.repeatsEach=false}form()},
 amode:v=>{if(v==="each"){ed.arrangements=allS("arrangement");ed.arrangeEach=true}else{ed.arrangement=E.arrangeOf(ed,ed.lights[0]);ed.arrangeEach=false}form()},
 sarr:v=>{const i=v.lastIndexOf(":"),l=v.slice(0,i),a=v.slice(i+1);ed.arrangements={...ed.arrangements,[l]:a};form()},
 tstyle:v=>{ed.toggleStyle=v;form()},motion:v=>{ed.motion=v;form()},smotion:v=>{const i=v.lastIndexOf(":");ed.motions={...ed.motions,[v.slice(0,i)]:v.slice(i+1)};form()},mmode:v=>{if(v==="each"){const all=k=>Object.fromEntries(ed.lights.map(l=>[l,ed[k]]));ed.motions=all("motion");ed.speeds=all("speed");if(!ed.dirEach){ed.dirs=all("direction");ed.dirEach=true}ed.motionEach=true}else{const k=ed.lights[0];ed.motion=E.motionOf(ed,k);ed.speed=E.speedOf(ed,k);ed.motionEach=false}form()},direction:v=>{ed.direction=v;form()},arrangement:v=>{ed.arrangement=v;form()},light:v=>{ed.lights=IDS().filter(l=>l===v?!ed.lights.includes(l):ed.lights.includes(l));if(ed.motionEach&&ed.lights.length<2){const k=ed.lights[0];if(k){ed.motion=E.motionOf(ed,k);ed.speed=E.speedOf(ed,k)}ed.motionEach=false}if(ed.dirEach&&ed.lights.length<2){const k=ed.lights[0];if(k)ed.direction=E.dirOf(ed,k);ed.dirEach=false}
  if(ed.lights.length<2){const k=ed.lights[0];if(k){const o=E.strand(ed,k);ed.colors=[...o.colors];ed.width=o.width;ed.block=o.block;ed.repeats=o.repeats;ed.arrangement=o.arrangement}ed.colorsEach=ed.widthEach=ed.repeatsEach=ed.arrangeEach=false;selS=null;sel=0}form()},dmode:v=>{ed.dirEach=v==="each";if(ed.dirEach)ed.dirs=Object.fromEntries(ed.lights.map(l=>[l,ed.dirs?.[l]??ed.direction]));form()},sdir:v=>{const i=v.lastIndexOf(":"),l=v.slice(0,i),d=v.slice(i+1);ed.dirs={...ed.dirs,[l]:d};form()},bmode:v=>{ed.individual=v==="ind";if(ed.individual)for(const l of IDS())ed.levels[l]??=ed.brightness;form()},
 dclose: () => dlg.close(), dok: async (v, b) => { const f = dfn; if (b.disabled) return; b.disabled = true; let r; try { r = await f(); } finally { b.disabled = false; } if (r !== false && dfn === f) dlg.close(); },
 cedit: (v) => dialog("Edit Category", '<label><span class="lab">Name</span><input type="text" id="cn" maxlength="60" value="' + esc(v) + '"></label>' + (cats().length > 1 ? '<button class="btn bad" style="width:100%;margin-top:14px" data-a="cremove" data-v="' + esc(v) + '">Delete Category</button>' : ""), "Save", async () => { const n = $("#cn").value.trim().replace(/\s+/g, " "), was = cat; if (cat === v) cat = n; if (!await inDlg("/api/category/rename", { from: v, to: n })) { cat = was; return false; } themes(); }),
 cremove: (v) => dialog("Delete " + v + "?", '<p>Its themes are kept and moved.</p><label><span class="lab">Move Them To</span><select id="cm">' + cats().filter((c) => c !== v).map((c) => "<option>" + esc(c) + "</option>").join("") + '</select></label>', "Move And Delete", async () => { if (!await inDlg("/api/category/move", { from: v, to: $("#cm").value })) return false; themes(); }, true),
 sort: () => sortDlg("Sort Categories", cats(), async (o) => { if (!await inDlg("/api/category/sort", { list: o })) return false; themes(); toast("Saved The New Order"); }),
 smove:(v,b)=>{const r=b.closest(".srow"),p=r.parentElement;if(v==="top")p.prepend(r);if(v==="bottom")p.append(r);if(v==="up"&&r.previousElementSibling)r.previousElementSibling.before(r);if(v==="down"&&r.nextElementSibling)r.nextElementSibling.after(r);b.focus()},
 pnew: () => { pdraft = { name: "", items: [] }; pdlg(); }, pedit: (v) => { const p = S.playlists.find((x) => x.id === v); pdraft = structuredClone(p); pdlg(); },
 padd: () => { const last = pdraft.items.at(-1); pdraft.items.push({ theme: "", min: last ? last.min : 15 }); pdlg(); const r = dlg.querySelectorAll(".plrow select"); r[r.length - 1]?.focus(); },
 pmove: (v) => { const [i, d] = v.split("|").map(Number), j = i + d; if (j < 0 || j >= pdraft.items.length) return; [pdraft.items[i], pdraft.items[j]] = [pdraft.items[j], pdraft.items[i]]; pdlg(); },
 prm: (v) => { pdraft.items.splice(+v, 1); pdlg(); },
 pdel: (v) => { const p = S.playlists.find((x) => x.id === v); S.schedules.some((x) => x.kind === "playlist" && x.plays === v) ? cantDelete(p.name, "A schedule uses this playlist. Change that schedule first.") : dialog("Delete " + p.name + "?", "<p>Only the playlist is deleted. Its themes stay.</p>", "Delete", async () => { if (!await inDlg("/api/playlist/delete", { id: v })) return false; themes(); }, true); },
 gnew: () => gdlg(), gedit: (v) => gdlg(v), gt: (v, b) => { draft = draft.includes(v) ? draft.filter((x) => x !== v) : [...draft, v]; b.setAttribute("aria-pressed", draft.includes(v)); },
 gdel: (v) => { const g = S.groups.find((x) => x.id === v); S.schedules.some((x) => x.kind === "group" && x.plays === v) ? cantDelete(g.name, "A schedule uses this group. Change that schedule first.") : dialog("Delete " + g.name + "?", "<p>Only the group is deleted. Its themes stay.</p>", "Delete", async () => { if (!await inDlg("/api/group/delete", { id: v })) return false; themes(); }, true); },
};
// ---------- Playlists ----------
let pdraft = null;
const loopOf = (p) => p.items.filter((it) => theme(it.theme)).reduce((n, it) => n + (+it.min || 0), 0);
const howLong = (m) => m < 60 ? m + " Min" : Math.floor(m / 60) + " Hr" + (m % 60 ? " " + m % 60 + " Min" : "");
function pdlg() {
 const p = pdraft, top = dlg.open ? dlg.scrollTop : 0, ic = (a, v, l, d, off) => '<button class="ar" data-a="' + a + '" data-v="' + v + '" aria-label="' + l + '" title="' + l + '"' + (off ? " disabled" : "") + '><svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg></button>';
 const opts = (cur) => '<option value="" disabled ' + (cur ? "" : "selected") + '>Choose A Theme</option>' + cats().map((c) => '<optgroup label="' + esc(c) + '">' + S.themes.filter((t) => t.category === c).map((t) => '<option value="' + t.id + '" ' + (t.id === cur ? "selected" : "") + '>' + esc(t.name) + '</option>').join("") + '</optgroup>').join("");
 const rows = p.items.map((it, i) => '<div class="plrow"><span class="pn">' + (i + 1) + '</span><select data-p="theme" data-n="' + i + '" aria-label="Theme ' + (i + 1) + '">' + opts(it.theme) + '</select><label class="pm"><input type="number" inputmode="numeric" data-p="min" data-n="' + i + '" min="1" max="240" step="1" value="' + esc(it.min) + '" aria-label="Minutes For Theme ' + (i + 1) + '"><span>Min</span></label>' + ic("pmove", i + "|-1", "Move Up", "m6 15 6-6 6 6", i === 0) + ic("pmove", i + "|1", "Move Down", "m6 9 6 6 6-6", i === p.items.length - 1) + ic("prm", i, "Remove", "M6 6l12 12M18 6 6 18") + '</div>').join("");
 dialog(p.id ? "Edit Playlist" : "New Playlist", '<label><span class="lab">Name</span><input type="text" data-p="name" maxlength="60" value="' + esc(p.name) + '"></label><p class="lab" style="margin:20px 0 8px">Themes In Order</p><div id="plrows">' + (rows || '<p class="hint">No themes yet. Add at least two.</p>') + '</div><button class="btn" data-a="padd" style="width:100%;margin-top:10px">Add Theme</button><p class="hint" id="pltot" style="margin-top:14px"></p>', "Save", async () => {
  if (!await inDlg("/api/playlist", { ...(p.id && { id: p.id }), name: p.name, items: p.items.map((it) => ({ theme: it.theme, min: Number(it.min) })) })) return false; themes(); toast("Saved " + p.name.trim());
 });
 dlg.scrollTop = top; plTotal();
}
function plTotal() { const t = $("#pltot"); if (!t) return; const m = loopOf(pdraft); t.textContent = m ? "Plays in order, then starts over every " + howLong(m).toLowerCase() + " until the schedule ends." : ""; }
document.addEventListener("input", (ev) => { const x = ev.target, k = x.dataset.p; if (!k || !pdraft) return; if (k === "name") pdraft.name = x.value; else pdraft.items[+x.dataset.n][k] = k === "min" ? x.value : x.value; plTotal(); });
function gdlg(id) {
 const g = S.groups.find((x) => x.id === id); draft = g ? [...g.themes] : [];
 dialog(g ? "Edit Group" : "New Group", '<label><span class="lab">Name</span><input type="text" id="gn" maxlength="60" value="' + esc(g ? g.name : "") + '"></label>' + cats().map((c) => '<p class="lab" style="margin:18px 0 8px">' + esc(c) + '</p><div class="chips">' + S.themes.filter((t) => t.category === c).map((t) => '<button class="chip" data-a="gt" data-v="' + t.id + '"' + press(draft.includes(t.id)) + '>' + esc(t.name) + '</button>').join("") + '</div>').join(""), "Save", async () => { if (!await inDlg("/api/group", { ...(g && { id }), name: $("#gn").value, themes: draft })) return false; themes(); });
}
function sortDlg(title,items,fn,note){const b=(v,c,l,d)=>'<button class="'+c+'" data-a="smove" data-v="'+v+'" aria-label="'+l+'" title="'+l+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+d+'"/></svg></button>';
  dialog(title,'<p class="hint" style="margin:0 0 14px">Drag the handle, or use the arrows.'+(note?" "+note:"")+'</p><div id="srows">'+items.map(c=>{const n=esc(c);return '<div class="srow" data-c="'+n+'"><span class="grip" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 9h14M5 15h14"/></svg></span><b>'+n+'</b>'+b("top","up","Move "+n+" To Top","M5 4h14M12 20V9m-5 5 5-5 5 5")+b("up","up","Move "+n+" Up","m6 15 6-6 6 6")+b("down","dn","Move "+n+" Down","m6 9 6 6 6-6")+b("bottom","dn","Move "+n+" To Bottom","M5 20h14M12 4v11m-5-5 5 5 5-5")+'</div>'}).join("")+'</div>',"Save",()=>fn([...document.querySelectorAll(".srow")].map(r=>r.dataset.c)))}
let dragRow=null;
document.addEventListener("pointerdown",ev=>{const g=ev.target.closest(".grip");if(!g)return;ev.preventDefault();dragRow=g.closest(".srow");dragRow.classList.add("drag")});
document.addEventListener("pointermove",ev=>{if(!dragRow)return;for(const o of [...dragRow.parentElement.children]){if(o===dragRow)continue;const q=o.getBoundingClientRect(),mid=q.top+q.height/2,after=dragRow.compareDocumentPosition(o)&Node.DOCUMENT_POSITION_FOLLOWING;if(after&&ev.clientY>mid)o.after(dragRow);else if(!after&&ev.clientY<mid){o.before(dragRow);break}}});
for(const e of["pointerup","pointercancel"])document.addEventListener(e,()=>{if(dragRow)dragRow.classList.remove("drag");dragRow=null});
document.addEventListener("click", async (ev) => {
 const g = ev.target.closest("[data-go]"); if (g) { const to = g.dataset.go; return leaveTo(to); }
 const b = ev.target.closest("[data-a]"); if (!b) return; const { a, v } = b.dataset; if (b.closest("#form") && !["sel", "tdel", "dup"].includes(a)) dirty = true;
 await A[a](v, b);
 if (b.isConnected) return;
 const again = [...document.querySelectorAll("[data-a]")].find((x) => x.dataset.a === a && x.dataset.v === v); if (again && !again.disabled && !dlg.open) again.focus({ preventScroll: true });
});
document.addEventListener("change",ev=>{if(ev.target.dataset.i==="acol")markColor();if(ev.target.dataset.i==="col")form()});
document.addEventListener("input",ev=>{const x=ev.target,{i,r,n}=x.dataset,v=x.value;if(!i&&!r)return;if(r==="demo"){x.style.setProperty("--v",v+"%");return}const mine=r==="warmth"||r?.startsWith("live:");if(!mine||r==="warmth")if(i!=="acol")dirty=true;
 if(i==="name")ed.name=v;if(i==="newcat")ed.category=v;if(i==="category"){newCat=v==="+";ed.category=newCat?"":v;form();(newCat?$("#nc"):$("#cat")).focus()}
 if(i==="acol"){setColor(v);clearTimeout(picking);picking=setTimeout(()=>saveColor(v),500);return}if(i==="col"){CLs()[sel]=v;const b=document.querySelector('.bulb[aria-pressed=true]');b.style.setProperty("--c",v)}
 if(r){x.style.setProperty("--v",(v-x.min)*100/(x.max-x.min)+"%");if(r.startsWith("lv:"))ed.levels[r.slice(3)]=+v;else if(r.startsWith("sp:"))ed.speeds={...ed.speeds,[r.slice(3)]:+v};else if(r.startsWith("cs:"))ed.starts={...ed.starts,[r.slice(3)]:+v};else if(r.startsWith("wd:"))ed.widths={...ed.widths,[r.slice(3)]:+v};else if(r.startsWith("rp:"))ed.repeatsBy={...ed.repeatsBy,[r.slice(3)]:+v};else if(r.startsWith("bk:")){const l=r.slice(3);ed.blocks={...ed.blocks,[l]:+v>E.BLOCK_MAX?0:+v};$("#bw-"+l).textContent=bwText(ed.blocks[l]);return}else if(r==="block"){ed.block=+v>E.BLOCK_MAX?0:+v;$("#bw").textContent=bwText(ed.block);return}else if(!mine)ed[r]=+v;const b=x.parentElement.querySelector(".sl b,b");if(b)b.textContent=v+"%"}});

// ---------- Schedules and the calendar ----------
const SHUF='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h3c5 0 6 10 11 10h4M3 17h3c2 0 3.300-1.600 4.300-3.500M13.500 10c.9-1.700 2-3 3.500-3h4M18 4l3 3-3 3M18 14l3 3-3 3"/></svg>';
const D = (s) => new Date(s + "T12:00:00Z"), iso = (d) => d.toISOString().slice(0, 10), plus = R.addDays, fmt = (s, o) => D(s).toLocaleDateString("en-US", { timeZone: "UTC", ...o }), short = (s) => fmt(s, { month: "short", day: "numeric" });
const mins = R.minutes, clock = (m) => { m %= 1440; const h = Math.floor(m / 60), q = m % 60; return (h % 12 || 12) + (q ? ":" + String(q).padStart(2, "0") : "") + (h < 12 ? " AM" : " PM"); }, onAt = (t1) => t1 === "sunset" ? HD.AFTER + " Min After Sunset" : clock(mins(t1)), times = (s) => onAt(s.t1) + " - " + clock(mins(s.t2));
const dates = (s) => s.d1 === s.d2 ? short(s.d1) : short(s.d1) + " - " + short(s.d2), names = (l) => l.length && IDS().every((x) => l.includes(x)) ? "All Lights" : l.map((x) => LN[x]).join(", ") || "No Lights", groupOf = (s) => s.kind === "group" ? S.groups.find((g) => g.id === s.plays) : null, plOf = (s) => s.kind === "playlist" ? S.playlists.find((p) => p.id === s.plays) : null;
const playsName = (s) => (s.kind === "group" ? groupOf(s) : s.kind === "playlist" ? plOf(s) : theme(s.plays))?.name ?? "Choose What Plays";
const from = (e) => e.chosen ? "Chosen For This Night" : e.group && e.theme ? "Picked From " + e.group.name : e.playlist && !e.theme ? "Playlist: " + e.playlist.items.map((it) => theme(it.theme)?.name).filter(Boolean).join(", ") : "";
const titleOf = (e) => e.theme ? e.theme.name : e.playlist ? e.playlist.name : playsName(e.schedule);
const PLI='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h11M4 11h11M4 16h6M15 14v6l5-3z"/></svg>';
/** Icon for a night with no single theme: a playlist or a random pick. */
const openIcon = (m) => m.playlist ? PLI : SHUF;
let calY = null, calM = null;
/** A theme's preview. lights: the lights that will play (a schedule's); the theme's other strands are drawn dark. data-l lists the lit ones. */
const lflags = (on) => on.join(",");
const cvs = (t, lights = t.lights) => '<canvas class="wg" data-t="' + t.id + '" data-l="' + lflags(lights.filter((l) => t.lights.includes(l))) + '" aria-hidden="true"></canvas>';
const label = (m) => !m ? "Nothing Scheduled" : m.skip ? "Skipped" : titleOf(m);
const sw=(a,v,on,l)=>'<button class="sw" role="switch" aria-checked="'+!!on+'" data-a="'+a+'" data-v="'+v+'" aria-label="'+esc(l)+'"><span>'+(on?"On":"Off")+'</span><i></i></button>';
const calLights = (ls) => ls;
/** A day's or night's preview: a theme, or a playlist that cycles. Lights the schedule does not use are left out. */
const calCvs = (e, ls) => { const th = e.theme, on = th ? ls.filter((l) => th.lights.includes(l)) : ls; return '<canvas class="wg" data-hide="1" data-t="' + (th ? th.id : "pl:" + e.playlist.id) + '" data-l="' + lflags(on) + '" aria-hidden="true"></canvas>'; };
function calendar() {
 if (calView === "hol") return holPage();
 const TODAY = ST.date; if (calY === null) { calY = +TODAY.slice(0, 4); calM = +TODAY.slice(5, 7) - 1; }
 const first = iso(new Date(Date.UTC(calY, calM, 1, 12))), n = new Date(Date.UTC(calY, calM + 1, 0)).getUTCDate(), lead = D(first).getUTCDay(), ar = (v, l, p) => '<button class="ar" data-a="mon" data-v="' + v + '" aria-label="' + l + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + p + '"/></svg></button>';
 let h = '<div class="mon"><h1>' + fmt(first, { month: "long", year: "numeric" }) + '</h1>' + (first.slice(0, 7) === TODAY.slice(0, 7) ? "" : '<button class="btn" data-a="mon" data-v="0">Today</button>') + ar(-1, "Previous Month", "m15 5-7 7 7 7") + ar(1, "Next Month", "m9 5 7 7-7 7") + '<button class="btn hbtn" data-a="hpage">Holidays</button><button class="btn pri" data-a="snew">Add Schedule</button></div>';
 if (!IDS().length) h = noLights("Schedules and holidays are ready. They play once a light is added.") + h;
 h += '<div class="week">' + ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => "<span>" + d + "</span>").join("") + '</div><div class="cal nt">' + "<span></span>".repeat(lead);
 for (let i = 0; i < n; i++) {
  const d = plus(first, i), past = d < TODAY;
  if (past) { h += pastDay(d, i); continue; }
  const es = R.entries(S, d), m = es.find((e) => e.schedule.lights.length || !IDS().length);
  const lbl = !m ? "" : m.skip ? "Skipped" : titleOf(m), c = past ? "past" : !m ? "none" : (m.skip ? "skip" : !m.theme ? (m.playlist ? "pl" : "open") : m.playlist ? "pl" : "");
  const ev = m?.schedule.event?.own ? m.schedule : null;
  h += '<button class="day ' + c + (d === TODAY ? " today" : "") + (ev ? " hol" : "") + '" data-a="night" data-v="' + d + '" ' + (past ? "disabled " : "") + 'aria-label="' + esc(fmt(d, { weekday: "long", month: "long", day: "numeric" }) + ", " + (lbl || "Nothing Scheduled")) + '" title="' + esc(past ? "" : lbl) + '"><span class="n">' + (i + 1) + '</span>' + (ev ? '<span class="htag">' + STAR + '<span>' + esc(ev.name) + '</span></span>' : "");
  if (m && !m.skip) h += m.playlist && !m.theme ? calCvs(m, calLights(m.schedule.lights)) + PLI.replace("<svg", '<svg class="pli"') + segBar(m.playlist) : m.theme ? calCvs(m, calLights(m.schedule.lights)) : SHUF.replace("<svg", '<svg class="sh"');
  if (lbl) h += '<small>' + esc(lbl) + '</small>';
  h += '</button>';
 }
 strings.clear(); seen.disconnect(); $("#calendar").innerHTML = h + '</div>'; live($("#calendar"));
 loadHist(first, plus(first, n - 1));
}
// ---------- Play history: past days show what really played ----------
let HIST = {}, histKey = "", histAt = 0;
/** Fetch the history for the month on screen, at most once a minute, and redraw when it changes. */
async function loadHist(a, b) {
 const key = a + b; if (a >= ST.date || (key === histKey && Date.now() - histAt < 60000)) return;
 histKey = key; histAt = Date.now();
 const r = await ask("/api/history?from=" + a + "&to=" + (b < ST.date ? b : ST.date)); if (!r.ok) return;
 const old = JSON.stringify(HIST), next = { ...HIST, ...r.days }; HIST = next;
 if (JSON.stringify(next) !== old) recal();
}
/** What played on a night, for the lights the Calendar is showing. Very short entries (a quick tap) are left out. */
const histOf = (d) => (HIST[d] ?? []).filter((x) => x.b - x.a >= 30000).map((x) => ({ ...x, show: calLights(x.lights) })).sort((x, y) => x.a - y.a);
/** The main thing that played: a playlist if one did, else the theme that played longest. */
function histMain(list) {
 const shown = list.filter((x) => x.show.length), pl = shown.find((x) => x.playlist);
 if (pl) return { playlist: S.playlists.find((p) => p.id === pl.playlist) ?? null, name: pl.plName, lights: [...new Set(shown.filter((x) => x.playlist === pl.playlist).flatMap((x) => x.show))] };
 const time = new Map(); for (const x of shown) time.set(x.theme, (time.get(x.theme) ?? 0) + x.b - x.a);
 const top = [...time].sort((x, y) => y[1] - x[1])[0]; if (!top) return null;
 const x = shown.find((y) => y.theme === top[0]), more = new Set(shown.filter((y) => y.by === x.by && y.schedule === x.schedule).map((y) => y.theme)).size - 1;
 return { theme: theme(top[0]), name: x.name, more, lights: [...new Set(shown.filter((y) => y.theme === top[0]).flatMap((y) => y.show))] };
}
function pastDay(d, i) {
 const m = histMain(histOf(d)), lbl = !m ? "" : m.playlist !== undefined ? m.name : m.name + (m.more ? " + " + m.more + " More" : "");
 let h = '<button class="day past' + (m ? " hist" + (m.playlist !== undefined ? " pl" : "") : "") + '" data-a="night" data-v="' + d + '"' + (m ? "" : " disabled") + ' aria-label="' + esc(fmt(d, { weekday: "long", month: "long", day: "numeric" }) + ", " + (lbl ? "Played " + lbl : "Nothing Played")) + '" title="' + esc(lbl) + '"><span class="n">' + (i + 1) + '</span>';
 if (m?.playlist) h += calCvs({ playlist: m.playlist }, m.lights) + PLI.replace("<svg", '<svg class="pli"') + segBar(m.playlist);
 else if (m?.playlist === null) h += PLI.replace("<svg", '<svg class="pli"');
 else if (m?.theme) h += calCvs({ theme: m.theme }, m.lights);
 if (lbl) h += '<small>' + esc(lbl) + '</small>';
 return h + '</button>';
}
/** Lights in a few words. */
const lightsShort = (ls) => names(ls);
const hhmm = (ms) => { const x = new Date(ms); return clock(x.getHours() * 60 + x.getMinutes()); };
/** The played list for a night: each theme with its clock times, where it came from and which lights. */
function histList(list) {
 let prev = "";
 return '<ul class="plist hlist">' + list.map((x) => { const src = (x.playlist ? x.plName + " Playlist" : x.by === "hand" ? "Played By Hand" : (x.schedule ?? "Schedule") + " Schedule") + ", " + lightsShort(x.lights), sub = src === prev ? "" : '<small>' + esc(src) + '</small>'; prev = src; return '<li' + (x.now ? ' class="on"' : "") + '><time>' + hhmm(x.a) + ' - ' + (x.now ? "Now" : hhmm(x.b)) + '</time><span>' + esc(x.name) + sub + '</span></li>'; }).join("") + '</ul>';
}
function histDlg(d) {
 const list = histOf(d), m = histMain(list), rebuilt = list.some((x) => x.rebuilt);
 const top = m?.playlist ? calCvs({ playlist: m.playlist }, m.lights) : m?.theme ? calCvs({ theme: m.theme }, m.lights) : "";
 dialog(fmt(d, { weekday: "long", month: "long", day: "numeric" }), (list.length ? '<div class="ent">' + top + '<div><b>' + esc(m?.name ?? "What Played") + '</b><p>' + (m?.playlist !== undefined ? "Playlist" : "What Played") + '</p>' + histList(list) + (rebuilt ? '<p class="hint">Rebuilt from the schedule (the history started Dec 7). Changes made by hand that night are not shown.</p>' : "") + '</div></div>' : '<p class="hint" style="margin:0 0 14px">Nothing Played</p>'), "");
 live(dlg);
}
const recal = () => { if (screen === "calendar") calendar(); };
/** Status of a schedule, shown in its Edit window. */
function status(s) {
 const T = ST.date, [a, b] = R.span(s, T), m = ST.minute, runs = (d) => d >= s.d1 && d <= s.d2;
 if (!s.on) return ["Paused", ""];
 if ((runs(T) && m >= a && m < b) || (runs(plus(T, -1)) && m + 1440 < b)) return ["Playing Now Until " + clock(b), "now"];
 if (s.d1 > T) return ["Starts " + short(s.d1) + " At " + clock(a), ""];
 if (runs(T) && m < a) return ["Starts Tonight At " + clock(a), ""];
 if (runs(plus(T, 1))) return ["Next: Tomorrow At " + clock(a), ""];
 return ["Ended " + short(s.d2), ""];
}
function nightDlg(d) {
 if (d < ST.date) return histDlg(d);
 const es = R.entries(S, d), today = d === ST.date;
 dialog(fmt(d, { weekday: "long", month: "long", day: "numeric" }), es.map((e) => {
  const s = e.schedule, k = d + "|" + s.id, btn = (a, t) => '<button class="btn" data-a="' + a + '" data-v="' + k + '">' + t + '</button>';
  // Edit and Delete right on the night, in place of a link to the schedule. US holidays can only be turned off, so no Delete.
  const ev = s.event ? evOf(s.id) : null, what = ev ? (ev.type === "special" ? "Special Day" : "Holiday") : "Schedule";
  const link = '<p class="sfrom">' + esc(s.name) + (s.event ? "" : " Schedule") + ', ' + esc(dates(s)) + '</p><div class="chips mng"><button class="btn" data-a="' + (s.event ? "hedit" : "sedit") + '" data-v="' + s.id + '">Edit ' + what + '</button>' + (!s.event || (ev && ev.type !== "holiday") ? '<button class="btn bad" data-a="' + (s.event ? "hdelid" : "sdel") + '" data-v="' + s.id + '">Delete ' + what + '</button>' : "") + '</div>';
  const skip = btn("nskip", e.skip ? "Play This Night" : "Skip This Night"), when = '<p>' + times(s) + ', ' + esc(names(s.lights)) + '</p>';
  if (e.skip) return '<div class="ent bare"><div><b>Skipped</b><p>' + esc(s.name) + ' Will Not Play</p>' + when + '<div class="chips">' + skip + '</div>' + link + '</div></div>';
  if (e.playlist && !e.theme) {
   const [a, b] = R.span(s), its = plItems(e.playlist), loop = its.reduce((x, it) => x + it.min, 0), now = today && ST.minute >= a && ST.minute < b ? R.playlistAt(S, e.playlist, ST.minute - a) : null;
   let at = a, on = -1; if (now) { let q = (ST.minute - a) % loop; on = its.findIndex((it) => (q -= it.min) < 0); }
   return '<div class="ent">' + calCvs(e, s.lights) + '<div><b>' + esc(e.playlist.name) + '</b><p>' + (e.nightPlaylist ? "Playlist Chosen For This Night" : "Playlist") + '</p>' + when + segBar(e.playlist).replace('class="plbar"', 'class="plbar big"')
    + '<ul class="plist">' + its.map((it, i) => { const r = '<li' + (i === on ? ' class="on"' : "") + '><time>' + clock(at) + '</time><span>' + esc(it.theme.name) + (i === on ? " (Playing Now)" : "") + '</span><em>' + it.min + ' Min</em></li>'; at += it.min; return r; }).join("") + '</ul>'
    + '<p class="hint">Then starts over at ' + clock(a + loop) + ' and keeps going until ' + clock(b) + '.</p>'
    + '<div class="chips">' + btn("nplist", "Change Playlist") + btn("npick", "Play One Theme Instead") + skip + '</div>' + link + '</div></div>';
  }
  return '<div class="ent' + (e.theme ? "" : " bare") + '">' + (e.theme ? calCvs(e, s.lights) : "") + '<div><b>' + esc(e.theme ? e.theme.name : "A Random Theme Will Be Picked") + '</b>' + (from(e) ? '<p>' + esc(from(e)) + '</p>' : "") + when
   + '<div class="chips">' + btn("npick", e.theme ? "Change Theme" : "Choose Theme") + btn("nplist", "Play A Playlist Instead") + skip + '</div>' + link + '</div></div>';
 }).join("") || '<p class="hint" style="margin:0 0 14px">Nothing Scheduled</p>', '');
 const sofar = today ? histOf(d) : [];
 if (sofar.length) dlg.querySelector(".dact").insertAdjacentHTML("beforebegin", '<div class="ent bare"><div><b>Played So Far Tonight</b>' + histList(sofar) + '</div></div>');
 if (!es.length) dlg.querySelector(".dact").insertAdjacentHTML("beforeend", '<button class="btn pri" data-a="snew" data-v="' + d + '">Add Schedule</button>'); live(dlg);
}
function pickDlg(v) {
 const [d, id] = v.split("|"), s = R.findSchedule(S, id, d), e = R.entry(S, d, s), g = groupOf(s), cur = S.nights[d]?.[id]?.theme;
 const tile = (t) => '<button class="tile" data-a="nset" data-v="' + v + "|" + t.id + '"' + press(t === e.theme) + '>' + cvs(t, s.lights) + esc(t.name) + '</button>', sec = (n, l) => l.length ? '<p class="lab" style="margin:20px 0 8px">' + esc(n) + '</p><div class="picks">' + l.map(tile).join("") + '</div>' : "";
 dialog("Choose A Theme", '<p class="hint" style="margin:0 0 14px">' + fmt(d, { weekday: "long", month: "long", day: "numeric" }) + '</p>' + (g || cur ? '<button class="btn" data-a="nset" data-v="' + v + '|" style="width:100%">' + (g ? "Random From " + esc(g.name) : "Use " + esc(playsName(s))) + '</button>' : "") + (g ? sec(g.name, g.themes.map(theme).filter(Boolean)) : "") + cats().map((c) => sec(c, S.themes.filter((t) => t.category === c && !(g && g.themes.includes(t.id))))).join(""), "");
 dlg.className = "wide"; dlg.querySelector(".dact").innerHTML = '<button class="btn" data-a="night" data-v="' + d + '">Back</button>'; live(dlg);
}
function plistDlg(v) {
 const [d, id] = v.split("|"), s = R.findSchedule(S, id, d), e = R.entry(S, d, s);
 dialog("Play A Playlist", '<p class="hint" style="margin:0 0 14px">' + fmt(d, { weekday: "long", month: "long", day: "numeric" }) + '</p>' + (e.nightPlaylist ? '<button class="btn" data-a="nset" data-v="' + v + '|" style="width:100%;margin-bottom:12px">Back To ' + esc(playsName(s)) + '</button>' : "")
  + (S.playlists.map((p) => '<button class="prow" data-a="npl" data-v="' + v + "|" + p.id + '"' + press(e.playlist?.id === p.id) + '><b>' + esc(p.name) + '</b><small>' + plItems(p).map((it) => esc(it.theme.name)).join(", ") + ' (Starts Over Every ' + howLong(loopOf(p)) + ')</small>' + segBar(p) + '</button>').join("") || '<p class="hint">No playlists yet. Make one on Themes > Playlists.</p>'), "");
 dlg.querySelector(".dact").innerHTML = '<button class="btn" data-a="night" data-v="' + d + '">Back</button>'; live(dlg);
}
const LAB=(t,b)=>'<div class="fld"><span class="lab">'+t+'</span>'+b+'</div>';
/** Light chips for a schedule or holiday, or a note while there are none. */
const lightChips = (on, a) => IDS().length ? '<div class="chips">' + btns(lnames(), on, a) + '</div>' : '<p class="hint" style="margin:0">No lights yet. Add one in Settings > Devices; it joins this automatically.</p>';
// What Plays in Add/Edit Schedule and the holiday editor: the picked theme, group or playlist with its moving preview, and a picker
// with tiles like Choose A Theme, in place of a drop-down.
const WORD = { theme: "Theme", group: "Group", playlist: "Playlist" };
const playsOf = (kind, id) => kind === "group" ? S.groups.find((g) => g.id === id) : kind === "playlist" ? S.playlists.find((p) => p.id === id) : theme(id);
const pvw = (kind, x, lights) => '<canvas class="wg" data-t="' + (kind === "group" ? "g:" : kind === "playlist" ? "pl:" : "") + x.id + '" data-l="' + lflags(kind === "theme" ? lights.filter((l) => x.lights.includes(l)) : lights) + '" aria-hidden="true"></canvas>';
function playsBox(kind, id, lights, a) {
 const x = playsOf(kind, id);
 if (!x) return '<button class="btn pickbtn" data-a="' + a + '">Choose A ' + WORD[kind] + '</button>';
 const sub = kind === "group" ? x.themes.filter(theme).length + " Themes" : kind === "playlist" ? "Starts Over Every " + howLong(loopOf(x)) : x.category;
 return '<div class="pickd">' + pvw(kind, x, lights) + '<div class="pkt"><b>' + esc(x.name) + '</b><small>' + esc(sub) + '</small>' + (kind === "playlist" ? segBar(x) : "") + '</div><button class="btn" data-a="' + a + '">Change</button></div>';
}
let pickBack = null, pickTop = 0;
/** Opens the picker over the editor. back(id) reopens the editor; id is the pick, or undefined for Back. */
function playsPicker(kind, cur, lights, order, back) {
 pickBack = back; pickTop = dlg.scrollTop;
 const tile = (x) => '<button class="tile" data-a="pickset" data-v="' + x.id + '"' + press(x.id === cur) + '>' + pvw(kind, x, lights) + esc(x.name) + '</button>';
 let b;
 if (kind === "playlist") b = S.playlists.map((p) => '<button class="prow" data-a="pickset" data-v="' + p.id + '"' + press(p.id === cur) + '><b>' + esc(p.name) + '</b><small>' + plItems(p).map((it) => esc(it.theme.name)).join(", ") + ' (Starts Over Every ' + howLong(loopOf(p)) + ')</small>' + segBar(p) + '</button>').join("") || '<p class="hint">No playlists yet. Make one on Themes > Playlists.</p>';
 else if (kind === "group") b = S.groups.length ? '<div class="picks">' + S.groups.map(tile).join("") + '</div>' : '<p class="hint">No groups yet. Make one on Themes > Groups.</p>';
 else b = order.filter((c) => cats().includes(c)).map((c) => { const l = S.themes.filter((t) => t.category === c); return l.length ? '<p class="lab" style="margin:20px 0 8px">' + esc(c) + '</p><div class="picks">' + l.map(tile).join("") + '</div>' : ""; }).join("");
 dialog("Choose A " + WORD[kind], b, "");
 dlg.className = "wide"; dlg.querySelector(".dact").innerHTML = '<button class="btn" data-a="pickback">Back</button>'; live(dlg);
}
function schDlg() {
 const s = draft, top = dlg.open ? dlg.scrollTop : 0;
 const [st, sc] = s.id ? status(s) : ["", ""];
 dialog(s.id ? "Edit Schedule" : "Add Schedule", (s.id ? '<span class="sstat ' + sc + '">' + esc(st) + '</span>' : "") + '<label><span class="lab">Name</span><input type="text" data-s="name" maxlength="60" value="' + esc(s.name) + '"></label>'
 + (LAB("What Plays", '<div class="seg">' + btns({ group: "Theme Group", theme: "One Theme", playlist: "Playlist" }, s.kind, "skind", "") + '</div>' + (playsBox(s.kind, s.plays, s.lights, "spick") + (s.kind === "group" ? '<p class="hint">A random theme from this group plays each night.</p>' : s.kind === "playlist" ? '<p class="hint">' + (S.playlists.length ? "Plays the themes in order, then starts over until it turns off." : "No playlists yet. Make one on Themes > Playlists.") + '</p>' : ""))))
 + '<div class="f2 fld"><label><span class="lab">First Night</span><input type="date" data-s="d1" value="' + s.d1 + '"></label><label><span class="lab">Last Night</span><input type="date" data-s="d2" value="' + s.d2 + '"></label></div>'
 + '<div class="f2 fld"><div><span class="lab">Turns On</span><div class="seg">' + btns({ sunset: "After Sunset", time: "Set Time" }, s.t1 === "sunset" ? "sunset" : "time", "ssun", "") + '</div>' + (s.t1 === "sunset" ? '<p class="hint">' + HD.AFTER + ' minutes after sunset, so it moves with the seasons. Tonight: ' + clock(mins(HD.startOf("sunset", ST.date))) + '.</p>' : '<input type="time" data-s="t1" value="' + s.t1 + '" style="margin-top:10px">') + '</div><label><span class="lab">Turns Off</span><input type="time" data-s="t2" value="' + s.t2 + '"></label></div><p class="hint" id="nextday"></p>'
 + LAB("Lights", lightChips(s.lights, "slight")) + (s.id ? '<div class="fld"><button class="sw pause" role="switch" aria-checked="' + !s.on + '" data-a="spause"><i></i><span>Pause This Schedule</span></button><p class="hint">A paused schedule stays saved but does not play until you turn this off.</p></div>' : "") + (s.id ? '<button class="btn bad" style="width:100%;margin-top:22px" data-a="sdel" data-v="' + s.id + '">Delete Schedule</button>' : ""), "Save", schSave);
 dlg.scrollTop = top; nextDay(); live(dlg);
}
function nextDay() { const p = $("#nextday"); if (p) p.textContent = draft.t1 && draft.t2 && (draft.t1 === "sunset" ? draft.t2 < "12:00" : draft.t2 <= draft.t1) ? "Turns off the next morning." : ""; }
async function schSave() {
 const { id, warned, ...schedule } = draft, r = await ask("/api/schedule", { schedule, ...(id && { id }), allowOverlap: !!warned });
 if (!r.ok) { if (r.code === "OVERLAP") draft.warned = true; if (r.error) { const p = $("#derr"); p.textContent = r.error; p.scrollIntoView({ block: "nearest" }); } return false; }
 recal(); toast("Saved " + r.result.name);
}

// ---------- Holidays and Special Days ----------
// The Calendar's Holidays button opens this page in place of the month. Each one plays like a one-night schedule.
let calView = "month", hdraft = null;
const evAll = () => HD.allEvents(S), evOf = (id) => evAll().find((e) => e.id === id);
const evPlays = (e) => e.kind === "group" ? S.groups.find((g) => g.id === e.plays) : e.kind === "playlist" ? S.playlists.find((p) => p.id === e.plays) : theme(e.plays);
const evWhat = (e) => { const x = evPlays(e); return !x ? "Nothing Picked" : e.kind === "group" ? x.name + " (" + x.themes.length + " Themes)" : e.kind === "playlist" ? "Playlist: " + x.name : x.name; };
function evSum(e) {
 const o = HD.nextOf(e, ST.date), days = o.from < o.day ? short(o.from) + " - " + short(o.day) : "That Night Only";
 return "Plays " + evWhat(e) + ", " + days + ", " + (e.t1 === "sunset" ? onAt(e.t1) + " (" + clock(mins(HD.startOf(e.t1, o.from))) + ")" : clock(mins(e.t1))) + " - " + clock(mins(e.t2));
}
const evCvs = (e) => { const th = e.kind === "theme" ? theme(e.plays) : null, on = th ? e.lights.filter((l) => th.lights.includes(l)) : e.lights; return '<canvas class="wg" data-t="' + (e.kind === "group" ? "g:" : e.kind === "playlist" ? "pl:" : "") + e.plays + '" data-l="' + lflags(on) + '" aria-hidden="true"></canvas>'; };
const CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
function holPage() {
 const es = evAll(), T = ST.date, nx = (e) => HD.nextOf(e, T).day, by = (a, b) => (nx(a) < nx(b) ? -1 : nx(a) > nx(b) ? 1 : 0);
 const row = (e) => {
  const o = HD.nextOf(e, T), when = fmt(o.day, { weekday: "short", month: "short", day: "numeric" }) + (o.day.slice(0, 4) !== T.slice(0, 4) ? ", " + o.day.slice(0, 4) : "");
  return '<div class="hrow' + (e.on ? "" : " off") + '"><button class="sw" role="switch" aria-checked="' + !!e.on + '" data-a="hon" data-v="' + e.id + '" aria-label="' + esc(e.name) + ' On"><span>' + (e.on ? "On" : "Off") + '</span><i></i></button>'
   + '<div class="htxt"><small>' + when + '</small><b>' + esc(e.name) + (e.type === "special" ? '<em>' + esc(e.kindOf) + '</em>' : "") + '</b><p>' + esc(evSum(e)) + (e.afterTha ? "<br>Starts the day after Thanksgiving." : "") + '</p></div>'
   + (evPlays(e) ? evCvs(e) : '<span></span>') + '<button class="btn" data-a="hedit" data-v="' + e.id + '">Edit</button></div>';
 };
 const sp = es.filter((e) => e.type === "special").sort(by), hol = es.filter((e) => e.type === "holiday").sort(by);
 let h = '<button class="slink hback" data-a="hback"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>Calendar</button>'
  + '<div class="mon"><h1>Holidays And Special Days</h1><button class="btn pri" data-a="hnew" data-v="special">Add Special Day</button></div>'
  + '<p class="hint">A holiday plays its themes on the days before it and on the day itself, then stops. Holidays win over your normal schedules on those nights.</p>'
  + '<h2 class="hsub">Special Days</h2><p class="hint">Birthdays, anniversaries or anything else. They repeat every year.</p><div class="hlist">' + (sp.map(row).join("") || '<p class="hempty">No special days yet. Tap Add Special Day for a birthday or an anniversary.</p>') + '</div>'
  + '<h2 class="hsub">US Holidays</h2><div class="hlist">' + hol.map(row).join("") + '</div>'
  + '<p class="hrule"><b>When two overlap:</b> a Special Day wins, then a holiday\'s own day, then the days before a holiday (the nearer holiday gets the night).</p>';
 strings.clear(); seen.disconnect(); $("#calendar").innerHTML = h; live($("#calendar"));
}
/** What a holiday or special day sends to the Pi. */
const evSettings = (e) => ({ on: e.on, kind: e.kind, plays: e.plays, days: e.days ?? 0, t1: e.t1, t2: e.t2, lights: e.lights, ...(e.type === "special" && { name: e.name, kindOf: e.kindOf, month: +e.month, day: +e.day }) });
const evPath = (e) => e.type === "holiday" ? ["/api/holiday", e.id.slice(4)] : ["/api/" + e.type, e.id];
const MONTHN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function evDlg() {
 const e = hdraft, top = dlg.open ? dlg.scrollTop : 0, sp = e.type === "special";
 let b = "";
 if (sp) b += '<label><span class="lab">Name</span><input type="text" data-h="name" maxlength="40" value="' + esc(e.name ?? "") + '" placeholder="Example: Mom\'s Birthday"></label>' + LAB("Kind", '<div class="chips">' + btns(Object.fromEntries(HD.KINDS.map((k) => [k, k])), e.kindOf, "hkind") + '</div>')
  + '<div class="f2 fld"><label><span class="lab">Month</span><select data-h="month">' + MONTHN.map((m, i) => '<option value="' + (i + 1) + '"' + (+e.month === i + 1 ? " selected" : "") + '>' + m + '</option>').join("") + '</select></label><label><span class="lab">Day</span><select data-h="day">' + Array.from({ length: 31 }, (_, i) => '<option' + (+e.day === i + 1 ? " selected" : "") + '>' + (i + 1) + '</option>').join("") + '</select></label></div>';
 else { const o = HD.nextOf(e, ST.date); b += '<p class="hint" style="margin:0">' + fmt(o.day, { weekday: "long", month: "long", day: "numeric", year: "numeric" }) + '. The date is worked out every year.</p>'; }
 b += LAB("What Plays", '<div class="seg">' + btns({ group: "Theme Group", theme: "One Theme", playlist: "Playlist" }, e.kind, "hkindp", "") + '</div>' + playsBox(e.kind, e.plays, e.lights, "hpick") + (e.kind === "group" ? '<p class="hint">A random theme from this group plays each night.</p>' : ""));
 b += LAB("Start Playing", e.afterTha ? '<p class="hint" style="margin:0">The day after Thanksgiving, through Christmas Day.</p>' : '<div class="step"><button class="btn" data-a="hdays" data-v="-1" aria-label="Fewer Days">-</button><output>' + (e.days ? e.days + (e.days === 1 ? " Day Before" : " Days Before") : "On The Day Only") + '</output><button class="btn" data-a="hdays" data-v="1" aria-label="More Days">+</button></div>');
 b += '<div class="f2 fld"><div><span class="lab">Turns On</span><div class="seg">' + btns({ sunset: "After Sunset", time: "Set Time" }, e.t1 === "sunset" ? "sunset" : "time", "hsun", "") + '</div>' + (e.t1 === "sunset" ? "" : '<input type="time" data-h="t1" value="' + e.t1 + '" style="margin-top:10px">') + '</div><label><span class="lab">Turns Off</span><input type="time" data-h="t2" value="' + e.t2 + '"></label></div>';
 b += LAB("Lights", lightChips(e.lights, "hlight"));
 if (e.id && !e.id.startsWith("hol-")) b += '<button class="btn bad" style="width:100%;margin-top:22px" data-a="hdel">Delete Special Day</button>';
 dialog(e.id ? e.name || "Special Day" : "Add Special Day", b, "Save", evSave);
 dlg.scrollTop = top; live(dlg);
}
async function evSave() {
 const e = hdraft, [path, id] = evPath(e);
 if (!await inDlg(path, { settings: evSettings(e), ...(id && { id }) })) return false;
 recal(); toast("Saved " + e.name);
}
Object.assign(A, {
 hpage: () => { calView = "hol"; calendar(); scrollTo(0, 0); }, hback: () => { calView = "month"; calendar(); scrollTo(0, 0); },
 hedit: (v) => { const e = evOf(v); if (!e) return; hdraft = structuredClone(e); evDlg(); },
 hnew: () => { hdraft = { type: "special", name: "", kindOf: "Birthday", month: 1, day: 1, on: true, kind: "theme", plays: "", days: 0, t1: HD.START, t2: HD.END, lights: IDS() }; evDlg(); },
 hpick: () => { playsPicker(hdraft.kind, hdraft.plays, hdraft.lights, cats(), (v) => { if (v !== undefined) hdraft.plays = v; evDlg(); dlg.scrollTop = pickTop; }); },
 hdelid: (v) => { const e = evOf(v); if (!e) return; hdraft = structuredClone(e); A.hdel(); },
 hkind: (v) => { hdraft.kindOf = v; evDlg(); },
 hkindp: (v) => { if (hdraft.kind !== v) { hdraft.kind = v; hdraft.plays = ""; } evDlg(); },
 hdays: (v) => { hdraft.days = Math.max(0, Math.min(HD.MAX_DAYS, (hdraft.days ?? 0) + +v)); evDlg(); },
 hsun: (v) => { hdraft.t1 = v === "sunset" ? "sunset" : HD.SET_TIME; evDlg(); },
 hlight: (v) => { hdraft.lights = IDS().filter((l) => l === v ? !hdraft.lights.includes(l) : hdraft.lights.includes(l)); evDlg(); },
 hdel: () => { const e = hdraft, n = e.name; dialog("Delete " + n + "?", "<p>It is removed from the calendar. Your themes stay.</p>", "Delete", async () => { if (!await inDlg("/api/" + e.type + "/delete", { id: e.id })) return false; recal(); toast("Deleted " + n); }, true); },
 hon: async (v) => { const e = evOf(v); if (!e) return; const [path, id] = evPath(e), r = await act(path, { settings: { ...evSettings(e), on: !e.on }, id }); if (r.ok) { recal(); toast(e.name + (e.on ? " Is Off" : " Is On")); } },
});
document.addEventListener("input", (ev) => { const k = ev.target.dataset.h; if (k && hdraft) hdraft[k] = ev.target.value; });

// ---------- Lights ----------
let sliding = null;
function lights() {
 if (!IDS().length) { $("#lform").innerHTML = '<div class="lhead"><h1>Lights</h1></div>' + noLights("Each light you add gets a switch and a brightness slider here."); return; }
 $("#lform").innerHTML = '<div class="lhead"><h1>Lights</h1><button class="btn" data-a="lall" data-v="1">All On</button><button class="btn" data-a="lall" data-v="0">All Off</button></div><p class="hint" style="margin:0 0 4px">Changes here are temporary. The next schedule resets them.</p>'
 + IDS().map((l) => { const x = ST.lights[l] ?? {}, o = !!x.on, no = !!x.error, v = x.brightness ?? shown[l].level, off = x.connected === false; return '<section class="light' + (o ? " lit" : "") + '"><div class="st"><div><b>' + esc(LN[l]) + '</b><p class="' + (no || off ? "no" : "") + '">' + (off ? "Not Connected" : no ? "Not Responding" : o ? esc(theme(x.theme)?.name ?? "On") : "Off") + '</p></div>' + (off ? '<button class="btn" data-a="devconn" data-v="' + l + '">Connect</button>' : sw("lsw", l, o, LN[l])) + '</div><canvas data-t="live:' + l + '" data-l="' + l + '" data-one="' + l + '" aria-hidden="true"></canvas><div class="br"><span>Brightness</span>' + range("live:" + l, v, 5, 100, LN[l] + " brightness", o ? "" : "disabled") + '<b>' + v + '%</b></div></section>'; }).join("");
 strings.clear(); seen.disconnect(); live($("#lform"));
}
/** A slider sends at most one change at a time, and always ends on where it was left. */
const slide = { want: {}, busy: false, async send() { if (this.busy) return; const l = Object.keys(this.want)[0]; if (!l) return; const v = this.want[l]; delete this.want[l]; this.busy = true; await act("/api/light", { id: l, brightness: v }); this.busy = false; this.send(); } };
Object.assign(A, {
 mon: (v) => { if (v === "0") calY = null; else { calM += +v; if (calM < 0) { calM = 11; calY--; } if (calM > 11) { calM = 0; calY++; } } calendar(); }, night: (v) => nightDlg(v), npick: (v) => pickDlg(v),
 nskip: async (v) => { const [d, id] = v.split("|"), skip = !S.nights[d]?.[id]?.skip, n = R.findSchedule(S, id, d)?.name; if (!await inDlg("/api/night/skip", { date: d, id, skip })) return; recal(); nightDlg(d); toast(n + (skip ? " Skipped On " : " Plays On ") + short(d)); },
 nplist: (v) => plistDlg(v),
 outclear: () => dialog("Clear The List?", "<p>Removes the lights that started responding again. A light that is still not responding stays on the list.</p>", "Clear List", async () => { if (!await inDlg("/api/outages/clear", {})) return false; outList(); toast("List Cleared"); }, true),
 npl: async (v) => { const [d, id, p] = v.split("|"); if (!await inDlg("/api/night/playlist", { date: d, id, playlist: p })) return; recal(); nightDlg(d); toast(S.playlists.find((x) => x.id === p)?.name + " On " + short(d)); },
 spick: () => playsPicker(draft.kind, draft.plays, draft.lights, cats(), (v) => { if (v !== undefined) { draft.plays = v; delete draft.warned; } schDlg(); dlg.scrollTop = pickTop; }),
 pickset: (v) => pickBack?.(v), pickback: () => pickBack?.(),
 spause: (v, b) => { draft.on = !draft.on; b.setAttribute("aria-checked", !draft.on); },
 nset: async (v) => { const [d, id, t] = v.split("|"), s = R.findSchedule(S, id, d); if (!await inDlg("/api/night", { date: d, id, theme: t || null })) return; recal(); nightDlg(d); toast(t ? theme(t)?.name + " On " + short(d) : "Back To " + playsName(s) + " On " + short(d)); },
 snew: (v) => { draft = { name: "", kind: "group", plays: "", d1: v || ST.date, d2: v || plus(ST.date, 30), t1: HD.START, t2: HD.END, lights: usual(), on: true }; schDlg(); }, sedit: (v) => { draft = structuredClone(S.schedules.find((s) => s.id === v)); schDlg(); },
 ssun: (v) => { draft.t1 = v === "sunset" ? "sunset" : HD.SET_TIME; delete draft.warned; schDlg(); }, skind: (v) => { if (draft.kind !== v) { draft.kind = v; draft.plays = ""; delete draft.warned; } schDlg(); }, slight: (v) => { draft.lights = IDS().filter((l) => l === v ? !draft.lights.includes(l) : draft.lights.includes(l)); delete draft.warned; schDlg(); },
 son: async (v) => { const s = S.schedules.find((x) => x.id === v), r = await act("/api/schedule/switch", { id: v, on: !s.on }); if (r.ok) { recal(); toast(s.name + (r.result.on ? " Is On" : " Is Off")); } },
 sdel: (v) => { const s = S.schedules.find((x) => x.id === v), n = Math.round((D(s.d2) - D(s.d1)) / 864e5) + 1; dialog("Delete " + s.name + "?", n > 1 ? "<p>This removes all " + n + " of its nights (" + esc(dates(s)) + ") from the calendar, not just one. To drop a single night, use Skip This Night instead.</p><p>Your themes stay.</p>" : "<p>Its night (" + esc(dates(s)) + ") is removed from the calendar. Your themes stay.</p>", "Delete", async () => { if (!await inDlg("/api/schedule/delete", { id: v })) return false; recal(); toast("Deleted " + s.name); }, true); },
 ssort: () => sortDlg("Sort Schedules", S.schedules.map((s) => s.name), async (o) => { if (!await inDlg("/api/schedule/sort", { ids: o.map((n) => S.schedules.find((s) => s.name === n)?.id) })) return false; recal(); toast("Saved The New Order"); }, "If two schedules want the same light, the higher one wins."),
 lsw: (v) => act("/api/light", { id: v, on: !isOn(v) }),
 lall: (v) => v === "1" ? act("/api/all-on") : act("/api/power", { on: false }),
});
document.addEventListener("input", (ev) => {
 const x = ev.target, { s, r } = x.dataset;
 if (s && draft) { draft[s] = x.value; delete draft.warned; nextDay(); }
 if (r === "warmth") { const c = white(+x.value); CLs()[sel] = c; document.querySelector(".bulb[aria-pressed=true]").style.setProperty("--c", c); document.querySelector("[data-i=col]").value = c; }
 if (r?.startsWith("live:")) { const l = r.slice(5); sliding = l; shown[l].level = +x.value; slide.want[l] = +x.value; slide.send(); }
});
document.addEventListener("change", (ev) => { if (ev.target.dataset.r?.startsWith("live:")) sliding = null; });

// ---------- Settings ----------
const COLORS={"Ice Blue":"#8ec5ff",Teal:"#45d6c8",Green:"#4fd67a",Scarlet:"#d3122f",Orange:"#ff8a3d",Gold:"#f6c65b",Pink:"#ff86be",Purple:"#a98bff",White:"#f1f5f4"};
let appColor="#8ec5ff";
const lum=c=>{const[r,g,b]=c.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});return.2126*r+.7152*g+.0722*b},ratio=(a,b)=>{const[x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return(x+.05)/(y+.05)};
function setColor(c){appColor=c;const g=E.rgb(c),dark=[10,18,27],st=document.documentElement.style;let e=[...g];for(let i=0;i<40&&ratio(e,[26,45,62])<4.5;i++)e=e.map(v=>v+(255-v)*.08);
 st.setProperty("--cream",c);st.setProperty("--onc",ratio(g,dark)>=ratio(g,[255,255,255])?"#0a121b":"#ffffff");st.setProperty("--edge","rgb("+e.map(Math.round)+")");try{localStorage.setItem("lights-color",c)}catch{}}
let picking = 0;
const openParts = new Set(); // which folded parts of Settings are open, kept when the page is drawn again
const fold = (id, title, body) => '<details class="fold" data-fold="' + id + '"' + (openParts.has(id) ? " open" : "") + '><summary><h2>' + title + '</h2><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary><div>' + body + '</div></details>';
let setTab = "general"; try { const v = localStorage.getItem("lights-settab"); if (v === "devices") setTab = v; } catch { /* private window */ }
// ---------- Get Started (Home): the order to set things up in, shown until a light is added and tested ----------
const tested = () => Object.values(testsAll).some((t) => t && Object.keys(t).length);
function setupSteps() {
 const devs = S.devices ?? [], first = devs[0], house = houseOwn, linked = devs.find((d) => d.driver);
 return [
  ["Create Your Password", true, ""],
  ["Set Your Town For Sunset", !!S.settings?.place, S.settings?.place ? "" : '<button class="btn" data-a="gotown">Set Town</button>'],
  ["Upload Your House", house, house ? "" : '<button class="btn pri" data-a="houseup">Upload House</button>', house ? "" : "The house.json you made with your AI (Draw Your House in the instructions)."],
  ["Add Your First Light", !!first, first ? "" : '<button class="btn' + (house ? " pri" : "") + '" data-a="setupadd"' + (house ? "" : " disabled") + '>Add A Light</button>', first ? "" : house ? "Name it, pick Strand or Single Bulb, and mark where it is on your house." : "After your house is uploaded."],
  ["Connect It", !!linked, !linked && first ? '<button class="btn pri" data-a="devconn" data-v="' + first.id + '">Connect</button>' : "", linked ? "" : first ? "Pick its brand (or WLED) and how to reach it, so the app can control it." : "After a light is added."],
  ["Test It", tested(), linked && !tested() ? '<button class="btn pri" data-a="devtest" data-v="' + linked.id + '">Start Test</button>' : "", linked ? "" : "After a light is connected."],
 ];
}
function setupBox() {
 const box = $("#setup"), steps = setupSteps(), all = steps.every((s) => s[1]);
 box.hidden = all || S.settings?.setup?.hidden === true;
 if (box.hidden) return;
 const h = '<div class="sh"><h2>Get Started</h2><button class="lnk" data-a="setuphide">Hide This</button></div><ol>' + steps.map(([n, done, act, note], i) => '<li class="' + (done ? "done" : "") + '"><span class="no">' + (done ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' : i + 1) + '</span><div><b>' + n + '</b>' + (note ? '<p>' + note + '</p>' : "") + '</div><span class="sact">' + act + '</span></li>').join("") + '</ol>';
 if (h !== setupHtml) { setupHtml = h; box.innerHTML = h; } // Home is drawn again on every update: only replace it when it changed
}
let setupHtml = "";
// ---------- Your House (Settings > Devices): upload a house drawing, or download the one in use ----------
function houseUpload() {
 const i = document.createElement("input"); i.type = "file"; i.accept = ".json,application/json";
 i.onchange = async () => {
  const f = i.files?.[0]; if (!f) return;
  if (f.size > 60000) { houseProblems(["The file is too big (" + Math.round(f.size / 1000) + " KB). A house drawing is usually under 20 KB. Ask the AI for the house file only."], []); return; }
  const r = await act("/api/house", { text: await f.text() }); if (!r.ok) return;
  if (!r.result.saved) { houseProblems(r.result.problems, r.result.warnings); return; }
  await poll(); await loadHouse(); toast("House Drawing Saved");
  if (needHouse) { needHouse = false; if (dlg.open) dlg.close(); A.devadd(); } // Add A Light asked for the house first: carry on with it
  if (r.result.warnings.length) houseProblems([], r.result.warnings);
  if (screen === "settings") settings(); paint();
 };
 i.click();
}
let houseText = "", needHouse = false;
function houseProblems(problems, warnings) {
 const list = (t, l) => l.length ? '<p class="hint" style="margin:0 0 6px"><b>' + t + '</b></p><ul class="steps">' + l.map((x) => '<li>' + esc(x) + '</li>').join("") + '</ul>' : "";
 houseText = (problems.length ? "Problems (the app cannot use the file until these are fixed):\n" + problems.map((x) => "- " + x).join("\n") + "\n" : "") + (warnings.length ? "Warnings (it works, but check these):\n" + warnings.map((x) => "- " + x).join("\n") + "\n" : "");
 dialog(problems.length ? "This House File Needs Fixing" : "Saved, With A Few Things To Check",
  (problems.length ? '<p class="hint" style="margin:0 0 14px">Nothing was changed. Copy this list, paste it to the AI that made the file, and ask it to fix them and give you the whole file again.</p>' : '<p class="hint" style="margin:0 0 14px">The drawing is saved and works. If something looks off on Home, paste this list to the AI.</p>')
  + list("Problems", problems) + list("Warnings", warnings)
  + '<textarea id="hptext" readonly rows="4" style="width:100%;margin-top:6px">' + esc(houseText) + '</textarea><div class="chips" style="margin-top:12px"><button class="btn pri" data-a="housecopy">Copy The List</button></div>');
}
const houseSection = () => {
 if (!houseOwn) return '<section class="pwset first"><div class="devh"><h2>Your House</h2></div><p class="hint" style="margin:0 0 14px">No house yet. Upload the house.json you made with your AI (see Draw Your House in the instructions). Lights are marked on it, so it comes first.</p><div class="chips"><button class="btn pri" data-a="houseup">Upload House</button></div></section>';
 const sides = HOUSE.views.map((v) => v.name), up = houseAt ? when(houseAt) : "";
 return '<section class="pwset first"><div class="devh"><h2>Your House</h2></div><div class="placebox housebox"><canvas id="hthumb" role="img" aria-label="Your house drawing"></canvas><div><b><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>House Drawing Uploaded</b>'
  + (up ? '<p>Uploaded ' + (up.includes(",") ? up : "Today, " + up) + '</p>' : "") + (sides.length ? '<p>' + sides.length + (sides.length === 1 ? " Side: " : " Sides: ") + esc(sides.join(", ")) + '</p>' : "") + '</div></div>'
  + '<p class="hint" style="margin:0 0 14px">Each light is marked on it. If you upload a very different one, check Where It Hangs for each light.</p><div class="chips"><button class="btn" data-a="houseup">Upload A New Drawing</button><button class="btn" data-a="housedown">Download Current Drawing</button></div></section>';
};
/** The small picture of the front of the house in Your House. */
function houseThumb() {
 const cv = $("#hthumb"); if (!cv || !VIEWS.length) return; const W = cv.clientWidth, H = cv.clientHeight, dpr = Math.min(2, devicePixelRatio || 1); if (!W) return;
 cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.getContext("2d").drawImage(scene(W, H, dpr, VIEWS[0][0]), 0, 0);
}
// ---------- Settings > Devices: the viewer's own lights ----------
const KIND = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.name]));
const typeOf = (d) => (d.type === "bulb" ? "bulb" : "strand");
const mostOf = (kind) => Math.min(KINDS[kind]?.most ?? E.MAX_BULBS, E.MAX_BULBS);
const devState = (d) => (!d.driver ? "Not Connected" : ST.lights[d.id]?.error ? "Not Responding" : "Connected");
function devices() {
 const list = (S.devices ?? []).map((d) => { const s = devState(d); return '<div class="lrow dev"><div><b>' + esc(d.name) + '</b><p>' + esc([TYPES[typeOf(d)].name, d.driver && KIND[d.driver], d.driver && typeOf(d) === "strand" && d.bulbs + " Bulbs", whereText(d.route)].filter(Boolean).join(", ")) + '</p></div><span class="dst' + (s === "Connected" ? " ok" : s === "Not Connected" ? "" : " bad") + '">' + s + '</span>'
  + (d.driver ? '<button class="btn" data-a="devtest" data-v="' + d.id + '">Test</button>' : '<button class="btn pri" data-a="devconn" data-v="' + d.id + '">Connect</button>') + '<button class="btn" data-a="devedit" data-v="' + d.id + '">Edit</button></div>'; }).join("");
 return houseSection() + '<section class="pwset"><div class="devh"><h2>Devices</h2><button class="btn' + (houseOwn ? " pri" : "") + '" data-a="devadd">Add A Light</button></div>' + (list ? '<p class="hint" style="margin:0 0 6px">Each light: add it, connect it, then test it.</p>' + list : '<p class="hint">No lights yet. Add your first one: name it and mark where it is on your house. You connect it to the app after that, whenever you are ready.</p>') + '</section>';
}
// dv: the light being added, edited or connected (dvMode "light" or "conn"); devFound: what Find Govee Lights saw; dvBack: the Edit window to go back to from Connect.
let dv = null, dvMode = "light", dvBack = null, devFound = null;
const dvDraw = () => (dvMode === "conn" ? connDlg() : devDlg());
/** The Govee lights Find saw: tap one to use its Device ID. Lights already added are marked. */
function devFoundList(d) {
 if (!devFound || devFound === "looking") return "";
 if (devFound.pretend) return '<p class="hint">The app is running with pretend lights only, so it did not look at the network.</p>';
 if (!devFound.list.length) return '<p class="hint">No Govee light answered. Check that LAN Control is on in the Govee Home app and that the light is on the same network as this app, then try again.</p>';
 return '<p>Found ' + devFound.list.length + (devFound.list.length === 1 ? " light" : " lights") + '. Tap one to use it:</p><div class="chips">' + devFound.list.map((f) => { const had = S.devices.find((x) => x.device?.toUpperCase() === f.device && x.id !== d.id); return '<button class="chip" data-a="devpick" data-v="' + esc(f.device) + '"' + press(d.device?.toUpperCase() === f.device) + (had ? " disabled" : "") + '>' + esc((f.model || "Govee") + " At " + f.ip) + (had ? " (" + esc(had.name) + ")" : "") + '</button>'; }).join("") + '</div>';
}
/** Step 1 (Add A Light) or Edit: what the light is and where it is. Connecting it is its own step (connDlg). */
function devDlg() {
 dvMode = "light";
 const d = dv, top = dlg.open ? dlg.scrollTop : 0, ty = typeOf(d);
 let b = (d.id ? "" : '<p class="hint" style="margin:0 0 14px">Step 1 of 3: what it is and where it is. Then you connect it so the app can control it, and test it. You can connect it later, too.</p>')
  + '<label><span class="lab">Name</span><input type="text" data-dv="name" maxlength="60" value="' + esc(d.name) + '" placeholder="' + (ty === "bulb" ? "Example: Porch Light" : "Example: Front Roofline") + '"></label>'
  + LAB("Light Type", '<div class="chips">' + Object.entries(TYPES).map(([k, t]) => '<button class="chip" data-a="devtype" data-v="' + k + '"' + press(ty === k) + '>' + esc(t.name) + '</button>').join("") + '</div><p class="hint">' + esc(TYPES[ty].help) + (d.id && d.typeWas && d.typeWas !== ty ? " Mark where it is again below." : "") + '</p>');
 if (d.id) {
  if (ty === "strand" && d.driver) b += '<label class="fld" style="display:block"><span class="lab">Bulbs</span><input type="number" inputmode="numeric" data-dv="bulbs" min="1" max="' + mostOf(d.driver) + '" step="1" value="' + esc(d.bulbs) + '"></label><p class="hint">' + (KINDS[d.driver]?.paint === "one" ? "This light shows one color at a time, so the number only sets how many bulbs are drawn on your house." : "The test kit's Count The Bulbs sets this for you. Change it only if you know the exact number (1 to " + mostOf(d.driver) + ").") + '</p>';
  b += LAB(ty === "bulb" ? "Where It Is" : "Where It Hangs", '<p class="hint" style="margin:0 0 10px">' + esc(whereText(d.route)) + '</p><button class="btn" data-a="devtrace">' + (d.route.length ? "Change" : "Mark It On Your House") + '</button>');
  b += LAB("Connection", d.driver ? '<p class="hint" style="margin:0 0 10px">Connected with ' + esc(KIND[d.driver]) + '.</p><button class="btn" data-a="devconnx">Change Connection</button>' : '<p class="hint" style="margin:0 0 10px">Not connected yet, so the app does not control it.</p><button class="btn pri" data-a="devconnx">Connect</button>');
  if (d.driver) b += '<button class="btn" style="width:100%;margin-top:22px" data-a="devtest" data-v="' + d.id + '">Test This Light</button>';
  b += '<button class="btn bad" style="width:100%;margin-top:22px" data-a="devdel">Remove Light</button>';
 }
 dialog(d.id ? "Edit " + (d.name || "Light") : "Add A Light", b, d.id ? "Save" : ty === "bulb" ? "Next: Where It Is" : "Next: Where It Hangs", devSave);
 dlg.scrollTop = top;
}
const devBody = (d) => ({ name: d.name, type: typeOf(d), driver: d.driver || null, bulbs: Number(d.bulbs) || 50, route: d.route, ...(d.driver ? Object.fromEntries(KINDS[d.driver].fields.map((f) => [f.key, d[f.key] ?? ""])) : {}) });
async function devSave() {
 const d = dv, name = (d.name ?? "").trim();
 if (!d.id) {
  // A new light: the name and type now, then where it is on the house. It is saved (not connected) at the end of that.
  const err = !name ? "Give the light a name." : S.devices.some((x) => x.name.toLowerCase() === name.toLowerCase()) ? "That name is already used. Type a different name." : "";
  if (err) { $("#derr").textContent = err; return false; }
  openTrace({ name, type: typeOf(d), route: [], fresh: true, back: () => devDlg(), done: async (route) => {
   const r = await inDlg("/api/device", { device: { ...devBody(d), name, route } }); if (!r) return;
   await poll(); if (screen === "settings") settings(); addedDlg(r.result.id);
  } });
  return false;
 }
 // TRACE-002: a new type needs its own place on the house (a strand's path is not a bulb's spot, and the other way round).
 if (d.typeWas && typeOf(d) !== d.typeWas && !d.route?.length) { $("#derr").textContent = "Mark where it is on your house first (Mark It On Your House), or change the type back."; return false; }
 const r = await inDlg("/api/device", { device: devBody(d), id: d.id }); if (!r) return false;
 toast("Saved " + name); if (screen === "settings") settings();
}
/** After step 1: the light is on the house, not connected yet. */
function addedDlg(id) {
 const d = S.devices.find((x) => x.id === id); if (!d) { dlg.close(); return; }
 dialog(d.name + " Is Added", '<p class="hint" style="margin:0 0 6px">Step 2 of 3: Connect</p><p>It is on your house drawing, marked Not Connected. Next, connect it so the app can control it: pick its brand (or WLED) and how to reach it on your network.</p><p class="hint">Not ready? Connect it any time from Settings > Devices.</p>'
  + '<div class="dact"><button class="btn" data-a="dclose">Later</button><button class="btn pri" data-a="devconn" data-v="' + id + '">Connect It Now</button></div>', "", null);
}
/** Step 2: Connect. How the app reaches the light: a brand, a generic controller (WLED), or a pretend light for trying the app. */
function connDlg() {
 dvMode = "conn";
 const d = dv, top = dlg.open ? dlg.scrollTop : 0, K = KINDS[d.driver], ty = typeOf(d);
 let b = (d.fresh ? '<p class="hint" style="margin:0 0 14px">Step 2 of 3: how the app reaches ' + esc(d.name) + ' on your network. Then you test it.</p>' : "")
  + Object.entries(GROUPS).map(([g, gn]) => { const ks = Object.entries(KINDS).filter(([, k]) => k.group === g); return ks.length ? '<p class="lab" style="margin-top:14px">' + gn + '</p><div class="chips">' + ks.map(([k, x]) => '<button class="chip" data-a="devdrv" data-v="' + k + '"' + press(d.driver === k) + '>' + esc(x.name) + '</button>').join("") + '</div>' : ""; }).join("");
 if (K) {
  b += '<p class="hint" style="margin-top:12px">' + esc(K.help) + '</p>';
  for (const f of K.fields) {
   const saved = f.secret && d["has" + f.key[0].toUpperCase() + f.key.slice(1)];
   if (f.choices) b += LAB(f.label, '<div class="chips">' + Object.entries(f.choices).map(([v, n]) => '<button class="chip" data-a="devfld" data-v="' + esc(f.key + "|" + v) + '"' + press(d[f.key] === v || (!d[f.key] && f.default === v)) + '>' + esc(n) + '</button>').join("") + '</div><p class="hint">' + esc(f.hint) + '</p>');
   else b += '<label class="fld" style="display:block"><span class="lab">' + esc(f.label) + '</span><input type="text" data-dv="' + f.key + '" maxlength="' + f.max + '" autocomplete="off" spellcheck="false" value="' + esc(d[f.key] ?? "") + '" placeholder="' + esc(saved ? "Saved. Type a new one to change it." : f.placeholder) + '"></label><p class="hint">' + esc(f.hint) + '</p>';
  }
  if (K.find) b += '<div class="tkstep"><button class="btn" data-a="devfind"' + (devFound === "looking" ? " disabled" : "") + '>' + (devFound === "looking" ? "Looking, About 5 Seconds..." : "Find Govee Lights On My Network") + '</button>' + devFoundList(d) + '</div>';
  if (ty === "strand" && !d.was) b += '<p class="hint" style="margin-top:14px">' + (K.paint === "one" ? "This light shows one color at a time." : "You do not need to know how many bulbs it has: the test kit counts them with you.") + '</p>';
 }
 dialog("Connect " + (d.name || "Light"), b + (dvBack ? '<div class="dact"><button class="btn" data-a="connback">Back</button><button class="btn pri" data-a="dok">Connect</button></div>' : ""), dvBack ? "" : "Connect", connSave);
 dlg.scrollTop = top;
}
async function connSave() {
 const d = dv; if (!d.driver) { $("#derr").textContent = "Pick how the app connects to it."; return false; }
 // TRACE-002: Connect saves the connection only. Unsaved changes in Edit (name, type, where it is, bulbs) are not committed here:
 // they stay in Edit, to be saved there (where a new type must have a new place first).
 const saved = S.devices.find((x) => x.id === d.id), body = saved ? { ...devBody(d), name: saved.name, type: typeOf(saved), route: saved.route, bulbs: saved.bulbs } : devBody(d);
 if (body.type === "strand" && +body.bulbs > mostOf(d.driver)) body.bulbs = mostOf(d.driver);
 const first = !d.was, r = await inDlg("/api/device", { device: body, id: d.id }); if (!r) return false;
 await poll(); if (screen === "settings") settings();
 toast("Connected " + d.name.trim());
 if (first) { testNextDlg(d.id); return false; }
 if (dvBack) { // back to Edit with its unsaved changes, and the connection as now saved
  const back = dvBack, now = S.devices.find((x) => x.id === d.id) ?? {}; dvBack = null;
  dv = { ...back, ...Object.fromEntries(Object.entries(now).filter(([k]) => !["name", "type", "route", "bulbs"].includes(k))), key: "" };
  devDlg(); return false;
 }
}
/** After step 2: test it now, or later. */
function testNextDlg(id) {
 const d = S.devices.find((x) => x.id === id); if (!d) { dlg.close(); return; }
 dialog(d.name + " Is Connected", '<p class="hint" style="margin:0 0 6px">Step 3 of 3: Test</p><p>The test kit shows simple patterns on the light while you watch it, ' + (typeOf(d) === "bulb" ? "to check that it turns on, dims and changes color." : "to check that it works, count its bulbs and find where bulb 1 is.") + '</p>'
  + '<div class="dact"><button class="btn" data-a="dclose">Later</button><button class="btn pri" data-a="devtest" data-v="' + id + '">Test It Now</button></div>', "", null);
}
document.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.id === "pcity") { ev.preventDefault(); A.locfind(); } });
document.addEventListener("input", (ev) => { const k = ev.target.dataset.dv; if (k && dv) dv[k] = ev.target.value; });
/** Location for After Sunset. People type "City, State"; the Pi looks it up and they pick the match. */
let placeHits = null, placeText = null, placeEdit = false; // the matches from the last lookup (or "looking"), what was typed for it, and whether a saved location is being changed
const placeFold = () => {
 const p = S.settings.place, where = p ? (p.name ? esc(p.name) : p.lat + ", " + p.lon) : "", on = mins(HD.startOf("sunset", ST.date)), sun = "Tonight's sunset: " + clock(on - HD.AFTER) + ".";
 const manual = '<details class="manual" style="margin-top:16px"><summary class="hint">No Internet On The Pi? Type Latitude And Longitude</summary><div class="f2" style="margin-top:10px"><label><span class="lab">Latitude</span><input type="number" id="plat" step="0.01" min="-90" max="90" value="' + (p?.lat ?? "") + '" placeholder="40.71"></label><label><span class="lab">Longitude</span><input type="number" id="plon" step="0.01" min="-180" max="180" value="' + (p?.lon ?? "") + '" placeholder="-74.01"></label></div><div class="chips" style="margin-top:14px"><button class="btn" data-a="locsave">Save Latitude And Longitude</button></div></details>';
 if (p && !placeEdit) return fold("place", "Location For Sunset", '<div class="placebox"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg><div><b>' + where + '</b><p>' + sun + " Lights set to After Sunset start at " + clock(on) + '.</p></div></div><div class="chips"><button class="btn pri" data-a="locedit">Change Location</button><button class="btn" data-a="locclear">Clear</button></div>' + manual);
 let b = '<p class="hint" style="margin:0 0 14px">' + (p ? "Now: " + where + ". Type the new city and state." : "Not set, so sunset is estimated from this Pi's time zone. Type your city and state for the right time.") + " " + sun + '</p>'
  + '<label><span class="lab">City And State</span><input type="text" id="pcity" maxlength="80" autocomplete="off" placeholder="Example: Springfield, Illinois" value="' + esc(placeText ?? "") + '"></label>'
  + '<div class="chips" style="margin-top:14px"><button class="btn pri" data-a="locfind"' + (placeHits === "looking" ? " disabled" : "") + '>' + (placeHits === "looking" ? "Looking..." : "Find") + '</button>' + (p ? '<button class="btn" data-a="loccancel">Cancel</button>' : "") + '</div>';
 if (Array.isArray(placeHits)) b += placeHits.length ? '<p class="hint" style="margin:14px 0 8px">' + (placeHits.length > 1 ? "Which One? Tap yours to save it." : "Tap it to save it.") + '</p><div class="chips" id="phits">' + placeHits.map((h, i) => '<button class="chip" data-a="locpick" data-v="' + i + '">' + esc(h.name) + '</button>').join("") + '</div>' : '<p class="hint" style="margin:14px 0 0">No places by that name. Check the spelling, or add the state.</p>';
 return fold("place", "Location For Sunset", b + manual);
};
function settings() {
 const row = (t, p, a, b, off) => '<div class="lrow"><div><b>' + t + '</b><p>' + p + '</p></div><button class="btn" data-a="' + a + '"' + (off ? " disabled" : "") + '>' + b + '</button></div>';
 const tab = (v, n) => '<button class="chip" data-a="settab" data-v="' + v + '"' + press(setTab === v) + '>' + n + '</button>';
 const general = '<div class="folds">'
 + '<details class="fold outs" data-fold="outs"' + (openParts.has("outs") ? " open" : "") + '><summary><h2>Lights That Stopped Responding <span id="outn" class="cnt"></span></h2><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary><div id="outs"></div></details>'
 + placeFold() + fold("backup", "Backup", row("Download A Copy", "Saves your themes, groups, schedules and lights to this device. Wi-Fi light Local Keys are left out. The app also keeps 30 days of its own backups on the Pi.", "backup", "Download Backup"))
 + fold("password", "Password", row("Change Password", "Logs out every other device.", "pwchange", "Change Password") + row("This Device", "Asks for the password next time.", "pwout", "Log Out This Device") + row("All Devices", "Logs out this device and every other one.", "pwall", "Log Out All Devices"))
 + fold("color", "Button Color", '<p class="hint" style="margin:0 0 16px">Used for buttons, switches, sliders and whatever is selected. It saves as soon as you pick it.</p><div class="swatches">' + Object.entries(COLORS).map(([n, c]) => '<button data-a="acolor" data-v="' + c + '" style="--c:' + c + '"' + press(c === appColor) + '><i></i>' + n + '</button>').join("") + '</div><label class="own"><input type="color" data-i="acol" value="' + appColor + '">Pick Any Color</label><div class="demo" aria-hidden="true"><span class="btn pri" style="display:grid;place-items:center">Button</span><span class="chip" aria-pressed="true" style="display:grid;place-items:center">Selected</span><span class="sw" aria-checked="true"><span>On</span><i></i></span><input type="range" tabindex="-1" data-r="demo" min="0" max="100" value="60" style="--v:60%"></div>') + '</div>';
 $("#settings").innerHTML = '<div class="setp"><div class="head"><h1>Settings</h1></div><div class="chips settabs">' + tab("general", "General") + tab("devices", "Devices") + '</div>'
 + (setTab === "general" ? general : devices()) + '</div>';
 document.querySelectorAll("[data-fold]").forEach((d) => d.addEventListener("toggle", () => d.open ? openParts.add(d.dataset.fold) : openParts.delete(d.dataset.fold)));
 if (setTab === "general") outList(); else houseThumb();
}
async function outList() {
 const r = await ask("/api/outages"), box = $("#outs"); if (!r.ok || !box) return;
 $("#outn").textContent = r.list.length ? "(" + r.list.length + ")" : "(None)";
 const long = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + " Min" : Math.floor(m / 60) + " Hr" + (m % 60 ? " " + m % 60 + " Min" : ""); };
 box.innerHTML = (r.list.map((o) => '<div class="out-row"><b>' + LN[o.light] + '</b><span>' + (o.until ? when(o.since) + " For " + long(o.until - o.since) : "Since " + when(o.since)) + '</span></div>').join("") || '<p class="hint">None In The Last 30 Days</p>')
 + (r.list.some((o) => o.until) ? '<div style="margin-top:14px"><button class="btn" data-a="outclear">Clear List</button></div>' : "")
 + (r.pretend?.length ? '<p class="hint" style="margin-top:20px">Pretend lights only: unplug one to see the alert. It must be playing, and the alert takes about 30 seconds.</p><div class="chips" style="margin-top:10px">' + r.pretend.map((l) => '<button class="chip" data-a="unplug" data-v="' + l + '"' + press(r.failing.includes(l)) + '>' + (r.failing.includes(l) ? "Plug In " : "Unplug ") + esc(LN[l]) + '</button>').join("") + '</div>' : "");
}
function markColor() { document.querySelectorAll("[data-a=acolor]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.v === appColor)); const x = document.querySelector("[data-i=acol]"); if (x) x.value = appColor; }
async function saveColor(c) { clearTimeout(picking); picking = 0; const r = await act("/api/settings", { buttonColor: c }); if (!r.ok) { setColor(S.settings.buttonColor); markColor(); } }

// ---------- Login ----------
const pwf=(id,l,ac)=>'<label class="pw"><span class="lab">'+l+'</span><span><input type="password" id="'+id+'" autocomplete="'+ac+'" maxlength="200"><button type="button" data-a="pwshow" data-v="'+id+'" aria-label="Show '+l+'">Show</button></span></label>';
const pwErr=(a,b)=>a.length<8?"Use at least 8 characters.":a!==b?"The two passwords do not match.":"";
function login() { $("#lgform").innerHTML = '<h1>' + (first ? "Create Your Password" : "Welcome Home") + '</h1><p class="hint">' + (first ? "This is the only password for the app. Choose one you do not use anywhere else." : "Enter the password once and this device stays logged in.") + '</p>' + (first ? '<label class="pw"><span class="lab">Setup Code</span><span><input type="text" id="pc" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="20" placeholder="ABCD-EFGH"></span></label><p class="hint" style="margin:-6px 0 18px;font-size:14px">The install script showed it. To see it again, run this on the Pi, in the pi-house-lights folder: cat data/app/setup-code.txt</p>' + pwf("p1", "New Password", "new-password") + pwf("p2", "Type It Again", "new-password") : pwf("p1", "Password", "current-password")) + '<p class="err" id="lgerr" role="alert"></p><button class="btn pri" type="submit">' + (first ? "Create Password" : "Log In") + '</button>' + (first ? "" : '<p class="hint" style="margin:18px 0 0;font-size:14px">Forgot it? It can be reset from the Pi. Your themes and schedules stay.</p>'); }
$("#lgform").onsubmit = async (ev) => {
 ev.preventDefault(); const a = $("#p1").value, b = $("#lgform .pri"), e = (m) => { const p = $("#lgerr"); if (p) p.textContent = m; };
 if (b.disabled) return; if (first) { const m = !$("#pc").value.trim() ? "Enter the setup code." : pwErr(a, $("#p2").value); if (m) return e(m); } else if (!a) return e("Enter the password.");
 b.disabled = true; const r = await ask(first ? "/api/create" : "/api/login", first ? { password: a, code: $("#pc").value } : { password: a }); b.disabled = false;
 if (!r.ok) { if (r.code === "EXISTS" || r.code === "NONE") { first = r.code === "NONE"; login(); } else if (!first && r.code !== "DOWN") $("#p1").value = ""; return e(r.error); }
 const made = first; first = false; $("#lgform").innerHTML = ""; await enter(); toast(made ? "Password Created" : "Logged In");
};
Object.assign(A, {
 pwshow:(v,b)=>{const x=$("#"+v),s=x.type==="password";x.type=s?"text":"password";b.textContent=s?"Hide":"Show";b.setAttribute("aria-label",b.getAttribute("aria-label").replace(/^\w+/,s?"Hide":"Show"))},
 pwout: async () => { const r = await act("/api/logout"); if (r.ok) loggedOut(); },
 pwall: () => dialog("Log Out All Devices?", "<p>Every phone and computer will need the password again, including this one. The lights keep following their schedules.</p>", "Log Out All", async () => { if (!await inDlg("/api/logout-all", {})) return false; loggedOut(); }, true),
 pwchange: () => dialog("Change Password", pwf("c0", "Current Password", "current-password") + pwf("c1", "New Password", "new-password") + pwf("c2", "Type It Again", "new-password"), "Save", async () => { const m = !$("#c0").value ? "Enter the current password." : pwErr($("#c1").value, $("#c2").value); if (m) { $("#derr").textContent = m; return false; } if (!await inDlg("/api/password", { current: $("#c0").value, next: $("#c1").value })) return false; toast("Password Changed"); }),
 acolor: (v) => { setColor(v); markColor(); return saveColor(v); },
 unplug: async (v, b) => { const r = await act("/api/pretend", { id: v, fail: b.getAttribute("aria-pressed") !== "true" }); if (r.ok) outList(); },
 devfind: async () => { devFound = "looking"; dvDraw(); const r = await act("/api/devices/find"); devFound = r.ok ? r.result : null; if (dv && dlg.open) dvDraw(); },
 devpick: (v) => { dv.device = v; dvDraw(); },
 houseup: () => houseUpload(),
 housedown: async () => { const r = await fetch("/house.json"); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([await r.text()], { type: "application/json" })); a.download = "house.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); },
 housecopy: () => { const x = $("#hptext"); x.focus(); x.select(); let ok = false; try { ok = document.execCommand("copy"); } catch { /* old browsers */ } if (navigator.clipboard && isSecureContext) navigator.clipboard.writeText(houseText).then(() => toast("Copied"), () => {}); else toast(ok ? "Copied" : "Select the text and copy it"); },
 setuphide: async () => { const r = await act("/api/settings", { setup: { hidden: true } }); if (r.ok) toast("Hidden. Settings > Devices has everything in it."); },
 setupadd: () => { A.godev(); A.devadd(); },
 devconn: (v) => { const d = S.devices.find((x) => x.id === v); if (!d) return; devFound = null; dvBack = null; dv = { device: "", host: "", key: "", version: "3.3", ...structuredClone(d), was: d.driver || null, fresh: !d.driver }; connDlg(); },
 devconnx: () => { devFound = null; dvBack = dv; dv = { device: "", host: "", key: "", version: "3.3", ...structuredClone(dv), was: S.devices.find((x) => x.id === dv.id)?.driver || null }; dv.fresh = !dv.was; connDlg(); },
 connback: () => { dv = dvBack; dvBack = null; devFound = null; devDlg(); },
 devtype: (v) => { if (typeOf(dv) === v) return; dv.typeWas ??= typeOf(dv); dv.type = v; if (dv.id) dv.route = v === dv.typeWas ? S.devices.find((x) => x.id === dv.id)?.route ?? [] : []; devDlg(); },
 gotown: () => { setTab = "general"; try { localStorage.setItem("lights-settab", "general"); } catch { /* private window */ } openParts.add("place"); leaveTo("settings"); },
 devadd: () => {
  if (!houseOwn) { needHouse = true; dialog("Upload Your House First", '<p class="hint" style="margin:0 0 14px">Each light is traced on your house drawing, so the app needs your house.json first. Make it with your AI: see Draw Your House in the instructions.</p><div class="chips"><button class="btn pri" data-a="houseup">Upload House</button></div>'); return; }
  devFound = null; dvBack = null; dv = { name: "", type: "strand", driver: null, bulbs: 50, route: [] }; devDlg();
 },
 devedit: (v) => { devFound = null; dvBack = null; const d = S.devices.find((x) => x.id === v); if (!d) return; dv = { device: "", host: "", key: "", version: "3.3", ...structuredClone(d) }; devDlg(); },
 devdrv: (v) => { dv.driver = v; devFound = null; dvDraw(); },
 devfld: (v) => { const i = v.indexOf("|"); dv[v.slice(0, i)] = v.slice(i + 1); dvDraw(); },
 devtrace: () => openTrace({ name: dv.name.trim() || "The Light", type: typeOf(dv), route: dv.route, skip: dv.id, done: (route) => { dv.route = route; devDlg(); }, back: () => devDlg() }),
 devdel: () => { const d = dv; dialog("Remove " + d.name + "?", "<p>It is turned off and taken out of every theme and schedule. Your themes and schedules stay.</p>", "Remove", async () => { if (!await inDlg("/api/device/delete", { id: d.id })) return false; toast("Removed " + d.name); if (screen === "settings") settings(); }, true); },
 godev: () => { setTab = "devices"; try { localStorage.setItem("lights-settab", "devices"); } catch { /* private window */ } if (screen === "settings") settings(); else leaveTo("settings"); },
 locfind: async () => { const text = $("#pcity").value.trim(); if (!text) { toast("Type Your City And State"); return; } placeHits = "looking"; placeText = text; settings(); const r = await act("/api/place/find", { text }); placeHits = r.ok ? r.result.list : null; if (screen === "settings") settings(); },
 locpick: async (v) => { const h = Array.isArray(placeHits) && placeHits[+v]; if (!h) return; const r = await act("/api/settings", { place: h }); if (r.ok) { placeHits = placeText = null; placeEdit = false; toast("Location Saved: " + h.name); settings(); } },
 locedit: () => { placeEdit = true; placeHits = placeText = null; settings(); $("#pcity")?.focus(); },
 loccancel: () => { placeEdit = false; placeHits = placeText = null; settings(); },
 locsave: async () => { const r = await act("/api/settings", { place: { lat: $("#plat").value === "" ? NaN : +$("#plat").value, lon: $("#plon").value === "" ? NaN : +$("#plon").value } }); if (r.ok) { placeHits = placeText = null; placeEdit = false; toast("Location Saved"); settings(); } },
 locclear: async () => { const r = await act("/api/settings", { place: null }); if (r.ok) { placeHits = placeText = null; placeEdit = false; toast("Location Cleared"); settings(); } },
 settab: (v) => { setTab = v; try { localStorage.setItem("lights-settab", v); } catch { /* private window */ } settings(); },
 backup: () => { const a = document.createElement("a"); a.href = "/api/backup"; a.download = ""; a.click(); },
});
// ---------- Where It Hangs: mark a light on the house drawing ----------
// First: which side of the house it starts on (a single bulb: which side it is on). Then tap along where it hangs, one side at a time.
// A "leg" is the taps on one side. Go To Next Side starts a new leg on any side: around a corner, or hidden through an attic or a wall.
// The app never guesses which side, or where it comes out. A single bulb is one tap (tap again or drag to move it).
// Saved as the light's route: [side, x1, y1, x2, y2] for each two taps in a row, in the order the strand runs from bulb 1 (a bulb: one spot).
let trc = null; // { name, type, legs: [{ view, pts: [[x, y]] }] (none yet: the side question), look: the side shown, picking, skip: the light's id, fresh, done(route), back() }
const r1 = (v) => Math.round(v * 10) / 10, TRC = ["#5fa8ff", "#ff7ab8", "#4fd67a", "#b48cff", "#ffd45e", "#45d6c8"];
const { legsOf, routeOf } = E;
const sideName = (id) => HOUSE.views.find((x) => x.id === id)?.name ?? id;
const sidesOf = (route) => legsOf(route).map((L) => sideName(L.view)).filter((n, i, a) => n !== a[i - 1]);
const whereText = (route) => (route.length ? sidesOf(route).join(" → ") : "Not On The House Yet");
const trLeg = () => trc.legs[trc.legs.length - 1];
function openTrace(o) {
 trc = { name: o.name, type: o.type === "bulb" ? "bulb" : "strand", was: o.route ?? [], legs: legsOf(o.route ?? []), skip: o.skip ?? null, fresh: !!o.fresh, done: o.done, back: o.back ?? null, picking: false };
 if (trc.type === "bulb") trc.legs = trc.legs.slice(0, 1).map((L) => ({ view: L.view, pts: L.pts.slice(0, 1) }));
 trc.look = trc.legs.length ? trLeg().view : null; traceDlg();
}
function traceDlg() {
 const t = trc, bulb = t.type === "bulb", top = dlg.open ? dlg.scrollTop : 0, step = t.fresh ? '<p class="hint" style="margin:0 0 6px">Add A Light · Step 1 of 3 · ' + (bulb ? "Where It Is" : "Where It Hangs") + '</p>' : "";
 const foot = (save) => '<div class="dact"><button class="btn" data-a="trcancel">' + (t.back ? "Back" : "Cancel") + '</button>' + (save ? '<button class="btn pri" data-a="trsave">' + (t.fresh ? "Add Light" : "Done") + "</button>" : "") + "</div>";
 if (!t.legs.length) {
  // The side question: a small drawing of each side to pick from.
  const b = step + '<p class="trmsg"><b>' + (bulb ? "Which side of the house is " + esc(t.name) + " on?" : "Which side of the house does " + esc(t.name) + " start on?") + '</b>' + (bulb ? "" : " Pick the side where bulb 1 is, usually the end with the plug.") + '</p>'
   + '<div class="trsides">' + VIEWS.map(([id, n]) => '<button class="trpick" data-a="trstart" data-v="' + esc(id) + '"><canvas data-side="' + esc(id) + '" aria-hidden="true"></canvas><span>' + esc(n) + '</span></button>').join("") + '</div>' + foot(false);
  dialog(t.fresh ? (bulb ? "Where Is It?" : "Where Does It Hang?") : (bulb ? "Where " : "Where ") + t.name + (bulb ? " Is" : " Hangs"), b, "", null);
  dlg.classList.add("trdlg"); dlg.scrollTop = top;
  dlg.querySelectorAll("canvas[data-side]").forEach((cv) => { const W = cv.clientWidth, H = cv.clientHeight, dpr = Math.min(2, devicePixelRatio || 1); if (!W) return; cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.getContext("2d").drawImage(scene(W, H, dpr, cv.dataset.side, t.skip), 0, 0); });
  return;
 }
 const L = trLeg(), taps = t.legs.reduce((n, x) => n + x.pts.length, 0); t.look = L.view;
 const msg = bulb ? (L.pts.length ? "Tap again or drag the dot to move it." : "Tap where " + esc(t.name) + " is.")
  : !L.pts.length && t.legs.length === 1 ? "Tap where " + esc(t.name) + " starts: bulb 1."
  : !L.pts.length ? "Tap where it shows up on the " + esc(sideName(L.view)) + "."
  : "Tap along where it hangs, as many spots as you need. Drag a dot to move it. Taps snap to the roof edges and corners." + (VIEWS.length > 1 ? " When it goes around a corner (or through the attic), tap Go To Next Side." : "");
 const route = t.legs.map((x) => esc(sideName(x.view)) + " · " + x.pts.length + (x.pts.length === 1 ? " tap" : " taps")).join(" → ");
 const next = VIEWS.filter(([id]) => id !== L.view);
 const tools = bulb
  ? '<div class="chips">' + (VIEWS.length > 1 ? '<button class="btn" data-a="trclear">Pick A Different Side</button>' : "") + "</div>"
  : t.picking
  ? '<div class="tkstep"><p><b>Where does it go from here?</b> Around a corner, or hidden through an attic or a wall: pick the side where you see it next.</p><div class="chips">' + next.map(([id, n]) => '<button class="btn" data-a="trside" data-v="' + esc(id) + '">' + esc(n) + "</button>").join("") + '</div><button class="lnk" data-a="trpickx">Cancel, Keep Tapping Here</button></div>'
  : '<div class="chips"><button class="btn" data-a="trundo">' + (taps || t.legs.length > 1 ? "Undo Last Tap" : "Pick A Different Side") + '</button><button class="btn" data-a="trclear"' + (taps ? "" : " disabled") + '>Start Over</button>' + (next.length ? '<button class="btn" data-a="trnext"' + (L.pts.length ? "" : " disabled") + ">Go To Next Side</button>" : "") + "</div>";
 const b = step + '<p class="trside-now">' + (bulb ? "On The " : "Now On The ") + '<b>' + esc(sideName(L.view)) + '</b></p><p class="trmsg">' + msg + "</p>"
  + '<div class="trbox"><canvas id="trcv" role="img" aria-label="Your house drawing. Tap where the light is."></canvas></div>'
  + (bulb ? "" : '<p class="hint trroute">' + route + "</p>") + tools + foot(true);
 dialog(t.fresh ? (bulb ? "Where Is It?" : "Where Does It Hang?") : "Where " + t.name + (bulb ? " Is" : " Hangs"), b, "", null);
 dlg.classList.add("trdlg"); dlg.scrollTop = top;
 const cv = $("#trcv"); let ptr = null;
 cv.onpointerdown = (e) => {
  if (trc.picking) return;
  const p = trAt(e), hit = trLeg().pts.findIndex(([a, c]) => Math.hypot(a - p.x, c - p.y) < 18 * p.k);
  ptr = { hit, x: e.clientX, y: e.clientY, moved: false }; cv.setPointerCapture(e.pointerId); e.preventDefault();
 };
 cv.onpointermove = (e) => { if (!ptr || ptr.hit < 0) return; if (!ptr.moved && Math.hypot(e.clientX - ptr.x, e.clientY - ptr.y) < 5) return; ptr.moved = true; trLeg().pts[ptr.hit] = trSnap(trAt(e)); trPaint(); };
 cv.onpointerup = (e) => { if (!ptr) return; const p = ptr; ptr = null; if (p.hit < 0 && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 10) { const q = trSnap(trAt(e)); if (bulb) trLeg().pts = [q]; else trLeg().pts.push(q); } traceDlg(); };
 cv.onpointercancel = () => { ptr = null; };
 trPaint();
}
/** Where a tap lands on the drawing (the same placing as the Home page's house). k: one screen pixel in drawing units. */
function trAt(e) { const r = $("#trcv").getBoundingClientRect(), v = place(r.width, r.height); return { x: (e.clientX - r.left - v.ox) / v.s, y: (e.clientY - r.top - v.oy) / v.s, k: 1 / v.s }; }
/** A tap near a corner of the drawing (or a point of another light) lands exactly on it; near a roof or wall edge, exactly on the edge.
 *  So lines follow the roof without having to tap perfectly. */
function trSnap(p) {
 const shapes = HOUSE.views.find((q) => q.id === trc.look)?.shapes ?? [], c = []; for (const [, sh] of shapes) c.push(...pts(sh));
 for (const d of S.devices ?? []) if (d.id !== trc.skip) for (const [a, x1, y1, x2, y2] of d.route) if (a === trc.look) c.push([x1, y1], [x2, y2]);
 let best = null, bd = 14 * p.k; for (const q of c) { const dd = Math.hypot(q[0] - p.x, q[1] - p.y); if (dd < bd) { bd = dd; best = q; } }
 if (!best) { bd = 10 * p.k; for (const [kind, sh] of shapes) { if (!"rwblt".includes(kind)) continue; const q = pts(sh); q.forEach((a, i) => { const b = q[(i + 1) % q.length], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy; if (!L2) return; const t = Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / L2)), e = [a[0] + t * dx, a[1] + t * dy], dd = Math.hypot(e[0] - p.x, e[1] - p.y); if (dd < bd) { bd = dd; best = e; } }); } }
 const [x, y] = best ?? [p.x, p.y]; return [r1(Math.min(950, Math.max(-50, x))), r1(Math.min(440, Math.max(0, y)))];
}
function trPaint() {
 const cv = $("#trcv"); if (!cv || !trc) return; const W = cv.clientWidth, H = cv.clientHeight, dpr = Math.min(2, devicePixelRatio || 1); if (!W) return;
 cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); const x = cv.getContext("2d"), v = place(W, H), k = 1 / v.s;
 x.drawImage(scene(W, H, dpr, trc.look, trc.skip), 0, 0);
 x.setTransform(dpr * v.s, 0, 0, dpr * v.s, v.ox * dpr, v.oy * dpr); x.lineCap = x.lineJoin = "round";
 (S.devices ?? []).forEach((d, i) => { if (d.id === trc.skip) return; x.globalAlpha = .5; if (d.type === "bulb") { for (const [a, x1, y1] of d.route) if (a === trc.look) { x.fillStyle = TRC[i % TRC.length]; x.beginPath(); x.arc(x1, y1, 8 * k, 0, 7); x.fill(); } return; } x.strokeStyle = TRC[i % TRC.length]; x.lineWidth = 4 * k; x.beginPath(); for (const [a, x1, y1, x2, y2] of d.route) if (a === trc.look) { x.moveTo(x1, y1); x.lineTo(x2, y2); } x.stroke(); });
 x.globalAlpha = 1;
 const me = "#ffb02e", tag = (t, a, c, col) => { x.font = "600 " + 13 * k + "px system-ui, sans-serif"; x.textAlign = "center"; x.lineWidth = 4 * k; x.strokeStyle = "#08111c"; x.strokeText(t, a, c - 16 * k); x.fillStyle = col; x.fillText(t, a, c - 16 * k); };
 trc.legs.forEach((L, li) => {
  if (L.view !== trc.look) return; const last = li === trc.legs.length - 1;
  x.strokeStyle = me; x.lineWidth = 5 * k; x.beginPath(); L.pts.forEach(([a, c], i) => (i ? x.lineTo(a, c) : x.moveTo(a, c))); x.stroke();
  L.pts.forEach(([a, c], i) => {
   if (trc.type === "bulb") { x.beginPath(); x.arc(a, c, 11 * k, 0, 7); x.fillStyle = "#ffd27a"; x.fill(); x.lineWidth = 3.5 * k; x.strokeStyle = "#ffffff"; x.stroke(); tag(trc.name, a, c, "#ffd27a"); return; }
   const first = li === 0 && i === 0, end = last && i === L.pts.length - 1 && !first;
   x.beginPath(); x.arc(a, c, (first || end ? 9 : 7) * k, 0, 7); x.fillStyle = end ? me : "#11151c"; x.fill(); x.lineWidth = 3.5 * k; x.strokeStyle = first ? "#22c55e" : end ? "#ffffff" : me; x.stroke();
   if (first) tag("Start", a, c, "#86efac"); else if (i === 0) tag("From " + sideName(trc.legs[li - 1].view), a, c, "#fcd34d");
  });
 });
}
addEventListener("resize", () => { if (dlg.open && dlg.classList.contains("trdlg")) trPaint(); });
Object.assign(A, {
 trstart: (v) => { trc.legs = [{ view: v, pts: [] }]; trc.look = v; trc.picking = false; traceDlg(); },
 trundo: () => { const L = trLeg(); if (L.pts.length) L.pts.pop(); else trc.legs.pop(); trc.look = trc.legs.length ? trLeg().view : null; trc.picking = false; traceDlg(); },
 trclear: () => { trc.legs = []; trc.look = null; trc.picking = false; traceDlg(); },
 trnext: () => { trc.picking = true; traceDlg(); },
 trpickx: () => { trc.picking = false; traceDlg(); },
 trside: (v) => { trc.legs.push({ view: v, pts: [] }); trc.look = v; trc.picking = false; traceDlg(); },
 trcancel: () => { const t = trc; trc = null; if (t?.back) t.back(); else dlg.close(); },
 trsave: async (v, b) => { const route = E.keepCounts(routeOf(trc.legs), trc.was); if (!route.length) { $("#derr").textContent = trc.type === "bulb" ? "Tap where the bulb is first." : "Tap where the light hangs first."; return; } b.disabled = true; try { await trc.done(route); } finally { b.disabled = false; } },
});
// ---------- Add A Light test kit (Settings > Devices > Test) ----------
// The app shows a pattern on one light; the person watches it and answers. Answers are saved and can be copied for any AI.
let TK = null, TR = {}, tkId = null, tkOpen = "basics", tkText = "";
const YN = { yes: "Yes", no: "No" };
const TKT = [
 { id: "basics", name: "Basics", what: "On, off, brightness and one color for the whole strand.", steps: [
  { p: "on", b: "Turn On", k: "on", q: "Did it turn on?" }, { p: "dim", b: "Dim", k: "dim", q: "Did it get dim?" }, { p: "bright", b: "Full Brightness", k: "bright", q: "Did it get bright again?" },
  { p: "color", b: "All Red", o: { color: "#ff0000" }, k: "red", q: "Is the whole strand red?" }, { p: "off", b: "Turn Off", k: "off", q: "Did it turn off?" }] },
 { id: "scenes", name: "Built-In Scenes", what: "Some lights have scenes of their own. This starts the Rainbow scene, if the light knows it.", steps: [{ p: "scene", b: "Start Rainbow Scene", o: { code: 22 }, k: "plays", q: "Did a moving scene start?" }] },
 { id: "sections", name: "Sections", what: "Many lights are split into sections. This lights only section 1, in green.", steps: [
  { p: "section", b: "Light Section 1", o: { section: 1 }, k: "bulbs", q: "How many bulbs are lit?", a: "num" }, { k: "where", q: "Where are they? For example: by the front door, behind the garage.", a: "text" }] },
 { id: "detail", name: "Single Bulbs", what: "Sends red and blue color points. Start at 20, then go higher until every bulb has its own color (red, blue, red, blue).", detail: true },
 { id: "count", name: "Count The Bulbs", what: "Lights the strand in groups of 5: red, blue, red and so on. Count the groups.", count: true, steps: [
  { p: "groups", b: "Show Groups Of 5", k: "groups", q: "How many full groups of 5?", a: "num" }, { k: "rest", q: "How many bulbs in the last, shorter group? 0 if there is none.", a: "num" }, { k: "dark", q: "Are any bulbs past the end left dark or a different color?", a: "yn" }] },
 { id: "ends", name: "Which End Is Bulb 1", what: "Lights the first 5 bulbs in green, then only the last bulb in white.", steps: [
  { p: "first", b: "Light The First 5", k: "start", q: "Where are the green bulbs?", a: "text" }, { p: "last", b: "Light The Last Bulb", k: "last", q: "Is the white bulb at the far end of the strand?" }] },
 { id: "motion", name: "Moving Lights", what: "Runs a fast chase for up to 10 minutes. Watch it for a minute or two.", steps: [{ p: "motion", b: "Start Chase", k: "looks", q: "How does it look?", a: { smooth: "Smooth", flicker: "Some Flicker", jumpy: "Jumpy Or Late" } }] },
 { id: "long", name: "Long Run", what: "Leaves a slow chase on for an hour. Check on it now and then.", steps: [{ p: "long", b: "Start The One Hour Run", k: "stayed", q: "Did it keep going the whole time, with no dropouts?" }] },
 { id: "place", name: "Place It On The House", what: "Trace where it hangs on your house drawing, then check that bulb 1 is where the drawing starts.", place: true },
 { id: "pair", name: "Two Strands Together", what: "For two strands that start in the same place or meet each other: lights the first 5 bulbs of both, then the last 5 of both.", pair: true },
];
/** The tests for this light. A single bulb: Basics, Long Run and where it is. Two Strands Together: only with another connected strand. */
const tkList = () => { const bulb = tkDev()?.type === "bulb"; return TKT.filter((t) => (bulb ? ["basics", "long", "place"].includes(t.id) : !t.pair || S.devices.filter((x) => x.type !== "bulb" && x.driver).length > 1)); };
let tkWith = null;
const tkDev = () => S.devices.find((d) => d.id === tkId);
const tkAns = (t, k) => TR[tkId]?.[t]?.[k];
const tkDone = (t) => { const r = TR[tkId]?.[t.id] ?? {}; return t.pair ? r.starts != null && r.ends != null : t.detail ? Object.keys(r).some((k) => k.startsWith("cover-")) : t.place ? r.start != null : (t.steps ?? []).every((s) => r[s.k] != null); };
const sideOf = (part) => { const v = HOUSE.views.find((x) => x.id === part[0])?.name ?? part[0], x = part[1]; return (x < 330 ? "the left end of the " : x > 570 ? "the right end of the " : "the middle of the ") + v; };
const flip = (route) => route.slice().reverse().map(([v, a, b, c, d, n]) => (n == null ? [v, c, d, a, b] : [v, c, d, a, b, n]));
function tkStep(t, s) {
 const show = s.p ? '<button class="btn" data-a="tkshow" data-v="' + s.p + '"' + (s.o ? " data-o='" + esc(JSON.stringify(s.o)) + "'" : "") + ">" + s.b + "</button>" : "", v = tkAns(t.id, s.k), key = t.id + "|" + s.k;
 const ans = !s.a || s.a === "yn" ? '<div class="chips">' + btns(YN, v, "tkans", "chip").replaceAll('data-v="', 'data-v="' + key + "|") + "</div>"
  : typeof s.a === "object" ? '<div class="chips">' + btns(s.a, v, "tkans", "chip").replaceAll('data-v="', 'data-v="' + key + "|") + "</div>"
  : '<input type="' + (s.a === "num" ? "number" : "text") + '" data-tk="' + key + '" value="' + esc(v ?? "") + '"' + (s.a === "num" ? ' min="0" max="2000" inputmode="numeric" style="max-width:140px"' : ' maxlength="200"') + ">";
 return '<div class="tkstep">' + show + '<p>' + s.q + "</p>" + ans + "</div>";
}
function tkBody(t) {
 const d = tkDev();
 if (t.detail) {
  const r = TR[tkId]?.detail ?? {}, seen = Object.keys(r).filter((k) => k.startsWith("cover-")).map((k) => +k.slice(6)).sort((a, b) => a - b), n = TK?.light === tkId && TK.pattern === "points" ? TK.n : null;
  return '<div class="tkstep"><div class="chips">' + [20, 40, 60, 80, 100, 120].map((x) => '<button class="chip" data-a="tkpts" data-v="' + x + '"' + press(n === x) + ">" + x + " Points</button>").join("") + '</div><p>Or any number from 2 to 120:</p><div class="row2"><input type="number" id="tkn" min="2" max="120" value="' + (n ?? 30) + '" style="max-width:120px"><button class="btn" data-a="tkptsn">Show</button></div></div>'
   + (n ? '<div class="tkstep"><p>' + n + " points are showing. How many bulbs in a row does each color cover? 1 means every bulb alternates.</p>" + '<input type="number" data-tk="detail|cover-' + n + '" min="1" max="200" value="' + esc(r["cover-" + n] ?? "") + '" style="max-width:140px"></div>' : "")
   + (seen.length ? '<p class="hint">So far: ' + seen.map((x) => x + " points = " + r["cover-" + x] + (r["cover-" + x] == 1 ? " bulb each" : " bulbs each")).join(", ") + ".</p>" : "");
 }
 if (t.pair) {
  const others = S.devices.filter((x) => x.id !== tkId); if (!others.some((x) => x.id === tkWith)) tkWith = others[0]?.id ?? null;
  const o = esc(JSON.stringify({ with: tkWith })), yn = (k) => '<div class="chips">' + btns(YN, tkAns("pair", k), "tkans", "chip").replaceAll('data-v="', 'data-v="pair|' + k + "|") + "</div>";
  return '<div class="tkstep"><p>The other strand:</p><div class="chips">' + others.map((x) => '<button class="chip" data-a="tkwith" data-v="' + x.id + '"' + press(x.id === tkWith) + ">" + esc(x.name) + "</button>").join("") + "</div></div>"
   + '<div class="tkstep"><button class="btn" data-a="tkshow" data-v="pair-first" data-o=\'' + o + '\'>Light Both Starts</button><p>Are both starts where you expected? For two strands from the front door, both should be by the door.</p>' + yn("starts") + "</div>"
   + '<div class="tkstep"><button class="btn" data-a="tkshow" data-v="pair-last" data-o=\'' + o + '\'>Light Both Ends</button><p>Do the two ends meet where you expected?</p>' + yn("ends") + "</div>";
 }
 if (t.place && d.type === "bulb") return '<div class="tkstep"><p>' + (d.route.length ? "On the drawing it is on the " + esc(whereText(d.route)) + "." : "Not on your house drawing yet.") + '</p><button class="btn" data-a="tktrace">' + (d.route.length ? "Change Where It Is" : "Mark It On Your House") + "</button></div>"
   + (d.route.length ? '<div class="tkstep"><p>Is the bulb where the drawing shows it?</p><div class="chips">' + btns(YN, tkAns("place", "start"), "tkans", "chip").replaceAll('data-v="', 'data-v="place|start|') + "</div></div>" : "");
 if (t.place) {
  const start = d.route.length ? sideOf(d.route[0]) : "";
  return '<div class="tkstep"><p>' + (d.route.length ? "Hangs on: " + esc(whereText(d.route)) + "." : "Not on your house drawing yet.") + '</p><button class="btn" data-a="tktrace">' + (d.route.length ? "Change Where It Hangs" : "Trace Where It Hangs") + "</button></div>"
   + (d.route.length ? '<div class="tkstep"><p>On the drawing, bulb 1 starts at ' + esc(start) + '.</p><div class="chips"><button class="btn" data-a="tkshow" data-v="first">Light The First 5</button><button class="btn" data-a="tkflip">Flip Direction</button></div><p>Are the green bulbs at ' + esc(start) + "?</p>" + '<div class="chips">' + btns(YN, tkAns("place", "start"), "tkans", "chip").replaceAll('data-v="', 'data-v="place|start|') + "</div></div>" : '<p class="hint">Trace it on your house drawing first, then check where bulb 1 is.</p>');
 }
 let h = t.steps.map((s) => tkStep(t, s)).join("");
 if (t.count) { const g = +tkAns("count", "groups"), r = +(tkAns("count", "rest") ?? 0); if (g) { const n = g * 5 + r; h += '<div class="tkstep"><p><b>' + n + " Bulbs</b> (" + g + " groups of 5" + (r ? " plus " + r : "") + "). The app has " + d.bulbs + ".</p>" + (n !== d.bulbs && n >= 1 && n <= mostOf(d.driver) ? '<button class="btn pri" data-a="tkbulbs" data-v="' + n + '">Use ' + n + " Bulbs</button>" : "") + "</div>"; } }
 return h;
}
function tkStatus() {
 const on = TK && TK.light === tkId, other = TK && !on ? S.devices.find((d) => d.id === TK.light) : null;
 if (!on) return other ? '<p class="hint">A test is showing on ' + esc(other.name) + '. <button class="btn" data-a="tkstop">Stop It</button></p>' : '<p class="hint">Nothing is showing. The light is back to what it should be doing.</p>';
 const p = TK.preview ?? [];
 return '<div class="tkon"><div><b>Showing A Test</b><p>The app has let go of this light until you tap Stop Test or ' + clock(new Date(TK.until).getHours() * 60 + new Date(TK.until).getMinutes()) + ".</p></div><button class=\"btn bad\" data-a=\"tkstop\">Stop Test</button></div>"
  + (p.length ? '<p class="lab" style="margin-top:12px">What The App Sent</p><div class="tkdots">' + p.map((c) => '<i style="background:' + c + '"></i>').join("") + "</div>" : "");
}
function tkDlg() {
 const d = tkDev(); if (!d) return;
 const top = dlg.open ? dlg.scrollTop : 0;
 const b = '<p class="hint" style="margin:0 0 6px">Stand where you can see the light, tap a button, then answer what you see. Answers save as you go.' + (d.driver === "pretend" ? " This is a Pretend Light, so watch the dots under What The App Sent instead." : "") + '</p>'
  + tkList().map((t, i) => '<details class="fold tk" data-tk-fold="' + t.id + '"' + (tkOpen === t.id ? " open" : "") + '><summary><h2>' + (i + 1) + ". " + t.name + (tkDone(t) ? ' <span class="cnt tkok">Done</span>' : "") + '</h2><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary><div><p class="hint" style="margin:0 0 10px">' + t.what + "</p>" + tkBody(t) + "</div></details>").join("")
  + '<div class="tkcopy"><button class="btn pri" data-a="tkcopy">Copy Results For Your AI</button><button class="btn" data-a="tkreset">Start Over</button></div>' + (tkText ? '<textarea id="tktext" readonly rows="10">' + esc(tkText) + "</textarea>" : "")
  + '<div id="tkstat">' + tkStatus() + "</div>";
 dialog("Test " + d.name, b, "", null);
 dlg.classList.add("tkdlg"); dlg.scrollTop = top;
 dlg.querySelectorAll("[data-tk-fold]").forEach((x) => x.addEventListener("toggle", () => { if (x.open) { tkOpen = x.dataset.tkFold; dlg.querySelectorAll("[data-tk-fold]").forEach((y) => { if (y !== x) y.open = false; }); } }));
}
/** The answers as plain text, to paste into any AI that is helping teach the app this light. */
function tkResults() {
 const d = tkDev(), r = TR[tkId] ?? {}, a = (t, k) => { const v = r[t]?.[k]; return v == null ? "not answered" : v === "yes" ? "Yes" : v === "no" ? "No" : String(v); };
 const L = ["Light test results from the Lights app", "Light: " + d.name + ", " + TYPES[typeOf(d)].name + ", " + KIND[d.driver] + (typeOf(d) === "bulb" ? "" : ", set to " + d.bulbs + " bulbs") + ", hangs: " + (d.route.length ? sidesOf(d.route).join(" > ") : "not on the drawing yet"), ""];
 tkList().forEach((t, i) => {
  let line = (i + 1) + ". " + t.name + ": ";
  if (t.pair) line += "with " + (S.devices.find((x) => x.id === r.pair?.with)?.name ?? "the other strand") + ". Both starts as expected? " + a("pair", "starts") + " Ends meet as expected? " + a("pair", "ends");
  else if (t.detail) { const ks = Object.keys(r.detail ?? {}).filter((k) => k.startsWith("cover-")).map((k) => +k.slice(6)).sort((x, y) => x - y); line += ks.length ? ks.map((n) => n + " points = " + r.detail["cover-" + n] + " bulbs per color").join("; ") : "not answered"; }
  else if (t.place) line += (d.route.length ? "bulb 1 at " + sideOf(d.route[0]) + " on the drawing; green bulbs there: " + a("place", "start") : "not placed");
  else line += t.steps.map((s) => s.q.replace(/\?.*$/, "?") + " " + (typeof s.a === "object" ? s.a[r[t.id]?.[s.k]] ?? a(t.id, s.k) : a(t.id, s.k))).join(" ");
  if (t.count && r.count?.groups != null) line += " Total: " + (r.count.groups * 5 + (+r.count.rest || 0)) + " bulbs.";
  L.push(line);
 });
 return L.join("\n");
}
async function tkSay(test, key, value) { const r = await act("/api/test/answer", { id: tkId, test, key, value }); if (r.ok && dlg.classList.contains("tkdlg")) tkDlg(); }
document.addEventListener("change", (ev) => { const k = ev.target.dataset.tk; if (!k || !tkId) return; const [t, key] = k.split("|"), v = ev.target.value.trim(); tkSay(t, key, ev.target.type === "number" ? (v === "" ? "" : +v) : v); });
/** Called on every state update: keeps the status box and answers current while the window is open. */
function tkFollow(j) {
 const was = JSON.stringify([TK, TR]); TK = j.test ?? null; TR = j.tests ?? TR;
 if (!dlg.open || !dlg.classList.contains("tkdlg") || was === JSON.stringify([TK, TR])) return;
 const box = $("#tkstat"); if (box) box.innerHTML = tkStatus();
}
Object.assign(A, {
 devtest: (v) => { if (!S.devices.find((x) => x.id === v)?.driver) return A.devconn(v); tkId = v; tkText = ""; tkOpen = tkList().find((t) => !tkDone(t))?.id ?? "basics"; tkDlg(); },
 tkwith: (v) => { tkWith = v; tkDlg(); },
 tkshow: async (v, b) => { const o = b.dataset.o ? JSON.parse(b.dataset.o) : {}; const r = await act("/api/test/show", { id: tkId, pattern: v, ...o }); if (r.ok && o.with) await ask("/api/test/answer", { id: tkId, test: "pair", key: "with", value: o.with }); if (r.ok) tkDlg(); },
 tkpts: async (v) => { const r = await act("/api/test/show", { id: tkId, pattern: "points", n: +v }); if (r.ok) tkDlg(); },
 tkptsn: async () => { const n = +$("#tkn").value; if (!(n >= 2 && n <= 120)) return toast("Pick 2 to 120 points."); const r = await act("/api/test/show", { id: tkId, pattern: "points", n }); if (r.ok) tkDlg(); },
 tkstop: async () => { const r = await act("/api/test/stop"); if (r.ok) tkDlg(); },
 tkans: (v) => { const [t, k, x] = v.split("|"); return tkSay(t, k, tkAns(t, k) === x ? "" : x); },
 tkbulbs: async (v) => { const d = tkDev(); const r = await act("/api/device", { id: d.id, device: { ...d, bulbs: +v } }); if (r.ok) { toast("Saved " + v + " Bulbs"); tkDlg(); } },
 tktrace: () => { const d = tkDev(); openTrace({ name: d.name, type: d.type, route: d.route, skip: d.id, done: async (route) => { const r = await act("/api/device", { id: d.id, device: { ...tkDev(), route } }); if (r.ok) { await ask("/api/test/answer", { id: tkId, test: "place", key: "start", value: "" }); await poll(); if (screen === "settings") settings(); tkDlg(); } }, back: () => tkDlg() }); },
 tkflip: async () => { const d = tkDev(); const r = await act("/api/device", { id: d.id, device: { ...d, route: flip(d.route) } }); if (r.ok) { await ask("/api/test/answer", { id: tkId, test: "place", key: "start", value: "" }); tkDlg(); } },
 tkcopy: () => { tkText = tkResults(); tkDlg(); const x = $("#tktext"); x.focus(); x.select(); let ok = false; try { ok = document.execCommand("copy"); } catch { /* old browsers */ } if (navigator.clipboard && isSecureContext) navigator.clipboard.writeText(tkText).then(() => toast("Copied"), () => {}); else toast(ok ? "Copied" : "Select the text and copy it"); },
 tkreset: () => { const d = tkDev(); dialog("Start Over?", "<p>Forgets every answer for " + esc(d.name) + ".</p>", "Start Over", async () => { if (!await inDlg("/api/test/clear", { id: tkId })) return false; setTimeout(() => A.devtest(tkId), 0); }, true); },
});
let saved = ""; try { saved = localStorage.getItem("lights-color") || ""; } catch { /* private window */ } setColor(/^#[0-9a-f]{6}$/i.test(saved) ? saved : "#8ec5ff");
let last = 0;
(function loop(ms) {
 requestAnimationFrame(loop); if (ms - last < 33) return; last = ms;
 for (const l of IDS()) shown[l].pw += ((isOn(l) ? 1 : 0) - shown[l].pw) * (still ? 1 : .14);
 const t = still ? 1 : Math.max(0, ms - start) / 1000, u = still ? 1 : ms / 1000;
 if (screen === "home") house($("#house"), liveNow(), t);
 if (screen === "editor" && ed) house($("#ehouse"), asList(ed), t);
 if (screen === "login") house($("#lghouse"), [], t);
 if (screen === "lights") house($("#lhouse"), liveNow(), t);
 strings.forEach((c) => { if (!c.isConnected) strings.delete(c); else if (c._on !== false) { const th = c._th() ?? WARMTH; string(c, th, c.dataset.t.startsWith("live:") ? t : u, c._pw()); } });
})(0);
loadHouse(); session();
