// src/bedroomPreset.js
import { SCHEMA_VERSION } from './schema.js';

export function createStarterBedroomScene() {
  const now = new Date().toISOString();
  const mk = (id, name, category, archetype, pos, rot, material, contactShadow, props = {}) => ({
    id, name, category, archetype, transform: { pos, rot, scale: [1, 1, 1] }, material, contactShadow, visible: true, props
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    meta: { id: 'bedroom_2002_v1', name: 'Early-2000s Teen Bedroom (PS1 Test)', aspect: '4:3', createdAt: now, updatedAt: now },
    renderProfile: 'balanced',
    lighting: {
      ambientColor: '#293545', ambientIntensity: 0.72,
      keyLight: { pos: [0, 2.55, -0.1], color: '#ffe2b0', intensity: 1.65 },
      accentLight: { pos: [2.25, 1.25, -1.45], color: '#ffaa55', intensity: 1.15, enabled: true },
      fog: { color: '#070a0f', near: 3.8, far: 12.5 }
    },
    cameras: {
      activeId: 'overview',
      presets: {
        overview: { id: 'overview', label: 'Overview', pos: [-2.15, 2.32, 2.05], target: [0.35, 0.85, -0.65], fov: 50 },
        desk_corner: { id: 'desk_corner', label: 'Desk/CRT', pos: [0.42, 1.38, -0.15], target: [1.72, 0.96, -1.78], fov: 46 },
        doorway: { id: 'doorway', label: 'Doorway', pos: [-2.05, 1.55, 1.55], target: [0.65, 0.92, -0.95], fov: 52 },
        low_angle: { id: 'low_angle', label: 'Low', pos: [0.15, 0.36, 1.38], target: [-0.25, 1.12, -1.55], fov: 54 }
      }
    },
    objects: [
      mk('room_shell_01', 'Bedroom Shell', 'architecture', 'room_shell', [0, 0, 0], [0, 0, 0], { color: '#334d52', secondaryColor: '#261c15', roughness: 0.92 }, false, { width: 5.2, height: 2.8, depth: 4.6, ceilingColor: '#222b2e', baseboardColor: '#1b1410' }),
      mk('door_01', 'Bedroom Door', 'architecture', 'door', [-2.56, 0, 1.35], [0, 1.5708, 0], { color: '#4c3222', secondaryColor: '#c2a65c', roughness: 0.78 }, false, { width: 0.92, height: 2.08 }),
      mk('window_blinds_01', 'Window & Blinds', 'architecture', 'window_blinds', [2.56, 1.05, 0.28], [0, -1.5708, 0], { color: '#1a1e24', secondaryColor: '#5c7ea8', emissive: '#1e324a', roughness: 0.65 }, false, { width: 1.35, height: 1.15, slatCount: 11 }),
      mk('wardrobe_01', 'Wooden Wardrobe', 'furniture', 'wardrobe', [-1.95, 0, -1.85], [0, 0, 0], { color: '#4d311f', secondaryColor: '#1e130c', roughness: 0.76 }, true, { width: 1.1, height: 2.05, depth: 0.7 }),
      mk('bed_01', 'Single Bed', 'furniture', 'bed', [-0.45, 0, -1.25], [0, 0, 0], { color: '#4a5448', secondaryColor: '#452c1d', roughness: 0.9 }, true, { width: 1.15, height: 0.58, depth: 2.0, pillowColor: '#b7b9ad' }),
      mk('nightstand_01', 'Bedside Nightstand', 'furniture', 'nightstand', [0.48, 0, -1.98], [0, 0, 0], { color: '#4a2f1e', secondaryColor: '#261810', roughness: 0.8 }, true, { width: 0.52, height: 0.56, depth: 0.46 }),
      mk('desk_01', 'Computer Desk', 'furniture', 'desk', [1.68, 0, -1.78], [0, 0, 0], { color: '#6b533b', secondaryColor: '#2d231a', roughness: 0.72 }, true, { width: 1.6, height: 0.76, depth: 0.85 }),
      mk('desk_chair_01', 'Study Chair', 'furniture', 'desk_chair', [1.52, 0, -1.02], [0, 2.92, 0], { color: '#782f2a', secondaryColor: '#1f2024', roughness: 0.82 }, true, { width: 0.54, height: 0.92, depth: 0.54 }),
      mk('rug_01', 'Worn Bedroom Rug', 'decor', 'rug', [0.05, 0.01, 0.35], [0, 0.04, 0], { color: '#6b6458', secondaryColor: '#3d3731', roughness: 0.96 }, false, { width: 2.1, depth: 1.7 }),
      mk('wall_shelf_01', 'Wall Shelf & VHS', 'furniture', 'wall_shelf', [2.46, 1.55, -0.88], [0, -1.5708, 0], { color: '#422e21', secondaryColor: '#1b1d24', roughness: 0.8 }, false, { width: 0.95, depth: 0.24, mediaCount: 7 }),
      mk('crt_monitor_01', 'Beige CRT Monitor', 'electronics', 'crt_monitor', [1.55, 0.76, -1.92], [0, -0.08, 0], { color: '#afa690', secondaryColor: '#0e2414', emissive: '#2fa84f', roughness: 0.6 }, true, { screenOn: true, screenText: 'C:\\> SCANNING...' }),
      mk('pc_tower_01', 'Desktop PC Tower', 'electronics', 'pc_tower', [2.22, 0.76, -1.88], [0, 0, 0], { color: '#a89f89', secondaryColor: '#2b2b2b', emissive: '#47d15a', roughness: 0.65 }, true, { width: 0.22, height: 0.44, depth: 0.44, powerLed: true }),
      mk('keyboard_01', 'Mechanical Keyboard', 'electronics', 'keyboard', [1.55, 0.76, -1.52], [0, -0.05, 0], { color: '#b5ac96', secondaryColor: '#454139', roughness: 0.72 }, false, {}),
      mk('mouse_01', 'Ball Mouse & Pad', 'electronics', 'mouse', [1.92, 0.76, -1.54], [0, 0.12, 0], { color: '#b3aa96', secondaryColor: '#1f2c42', roughness: 0.7 }, false, {}),
      mk('boombox_01', 'Cassette Boombox', 'electronics', 'boombox', [0.42, 0.56, -1.98], [0, 0.2, 0], { color: '#274263', secondaryColor: '#14171c', roughness: 0.55 }, true, {}),
      mk('lava_lamp_01', 'Amber Lava Lamp', 'lighting_prop', 'lava_lamp', [0.66, 0.56, -2.06], [0, 0, 0], { color: '#7a2518', secondaryColor: '#222429', emissive: '#ff5c26', roughness: 0.35 }, false, {}),
      mk('desk_lamp_01', 'Desk Study Lamp', 'lighting_prop', 'desk_lamp', [2.32, 0.76, -1.48], [0, -0.75, 0], { color: '#2a2e36', secondaryColor: '#ffe0a3', emissive: '#ffca6b', roughness: 0.48 }, true, { isOn: true }),
      mk('ceiling_fan_01', 'Ceiling Fan & Light', 'lighting_prop', 'ceiling_fan', [0, 2.78, -0.1], [0, 0.4, 0], { color: '#23262b', secondaryColor: '#ffebc2', emissive: '#ffd285', roughness: 0.5 }, false, { bladeRadius: 0.68, bladeCount: 4, lightOn: true }),
      mk('corkboard_01', 'Clue Corkboard', 'decor', 'corkboard', [1.58, 1.48, -2.26], [0, 0, 0], { color: '#8a623c', secondaryColor: '#3d2817', roughness: 0.9 }, false, { width: 0.78, height: 0.52, noteCount: 5 }),
      mk('poster_01', 'Grunge Band Poster', 'decor', 'poster', [-0.55, 1.52, -2.27], [0, 0, -0.02], { color: '#b59d38', secondaryColor: '#171717', roughness: 0.85 }, false, { width: 0.56, height: 0.76, title: 'NEVERMIND_91' }),
      mk('poster_02', 'Cult Film Poster', 'decor', 'poster', [0.35, 1.58, -2.27], [0, 0, 0.015], { color: '#9e2a24', secondaryColor: '#121212', roughness: 0.85 }, false, { width: 0.54, height: 0.76, title: 'FICTION_94' }),
      mk('poster_03', 'Album Cover Poster', 'decor', 'poster', [-2.57, 1.55, -0.85], [0, 1.5708, 0], { color: '#8f2c26', secondaryColor: '#e0d6c5', roughness: 0.85 }, false, { width: 0.56, height: 0.56, title: 'WESTCOAST_88' }),
      mk('poster_04', 'Sci-Fi Poster', 'decor', 'poster', [-2.57, 1.52, 0.12], [0, 1.5708, -0.01], { color: '#274d6e', secondaryColor: '#d9a441', roughness: 0.85 }, false, { width: 0.54, height: 0.76, title: 'ORBIT_99' }),
      mk('poster_05', 'Racing Car Poster', 'decor', 'poster', [2.57, 1.62, 1.45], [0, -1.5708, 0], { color: '#9c7844', secondaryColor: '#1c1d21', roughness: 0.85 }, false, { width: 0.62, height: 0.8, title: 'TURBO_89' }),
      mk('coffee_mug_01', 'Ceramic Coffee Mug', 'clutter', 'coffee_mug', [1.08, 0.76, -1.56], [0, 0.6, 0], { color: '#c9c2b2', secondaryColor: '#2b1b12', roughness: 0.55 }, false, { radius: 0.045, height: 0.1 }),
      mk('floor_papers_01', 'Scattered Papers', 'clutter', 'floor_papers', [0.98, 0.01, -0.35], [0, 0.35, 0], { color: '#c4bcab', secondaryColor: '#424242', roughness: 0.92 }, false, { sheetCount: 4 })
    ]
  };
}