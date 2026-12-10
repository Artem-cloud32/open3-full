import express from "express";
import dotenv from "dotenv";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();
const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = root;
const dataFile = path.join(root, "data.json");
const publicDir = path.join(root, "public");
const dataFile = path.join(root, "data.json");
const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || "";

const fresh = { users: {}, rounds: [], payments: [] };
function load() {
  try { return JSON.parse(fs.readFileSync(dataFile, "utf8")); }
  catch { return structuredClone(fresh); }
}
let db = load();
function save() { fs.writeFileSync(dataFile, JSON.stringify(db, null, 2)); }
const skins = [
  {id:"cyan",name:"CYAN",price:0,color:"#36dcff"},
  {id:"purple",name:"PURPLE",price:500,color:"#a77bff"},
  {id:"red",name:"RED",price:1000,color:"#ff5878"},
  {id:"toxic",name:"TOXIC",price:1500,color:"#9cff57"},
  {id:"gold",name:"GOLD",price:2500,color:"#ffd45e"},
  {id:"holo",name:"HOLO",price:5000,color:"#62ffe1"}
];

function verifyInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const check = [...params.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${v}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const calculated = crypto.createHmac("sha256", secret).update(check).digest("hex");
  const a = Buffer.from(calculated, "hex"), b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a,b)) return null;
  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Date.now()/1000-authDate > 86400) return null;
  try { return JSON.parse(params.get("user") || "null"); } catch { return null; }
}
function getUser(req) {
  const initData = req.get("x-telegram-init-data") || "";
  const telegramUser = verifyInitData(initData);
  if (telegramUser?.id) return {id:String(telegramUser.id), name:telegramUser.first_name || "Гравець", username:telegramUser.username || ""};
  if (process.env.NODE_ENV === "production") return null;
  return {id:"local-demo",name:"Гравець",username:"demo"};
}
function ensureUser(u) {
  if (!db.users[u.id]) db.users[u.id] = {
    id:u.id, name:u.name, username:u.username, coins:100, points:0, totalRounds:0,
    totalHits:0, extraTries:0, nextFreeAt:0, equippedSkin:"cyan", ownedSkins:["cyan"],
    createdAt:Date.now()
  };
  else { db.users[u.id].name=u.name; db.users[u.id].username=u.username; }
  return db.users[u.id];
}
function auth(req,res,next) {
  const identity=getUser(req);
  if (!identity) return res.status(401).json({error:"Відкрий гру через Telegram."});
  req.user=ensureUser(identity); save(); next();
}
app.use(express.static(publicDir));
app.get("/api/profile",auth,(req,res)=>{
  const u=req.user;
  res.json({id:u.id,name:u.name,username:u.username,coins:u.coins,points:u.points,totalRounds:u.totalRounds,totalHits:u.totalHits,extraTries:u.extraTries,nextFreeAt:u.nextFreeAt,equippedSkin:u.equippedSkin,ownedSkins:u.ownedSkins,skins});
});
app.post("/api/round/start",auth,(req,res)=>{
  const u=req.user, now=Date.now();
  const freeAvailable=now>=u.nextFreeAt;
  if (!freeAvailable && u.extraTries<=0) return res.status(429).json({error:"Безкоштовна спроба буде доступна пізніше.",nextFreeAt:u.nextFreeAt});
  if (freeAvailable) u.nextFreeAt=now+6*60*60*1000; else u.extraTries--;
  const targets=[];
  while(targets.length<3){const n=Math.floor(Math.random()*9);if(!targets.includes(n))targets.push(n);}
  const id=crypto.randomUUID();
  db.rounds.push({id,userId:u.id,targets,createdAt:now,finished:false});
  save(); res.json({roundId:id});
});
app.post("/api/round/finish",auth,(req,res)=>{
  const {roundId,choices}=req.body||{};
  if(!Array.isArray(choices)||choices.length!==3||new Set(choices).size!==3||choices.some(n=>!Number.isInteger(n)||n<0||n>8))
    return res.status(400).json({error:"Обери рівно три різні клітинки."});
  const round=db.rounds.find(r=>r.id===roundId&&r.userId===req.user.id&&!r.finished);
  if(!round) return res.status(400).json({error:"Раунд не знайдено або вже завершено."});
  round.finished=true;
  const hits=choices.filter(n=>round.targets.includes(n)).length;
  const reward=[0,10,20,30][hits];
  req.user.coins+=reward; req.user.points+=hits; req.user.totalRounds++; req.user.totalHits+=hits;
  save(); res.json({hits,reward,targets:round.targets,coins:req.user.coins,points:req.user.points});
});
app.post("/api/skin/equip",auth,(req,res)=>{
  const {skinId}=req.body||{};
  if(!req.user.ownedSkins.includes(skinId)) return res.status(400).json({error:"Цей скін ще не придбано."});
  req.user.equippedSkin=skinId; save(); res.json({ok:true});
});
app.post("/api/skin/buy",auth,(req,res)=>{
  const skin=skins.find(s=>s.id===(req.body||{}).skinId);
  if(!skin) return res.status(404).json({error:"Скін не знайдено."});
  if(req.user.ownedSkins.includes(skin.id)) return res.status(400).json({error:"Скін уже є у твоїй колекції."});
  if(req.user.coins<skin.price) return res.status(400).json({error:"Недостатньо монет."});
  req.user.coins-=skin.price; req.user.ownedSkins.push(skin.id); req.user.equippedSkin=skin.id;
  save(); res.json({ok:true,coins:req.user.coins,ownedSkins:req.user.ownedSkins,equippedSkin:req.user.equippedSkin});
});
app.get("/api/leaderboard",auth,(_req,res)=>{
  res.json(Object.values(db.users).sort((a,b)=>b.points-a.points||b.coins-a.coins).slice(0,20).map((u,i)=>({rank:i+1,name:u.name,points:u.points,coins:u.coins})));
});
app.post("/api/stars/invoice",auth,async(req,res)=>{
  if(!BOT_TOKEN) return res.status(503).json({error:"Для Telegram Stars спочатку налаштуй BOT_TOKEN у .env."});
  const payload=`open3_extra_${req.user.id}_${crypto.randomUUID()}`;
  const body={title:"5 додаткових спроб",description:"П'ять додаткових раундів OPEN 3",payload,currency:"XTR",prices:[{label:"5 спроб",amount:25}]};
  try{
    const r=await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/createInvoiceLink`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    const j=await r.json(); if(!j.ok) throw new Error(j.description||"Telegram API error");
    db.payments.push({payload,userId:req.user.id,status:"pending",createdAt:Date.now()});save();
    res.json({url:j.result});
  }catch(e){res.status(502).json({error:e.message});}
});
app.get("/health",(_req,res)=>res.json({ok:true,app:"OPEN 3"}));
app.listen(PORT,()=>console.log(`OPEN 3 запущено: http://localhost:${PORT}`));
