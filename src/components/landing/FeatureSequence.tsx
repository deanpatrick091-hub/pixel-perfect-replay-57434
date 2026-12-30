import { useEffect, useRef } from "react";
import { CinematicDemo, type Scene } from "./CinematicDemo";
import { clamp } from "./demo-model";

const chapters = [
  { number: "01", title: "Real markets.", copy: "Follow Solana markets as they move.", phase: "market" },
  { number: "02", title: "Simulated money.", copy: "Make mistakes without losing real trading capital.", phase: "entry" },
  { number: "03", title: "Build your edge.", copy: "Review your decisions. Refine your strategy.", phase: "portfolio" },
  { number: "04", title: "Learn the hard way. Without paying the price.", copy: "Rewind an illustrative rug pull. See how a different decision could change the outcome.", phase: "rewind" },
] as const;

export function FeatureSequence() {
  const section = useRef<HTMLElement>(null);
  const chapterEls = useRef<(HTMLElement|null)[]>([]);
  const sceneWake = useRef<(() => void) | null>(null);
  const scene = useRef<Scene>({phase:"market",progress:0});
  useEffect(() => {
    const el=section.current;
    if(!el) return;
    let raf=0,visible=true;
    const update=()=>{
      raf=0;
      if(!visible)return;
      let active=0;
      // Desktop and phone anchors intentionally account for the sticky demonstration.
      const mobile=window.innerWidth<800;
      const reference=window.innerHeight*(mobile?.72:.57);
      for(let i=0;i<chapterEls.current.length;i++){
        const row=chapterEls.current[i];if(row&&row.getBoundingClientRect().top<=reference)active=i;
      }
      const row=chapterEls.current[active];if(!row)return;
      const bounds=row.getBoundingClientRect();
      scene.current={phase:chapters[active]!.phase,progress:clamp((reference-bounds.top)/Math.max(1,bounds.height))};
      el.dataset["chapter"]=String(active);sceneWake.current?.();
    };
    const queue=()=>{if(visible&&!raf)raf=window.requestAnimationFrame(update);};
    const io=typeof IntersectionObserver==="function"?new IntersectionObserver(([e])=>{visible=Boolean(e?.isIntersecting);if(visible)queue();},{rootMargin:"200px"}):null;
    io?.observe(el); window.addEventListener("scroll",queue,{passive:true});window.addEventListener("resize",queue);queue();
    return()=>{io?.disconnect();window.cancelAnimationFrame(raf);window.removeEventListener("scroll",queue);window.removeEventListener("resize",queue);};
  },[]);
  return (
    <section ref={section} id="features" className="bf-features bf-page" aria-labelledby="features-title" data-chapter="0">
      <div className="bf-section-intro">
        <p className="bf-kicker">THE EXPERIENCE</p>
        <h2 id="features-title">From market movement<br/><span className="bf-silver-text">to meaningful practice.</span></h2>
      </div>
      <div className="bf-feature-grid">
        <div className="bf-feature-visual"><CinematicDemo scene={scene} sceneWake={sceneWake} feature /></div>
        <div className="bf-chapters">
          {chapters.map((chapter,i)=>(
            <article key={chapter.phase} ref={el=>{chapterEls.current[i]=el;}} className="bf-chapter">
              <span aria-hidden="true" className="bf-chapter-number">/ {chapter.number}</span>
              <h3>{chapter.title}</h3><p>{chapter.copy}</p>
              {i===3&&<span className="bf-caption">Illustrative replay, not a prediction or historical record.</span>}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
