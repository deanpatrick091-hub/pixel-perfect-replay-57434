/** QA-only Test Clock sequencing. No retry for generic 429/network/provider errors. */
export type ClockState = { id: string; status: string; frozenTime: number };
type Read = () => Promise<ClockState>;
type Pause = (ms: number) => Promise<void>;
const sleep: Pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
export class ClockAdvancementUnderway extends Error {
  constructor() { super("Exact sandbox test clock advancement underway"); this.name="ClockAdvancementUnderway"; }
}
export async function waitReadyClock(read: Read, id: string, target = 0, pause: Pause = sleep, maxPolls=45): Promise<ClockState> {
  let consecutive=0;
  for(let i=0;i<maxPolls;i++){
    const c=await read();
    if(c.id!==id||!Number.isFinite(c.frozenTime))throw Error("Unexpected exact synthetic clock identity or time");
    if(c.status==="internal_failure")throw Error("Sandbox test clock internal failure");
    if(c.status==="ready"&&c.frozenTime>=target){
      if(++consecutive>=2)return c;
    }else consecutive=0;
    if(i+1<maxPolls)await pause(2000);
  }
  throw Error("Sandbox test clock deadline reached");
}
export async function advanceReadyClock(read: Read, advance: (target:number)=>Promise<void>, id:string, target:number, pause:Pause=sleep){
  let c=await waitReadyClock(read,id,0,pause);
  if(c.frozenTime>=target)return c;
  try{await advance(target)}catch(error){
    if(!(error instanceof ClockAdvancementUnderway))throw error;
    // Only Stripe's explicit in-progress conflict qualifies. Wait for that operation,
    // then retry at most once if the requested target has not already been reached.
    c=await waitReadyClock(read,id,0,pause);
    if(c.frozenTime>=target)return c;
    await advance(target);
  }
  return waitReadyClock(read,id,target,pause);
}
export async function deleteReadyClock(read: Read, remove:()=>Promise<void>, id:string,pause:Pause=sleep){
  await waitReadyClock(read,id,0,pause);
  try{await remove()}catch(error){
    if(!(error instanceof ClockAdvancementUnderway))throw error;
    await waitReadyClock(read,id,0,pause);
    await remove();
  }
}
