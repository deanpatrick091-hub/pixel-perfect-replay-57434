import {fireEvent,render,screen,within} from "@testing-library/react";
import {expect,it,vi} from "vitest";
import {testMarket} from "@/test/market-fixture";
import {DiscoveryRows} from "./DiscoveryRows";

vi.mock("./MarketRow",()=>({MarketRow:({m}:{m:{id:string;symbol:string}})=><a href={"/"+m.id}>{m.symbol}</a>}));
it("keeps the focused market in its slot while taking new row data, then reranks on exit",()=>{
 const a={...testMarket(),id:"a",symbol:"Alpha"}, b={...testMarket(),id:"b",symbol:"Beta"};
 const prop={reference:null,now:1,activity:new Map(),empty:null};
 const el=render(<div><DiscoveryRows {...prop} ranked={[a,b]} known={new Map([[a.id,a],[b.id,b]])}/><button>Outside</button></div>);
 fireEvent.focusIn(screen.getByRole("link",{name:"Beta"}));
 const edited={...b,symbol:"Beta updated"};
 el.rerender(<div><DiscoveryRows {...prop} ranked={[edited,a]} known={new Map([[a.id,a],[b.id,edited]])}/><button>Outside</button></div>);
 const rowNames=()=>within(el.container).getAllByRole("link").map(x=>x.textContent);
 expect(rowNames()).toEqual(["Alpha","Beta updated"]);
 fireEvent.focusOut(screen.getByRole("link",{name:"Beta updated"}),{relatedTarget:screen.getByRole("button",{name:"Outside"})});
 expect(rowNames()).toEqual(["Beta updated","Alpha"]);
});
