// src/templates.js
import { SCHEMA_VERSION } from './schema.js';
import { createStarterBedroomScene } from './bedroomPreset.js';

const clone = (d) => JSON.parse(JSON.stringify(d));
const mkObj = (id, name, category, archetype, pos, rot, material, contactShadow, props = {}) => ({
  id, name, category, archetype,
  transform: { pos, rot, scale: [1, 1, 1] },
  material, contactShadow, visible: true, props
});

// Non-destructive mood/lighting presets (only modify lighting + fog)
export const MOOD_PRESETS = {
  warm_room: {
    id: 'warm_room',
    label: 'Warm 2000s Room',
    lighting: {
      ambientColor: '#293545', ambientIntensity: 0.72,
      keyLight: { pos: [0, 2.55, -0.1], color: '#ffe2b0', intensity: 1.65 },
      accentLight: { pos: [2.25, 1.25, -1.45], color: '#ffaa55', intensity: 1.15, enabled: true },
      fog: { color: '#070a0f', near: 3.8, far: 12.5 }
    }
  },
  midnight_horror: {
    id: 'midnight_horror',
    label: 'Midnight Horror',
    lighting: {
      ambientColor: '#121c30', ambientIntensity: 0.34,
      keyLight: { pos: [0, 2.55, -0.5], color: '#8ab4ff', intensity: 0.85 },
      accentLight: { pos: [1.8, 1.2, -1.5], color: '#ff7744', intensity: 0.45, enabled: false },
      fog: { color: '#03050a', near: 2.0, far: 10.5 }
    }
  },
  blood_occult: {
    id: 'blood_occult',
    label: 'Blood Occult',
    lighting: {
      ambientColor: '#2b0606', ambientIntensity: 0.42,
      keyLight: { pos: [0, 2.8, 0.2], color: '#ff2b1a', intensity: 1.85 },
      accentLight: { pos: [0, 1.0, 0], color: '#ff7b24', intensity: 1.35, enabled: true },
      fog: { color: '#140203', near: 2.2, far: 11.5 }
    }
  },
  silent_fog: {
    id: 'silent_fog',
    label: 'Silent Hill Fog',
    lighting: {
      ambientColor: '#565c66', ambientIntensity: 0.92,
      keyLight: { pos: [-4, 6, 4], color: '#c4cad4', intensity: 1.25 },
      accentLight: { pos: [0, 3.0, 0], color: '#ffe4a8', intensity: 0.5, enabled: false },
      fog: { color: '#454b54', near: 3.0, far: 13.5 }
    }
  },
  golden_meadow: {
    id: 'golden_meadow',
    label: 'Golden Meadow',
    lighting: {
      ambientColor: '#695c3a', ambientIntensity: 0.95,
      keyLight: { pos: [-5, 7, 4], color: '#ffd480', intensity: 2.4 },
      accentLight: { pos: [0, 1.8, 0], color: '#fff1c2', intensity: 0.8, enabled: true },
      fog: { color: '#5c4d2d', near: 5.0, far: 20.0 }
    }
  },
  rainy_neon: {
    id: 'rainy_neon',
    label: 'Rainy Neon Night',
    lighting: {
      ambientColor: '#112233', ambientIntensity: 0.48,
      keyLight: { pos: [-2.5, 4.2, -1.0], color: '#ff963b', intensity: 1.9 },
      accentLight: { pos: [2.2, 1.8, -2.0], color: '#2be0ff', intensity: 1.45, enabled: true },
      fog: { color: '#060c14', near: 3.2, far: 14.5 }
    }
  }
};

