import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Download, ImagePlus, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { pnlCardCopy, type PnlCardData } from "@/lib/practice/pnl-card";
import { CARD_HEIGHT, CARD_THEMES, CARD_WIDTH, drawPnlCard, isPnlPhoto, readPnlTheme, type PnlTheme } from "@/lib/practice/pnl-card-art";
import { cn } from "@/lib/utils";

function canShare(file: File): boolean {
  try { return typeof navigator.share === "function" && navigator.canShare?.({ files: [file] }) === true; }
  catch { return false; }
}

export default function PracticePnlCard({ data, onClose }: { data: PnlCardData; onClose: () => void }) {
  const copy = pnlCardCopy(data);
  const [theme, setTheme] = useState(readPnlTheme);
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  const [details, setDetails] = useState(true);
  const [exported, setExported] = useState<{ file: File; url: string } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [notice, setNotice] = useState("");
  const [imageError, setImageError] = useState("");
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const photoRevision = useRef(0);
  useEffect(() => () => { photoRevision.current++; }, []);

  useEffect(() => {
    if (!canvas) return;
    let ignore = false;
    let url: string | undefined;
    setExported(null);
    setGenerating(true);
    setImageError("");
    try {
      drawPnlCard(canvas, data, theme, photo, details);
      canvas.toBlob(blob => {
        if (ignore) return;
        setGenerating(false);
        if (!blob) { setImageError("Couldn’t prepare the PNG in this browser."); return; }
        const slug = copy.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "pnl";
        const file = new File([blob], `bondfire-${slug}-pnl.png`, { type: "image/png" });
        url = URL.createObjectURL(blob);
        setExported({ file, url });
      }, "image/png");
    } catch {
      setGenerating(false);
      setImageError("Couldn’t create an image in this browser. The P&L is available below.");
    }
    return () => { ignore = true; if (url) URL.revokeObjectURL(url); };
  }, [canvas, copy.title, data, details, photo, theme]);

  function chooseTheme(next: PnlTheme) {
    photoRevision.current++;
    if (photo || next !== theme) setExported(null);
    setPhoto(null);
    setTheme(next);
    setNotice("");
    try { localStorage.setItem("bondfire-pnl-background", next); } catch { /* optional preference */ }
  }

  async function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const f = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!f) return;
    const rev = ++photoRevision.current;
    setNotice("");
    let url: string | undefined;
    try {
      if (!(await isPnlPhoto(f))) throw new Error();
      if (rev !== photoRevision.current) return;
      url = URL.createObjectURL(f);
      const image = new Image();
      image.src = url;
      await image.decode();
      if (rev !== photoRevision.current) return;
      if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 24_000_000) {
        setNotice("Choose a photo under 24 megapixels.");
        return;
      }
      setExported(null);
      setPhoto(image);
    } catch {
      if (rev === photoRevision.current) setNotice("Choose a JPG, PNG or WebP photo under 8 MB.");
    } finally { if (url) URL.revokeObjectURL(url); }
  }

  async function share() {
    if (!exported || !canShare(exported.file)) return;
    try { await navigator.share({ files: [exported.file], title: "Bondfire practice P&L" }); }
    catch (e) { if (!(e instanceof Error && e.name === "AbortError")) setNotice("Couldn’t open sharing. You can still save the PNG."); }
  }

  const summary = `${copy.title} · ${copy.label} ${copy.pnl} (${copy.percent}) · Virtual USD.${data.estimated ? " Estimated using last fills where needed." : ""}`;
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent onCloseAutoFocus={event => event.preventDefault()} className="max-h-[calc(100dvh-1.25rem)] w-[calc(100%-1.25rem)] max-w-[42rem] gap-3 overflow-y-auto overscroll-contain rounded-xl p-3 pt-4 sm:p-5">
      <div className="pr-8">
        <DialogTitle>Bondfire P&L card</DialogTitle>
        <DialogDescription className="mt-1">Pick a background for this snapshot of your paper trades.</DialogDescription>
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-[#0b0d12]">
        <canvas aria-hidden="true" ref={setCanvas} width={CARD_WIDTH} height={CARD_HEIGHT} className="block h-auto w-full" />
      </div>
      <p className={imageError ? "text-sm" : "sr-only"}>{summary}{details ? ` ${copy.basisLabel}: ${copy.basis}. ${copy.valueLabel}: ${copy.value}.` : ""}</p>
      <div>
        <p id="pnl-card-backgrounds" className="mb-1.5 text-xs font-semibold">Background</p>
        <div role="group" aria-labelledby="pnl-card-backgrounds" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(Object.entries(CARD_THEMES) as [PnlTheme, (typeof CARD_THEMES)[PnlTheme]][]).map(([id, t]) =>
            <button key={id} type="button" aria-pressed={theme === id && !photo} onClick={() => chooseTheme(id)}
              className={cn("flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2 text-left text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                theme === id && !photo ? "border-primary bg-primary/10" : "border-border bg-surface hover:bg-surface-2")}>
              <span aria-hidden="true" className="size-5 shrink-0 rounded-full border border-white/25" style={{ background: t.swatch }} />{t.name}
            </button>)}
          <button type="button" aria-pressed={!!photo} onClick={() => photoInput.current?.click()}
            className={cn("flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-2 text-left text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              photo ? "border-primary bg-primary/10" : "border-border bg-surface hover:bg-surface-2")}>
            <ImagePlus aria-hidden="true" className="size-4 shrink-0" />My photo
          </button>
          <input ref={photoInput} type="file" hidden accept="image/jpeg,image/png,image/webp" onChange={event => void choosePhoto(event)} />
        </div>
      </div>
      <label className="flex min-h-8 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={details} onChange={event => { setExported(null); setDetails(event.target.checked); }} className="size-4 accent-primary" />
        Show cost and value on the card
      </label>
      {(notice || imageError) && <p role="status" className="text-xs text-muted-foreground">{notice || imageError}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {exported
          ? <Button asChild className="min-h-11"><a href={exported.url} download={exported.file.name}><Download aria-hidden="true" />Save PNG</a></Button>
          : <Button disabled className="min-h-11"><Download aria-hidden="true" />{generating ? "Preparing PNG…" : "Save PNG"}</Button>}
        {exported && canShare(exported.file) &&
          <Button type="button" variant="outline" className="min-h-11" onClick={() => void share()}><Share2 aria-hidden="true" />Share</Button>}
        <span className="text-[11px] text-muted-foreground">Photos stay on this device until you share the card.</span>
      </div>
    </DialogContent>
  </Dialog>;
}
