import { BUY_AT, CANDLES, ENTRY_INDEX, EXIT_INDEX, SELL_AT, clamp, frameAt, mix, signedUsd, smooth, usd } from "./demo-model";

type Ctx = CanvasRenderingContext2D;
export type DemoView = "story" | "market" | "entry" | "portfolio" | "rewind";
const font = 'Arial, Helvetica, sans-serif';
const mono = '"JetBrains Mono", ui-monospace, monospace';

function line(c: Ctx, x: number, y: number, x2: number, y2: number, color = "#353535", weight = 1) {
  c.strokeStyle = color; c.lineWidth = weight; c.beginPath(); c.moveTo(x, y); c.lineTo(x2, y2); c.stroke();
}
function rect(c: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient, stroke?: string) {
  c.beginPath(); if(typeof c.roundRect==="function") c.roundRect(x, y, w, h, r); else c.rect(x,y,w,h); c.fillStyle = fill; c.fill();
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1; c.stroke(); }
}
function txt(c: Ctx, value: string, x: number, y: number, size = 11, color = "#929292", weight = 500, family = mono, align: CanvasTextAlign = "left") {
  c.font = weight + " " + size + "px " + family; c.textAlign = align; c.textBaseline = "middle"; c.fillStyle = color; c.fillText(value, x, y);
}
function cursor(c: Ctx, x: number, y: number, opacity: number) {
  c.save(); c.globalAlpha = opacity; c.translate(x, y); c.shadowColor = "rgba(255,255,255,.42)"; c.shadowBlur = 9;
  c.beginPath(); c.moveTo(0,0); c.lineTo(3,22); c.lineTo(8,15); c.lineTo(14,24); c.lineTo(18,22); c.lineTo(12,12); c.lineTo(21,10); c.closePath(); c.fillStyle = "#fff"; c.fill(); c.shadowBlur = 0; c.strokeStyle="#202020"; c.stroke(); c.restore();
}
function meter(c: Ctx, label: string, value: string, x: number, y: number, compact = false) {
  txt(c, label, x, y, compact ? 9 : 10, "#8c8c8c");
  txt(c, value, x, y + (compact ? 20 : 23), compact ? 16 : 21, "#f1f1f1", 500, font);
}
function button(c: Ctx, label: string, x: number, y: number, w: number, h: number, selected: boolean, press: number) {
  c.save();
  const inset = press * 1.8;
  if (selected || press) { c.shadowColor = "rgba(235,235,235,.45)"; c.shadowBlur = 18 * (0.3 + press * 0.7); }
  const g = c.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, selected ? "#f5f5f5" : "#202020"); g.addColorStop(1, selected ? "#bcbcbc" : "#131313");
  rect(c, x + inset, y + inset, w - 2*inset, h - 2*inset, 4, g, selected ? "#f5f5f5" : "#373737");
  c.shadowBlur = 0; txt(c,label,x+w/2,y+h/2+inset,11,selected?"#151515":"#f0f0f0",700,font,"center"); c.restore();
}