function createDarkHallwayTemplate() {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: { id: 'tpl_dark_hallway', name: 'Dark Horror Hallway', aspect: '4:3', createdAt: now, updatedAt: now },
    renderProfile: 'balanced',
    lighting: clone(MOOD_PRESETS.midnight_horror.lighting),
    cameras: {
      activeId: 'corridor_view',
      presets: {
        corridor_view: { id: 'corridor_view', label: 'Corridor', pos: [0, 1.45, 4.4], target: [0, 1.25, -3.5], fov: 50 },
        close_entity: { id: 'close_entity', label: 'Entity Close', pos: [0.35, 1.35, -0.6], target: [0, 1.3, -4.2], fov: 44 },
        overhead: { id: 'overhead', label: 'Overhead', pos: [-1.1, 2.5, 4.2], target: [0, 0.8, -2.0], fov: 56 }
      }
    },
    objects: [
      mkObj('hall_floor_01', 'Concrete Floor', 'architecture', 'terrain_ground', [0, 0, 0], [0, 0, 0], { color: '#2b2d30', roughness: 0.94 }, false, { width: 3.0, depth: 12.0 }),
      mkObj('hall_ceil_01', 'Ceiling Slab', 'architecture', 'structure_block', [0, 2.8, 0], [0, 0, 0], { color: '#1b1d20', roughness: 0.96 }, false, { width: 3.0, height: 0.2, depth: 12.0 }),
      mkObj('hall_wall_l', 'Left Wall', 'architecture', 'structure_block', [-1.5, 0, 0], [0, 0, 0], { color: '#3b3e42', roughness: 0.92 }, false, { width: 0.2, height: 2.8, depth: 12.0 }),
      mkObj('hall_wall_r', 'Right Wall', 'architecture', 'structure_block', [1.5, 0, 0], [0, 0, 0], { color: '#3b3e42', roughness: 0.92 }, false, { width: 0.2, height: 2.8, depth: 12.0 }),
      mkObj('hall_wall_end', 'Back Wall', 'architecture', 'structure_block', [0, 0, -5.9], [0, 0, 0], { color: '#15171a', roughness: 0.95 }, false, { width: 3.0, height: 2.8, depth: 0.2 }),
      mkObj('crate_01', 'Wooden Crate', 'furniture', 'structure_block', [-0.95, 0, 1.6], [0, 0.25, 0], { color: '#5c4129', roughness: 0.85 }, true, { width: 0.72, height: 0.72, depth: 0.72 }),
      mkObj('pallet_01', 'Leaning Pallet', 'clutter', 'structure_block', [-1.28, 0, 0.2], [0, 0.1, -0.18], { color: '#6b4c30', roughness: 0.9 }, false, { width: 0.12, height: 1.1, depth: 0.95 }),
      mkObj('hall_lamp_01', 'Hanging Bulb', 'lighting_prop', 'street_lamp', [0, 2.75, -1.5], [3.1416, 0, 0], { color: '#222428', emissive: '#ffcf87', roughness: 0.5 }, false, { height: 0.55, headWidth: 0.16 }),
      mkObj('entity_01', 'Pale Hallway Figure', 'decor', 'entity_figure', [0.15, 0, -4.1], [0, 0.15, 0], { color: '#a38d82', secondaryColor: '#7a685e', emissive: '#e6f0ff', roughness: 0.85 }, true, { pose: 'idle', glowingEyes: false, limbScale: 1.25 }),
      mkObj('dust_01', 'Floating Dust', 'decor', 'particles_field', [0, 1.4, 0], [0, 0, 0], { color: '#9ab0cc', roughness: 1.0 }, false, { kind: 'dust', count: 140, width: 2.6, height: 2.4, depth: 10.0 })
    ]
  };
}

