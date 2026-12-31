export type OfflineFeatureCategory =
  | 'Engine: Geometry'
  | 'Engine: Texture & PBR'
  | 'Engine: Auto-Rig & Motion'
  | 'Generator Studio'
  | 'Asset Library & Export'
  | 'Playground Arena'
  | 'Mascot Sandbox & Core';

export interface OfflineFeatureEntry {
  id: number;
  title: string;
  category: OfflineFeatureCategory;
  isEngineUpgrade: boolean;
  description: string;
}

export const OFFLINE_FEATURE_CATALOG: OfflineFeatureEntry[] = [
  // ── Engine: Geometry (15) ─────────────────────────────────────────────────
  { id: 1, title: 'Taubin Lambda/Mu Smoothing', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Zero-shrinkage alternating mesh relaxation preserves limb volume.' },
  { id: 2, title: 'Morphological Hole-Fill Closing', category: 'Engine: Geometry', isEngineUpgrade: true, description: '3x3 dilation-erosion closes hairline gaps inside uploaded sprites.' },
  { id: 3, title: 'Pixel-Density Aspect Guard', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Syncs 3D height-to-width proportions directly to uploaded sheet bounds.' },
  { id: 4, title: 'Super-Quadric Ellipticity Blend', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Adjustable cylindrical cross-section rounding per height slice.' },
  { id: 5, title: 'Angle-Weighted Crease Normals', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Computes sharp armor creases while keeping curved surfaces smooth.' },
  { id: 6, title: '3/4 Diagonal Ray Carving', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Trims diagonal boxy corners when a 3/4 view panel is supplied.' },
  { id: 7, title: 'Top-Down Crown & Shoulder Carve', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Applies orthographic XZ footprint trimming from top-down sheets.' },
  { id: 8, title: 'Auto-Ground Feet at Y = 0', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Guarantees every sculpted character rests flush on arena floors.' },
  { id: 9, title: 'Flat Foot-Sole Projection', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Levels bottom-most boot vertices so soles never hover or dip.' },
  { id: 10, title: 'Collar & Neck Silhouette Taper', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Sculpts clean neck separation between head and torso silhouettes.' },
  { id: 11, title: 'Interior Dark-Stroke Trench Carving', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Reads interior ink seams to recess gaps between torso, arms, and legs.' },
  { id: 12, title: 'Luminance Z-Relief Embossing', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Adds subtle armor plate depth relief directly from shading values.' },
  { id: 13, title: 'Bilateral X-Symmetry Averaging', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Optional left/right contour mirroring for crisp symmetric fighters.' },
  { id: 14, title: 'Adaptive Voxel Resolution (18–36)', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Tune contour voxel sampling density between ultra-lite and high-detail.' },
  { id: 15, title: 'Degenerate Triangle Pruning', category: 'Engine: Geometry', isEngineUpgrade: true, description: 'Eliminates zero-area triangles and flags manifold watertight scores.' },

  // ── Engine: Texture & PBR (18) ────────────────────────────────────────────
  { id: 16, title: 'Smooth Bilinear Atlas Sampling', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Eliminates jagged aliasing on painted turnaround artwork.' },
  { id: 17, title: 'Crisp Nearest-Neighbor Pixel Lock', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Automatically locks nearest-neighbor filtering for retro sprites.' },
  { id: 18, title: 'Border Halo Alpha Defringing', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Replaces bright paper fringes along cutout edges with interior fill.' },
  { id: 19, title: 'Eye-Safe Enclosed Gap Removal', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Clears trapped white triangles under arms/legs while keeping eyes.' },
  { id: 20, title: 'Unsharp-Mask Detail Sharpening', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Crisps panel lines and insignia before 2x2 atlas encoding.' },
  { id: 21, title: 'Cel-Ink Outline Contour Bake', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Bakes dark graphic outlines onto silhouettes for anime/comic looks.' },
  { id: 22, title: 'Cavity Ambient Occlusion Baker', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Synthesizes soft contact shadows directly into the glTF AO channel.' },
  { id: 23, title: 'glTF Packed ORM Texture Channel', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Packs Occlusion (R), Roughness (G), and Metallic (B) in one map.' },
  { id: 24, title: '4-Zone Semantic PBR Classifier', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Distinguishes visor glass, brushed metal, matte cloth, and skin.' },
  { id: 25, title: 'K-Means 5-Swatch Palette Extractor', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Computes dominant character hex swatches offline from turnaround art.' },
  { id: 26, title: 'Auto White-Balance Gain', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Normalizes dull or yellow-tinted scans before atlas composition.' },
  { id: 27, title: 'Double-Sided Material Flag', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Renders capes, collars, and thin armor plates cleanly from behind.' },
  { id: 28, title: 'Skin-Safe Hue Armor Recoloring', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Shifts vibrant suit armor hues without tinting neutral faces or eyes.' },
  { id: 29, title: 'Emissive Visor Glow Isolation', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Separates bright cyan/emerald visor pixels into an emissive texture.' },
  { id: 30, title: 'Sobel Tangent Normal Map Gen', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Synthesizes micro-bevel normal maps purely from 2D sprite luminance.' },
  { id: 31, title: 'Clearcoat Armor Specular Pass', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Applies KHR_materials_clearcoat sheen on sleek sci-fi helmets.' },
  { id: 32, title: 'Multi-Panel Sheet Splitter & OCR', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Splits 4–20 panel turnaround grids and parses angle captions locally.' },
  { id: 33, title: 'Shadow-Strip & Deskew Pass', category: 'Engine: Texture & PBR', isEngineUpgrade: true, description: 'Removes drop shadows and centers crooked character panels.' },

  // ── Engine: Auto-Rig & Motion (19) ────────────────────────────────────────
  { id: 34, title: 'Neighbor-Edge Weight Smoothing', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Relaxes joint weights across triangle neighbors to stop elbow pinching.' },
  { id: 35, title: '4-Bone Strict Weight Clamping', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Enforces normalized sum = 1.0 across top 4 influences per vertex.' },
  { id: 36, title: 'Centroid X/Z Joint Placement', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Aligns spine and hips strictly inside carved voxel centers.' },
  { id: 37, title: 'Chin-Cleared Head Pivot', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Places neck pivot cleanly above collarbones for natural head turns.' },
  { id: 38, title: '13-Bone Pro Rig (+Ankle Joints)', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Adds FootL/FootR ankle bones alongside Head/Torso/Arms/Forearms/Legs.' },
  { id: 39, title: 'Heel-Toe Walk Ankle Roll', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Animates natural foot push-off rotation during Walk loops.' },
  { id: 40, title: 'glTF Attachment Socket Nodes', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Mounts HeadSocket, BackSocket, and HandRSocket for live gear swaps.' },
  { id: 41, title: 'Melee Attack & SpinDash Clips', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Synthesizes full torso windup slash and aerial 360 SpinDash motion.' },
  { id: 42, title: 'Stealth Crouch Animation Clip', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Synthesizes hip drop and braced leg crouch keyframe tracks.' },
  { id: 43, title: '14-Clip Full Action Library', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Exports Idle, Walk, Run, Jump, Wave, Dance, Attack, Crouch, SpinDash & more.' },
  { id: 44, title: 'Root Squash-and-Stretch Timing', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Adds cartoon anticipation squish and airborne stretch keyframes.' },
  { id: 45, title: 'Facial Emote Morph Target', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Optional MORPH_EMOTE_POS blendshape target embedded in the glTF mesh.' },
  { id: 46, title: 'Humanoid / Pet / Drone Kinematics', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Switches gait phases between bipedal walk, quadruped trot, and hover bob.' },
  { id: 47, title: 'Contour-Synced vs Toy Mode', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Choose exact character sheet silhouettes or stylized capsule toys.' },
  { id: 48, title: 'Live Proportion Sliders', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Scale head ratio, torso width, and limb length during synthesis.' },
  { id: 49, title: 'Deterministic Variant Seed', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Reproducibly permute organic surface detail with an integer seed.' },
  { id: 50, title: 'Watertight Manifold Evaluator', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Scores vertex boundary sharing and watertight mesh solidity offline.' },
  { id: 51, title: 'Structured Model Audit Report', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Outputs joint count, bounds, weight coverage %, and mobile budget pass.' },
  { id: 52, title: 'Custom Animation Clip Subset', category: 'Engine: Auto-Rig & Motion', isEngineUpgrade: true, description: 'Include all 14 animations or select only needed clips to cut KB size.' },

  // ── Generator Studio (10) ─────────────────────────────────────────────────
  { id: 53, title: '5 Procedural Character Blueprints', category: 'Generator Studio', isEngineUpgrade: false, description: 'Instant Cyber Mech, Pixel Fox, Emerald Slime, Royal Knight & Neon Ghost.' },
  { id: 54, title: 'Viewport Pose Clip Switcher', category: 'Generator Studio', isEngineUpgrade: false, description: 'Preview any exported animation loop live inside the MiniModelViewer.' },
  { id: 55, title: 'Live Wireframe Topology Toggle', category: 'Generator Studio', isEngineUpgrade: false, description: 'Inspect clean low-poly triangle flow directly in the studio viewport.' },
  { id: 56, title: 'Extracted Palette Swatch Strip', category: 'Generator Studio', isEngineUpgrade: false, description: 'Click-to-copy extracted hex swatches generated from your character art.' },
  { id: 57, title: 'Top-Down & 3/4 Slot Inputs', category: 'Generator Studio', isEngineUpgrade: false, description: 'Feed up to 6 views including Top-Down and 3/4 into contour carving.' },
  { id: 58, title: 'Live Model Audit Report Card', category: 'Generator Studio', isEngineUpgrade: false, description: 'Verify triangle count, bone count, socket mount readiness, and watertightness.' },
  { id: 59, title: 'Manual Engine & PBR Tuning Drawer', category: 'Generator Studio', isEngineUpgrade: false, description: 'Fine-tune Taubin smoothing, ellipticity, Z-relief, outline ink, and symmetry.' },
  { id: 60, title: 'Grid-Aware Turnaround Inspector', category: 'Generator Studio', isEngineUpgrade: false, description: 'Auto-slices multi-row character sheets and assigns directional slots.' },
  { id: 61, title: 'One-Tap Auto vs Manual Lock', category: 'Generator Studio', isEngineUpgrade: false, description: 'Zero-config Automatic mode or explicit Manual control toggle.' },
  { id: 62, title: 'Auto-Seeded Synced Starter Pack', category: 'Generator Studio', isEngineUpgrade: false, description: 'Offline starter Red Bot matches reference sheet proportions out of the box.' },

  // ── Asset Library & Export (14) ───────────────────────────────────────────
  { id: 63, title: 'Live Search by Name & Tags', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Instant client-side filtering across your IndexedDB character catalog.' },
  { id: 64, title: 'Filter Chips (Rigged / Static / Fav)', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Narrow down rigged characters, silhouettes, or starred favorites.' },
  { id: 65, title: 'Multi-Column Library Sorting', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Sort assets by Newest, Lightest KB, Fewest Triangles, or Name.' },
  { id: 66, title: 'Favorite Star Pinning', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Pin go-to hero characters to the top of your studio library.' },
  { id: 67, title: 'Inline Rename & Tag Editor', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Rename models and assign searchable custom tags persistently offline.' },
  { id: 68, title: 'One-Click Model Duplication', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Clone any existing model record to iterate safely on variants.' },
  { id: 69, title: 'Browser Storage Quota Meter', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Displays live IndexedDB footprint via navigator.storage.estimate().' },
  { id: 70, title: 'Standard .gltf JSON + URI Export', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Export inspectable human-readable .gltf JSON for web & toolchains.' },
  { id: 71, title: 'Offline GLB Integrity Inspector', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Audits glTF headers, sockets, joints, NaN vertices, and bounds in-app.' },
  { id: 72, title: 'Palette Color Badges in List', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Visual color dots preview each saved model identity in the sidebar.' },
  { id: 73, title: 'Multi-LOD 3-Tier Zip Package', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Generates LOD0 High, LOD1 Web, and LOD2 Mobile .glb files in one ZIP.' },
  { id: 74, title: 'Wavefront .OBJ + .MTL Zip Export', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Universal desktop 3D interchange bundle with baked albedo map.' },
  { id: 75, title: 'Apple AR QuickLook .USDZ Export', category: 'Asset Library & Export', isEngineUpgrade: false, description: '64-byte aligned Store ZIP USDZ ready for iOS Safari AR preview.' },
  { id: 76, title: 'Full .3dlabs.zip Backup & Snapshots', category: 'Asset Library & Export', isEngineUpgrade: false, description: 'Export/restore the entire library ZIP plus per-model version rollback.' },

  // ── Playground Arena (18) ─────────────────────────────────────────────────
  { id: 77, title: '3 Playable Arena Environments', category: 'Playground Arena', isEngineUpgrade: false, description: 'Switch between Cyber Grid, Sunset Dunes, and Moon Crater arenas.' },
  { id: 78, title: 'Live Socket Gear Attachments', category: 'Playground Arena', isEngineUpgrade: false, description: 'Equip Royal Crown, Jetpack, Wizard Hat, or Holo Shield onto Head/Back sockets.' },
  { id: 79, title: 'Autonomous AI Rival Companion', category: 'Playground Arena', isEngineUpgrade: false, description: 'Toggle a roaming 3D companion fighter that orbits and mirrors jumps.' },
  { id: 80, title: 'Kinetic Arena Bounce Pads', category: 'Playground Arena', isEngineUpgrade: false, description: 'Glowing jump pads launch your character high into coin rings.' },
  { id: 81, title: '60-Second Coin-Rush Arcade Mode', category: 'Playground Arena', isEngineUpgrade: false, description: 'Race the countdown clock collecting coins to set an offline high score.' },
  { id: 82, title: 'Persistent Local High Score', category: 'Playground Arena', isEngineUpgrade: false, description: 'Tracks your personal Coin-Rush record offline in localStorage.' },
  { id: 83, title: 'Dash Stamina & Trail Particles', category: 'Playground Arena', isEngineUpgrade: false, description: 'Shift/Dash consumes regenerating stamina while emitting boost sparks.' },
  { id: 84, title: 'Live SkeletonHelper Bone Overlay', category: 'Playground Arena', isEngineUpgrade: false, description: 'Visualize live bone hierarchy deformation during Run/Jump/Attack.' },
  { id: 85, title: 'Live Bounding BoxHelper Overlay', category: 'Playground Arena', isEngineUpgrade: false, description: 'Inspect real-time world collision extents around the active character.' },
  { id: 86, title: 'Real-Time FPS & Draw-Call HUD', category: 'Playground Arena', isEngineUpgrade: false, description: 'Monitor WebGL frame rate and triangle/call efficiency on the canvas.' },
  { id: 87, title: 'Slow-Mo Time Scale (0.25x–2.0x)', category: 'Playground Arena', isEngineUpgrade: false, description: 'Inspect subtle animation weight blends and squash-stretch arcs.' },
  { id: 88, title: 'Animation Pause & Frame Scrubber', category: 'Playground Arena', isEngineUpgrade: false, description: 'Freeze any pose and scrub normalized keyframe time frame by frame.' },
  { id: 89, title: 'Green-Screen Chroma Key Mode', category: 'Playground Arena', isEngineUpgrade: false, description: 'Swap skyboxes for pure #00FF66 chroma green for video compositing.' },
  { id: 90, title: 'Custom Gravity Multiplier', category: 'Playground Arena', isEngineUpgrade: false, description: 'Switch between Moon Float (0.45x), Earth (1x), and Heavy (1.8x).' },
  { id: 91, title: '14-Clip Instant Emote & Combat Dock', category: 'Playground Arena', isEngineUpgrade: false, description: 'Trigger Attack, Crouch, SpinDash, Dance, Victory & Wave on demand.' },
  { id: 92, title: 'Procedural Offline Synth BGM', category: 'Playground Arena', isEngineUpgrade: false, description: 'Toggle zero-asset Web Audio retro chiptune soundtrack on or off.' },
  { id: 93, title: 'Jump-Pad, Coin & Attack SFX', category: 'Playground Arena', isEngineUpgrade: false, description: 'Pure Web Audio oscillator effects synced to footsteps, coins & bounces.' },
  { id: 94, title: '1024px Studio Snapshot + 8-Angle Sheet', category: 'Playground Arena', isEngineUpgrade: false, description: 'Capture crisp PNG stills, 360° WebM video, or 8-direction sprite strips.' },

  // ── Mascot Sandbox & Core (18) ────────────────────────────────────────────
  { id: 95, title: '4 Mascot Patrol Behaviors', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Choose Corner Wander, Screen-Edge Walk, Gentle Hover, or Orbit.' },
  { id: 96, title: 'Custom Speech Bubble Queue', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Type custom mascot greetings to test interactive floating callouts.' },
  { id: 97, title: 'Particle Burst Click Reactions', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Clicking the widget mascot pops cheerful radial confetti bursts.' },
  { id: 98, title: 'Idle-to-Sleep Mood Transition', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Mascot automatically curls into Sleep animation when idle exceeds threshold.' },
  { id: 99, title: 'Host Dark / Light Page Simulator', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Preview mascot contrast over either a light blog or dark SaaS page.' },
  { id: 100, title: 'Mascot Scale, Margin & Gaze Tuning', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Adjust widget pixel footprint, corner padding, and cursor follow.' },
  { id: 101, title: 'Copy-Ready Vue 3 SFC Embed', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Exports a zero-dependency Vue 3 <script setup> offline mascot snippet.' },
  { id: 102, title: 'React & Vanilla JS Bundle Snippets', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Inline self-contained base64 GLB widget snippet for any static website.' },
  { id: 103, title: 'Meshoptimizer + Quantize Compression', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Slashes GLB payload size up to 80% offline with EXTMeshoptCompression.' },
  { id: 104, title: '3 Export Budget Targets (150KB–1.5MB)', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'One-click Mobile Lite, Mobile Balanced, and Studio High presets.' },
  { id: 105, title: 'Live PBR vs Stylized Toon Shader', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Compare cel-shaded ramp bands against ACES Filmic metallic PBR.' },
  { id: 106, title: 'IndexedDB Offline Model Persistence', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'All generated characters, versions, and tags stay safely in-browser.' },
  { id: 107, title: 'Service Worker Offline App Shell', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Works cleanly offline or on airplane mode once loaded.' },
  { id: 108, title: 'Native PWA Install Prompt Hook', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Install 3D-Labs as a standalone desktop/mobile app offline.' },
  { id: 109, title: 'Turntable Camera & Dual Orbit Views', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Inspect generated characters from any angle with Reset Camera support.' },
  { id: 110, title: 'Zero Cloud API / Zero Telemetry Design', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: '100% private client-side TypeScript pipeline — artwork never leaves device.' },
  { id: 111, title: 'Vitest Automated Geometry & Rig Suite', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Automated checks validate carver accuracy, skin weights, exports, and LODs.' },
  { id: 112, title: 'Searchable 112-Feature Offline Atlas', category: 'Mascot Sandbox & Core', isEngineUpgrade: false, description: 'Interactive catalog drawer summarizing all 112 features and 52 engine specs.' },
];