function drawPortfolio(c: Ctx, w: number, h: number, p: number) {
  const m = Math.max(16, w*.055);
  txt(c,"PAPER ACCOUNT",m,30,10,"#a4a4a4");
  txt(c,"Portfolio",m,65,26,"#f8f8f8",500,font);
  const end = frameAt(SELL_AT), currentTime=mix(10.1,14.9,smooth(p)), current=frameAt(currentTime);
  meter(c,"VIRTUAL EQUITY", usd(current.equityCents),m,105);
  meter(c,current.closed?"REALISED P&L":"OPEN P&L", signedUsd(current.pnlCents),w*.56,105);
  const x=m,y=158,r=w-m,b=h-100;
  for(let j=0;j<4;j++) line(c,x,mix(y,b,j/3),r,mix(y,b,j/3),"#232323");
  // Review graph reuses the same trade story; each point is its marked equity, never a separate invented P&L.
  const values=Array.from({length:61},(_,i)=>frameAt(mix(6,14.9,i/60)).equityCents-1_000_000);
  const count=Math.max(2,Math.ceil((currentTime-6)/8.9*(values.length-1))+1);
  const px=(i:number)=>mix(x,r,i/(values.length-1));
  const py=(v:number)=>b-v/Math.max(1,end.realisedCents*1.12)*(b-y);
  c.beginPath(); c.moveTo(px(0),b); values.slice(0,count).forEach((v,i)=>c.lineTo(px(i),py(v))); c.lineTo(px(count-1),b); c.closePath();
  const area=c.createLinearGradient(0,y,0,b);area.addColorStop(0,"rgba(220,220,220,.24)");area.addColorStop(1,"rgba(220,220,220,0)");c.fillStyle=area;c.fill();
  c.beginPath(); values.slice(0,count).forEach((v,i)=>i?c.lineTo(px(i),py(v)):c.moveTo(px(i),py(v)));c.strokeStyle="#ededed";c.lineWidth=2;c.stroke();
  line(c,m,h-72,w-m,h-72,"#333333");
  txt(c,"FILLS",m,h-56,10,"#929292");txt(c,"BUY",m,h-34,11,"#f7f7f7",600,font);txt(c,current.entered?usd(50_000):"—",m+w*.23,h-34,11,"#a6a6a6",500,mono);
  txt(c,"SELL",w*.56,h-34,11,"#f7f7f7",600,font);txt(c,current.closed?usd(50_000+end.realisedCents):"—",w-m,h-34,11,"#a6a6a6",500,mono,"right");
}