function createMidnightStreetTemplate() {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: { id: 'tpl_midnight_street', name: 'Midnight Foggy Street', aspect: '4:3', createdAt: now, updatedAt: now },
    renderProfile: 'balanced',
    lighting: clone(MOOD_PRESETS.rainy_neon.lighting),
    cameras: {
      activeId: 'street_wide',
      presets: {
        street_wide: { id: 'street_wide', label: 'Street Wide', pos: [-3.8, 1.9, 6.2], target: [0.4, 1.6, -2.5], fov: 50 },
        alley_down: { id: 'alley_down', label: 'Alley Look', pos: [0.0, 1.5, 4.8], target: [0.0, 1.4, -6.0], fov: 48 },
        watcher_high: { id: 'watcher_high', label: 'High Angle', pos: [4.2, 4.5, 5.0], target: [-0.5, 1.0, -2.0], fov: 52 }
      }
    },
    objects: [
      mkObj('street_ground_01', 'Asphalt Road', 'architecture', 'terrain_ground', [0, 0, 0], [0, 0, 0], { color: '#1b1f26', roughness: 0.88 }, false, { width: 18.0, depth: 22.0 }),
      mkObj('bldg_left_01', 'Left Apartment Block', 'architecture', 'structure_block', [-5.8, 0, -2.0], [0, 0, 0], { color: '#212630', roughness: 0.9 }, false, { width: 5.0, height: 7.5, depth: 14.0 }),
      mkObj('bldg_right_01', 'Right Storefront', 'architecture', 'structure_block', [5.6, 0, -2.5], [0, 0, 0], { color: '#332224', roughness: 0.86 }, false, { width: 5.0, height: 4.2, depth: 12.0 }),
      mkObj('bldg_back_01', 'Distant Building', 'architecture', 'structure_block', [0, 0, -10.5], [0, 0, 0], { color: '#171b22', roughness: 0.92 }, false, { width: 10.0, height: 6.5, depth: 3.5 }),
      mkObj('lit_win_01', 'Glowing Window', 'lighting_prop', 'structure_block', [-3.28, 3.2, -1.8], [0, 0, 0], { color: '#ffca75', emissive: '#ffb85c', roughness: 0.4 }, false, { width: 0.08, height: 1.1, depth: 1.4 }),
      mkObj('lamp_01', 'Street Lamp 1', 'lighting_prop', 'street_lamp', [-2.6, 0, 1.5], [0, 1.5708, 0], { color: '#242933', emissive: '#ffaa4a', roughness: 0.6 }, true, { height: 4.2, headWidth: 0.45 }),
      mkObj('lamp_02', 'Street Lamp 2', 'lighting_prop', 'street_lamp', [-2.6, 0, -4.8], [0, 1.5708, 0], { color: '#242933', emissive: '#ffaa4a', roughness: 0.6 }, true, { height: 4.2, headWidth: 0.45 }),
      mkObj('watcher_01', 'Alley Watcher', 'decor', 'entity_figure', [1.8, 0, -4.2], [0, -0.35, 0], { color: '#0c0e14', secondaryColor: '#07080c', emissive: '#d6ebff', roughness: 0.9 }, true, { pose: 'watcher', glowingEyes: true, limbScale: 1.1 }),
      mkObj('rain_01', 'Night Rain', 'decor', 'particles_field', [0, 3.5, 0], [0, 0, 0], { color: '#7fa8d4', roughness: 1.0 }, false, { kind: 'rain', count: 220, width: 12.0, height: 7.0, depth: 14.0 })
    ]
  };
}

