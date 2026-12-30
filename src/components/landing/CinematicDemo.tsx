import { useEffect, useRef, useState, type RefObject } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { STORY_SECONDS, clamp, frameAt, smooth, mix } from "./demo-model";
import type { DemoView } from "./demo-draw";

export type Scene = { phase: DemoView; progress: number };
const LEGEND = "Simulated demonstration · Illustrative data";
const CHAPTER_LABELS = ["Market movement", "Virtual execution", "Review the trade", "Rewind and learn"] as const;

/** Static, SSR-safe hero art; the Canvas module loads only once the stage can be seen. */
function Poster() {
  return (
    <svg className="bf-demo-poster" viewBox="0 0 760 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="bf-post-silver" x1="0" x2="1"><stop stopColor="#999"/><stop offset=".52" stopColor="#f8f8f8"/><stop offset="1" stopColor="#a9a9a9"/></linearGradient>
        <radialGradient id="bf-post-light"><stop stopColor="#191919"/><stop offset="1" stopColor="#050505"/></radialGradient>
      </defs>
      <rect width="760" height="400" fill="url(#bf-post-light)" />
      {[55, 115, 175, 235, 295].map(y => <line key={y} x1="24" y1={y} x2="735" y2={y} stroke="#212121" />)}
      {[60, 135, 210, 285, 360, 435, 510, 585, 660].map(x => <line key={x} x1={x} x2={x} y1="55" y2="295" stroke="#171717" />)}
      <path d="M24 239L61 240 84 225 111 242 142 235 173 201 210 210 239 197 272 206 309 216 341 181 374 190 407 172 436 185 467 156 496 126 527 143 560 111 589 61 622 85 654 104 686 70 733 58" fill="none" stroke="url(#bf-post-silver)" strokeWidth="2.3" strokeLinejoin="round" />
      {Array.from({ length: 24 }, (_,i) => {
        const x = 35+i*28, y = Math.round(245-i*i*.29 + Math.sin(i*2.18)*17), h=7+(i%5)*4+(i===19?45:0);
        return <g key={i}><line x1={x} x2={x} y1={y-13} y2={y+h+13} stroke="#777" /><rect x={x-5} y={y} width="10" height={h} fill={i%3===0?"#383838":"url(#bf-post-silver)"} stroke="#777" /><rect x={x-5} y={321-(i%5)*4} width="10" height={6+(i%5)*4} fill="#343434" /></g>;
      })}
      <text x="23" y="29" fill="#dedede" fontSize="10" fontFamily="monospace" letterSpacing="2">DEMO / SOL</text>
      <line x1="24" x2="735" y1="340" y2="340" stroke="#333" />
      <text x="24" y="372" fill="#c0c0c0" fontSize="11" fontFamily="monospace">ILLUSTRATIVE MARKET · NO REAL ORDER</text>
    </svg>
  );
}