export function drawDemo(c: Ctx, width: number, height: number, seconds: number, view: DemoView = "story", progress = 0) {
  // The drawing scales to the actual stage, but small displays keep legible controls and larger candles.
  const scale = Math.min(1.25, Math.max(0.9, width / 720));
  const w = width / scale, h = height / scale;
  c.save(); c.scale(scale, scale); c.clearRect(0,0,w,h);
  const bg = c.createRadialGradient(w*.64,h*.24,5,w*.64,h*.34,w*.8);
  bg.addColorStop(0,"#101010");bg.addColorStop(0.66,"#070707");bg.addColorStop(1,"#030303");c.fillStyle=bg;c.fillRect(0,0,w,h);
  if (view === "portfolio") {drawPortfolio(c,w,h,progress);c.restore();return;}
  const f = frameAt(seconds);
  const compact = w < 520;
  const m = compact ? 15 : 24;
  const left = m, right = w - (compact ? 59 : 74);
  const top = compact ? 78 : 91, bottom = h - (compact ? 150 : 149);
  const plotW = right-left, plotH = Math.max(100,bottom-top);
  const heartbeat = view === "story" && f.t < 3;
  const reset = view === "story" && f.t >= 15;
  const resetMorph = reset ? smooth((f.t-15)/2.65) : 0;
  const firstMorph = heartbeat ? smooth((f.t-1.05)/1.95) : 1;
  const chartAlpha = reset ? 1-resetMorph : firstMorph;
  const waveAlpha = reset ? resetMorph : 1-firstMorph;
  const alt = view === "rewind" && progress > .77;
  // Camera follows candles without changing the series. At either morph endpoint, path points
  // and candle closes use exactly the same x/y projection (no jump, offset or independent ECG track).
  const endIndex = reset ? mix(f.index,15,resetMorph) : f.index;
  const cameraStart = Math.max(0, endIndex - (compact ? 16 : 25));
  const windowSize = mix(compact ? 19 : 30,16.4,waveAlpha);
  const x = (i: number) => left + (i-cameraStart + .6) * plotW/windowSize;
  const rangeMax = mix(41,108,smooth((endIndex-25)/7));
  const rangeMin = mix(14,3,smooth((endIndex-35)/6));
  const y = (v: number) => bottom - (v-rangeMin)/(rangeMax-rangeMin)*plotH;
  const showMax = Math.floor(endIndex);
  const labelAlpha = chartAlpha;
  c.globalAlpha=1;
  txt(c,"DEMO / SOL",m,25,compact?11:13,"#f0f0f0",700,font);
  txt(c,"ILLUSTRATIVE MARKET",w-m,25,compact?9:10,"#a5a5a5",500,mono,"right");
  c.globalAlpha=labelAlpha;
  txt(c,"MARKET CAP",m,48,9,"#929292");
  txt(c,"$"+(f.price).toFixed(1)+"K",m,66,compact?18:22,"#f8f8f8",500,font);
  if(!compact){txt(c,"1S",w-148,55,10,"#f5f5f5");txt(c,"5S",w-113,55,10,"#787878");txt(c,"1M",w-78,55,10,"#787878");}
  c.globalAlpha=chartAlpha*.9;
  for(let j=0;j<=4;j++){ const yy=mix(top,bottom,j/4);line(c,left,yy,right,yy,"#252525");txt(c,"$"+Math.round(mix(rangeMax,rangeMin,j/4))+"K",right+7,yy,compact?9:10,"#969696");}
  for(let j=0;j<=5;j++){const xx=mix(left,right,j/5);line(c,xx,top,xx,bottom,"#181818");}
  c.save(); c.beginPath(); c.rect(left,top-12,plotW,plotH+55);c.clip();
  const barWidth=Math.max(3,Math.min(15,plotW/windowSize*.58));
  // Intro/closing morph reuses actual visible candle positions for the heartbeat path.
  c.globalAlpha=waveAlpha;
  const grad=c.createLinearGradient(left,0,right,0);
  const pulse=reset?1-resetMorph:clamp(f.t/1.5);
  const glowLeft=clamp(pulse-.17), glowRight=clamp(pulse+.13);
  grad.addColorStop(0,"#878787");grad.addColorStop(glowLeft,"#8c8c8c");
  grad.addColorStop(pulse,"#fff");grad.addColorStop(glowRight,"#b4b4b4");grad.addColorStop(1,"#919191");
  c.strokeStyle=grad;c.lineWidth=2.1;c.shadowColor="rgba(255,255,255,.6)";c.shadowBlur=12;
  c.beginPath();let begun=false;
  for(let i=Math.max(0,Math.floor(cameraStart));i<=showMax;i++){
    const yy=y(CANDLES[i]!.close),xx=x(i);
    if(!begun){c.moveTo(xx,yy);begun=true;}else c.lineTo(xx,yy);
  }
  c.stroke();c.shadowBlur=0;
  if(reset){ for(let layer=1;layer<=4;layer++){c.globalAlpha=waveAlpha*(1-resetMorph)*.34;c.beginPath();for(let j=0;j<=50;j++){const xx=left+j*plotW/50,yy=top+plotH*.52+Math.sin(j*.21+layer*.39)*22*(1+layer*.11)+layer*8;j?c.lineTo(xx,yy):c.moveTo(xx,yy);}c.strokeStyle="#d6d6d6";c.lineWidth=.8;c.stroke();} }
  c.globalAlpha=chartAlpha;
  for(let i=Math.max(0,Math.floor(cameraStart));i<=Math.min(CANDLES.length-1,showMax+1);i++){
    if(i>showMax && f.fraction<.002) break;
    const candle=CANDLES[i]!;
    const fraction=i>showMax?f.fraction:1;
    const close=mix(candle.open,candle.close,fraction);
    const high=Math.max(candle.open,close)+Math.max(0,candle.high-Math.max(candle.open,candle.close))*fraction;
    const low=Math.min(candle.open,close)-Math.max(0,Math.min(candle.open,candle.close)-candle.low)*fraction;
    const cx=x(i);
    const isUp=close>=candle.open;
    // All bodies expand from the exact corresponding close on the waveform.
    const yc=mix(y(candle.close),y(close),chartAlpha);
    const yo=mix(y(candle.close),y(candle.open),chartAlpha);
    const bodyH=Math.max(1.5,Math.abs(yc-yo));
    line(c,cx,mix(y(candle.close),y(high),chartAlpha),cx,mix(y(candle.close),y(low),chartAlpha),isUp?"#c5c5c5":"#747474",1.15);
    const fill=c.createLinearGradient(cx-barWidth/2,0,cx+barWidth/2,0);
    fill.addColorStop(0,isUp?"#909090":"#222222");fill.addColorStop(.52,isUp?"#f3f3f3":"#484848");fill.addColorStop(1,isUp?"#bdbdbd":"#282828");
    c.fillStyle=fill;c.fillRect(cx-barWidth/2,Math.min(yo,yc),barWidth,bodyH);
    if(!isUp){c.strokeStyle="#787878";c.lineWidth=.6;c.strokeRect(cx-barWidth/2,Math.min(yo,yc),barWidth,bodyH);}
    c.fillStyle=isUp?"#555555":"#343434";const vh=34*candle.volume*fraction;
    c.fillRect(cx-barWidth/2,bottom+40-vh,barWidth,vh);
  }
  if(f.entered&&!alt&&(!reset||resetMorph<.3)){ const yy=y(CANDLES[ENTRY_INDEX]!.high)-14;rect(c,x(ENTRY_INDEX)-9,yy-8,18,17,3,"#efefef");txt(c,"B",x(ENTRY_INDEX),yy,10,"#101010",700,font,"center");}
  if(f.closed&&!alt&&(!reset||resetMorph<.3)){ const yy=y(CANDLES[EXIT_INDEX]!.high)-14;rect(c,x(EXIT_INDEX)-9,yy-8,18,17,3,"#303030","#dedede");txt(c,"S",x(EXIT_INDEX),yy,10,"#ededed",700,font,"center");}
  const py=y(f.price);
  if(!heartbeat || chartAlpha>.7){
    c.setLineDash([4,5]);line(c,left,py,right,py,"#858585",.8);c.setLineDash([]);
  }
  c.restore();
  if(chartAlpha>.1){c.globalAlpha=chartAlpha;rect(c,right+2,clamp(y(f.price)-9,top-8,bottom-6),w-right-5,18,3,"#dbdbdb");txt(c,"$"+f.price.toFixed(1)+"K",right+(w-right)/2,clamp(y(f.price),top+1,bottom+3),compact?8.5:10,"#101010",700,mono,"center");}
  c.globalAlpha=labelAlpha;
  line(c,m,h-94,w-m,h-94,"#2a2a2a");
  const moneyY=h-71;
  const bW=compact?62:76,bH=30;
  const bx=w-m-bW*2-7,by=h-53;
  meter(c,"VIRTUAL CASH",alt?usd(1_000_000):usd(f.cashCents),m,moneyY,compact);
  meter(c,f.closed||alt?"REALISED P&L":"OPEN P&L",alt?usd(0):signedUsd(f.pnlCents),compact?m+133:w*.36,moneyY,compact);
  const buyPress=f.t>=BUY_AT&&f.t<BUY_AT+.42?Math.sin((f.t-BUY_AT)/.42*Math.PI):0;
  const sellPress=f.t>=SELL_AT&&f.t<SELL_AT+.42?Math.sin((f.t-SELL_AT)/.42*Math.PI):0;
  const actualBy = compact?h-34:by;
  const actualBx = compact?m:bx;
  const actualW = compact?(w-m*2-8)/2:bW;
  const actualHeight = compact?27:bH;
  button(c,"BUY · $500",actualBx,actualBy,actualW,actualHeight,!f.entered||buyPress>0,buyPress);
  button(c,"SELL · 100%",actualBx+actualW+8,actualBy,actualW,actualHeight,f.entered&&!f.closed||sellPress>0,sellPress);
  if(!alt && f.t>=6&&f.t<BUY_AT+.8){let p=smooth((f.t-6)/1.8);cursor(c,mix(w*.63,actualBx+actualW*.6,p),mix(h*.43,actualBy+actualHeight*.4,p),Math.min(1,(f.t-6)*4,Math.max(0,(BUY_AT+.8-f.t)*4)));}
  if(!alt && f.t>=12&&f.t<SELL_AT+.7){let p=smooth((f.t-12)/1.0);cursor(c,mix(w*.65,actualBx+actualW+8+actualW*.6,p),mix(h*.43,actualBy+actualHeight*.4,p),Math.min(1,(f.t-12)*4,Math.max(0,(SELL_AT+.7-f.t)*4)));}
  c.globalAlpha=1;
  if(view==="rewind"){const label=progress<.32?"RUG PULL":progress<.77?"REWINDING":"ALTERNATIVE: NO ENTRY";rect(c,left+6,top+8,Math.min(205,plotW-12),26,4,"#101010","#444444");txt(c,label,left+16,top+21,10,"#f2f2f2");}
  c.restore();
}
