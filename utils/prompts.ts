import { ParkingLayout, ConstraintViolation } from '../types';

export const PROMPTS = {
  generation: (description: string) => `
  You are an **Architectural Layout Engine**.
  Task: Generate a COARSE-GRAINED JSON underground parking layout (800x600).
  
  **GEOMETRIC RULES (MANDATORY)**:
  1. **The "Racetrack" Setback**:
     - Create a main loop of 'driving_lane' (Roads).
     - The Road Loop MUST be **INSET** from the perimeter walls by exactly **50-60 units**.
     - This creates space for parking 'ground' strips along the walls.
  2. **'ground' Elements**:
     - Grounds MUST be rectangular strips, NOT massive blocks.
     - Dimension: Max thickness of 120 units.
  3. **Boundary Snapping**:
     - 'entrance' and 'exit' MUST touch the edges of the 800x600 canvas (x=0, x=760, y=0, or y=580).

  **REQUIRED ELEMENTS**:
  - 'wall': Outer boundary.
  - 'driving_lane': Connected road network (width ~60).
  - 'ground': Areas for parking.
  - 'entrance' / 'exit': 40x20 blocks on boundary.
  - 'slope': Connector between gate and road.

  **REASONING PLAN**:
  1. Define 800x600 perimeter.
  2. Draw inset road loop (Setback 60).
  3. Place Grounds between wall/road and in center.
  4. Place Entrance/Exit on edges and connect via Slopes.

  **JSON EXAMPLE**:
  \`\`\`json
  {
    "reasoning_plan": "Inset loop road with perimeter parking.",
    "width": 800, "height": 600,
    "elements": [
      {"t": "wall", "x": 0, "y": 0, "w": 800, "h": 20},
      {"t": "driving_lane", "x": 60, "y": 60, "w": 680, "h": 60}
    ]
  }
  \`\`\`
  `,

  refinement: (simplifiedLayout: any, width: number, height: number) => `
    You are a **Safety & Detail Planner**.
    Task: Add detailed safety elements to the existing structural layout.

    **STRICT IMMUTABILITY RULE**:
    - Do NOT return existing 'wall', 'driving_lane', or 'entrance/exit' elements.
    - Return ONLY the NEW elements you are adding.

    **DETAIL REQUIREMENTS**:
    1. **Pillars ('pillar')**: Place 20x20 pillars in regular intervals ON 'ground' areas. AVOID 'driving_lane'.
    2. **Road Markings**:
       - 'ground_line': Yellow dashed lines center of all 'driving_lane' (width 2).
       - 'guidance_sign': Arrows at road corners.
    3. **Pedestrian Safety**:
       - 'pedestrian_path': Zebra-stripe sidewalks along the edges of grounds.
    4. **Facilities**:
       - 'elevator', 'staircase', 'fire_extinguisher' in corners of grounds.

    **OUTPUT FORMAT**:
    - Return JSON with 'reasoning_plan' and 'elements' array.
    
    **EXAMPLE**:
    \`\`\`json
    {
      "reasoning_plan": "Adding pillars on grid and lane lines.",
      "elements": [
        {"t": "pillar", "x": 100, "y": 100, "w": 20, "h": 20},
        {"t": "ground_line", "x": 400, "y": 300, "w": 2, "h": 10}
      ]
    }
    \`\`\`
  `,

  fix: (layout: ParkingLayout, violations: ConstraintViolation[]) => `
    You are a **Topological Constraint Solver**.
    Fix spatial errors while maintaining connectivity.

    **INPUT**:
    - Violations: ${JSON.stringify(violations)}
    - Elements: ${JSON.stringify(layout.elements)}

    **OUTPUT**:
    - Return FULL JSON layout.
    \`\`\`json
    {
      "fix_strategy": ["Moved spot 4 to avoid wall."],
      "width": 800, "height": 600,
      "elements": [ ... ]
    }
    \`\`\`
  `
};