export function CinematicDemo({ scene, sceneWake, feature = false }: { scene?: RefObject<Scene>; sceneWake?: RefObject<(() => void) | null>; feature?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const phase = useRef<HTMLSpanElement>(null);
  const timeline = useRef<HTMLSpanElement>(null);
  const [paused, setPaused] = useState(false);
  const [painted, setPainted] = useState(false);
  const [reduced, setReduced] = useState(false);
  const pausedRef = useRef(false);
  const manualMotion = useRef(false);
  const time = useRef(0);
  const resetCounter = useRef(0);
  const wake = useRef<(() => void)|null>(null);

  useEffect(() => {
    pausedRef.current = paused;
    wake.current?.();
  }, [paused]);

  useEffect(() => {
    const host = ref.current, el = canvas.current;
    if (!host || !el || typeof ResizeObserver === "undefined" || typeof window.requestAnimationFrame !== "function") return;
    const ctx = el.getContext("2d", { alpha: false, desynchronized: true });
    if (!ctx) return;
    let mounted = true, visible = false, raf = 0, last = 0, w = 0, h = 0, pixelRatio = 1;
    let force = true, lastFrameKey = "", rendered = false, reducedMotion = false, seenReset = 0;
    let draw: typeof import("./demo-draw").drawDemo | undefined;
    let loading: Promise<void> | null = null;
    const mm = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    function syncMotion() {
      reducedMotion = mm?.matches ?? false;
      if (reducedMotion) {
        manualMotion.current = false;
        time.current = 4.8;
        pausedRef.current = true; setPaused(true);
      }
      setReduced(reducedMotion); force = true; if (visible) schedule();
    }
    function measure() {
      const box = host!.getBoundingClientRect();
      w = Math.max(1, Math.round(box.width)); h = Math.max(1, Math.round(box.height));
      pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      el!.width = Math.round(w * pixelRatio);
      el!.height = Math.round(h * pixelRatio);
      force = true; if (visible) schedule();
    }
    function ensureDraw() {
      if (draw || loading) return;
      loading = import("./demo-draw").then(({ drawDemo }) => {
        if (!mounted) return;
        draw = drawDemo; force = true; schedule();
      }).catch(() => { /* Poster remains visible; no runtime/network dependency for content. */ }).finally(() => { loading = null; });
    }
    function schedule() {
      if (raf || !mounted || !visible || document.hidden) return;
      raf = window.requestAnimationFrame(paint);
    }
    function paint(now: number) {
      raf = 0;
      if (!mounted || !visible || document.hidden || !draw || !w || !h) { last = 0; return; }
      const delta = last === 0 ? 0 : Math.max(0, (now-last)/1000);
      last = now;
      const isPaused = pausedRef.current || reducedMotion && !manualMotion.current;
      if (seenReset !== resetCounter.current) { time.current = 0; seenReset = resetCounter.current; force = true; }
      let phaseView: DemoView = "story";
      let chapter = 0;
      if (feature && scene) {
        if (!isPaused || !rendered || force) {
          const s = scene.current;
          phaseView = s.phase; chapter = s.progress;
          if(s.phase==="market") time.current = mix(3.2,5.95,smooth(chapter));
          else if(s.phase==="entry") time.current=mix(6.25,11.8,smooth(chapter));
          else if(s.phase==="rewind") time.current=chapter<.32?mix(13.2,14.9,smooth(chapter/.32)):chapter<.77?mix(14.9,7.8,smooth((chapter-.32)/.45)):mix(8,14.9,smooth((chapter-.77)/.23));
          else time.current=12.9;
        } else {
          // Keep the same frozen scene when scrolling whilst manually paused.
          phaseView = lastFrameKey.split(":")[0] as DemoView || "market";
          chapter = Number(lastFrameKey.split(":")[2]) || 0;
        }
      } else if (!isPaused) {
        time.current = (time.current + delta) % STORY_SECONDS;
      }
      const key=phaseView+":"+time.current.toFixed(3)+":"+chapter.toFixed(3);
      if(force||key!==lastFrameKey){
        ctx!.setTransform(pixelRatio,0,0,pixelRatio,0,0);
        draw(ctx!,w,h,time.current,phaseView,chapter);
        lastFrameKey=key;force=false;
        if(!rendered){rendered=true;setPainted(true);}
        if(phase.current) phase.current.textContent=feature?CHAPTER_LABELS[["market","entry","portfolio","rewind"].indexOf(phaseView)]||CHAPTER_LABELS[0]:frameAt(time.current).phase;
        if(timeline.current) timeline.current.style.transform="scaleX("+clamp(feature?chapter:time.current/STORY_SECONDS)+")";
      }
      // Only a running hero requests the next frame. Scroll/resize/play explicitly wake feature mode.
      if(!feature && !isPaused) schedule();
      else last=0;
    }
    const ro = new ResizeObserver(measure); ro.observe(host);
    const io = typeof IntersectionObserver === "function" ? new IntersectionObserver(([entry])=>{
      visible=Boolean(entry?.isIntersecting);
      if(visible){ensureDraw();last=0;schedule();}else{window.cancelAnimationFrame(raf);raf=0;last=0;}
    },{threshold:0}) : null;
    if(io)io.observe(host);else{visible=true;ensureDraw();schedule();}
    function changeVisibility() { if(document.hidden){window.cancelAnimationFrame(raf);raf=0;last=0;}else if(visible){ensureDraw();schedule();} }
    wake.current=schedule; if(sceneWake) sceneWake.current=schedule;
    syncMotion(); mm?.addEventListener?.("change", syncMotion); document.addEventListener("visibilitychange",changeVisibility);
    measure();
    return () => { mounted=false;wake.current=null;if(sceneWake)sceneWake.current=null;window.cancelAnimationFrame(raf);ro.disconnect();io?.disconnect();mm?.removeEventListener?.("change",syncMotion);document.removeEventListener("visibilitychange",changeVisibility); };
  }, [feature, scene, sceneWake]);

  const toggle = () => {
    if(paused && reduced) manualMotion.current=true;
    pausedRef.current=!paused; setPaused(!paused);wake.current?.();
  };

  return (
    <figure className="bf-demo" aria-label={feature ? "Scroll-linked visual explanation of the paper trading experience" : "An 18-second illustrative simulation of a virtual buy, price move, sell and subsequent market fall"}>
      <div className="bf-demo-header">
        <span className="bf-demo-brand"><span className="bf-demo-dot" aria-hidden="true"/> {feature?"PRODUCT STUDY":"THE PRACTICE TERMINAL"}</span>
        <span className="bf-demo-phase" aria-hidden="true" ref={phase}>{feature?CHAPTER_LABELS[0]:"01 / The pulse"}</span>
      </div>
      <div ref={ref} className="bf-demo-stage" data-animated={painted ? "true" : "false"}>
        {!painted && <Poster />}
        <canvas ref={canvas} aria-hidden="true" />
      </div>
      <div className="bf-demo-bottom">
        <figcaption>{LEGEND}<span className="bf-demo-assumption"> · No execution fees assumed</span></figcaption>
        <div className="bf-demo-controls">
          {!feature && <button type="button" aria-label="Restart animation" title="Restart animation" onClick={()=>{resetCounter.current++;time.current=0;wake.current?.();}}><RotateCcw size={15} aria-hidden/></button>}
          <button type="button" aria-label={paused?"Play animation":"Pause animation"} aria-pressed={paused} title={paused?"Play animation":"Pause animation"} onClick={toggle}>
            {paused?<Play size={15} aria-hidden/>:<Pause size={15} aria-hidden/>}
          </button>
        </div>
      </div>
      <div className="bf-demo-track" aria-hidden="true"><span ref={timeline}/></div>
    </figure>
  );
}
