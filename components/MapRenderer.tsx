import React, { useEffect, useRef, forwardRef, useImperativeHandle } from 'react';
import * as d3 from 'd3';
import { ElementType, LayoutElement } from '../types';
import { useStore } from '../store';

const ELEMENT_STYLES: Record<string, { fill: string; opacity: number }> = {
  [ElementType.GROUND]: { fill: '#475569', opacity: 1 },
  [ElementType.ROAD]: { fill: '#1e293b', opacity: 1 },
  [ElementType.PARKING_SPACE]: { fill: '#3b82f6', opacity: 1 },
  [ElementType.SIDEWALK]: { fill: '#1e293b', opacity: 1 }, 
  [ElementType.RAMP]: { fill: '#c026d3', opacity: 1 },
  [ElementType.PILLAR]: { fill: '#94a3b8', opacity: 1 },
  [ElementType.WALL]: { fill: '#f1f5f9', opacity: 1 },
  [ElementType.ENTRANCE]: { fill: '#15803d', opacity: 1 },
  [ElementType.EXIT]: { fill: '#b91c1c', opacity: 1 },
  [ElementType.STAIRCASE]: { fill: '#f59e0b', opacity: 1 },
  [ElementType.ELEVATOR]: { fill: '#06b6d4', opacity: 1 },
  [ElementType.CHARGING_STATION]: { fill: '#22c55e', opacity: 1 },
  [ElementType.GUIDANCE_SIGN]: { fill: '#f59e0b', opacity: 1 },
  [ElementType.SAFE_EXIT]: { fill: '#10b981', opacity: 1 },
  [ElementType.SPEED_BUMP]: { fill: '#eab308', opacity: 1 },
  [ElementType.FIRE_EXTINGUISHER]: { fill: '#ef4444', opacity: 1 },
  [ElementType.LANE_LINE]: { fill: 'none', opacity: 1 },
  [ElementType.CONVEX_MIRROR]: { fill: '#38bdf8', opacity: 1 }
};

export interface MapRendererHandle {
  downloadJpg: () => void;
}

