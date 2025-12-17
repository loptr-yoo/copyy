import { GoogleGenAI, Type } from "@google/genai";
import { jsonrepair } from "jsonrepair";
import { z } from "zod";
import { ParkingLayout, ElementType, ConstraintViolation, LayoutElement } from "../types";
import { validateLayout } from "../utils/geometry";
import { PROMPTS } from "../utils/prompts";

const fallbackLayout: ParkingLayout = { width: 800, height: 600, elements: [] };

const MODEL_PRIMARY = "gemini-3-pro-preview";
const MODEL_FALLBACK = "gemini-2.5-pro"; 

const LayoutElementSchema = z.object({
  id: z.string().optional(),
  t: z.string().optional(),
  type: z.string().optional(),
  x: z.union([z.number(), z.string()]).transform(Number),
  y: z.union([z.number(), z.string()]).transform(Number),
  w: z.union([z.number(), z.string()]).transform(Number).optional(),
  width: z.union([z.number(), z.string()]).transform(Number).optional(),
  h: z.union([z.number(), z.string()]).transform(Number).optional(),
  height: z.union([z.number(), z.string()]).transform(Number).optional(),
  r: z.union([z.number(), z.string()]).transform(Number).optional(),
  l: z.string().optional()
});

const LayoutSchema = z.object({
  reasoning_plan: z.string().optional(),
  analysis: z.string().optional(),
  fix_strategy: z.array(z.string()).optional(),
  width: z.union([z.number(), z.string()]).transform(Number).optional(),
  height: z.union([z.number(), z.string()]).transform(Number).optional(),
  elements: z.array(LayoutElementSchema).or(z.object({}).array()) 
});

let cachedTier: 'HIGH' | 'LOW' | null = null;

const getApiKey = () => process.env.API_KEY;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const roundCoord = (num: number) => Math.round(num);

async function determineModelTier(ai: GoogleGenAI): Promise<'HIGH' | 'LOW'> {
    if (cachedTier) return cachedTier;
    try {
        await ai.models.generateContent({ model: MODEL_PRIMARY, contents: "test", config: { maxOutputTokens: 1 } });
        cachedTier = 'HIGH';
    } catch (e) {
        cachedTier = 'LOW';
    }
    return cachedTier;
}

const normalizeType = (t: string | undefined): string => {
  if (!t) return ElementType.WALL;
  const lower = t.toLowerCase().trim().replace(/\s+/g, '_');
  const map: Record<string, string> = {
    'ramp': ElementType.RAMP, 'slope': ElementType.RAMP,
    'speed_bump': ElementType.SPEED_BUMP, 'deceleration_zone': ElementType.SPEED_BUMP,
    'road': ElementType.ROAD, 'driving_lane': ElementType.ROAD,
    'pedestrian_path': ElementType.SIDEWALK, 'sidewalk': ElementType.SIDEWALK,
    'ground_line': ElementType.LANE_LINE, 'lane_line': ElementType.LANE_LINE,
    'parking_spot': ElementType.PARKING_SPACE, 'parking': ElementType.PARKING_SPACE,
    'charging': ElementType.CHARGING_STATION,
    'pillar': ElementType.PILLAR,
    'fire_extinguisher': ElementType.FIRE_EXTINGUISHER,
    'elevator': ElementType.ELEVATOR,
    'staircase': ElementType.STAIRCASE,
    'guidance_sign': ElementType.GUIDANCE_SIGN,
    'safe_exit': ElementType.SAFE_EXIT
  };
  return map[lower] || lower;
};