function createMeadowWellTemplate() {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: { id: 'tpl_meadow_well', name: 'Meadow Well (Day / Ritual)', aspect: '9:16', createdAt: now, updatedAt: now },
    renderProfile: 'balanced',
    lighting: clone(MOOD_PRESETS.golden_meadow.lighting),
    cameras: {
      activeId: 'well_hero',
      presets: {
        well_hero: { id: 'well_hero', label: 'Well Hero', pos: [0.3, 1.55, 5.2], target: [0, 1.1, 0], fov: 48 },
        ritual_side: { id: 'ritual_side', label: 'Ritual Angle', pos: [-3.4, 1.4, 3.8], target: [0, 1.1, 0], fov: 50 },
        well_top: { id: 'well_top', label: 'High Look', pos: [2.2, 3.6, 4.4], target: [0, 0.8, 0], fov: 52 }
      }
    },
    objects: [
      mkObj('meadow_ground_01', 'Grassy Clearing', 'architecture', 'terrain_ground', [0, 0, 0], [0, 0, 0], { color: '#4c6b2d', roughness: 0.95 }, false, { width: 18.0, depth: 18.0 }),
      mkObj('well_01', 'Stone Wishing Well', 'architecture', 'well_prop', [0, 0, 0], [0, 0.2, 0], { color: '#7d7a72', secondaryColor: '#b85c28', emissive: '#ff3b1f', roughness: 0.88 }, true, { roofGlow: false }),
      mkObj('fence_l', 'Wooden Fence Left', 'decor', 'structure_block', [-3.2, 0, -1.8], [0, 0.25, 0], { color: '#5c4128', roughness: 0.9 }, true, { width: 2.6, height: 0.85, depth: 0.12 }),
      mkObj('fence_r', 'Wooden Fence Right', 'decor', 'structure_block', [3.2, 0, -1.6], [0, -0.25, 0], { color: '#5c4128', roughness: 0.9 }, true, { width: 2.6, height: 0.85, depth: 0.12 }),
      mkObj('tree_bg_01', 'Tree Trunk 1', 'decor', 'structure_block', [-3.8, 0, -4.5], [0, 0, 0], { color: '#3b2b1d', roughness: 0.95 }, true, { width: 0.65, height: 5.5, depth: 0.65 }),
      mkObj('tree_bg_02', 'Tree Trunk 2', 'decor', 'structure_block', [4.0, 0, -4.2], [0, 0, 0], { color: '#3b2b1d', roughness: 0.95 }, true, { width: 0.55, height: 5.2, depth: 0.55 }),
      mkObj('cultist_l', 'Hooded Figure Left', 'decor', 'entity_figure', [-1.85, 0, 0.95], [0, 0.9, 0], { color: '#171214', secondaryColor: '#0e0a0b', emissive: '#ffaa44', roughness: 0.92 }, true, { pose: 'reaching', glowingEyes: true, limbScale: 1.0 }),
      mkObj('cultist_r', 'Hooded Figure Right', 'decor', 'entity_figure', [1.9, 0, 0.6], [0, -1.1, 0], { color: '#171214', secondaryColor: '#0e0a0b', emissive: '#ffaa44', roughness: 0.92 }, true, { pose: 'reaching', glowingEyes: true, limbScale: 1.0 }),
      mkObj('motes_01', 'Sun / Ember Motes', 'decor', 'particles_field', [0, 1.8, 0], [0, 0, 0], { color: '#ffe596', roughness: 1.0 }, false, { kind: 'embers', count: 160, width: 8.0, height: 4.5, depth: 8.0 })
    ]
  };
}

export const TEMPLATE_CATALOG = {
  bedroom_2002: { id: 'bedroom_2002', label: 'Early-2000s Bedroom', create: createStarterBedroomScene },
  dark_hallway: { id: 'dark_hallway', label: 'Dark Horror Hallway', create: createDarkHallwayTemplate },
  midnight_street: { id: 'midnight_street', label: 'Midnight Foggy Street', create: createMidnightStreetTemplate },
  meadow_well: { id: 'meadow_well', label: 'Meadow Well (Day/Ritual)', create: createMeadowWellTemplate }
};

export function getTemplateList() {
  return Object.values(TEMPLATE_CATALOG).map(({ id, label }) => ({ id, label }));
}

export function createTemplateScene(templateId) {
  const entry = TEMPLATE_CATALOG[templateId];
  if (!entry) return null;
  return clone(entry.create());
}

export function getMoodList() {
  return Object.values(MOOD_PRESETS).map(({ id, label }) => ({ id, label }));
}

export function getMoodLighting(moodId) {
  const m = MOOD_PRESETS[moodId];
  return m ? clone(m.lighting) : null;
}