const MapRenderer = forwardRef<MapRendererHandle>((props, ref) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const { layout, violations } = useStore();

  useImperativeHandle(ref, () => ({
    downloadJpg: () => {
      if (!svgRef.current || !layout) return;
      const svgNode = svgRef.current;
      const zoomGroup = d3.select(svgNode).select("g.main-group");
      const prevTransform = zoomGroup.attr("transform");
      zoomGroup.attr("transform", null); 
      svgNode.setAttribute("width", layout.width.toString());
      svgNode.setAttribute("height", layout.height.toString());
      svgNode.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);

      const serializer = new XMLSerializer();
      let svgString = serializer.serializeToString(svgNode);
      if (!svgString.match(/^<svg[^>]+xmlns="http\:\/\/www\.w3\.org\/2000\/svg"/)) {
        svgString = svgString.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
      }
      
      if (prevTransform) zoomGroup.attr("transform", prevTransform);

      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = layout.width;
        canvas.height = layout.height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          // SHARPNESS FIX: Disable smoothing
          ctx.imageSmoothingEnabled = false; 
          ctx.fillStyle = "#0f172a"; 
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          const jpgUrl = canvas.toDataURL("image/jpeg", 0.98);
          const link = document.createElement("a");
          link.download = `parking_map_${Date.now()}.jpg`;
          link.href = jpgUrl;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
        }
      };
      img.src = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svgString)));
    }
  }));

  useEffect(() => {
    if (!layout || !svgRef.current) return;
    const svg = d3.select(svgRef.current);
    svg.selectAll("*").remove(); 

    const { width, height, elements } = layout;
    svg.attr("viewBox", `0 0 ${width} ${height}`)
       .attr("width", "100%")
       .attr("height", "100%")
       .style("shape-rendering", "crispEdges"); // PIXEL PERFECT EDGES

    const mainGroup = svg.append("g").attr("class", "main-group");
    const zoom = d3.zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.1, 15])
      .on("zoom", (event) => mainGroup.attr("transform", event.transform));
    svg.call(zoom);

    // Z-ORDER OPTIMIZATION: Ensure WALL covers GROUND edges
    const zOrder = [
        ElementType.GROUND, 
        ElementType.ROAD, 
        ElementType.RAMP,
        ElementType.PARKING_SPACE,
        ElementType.SIDEWALK, 
        ElementType.LANE_LINE,
        ElementType.WALL,     // Wall on top of ground
        ElementType.ENTRANCE,
        ElementType.EXIT,
        ElementType.PILLAR,
        ElementType.STAIRCASE,
        ElementType.ELEVATOR,
        ElementType.GUIDANCE_SIGN
    ];
    
    const sortedElements = [...elements].sort((a, b) => {
      const idxA = zOrder.indexOf(a.type as ElementType);
      const idxB = zOrder.indexOf(b.type as ElementType);
      return (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB);
    });

    mainGroup.selectAll("g.element")
      .data(sortedElements)
      .enter()
      .append("g")
      .attr("class", "element")
      // USE MATH.ROUND FOR PIXEL-PERFECT POSITIONING
      .attr("transform", d => `translate(${Math.round(d.x)}, ${Math.round(d.y)}) rotate(${d.rotation || 0}, ${Math.round(d.width/2)}, ${Math.round(d.height/2)})`)
      .each(function(this: any, d) {
        const el = d3.select(this);
        const style = ELEMENT_STYLES[d.type as string] || { fill: '#ff00ff', opacity: 1 };
        const w = Math.round(d.width);
        const h = Math.round(d.height);
        const cx = Math.round(w / 2);
        const cy = Math.round(h / 2);

        // A. Dashed Lane Lines
        if (d.type === ElementType.LANE_LINE) {
             const isVertical = h > w;
             el.append("line")
               .attr("x1", isVertical ? cx : 0).attr("y1", isVertical ? 0 : cy)
               .attr("x2", isVertical ? cx : w).attr("y2", isVertical ? h : cy)
               .attr("stroke", "#facc15").attr("stroke-width", 2).attr("stroke-dasharray", "8,8")
               .style("shape-rendering", "geometricPrecision"); 
        } 
        // B. Sidewalk with Stripes
        else if (d.type === ElementType.SIDEWALK) {
            el.append("rect").attr("width", w).attr("height", h).attr("fill", style.fill);
            const isVertical = h > w;
            const stripeCount = 3;
            if (isVertical) {
                const stripeH = h / (stripeCount * 2 + 1);
                for(let i=0; i<stripeCount; i++) {
                    el.append("rect").attr("x", 0).attr("y", stripeH + i * 2 * stripeH).attr("width", w).attr("height", stripeH).attr("fill", "#cbd5e1");
                }
            } else {
                const stripeW = w / (stripeCount * 2 + 1);
                for(let i=0; i<stripeCount; i++) {
                    el.append("rect").attr("x", stripeW + i * 2 * stripeW).attr("y", 0).attr("width", stripeW).attr("height", h).attr("fill", "#cbd5e1");
                }
            }
        }
        // C. Guidance Sign with Arrow
        else if (d.type === ElementType.GUIDANCE_SIGN) {
            el.append("rect").attr("width", w).attr("height", h).attr("fill", style.fill).attr("rx", 2);
            const s = Math.min(w, h) * 0.6;
            el.append("path")
              .attr("d", `M ${cx-s/2} ${cy-s/2} L ${cx+s/2} ${cy} L ${cx-s/2} ${cy+s/2} Z`) 
              .attr("fill", "white");
        } 
        // D. Facility Icons
        else if (d.type === ElementType.ELEVATOR) {
             el.append("rect").attr("width", w).attr("height", h).attr("fill", style.fill).attr("rx", 2);
             el.append("text").attr("x", cx).attr("y", cy).attr("text-anchor", "middle").attr("alignment-baseline", "middle").attr("fill", "white").style("font-size", "10px").text("E");
        }
        else {
            const rect = el.append("rect")
              .attr("width", w).attr("height", h)
              .attr("fill", style.fill)
              .attr("opacity", style.opacity);

            if (d.type === ElementType.PILLAR) rect.attr("rx", 4);
        }

        if (violations.some(v => v.elementId === d.id)) {
            el.append("rect").attr("width", w).attr("height", h).attr("fill", "none").attr("stroke", "#ef4444").attr("stroke-width", 2).style("stroke-dasharray", "4,2");
        }
      });

    if (svgRef.current?.parentElement) {
        const { clientWidth: pw, clientHeight: ph } = svgRef.current.parentElement;
        const scale = Math.min(pw / width, ph / height) * 0.9;
        svg.call(zoom.transform, d3.zoomIdentity.translate((pw - width * scale) / 2, (ph - height * scale) / 2).scale(scale));
    }
  }, [layout, violations]);

  return (
    <div className="w-full h-full bg-slate-950 rounded-lg overflow-hidden border border-slate-800 shadow-inner relative">
       <svg ref={svgRef} className="block cursor-grab active:cursor-grabbing w-full h-full" />
    </div>
  );
});

export default MapRenderer;