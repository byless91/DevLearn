import { useLayoutEffect, useRef, useState, type RefObject } from "react";

// React Bits TS references at a30a9da9b40a91c5672fc8cd77785719e8e5b1e6.
// AnimatedList: adapt offsetTop/offsetHeight measurements to DevLearn's sortable rows and CSS marker.
// AnimatedContent: the approved preview supplies the native reversible timeline; no GSAP source is used.
export function useChapterMarker(list: RefObject<HTMLElement | null>, active: string, order: string) {
  useLayoutEffect(() => {
    const track = list.current;
    if (!track) return;
    const selected = track.querySelector<HTMLElement>("[data-chapter-active=true]");
    if (!selected) {
      track.style.setProperty("--chapter-h", "0px");
      return;
    }
    const place = () => {
      // AnimatedList's measured position and height, with the row owning the existing drag controls.
      if (!selected.offsetHeight) return;
      const parent = selected.offsetParent;
      const rowOffset = parent instanceof HTMLElement && parent !== track ? parent.offsetTop + parent.clientTop : 0;
      track.style.setProperty("--chapter-y", `${rowOffset + selected.offsetTop}px`);
      track.style.setProperty("--chapter-h", `${selected.offsetHeight}px`);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(track);
    observer.observe(selected);
    return () => observer.disconnect();
  }, [list, active, order]);
}

export function useAuthorPanel(open: boolean, panel: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [retained, retain] = useState(false);
  const [reduced, setReduced] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const animation = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => setReduced(preference.matches);
    preference.addEventListener("change", change);
    return () => { preference.removeEventListener("change", change); animation.current?.cancel(); animation.current = null; };
  }, []);
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element || (!open && !retained)) return;
    if (!enabled || reduced || !element.animate) {
      animation.current?.cancel();
      animation.current = null;
      retain(enabled && open);
      return;
    }
    if (open) retain(true);
    const duration = 200;
    if (!animation.current) {
      const offset = matchMedia("(max-width: 620px)").matches ? "translateY(8px)" : "translateX(16px)";
      const motion = element.animate([{ transform: offset, opacity: 0 }, { transform: "none", opacity: 1 }],
        { duration, easing: "cubic-bezier(.2,.75,.25,1)", fill: "both" });
      motion.pause();
      motion.currentTime = open ? 0 : duration;
      animation.current = motion;
    }
    const motion = animation.current;
    motion.onfinish = () => {
      motion.cancel();
      animation.current = null;
      retain(open);
    };
    motion.updatePlaybackRate(open ? 1 : -duration / 150);
    motion.play();
  }, [open, panel, reduced, retained, enabled]);
  return enabled && (open || (!reduced && retained));
}

export function ReadingMaterial({ material, markdown }: { material: string; markdown: string }) {
  const [raw, setRaw] = useState(false);
  if (!material.trim()) return null;
  const rows = material.trim().split(/\r?\n/);
  const events = rows.flatMap((line) => {
    const entry = line.match(/^(\d+)\s+\+\d+ms\s+(tool\.(?:request|result))\s+call_id=([\w-]+)\s+(.*)$/);
    if (!entry) return [];
    const [, number, kind, id, fields] = entry;
    const detail = kind === "tool.request" ? fields.match(/\btext="([^"]*)"\s*$/)?.[1] : fields.match(/\bcount=-?\d+\s*$/)?.[0];
    return detail ? [{ number, kind, id, detail }] : [];
  });
  const requests = events.filter((entry) => entry.kind === "tool.request");
  const results = events.filter((entry) => entry.kind === "tool.result");
  const order = requests.map((request) => results.findIndex((result) => result.id === request.id));
  const pairs = markdown.includes("call_id") && requests.length === 2 && results.length === 2 && new Set(order).size === 2 && order.every((i) => i >= 0);
  const selectedRows = !pairs && markdown.includes("assistant.delta") && rows.slice(0, 3).every((row) => /^\d+\s+\+\d+ms/.test(row)) ? rows.slice(0, 3) : rows;
  const file = markdown.match(/`([\w-]+\.(?:txt|md|py|jsonl))`/)?.[1] ?? "共享阅读材料";
  const numbers = (pairs ? events.map((entry) => entry.number) : selectedRows.map((row) => row.match(/^\d+/)?.[0])).filter(Boolean);
  return <figure className="author-trace">
    <figcaption><span aria-hidden="true" />{pairs || selectedRows !== rows ?
      <button aria-label={`${file}，查看完整原稿`} aria-expanded={raw} onClick={() => setRaw(!raw)}>{file}</button> : file}
      {!raw && numbers.length > 1 && <small>{numbers[0]}—{numbers.at(-1)}</small>}</figcaption>
    {raw ? <pre tabIndex={0} aria-label="完整原稿">{material}</pre> : pairs ? <div className="author-trace-grid">
      <div><p>tool.request</p>{requests.map((entry, i) => <div className="author-trace-row" data-pair={i} key={entry.id}><small>{entry.number}</small><b>{entry.id}</b> {entry.detail}</div>)}</div>
      <svg viewBox="0 0 100 70" preserveAspectRatio="none" aria-hidden="true">{order.map((target, i) =>
        <line key={i} data-pair={i} x1="0" y1={17.5 + i * 35} x2="100" y2={17.5 + target * 35} vectorEffect="non-scaling-stroke" />)}</svg>
      <div><p>tool.result</p>{results.map((entry, i) => <div className="author-trace-row" data-pair={order.indexOf(i)} key={entry.id}><small>{entry.number}</small><b>{entry.id}</b> {entry.detail}</div>)}</div>
    </div> : <pre>{selectedRows.join("\n")}</pre>}
  </figure>;
}