// --- GEOMETRY REPAIR FOR LOW MODELS ---
const normalizeCoarseLayout = (layout: ParkingLayout): ParkingLayout => {
    const W = layout.width;
    const H = layout.height;
    
    return {
        ...layout,
        elements: layout.elements.map(el => {
            let { x, y, width, height, type } = el;

            // 1. Snapping Entrance/Exit to edges
            if (type === ElementType.ENTRANCE || type === ElementType.EXIT) {
                const distTop = Math.abs(y);
                const distBottom = Math.abs(y + height - H);
                const distLeft = Math.abs(x);
                const distRight = Math.abs(x + width - W);
                const min = Math.min(distTop, distBottom, distLeft, distRight);
                if (min === distTop) y = 0;
                else if (min === distBottom) y = H - height;
                else if (min === distLeft) x = 0;
                else if (min === distRight) x = W - width;
            }

            // 2. Prevent massive ground blocks (Low model often makes ground too thick)
            if (type === ElementType.GROUND) {
                if (width > height && height > 150) height = 100; 
                if (height > width && width > 150) width = 100;
            }

            return { ...el, x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
        })
    };
};

const cleanAndParseJSON = (text: string): z.infer<typeof LayoutSchema> => {
  try {
    let cleanText = text.replace(/```json\s*|```/g, "").trim();
    const firstOpen = cleanText.indexOf('{');
    const lastClose = cleanText.lastIndexOf('}');
    if (firstOpen !== -1 && lastClose !== -1) {
      cleanText = cleanText.substring(firstOpen, lastClose + 1);
    }
    
    const repaired = jsonrepair(cleanText);
    const parsed = JSON.parse(repaired);
    
    let elements = parsed.elements || (Array.isArray(parsed) ? parsed : []);
    const result = LayoutSchema.safeParse({ ...parsed, elements });
    if (!result.success) return { width: 800, height: 600, elements: elements };
    return result.data;
  } catch (e) {
    throw new Error(`Failed to parse AI response: ${(e as Error).message}`);
  }
};

const mapToInternalLayout = (rawData: z.infer<typeof LayoutSchema>): ParkingLayout => ({
    width: Number(rawData.width || 800),
    height: Number(rawData.height || 600),
    elements: (rawData.elements || []).map((e: any) => ({
        id: String(e.id || `el_${Math.random().toString(36).substr(2, 9)}`),
        type: normalizeType(e.t || e.type),
        x: Math.round(Number(e.x || 0)),
        y: Math.round(Number(e.y || 0)),
        width: Math.round(Number(e.w ?? e.width ?? 10)),
        height: Math.round(Number(e.h ?? e.height ?? 10)),
        rotation: Math.round(Number(e.r || 0)),
        label: e.l
    }))
});

const generateWithRetry = async (ai: GoogleGenAI, params: any, retries = 3) => {
    for (let i = 0; i < retries; i++) {
        try {
            return await ai.models.generateContent(params);
        } catch (e: any) {
            if (i === retries - 1) throw e;
            await sleep(2000 * Math.pow(2, i));
        }
    }
    throw new Error("Failed after retries");
};

const fillParkingAutomatically = (layout: ParkingLayout): ParkingLayout => {
  const existingElements = [...layout.elements];
  const grounds = existingElements.filter(e => e.type === ElementType.GROUND);
  const roads = existingElements.filter(e => e.type === ElementType.ROAD);
  const obstacles = existingElements.filter(e => 
    [ElementType.WALL, ElementType.STAIRCASE, ElementType.ELEVATOR, ElementType.PILLAR,
     ElementType.ENTRANCE, ElementType.EXIT, ElementType.RAMP, ElementType.SAFE_EXIT,
     ElementType.SIDEWALK, ElementType.PARKING_SPACE].includes(e.type as ElementType)
  );
  
  const genSpots: LayoutElement[] = [];
  const SPOT_S = 24, SPOT_L = 48, BUFFER = 4, TOLERANCE = 12;

  const isSafe = (rect: any) => {
      const m = 1;
      return !obstacles.some(o => 
        rect.x + m < o.x + o.width && rect.x + rect.w - m > o.x &&
        rect.y + m < o.y + o.height && rect.y + rect.h - m > o.y
      ) && !genSpots.some(o => 
        rect.x + m < o.x + o.width && rect.x + rect.w - m > o.x &&
        rect.y + m < o.y + o.height && rect.y + rect.h - m > o.y
      );
  };

  let t = 0;
  roads.forEach(r => {
      const rr = { l: r.x, r: r.x + r.width, t: r.y, b: r.y + r.height };
      grounds.forEach(g => {
          const gr = { l: g.x, r: g.x + g.width, t: g.y, b: g.y + g.height };
          if (Math.abs(rr.b - gr.t) < TOLERANCE && Math.min(rr.r, gr.r) > Math.max(rr.l, gr.l)) {
               const sx = Math.max(rr.l, gr.l) + BUFFER, ex = Math.min(rr.r, gr.r) - BUFFER;
               const cnt = Math.floor((ex - sx) / (SPOT_S + 2)); 
               for(let i=0; i<cnt; i++) {
                   const s = { x: sx + i*(SPOT_S+2), y: gr.t+1, w: SPOT_S, h: SPOT_L };
                   if (isSafe(s)) genSpots.push({ id: `p_${++t}`, type: ElementType.PARKING_SPACE, x: s.x, y: s.y, width: s.w, height: s.h });
               }
          }
          else if (Math.abs(rr.t - gr.b) < TOLERANCE && Math.min(rr.r, gr.r) > Math.max(rr.l, gr.l)) {
              const sx = Math.max(rr.l, gr.l) + BUFFER, ex = Math.min(rr.r, gr.r) - BUFFER;
              const cnt = Math.floor((ex - sx) / (SPOT_S + 2));
              for(let i=0; i<cnt; i++) {
                   const s = { x: sx + i*(SPOT_S+2), y: gr.b-SPOT_L-1, w: SPOT_S, h: SPOT_L };
                   if (isSafe(s)) genSpots.push({ id: `p_${++t}`, type: ElementType.PARKING_SPACE, x: s.x, y: s.y, width: s.w, height: s.h });
              }
          }
      });
  });
  return { ...layout, elements: [...existingElements, ...genSpots] };
};

// --- FIX PILLAR OVERLAP ON ROADS ---
const cleanupPillars = (layout: ParkingLayout): ParkingLayout => {
    const roads = layout.elements.filter(e => e.type === ElementType.ROAD);
    return {
        ...layout,
        elements: layout.elements.filter(el => {
            if (el.type !== ElementType.PILLAR) return true;
            const isOnRoad = roads.some(r => 
                el.x < r.x + r.width && el.x + el.width > r.x &&
                el.y < r.y + r.height && el.y + el.height > r.y
            );
            return !isOnRoad;
        })
    };
};

export const generateParkingLayout = async (description: string, onLog?: (msg: string) => void): Promise<ParkingLayout> => {
  const apiKey = getApiKey();
  if (!apiKey) return fallbackLayout;
  const ai = new GoogleGenAI({ apiKey });
  let tier = await determineModelTier(ai);
  let currentModel = tier === 'HIGH' ? MODEL_PRIMARY : MODEL_FALLBACK;
  try {
    const response = await generateWithRetry(ai, { model: currentModel, contents: PROMPTS.generation(description), config: { responseMimeType: "application/json" } }, 2);
    const rawData = cleanAndParseJSON(response.text);
    if (onLog) onLog(`🤖 AI Plan: ${rawData.reasoning_plan || "Generated layout structure."}`);
    let layout = mapToInternalLayout(rawData);
    layout = normalizeCoarseLayout(layout);
    return layout;
  } catch (error: any) {
    throw error;
  }
};

export const augmentLayoutWithRoads = async (currentLayout: ParkingLayout, onLog?: (msg: string) => void): Promise<ParkingLayout> => {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error("API Key required");
  const ai = new GoogleGenAI({ apiKey });
  let tier = await determineModelTier(ai);
  let currentModel = tier === 'HIGH' ? MODEL_PRIMARY : MODEL_FALLBACK;
  try {
    const simplified = currentLayout.elements.map(e => ({ id: e.id, t: e.type, x: roundCoord(e.x), y: roundCoord(e.y), w: roundCoord(e.width), h: roundCoord(e.height) }));
    const response = await generateWithRetry(ai, { model: currentModel, contents: PROMPTS.refinement({ elements: simplified }, currentLayout.width, currentLayout.height), config: { responseMimeType: "application/json" } }, 2);
    const rawData = cleanAndParseJSON(response.text);
    
    if (onLog) onLog(`✨ Refinement Reasoning: ${rawData.reasoning_plan || "Adding detailed elements."}`);

    const detailTypes = new Set([
        ElementType.LANE_LINE, ElementType.SIDEWALK, ElementType.GUIDANCE_SIGN, 
        ElementType.PILLAR, ElementType.STAIRCASE, ElementType.ELEVATOR,
        ElementType.SAFE_EXIT, ElementType.FIRE_EXTINGUISHER, ElementType.SPEED_BUMP
    ]);

    const aiGeneratedLayout = mapToInternalLayout(rawData);
    const newDetails = aiGeneratedLayout.elements.filter(e => detailTypes.has(e.type as ElementType));

    if (onLog) onLog(`✅ Extracted ${newDetails.length} detail elements from AI.`);

    let layout: ParkingLayout = {
        width: currentLayout.width,
        height: currentLayout.height,
        // STRICT SKELETON: Merge details into EXISTING elements, never replace walls/roads
        elements: [...currentLayout.elements, ...newDetails]
    };

    layout = fillParkingAutomatically(layout);
    layout = cleanupPillars(layout); // Final protection
    return layout;
  } catch (error) {
    throw error;
  }
};